import type pg from 'pg';

import { ControllerError } from '../failures/index.js';
import {
	type EventMembers,
	type ManagementOperation,
	type NamedByRequest,
	type OperationOutcome,
} from '../managementApi/index.js';
import { maySee, readResourceStanding } from '../resourceStanding/index.js';
import { accessLevelChange, curatorsReachChange } from './accessLevelChange.js';
import { readResourceUpdate } from './readResourceUpdate.js';
import { actorOf, answered, changeOutcome, refuseWithin } from './operationOutcomes.js';
import { RESOURCE_PROBLEMS } from './resourceProblems.js';
import {
	clearResourceDetailValues,
	findResourceDetailIds,
	readNamedResource,
	readResource,
	setResourceDetailValues,
	updateResourceDetails,
} from './resourceStore.js';
import {
	closeWideningRequest,
	countOtherCountedOwners,
	countOtherLiveAdministrators,
	findUserId,
	insertWideningRequest,
	isCountedOwnerOf,
	isLiveAdministrator,
	readOpenWidening,
} from './wideningRequestStore.js';
import { resourceView } from './resourceView.js';
import type { ResourceOperationsSettings, ResourceUpdate, StoredResource, WideningOutcome } from './types.js';
import { wideningRequestView } from './wideningRequestView.js';
import { askerStandingOf, someoneElseCouldConfirm, WIDENING_LAPSE_DAYS, wideningLapsed } from './wideningRequest.js';

const resourceVanished = (): never => {
	throw new ControllerError('a resource updated in its transaction was not found after it');
};

const callerWithoutPerson = (): never => {
	throw new ControllerError('a caller changing a resource holds no person record');
};

// The value a resource holds for a detail, `null` for none.
const detailValueOf = ({ details }: StoredResource, name: string): string | null =>
	Object.hasOwn(details, name) ? (details[name] ?? null) : null;

// The detail values an update changes against what the resource holds, by detail name: a value sent
// that is the one held is no change, nor is a detail cleared that holds none.
const detailChangesOf = (
	resource: StoredResource,
	input: ResourceUpdate,
): readonly { name: string; value: string | null }[] =>
	Object.entries(input.details ?? {})
		.filter(([name, value]) => value !== detailValueOf(resource, name))
		.map(([name, value]) => ({ name, value }));

// The names of the members an update changes, each detail as `details.<name>` and never by its value.
const changedMembers = (
	resource: StoredResource,
	input: ResourceUpdate,
	detailChanges: readonly { name: string }[],
): readonly string[] =>
	[
		...(input.accessLevel === undefined || input.accessLevel === resource.accessLevel ? [] : ['accessLevel']),
		...(input.curatorsReachStagedRecords === undefined ||
		input.curatorsReachStagedRecords === resource.curatorsReachStagedRecords
			? []
			: ['curatorsReachStagedRecords']),
		...(input.description === undefined || input.description === resource.description ? [] : ['description']),
		...(input.displayName === undefined || input.displayName === resource.displayName ? [] : ['displayName']),
		...detailChanges.map(({ name }) => `details.${name}`),
	].toSorted();

// A widening request closed by the Controller: the request, and why it closed.
interface ClosedWidening {
	id: string;
	outcome: WideningOutcome;
}

// Closes the open widening request of a resource that has lapsed, or whose asker lost standing, and refuses a
// widening while one waits undecided, the one asked for by the caller included. Returns the request closed, if one
// was.
const settleOpenWidening = async (
	connection: pg.ClientBase,
	schema: string,
	{ now, resourceId }: { now: Date; resourceId: string },
): Promise<ClosedWidening | undefined> => {
	const open = await readOpenWidening(connection, schema, { resourceId });
	if (open === undefined) {
		return undefined;
	}
	const closing = async (outcome: 'askerLostStanding' | 'lapsed'): Promise<ClosedWidening> => {
		await closeWideningRequest(connection, schema, { closedAt: now, closedBy: null, id: open.id, outcome });
		return { id: open.id, outcome };
	};
	if (wideningLapsed(open.requestedAt, now, WIDENING_LAPSE_DAYS)) {
		return closing('lapsed');
	}
	const standing = askerStandingOf({
		administrator: await isLiveAdministrator(connection, schema, { userId: open.requestedById }),
		countedOwner: await isCountedOwnerOf(connection, schema, { now, resourceId, userId: open.requestedById }),
	});
	if (standing !== 'none') {
		refuseWithin(RESOURCE_PROBLEMS.wideningPending);
	}
	return closing('askerLostStanding');
};

// Closes the open widening request of a resource as superseded by a narrowing of the same member, closed by the
// caller, when the change narrows the access level the request widens, or turns off whether the curators reach the
// staged records it widens. The caller's users.id is read only when a request is closed. Returns the request closed,
// if one was.
const supersedeOpenWidening = async (
	connection: pg.ClientBase,
	schema: string,
	{
		accessLevelNarrowed,
		callerId,
		curatorsReachNarrowed,
		now,
		resourceId,
	}: {
		accessLevelNarrowed: boolean;
		callerId: () => Promise<string>;
		curatorsReachNarrowed: boolean;
		now: Date;
		resourceId: string;
	},
): Promise<ClosedWidening | undefined> => {
	if (!accessLevelNarrowed && !curatorsReachNarrowed) {
		return undefined;
	}
	const open = await readOpenWidening(connection, schema, { resourceId });
	const supersedes =
		open !== undefined &&
		((accessLevelNarrowed && open.accessLevel !== null) ||
			(curatorsReachNarrowed && open.widensCuratorsReachStagedRecords));
	if (open === undefined || !supersedes) {
		return undefined;
	}
	await closeWideningRequest(connection, schema, {
		closedAt: now,
		closedBy: await callerId(),
		id: open.id,
		outcome: 'superseded',
	});
	return { id: open.id, outcome: 'superseded' };
};

/**
 * Creates the operation updating a resource's details, `PATCH /admin/resources/{externalId}`
 * (`updateResource`), its body a JSON Merge Patch read with {@link readResourceUpdate}: it takes
 * `accessLevel`, `curatorsReachStagedRecords`, `description`, `details` and `displayName`, and a member
 * left out keeps its value.
 *
 * In one transaction, the resource's row locked against every other change, it judges in turn: a
 * resource that does not exist, or one the caller may not see as a read judges it, a platform
 * administrator seeing a retired one, 404 `resourceNotFound`; a caller neither a platform
 * administrator nor a counted owner of it 403 `noAuthorityOnResource`; and a detail named that the store
 * does not define 422 `unknownResourceDetail`. A member whose value is the one held is no change, so a
 * patch changing nothing, an empty one included, writes nothing, records nothing and answers 200.
 *
 * A change widens when it moves the access level wider, as {@link accessLevelChange} judges it, or turns
 * `curatorsReachStagedRecords` on, as {@link curatorsReachChange} judges it. A widening asks for someone else
 * to confirm it:
 *
 * - it may change no other member, whether a description, a display name, a detail value or the other of the
 *   two members moving the other way; one that does is refused 422 `wideningNotAlone`. Both members widening
 *   together is allowed.
 * - a retired resource's access may not be widened, by a platform administrator or anyone else: it is refused 409
 *   `wideningOfRetiredResource`. A retired resource holds no open widening request, as its retirement closes one.
 * - the resource's open widening request, if it has one, is read locked: where it has lapsed, as
 *   {@link wideningLapsed} judges it at {@link WIDENING_LAPSE_DAYS}, it is closed `lapsed`; where its asker is
 *   neither a counted owner of the resource nor a live platform administrator, it is closed `askerLostStanding`;
 *   otherwise the widening is refused 409 `wideningPending`. A closing has the caller in no part, so its closer
 *   is none.
 * - where another counted owner of the resource or another live platform administrator, the caller left out,
 *   exists, as {@link someoneElseCouldConfirm} judges, the widening is written as a widening request, with the
 *   pair of values for each member widened and `null` for each other, and not applied. It records
 *   `resource.wideningRequest` at `info`, naming the request, its pairs and any request it closed, and answers
 *   202 with the request as {@link wideningRequestView} shows it. The resource and its notices are left as
 *   they were.
 * - where nobody else could confirm it, the change is applied at once, as a narrowing is, and records
 *   `resource.detailsUpdate` at `critical` with `confirmation` `nobodyElseCould`, naming any request it closed.
 *   It answers 200 with the resource.
 *
 * A change that narrows or keeps the access level and the curators' reach is applied as it always was. Where it
 * narrows the access level an open widening request widens, or turns off whether the curators reach the staged
 * records an open request widens, that request is closed `superseded`, by the caller, and the
 * `resource.detailsUpdate` names it. A change of the other member alone leaves an open request as it is.
 *
 * Any applied change writes the details and the time they changed, at the configured clock's instant, and each
 * detail value set or cleared; a change of the access level, or of `curatorsReachStagedRecords`, writes the
 * baseline notice, in the transaction, from the store's own trigger. It records `resource.detailsUpdate` once,
 * naming the resource and the members changed, each detail as `details.<name>` and no value. It is `critical` when the
 * access level or `curatorsReachStagedRecords` changed in either direction, and `info` otherwise; a member that moved
 * adds `accessLevelAfter` and `accessLevelBefore`, or `curatorsReachStagedRecordsAfter` and
 * `curatorsReachStagedRecordsBefore`. It answers 200 with the resource as a read shows it to the caller. A
 * refusal rolls the transaction back whole, and is recorded as `resource.detailsUpdate` at warning, its reason
 * the code answered, except for a `404` answering a resource the caller may not see, whose reason is
 * `noAuthorityOnResource`, so the trail says what happened and the caller cannot tell.
 *
 * @param settings the clock, the schema, the trusted issuer, the store and the trail.
 */
export const resourceUpdateOperation = ({
	settings: { clock, databaseSchema, identityProviderIssuer },
	store,
	trail,
}: Pick<ResourceOperationsSettings, 'settings' | 'store' | 'trail'>): ManagementOperation<ResourceUpdate> => ({
	administratorOnly: false,
	body: 'required',
	event: {
		named: ({ params }: NamedByRequest): Promise<EventMembers> =>
			readNamedResource(store, databaseSchema, params['externalId'] ?? ''),
		type: 'resource.detailsUpdate',
	},
	method: 'PATCH',
	readInput: (body) => readResourceUpdate(body),
	route: '/admin/resources/{externalId}',
	run: ({ input, params, principal, sourceIp }) => {
		const externalId = params['externalId'] ?? '';
		const now = new Date(clock.now());
		return changeOutcome(
			trail.inTransaction(actorOf(principal), async ({ connection, record }): Promise<OperationOutcome> => {
				const found = await readResourceStanding(connection, databaseSchema, {
					externalId,
					issuer: identityProviderIssuer,
					lock: 'noKeyUpdate',
					now,
					subject: principal.subject,
				});
				const standing =
					found !== undefined &&
					maySee(found, { administrator: principal.administrator, asksForRetired: true })
						? found
						: refuseWithin(
								RESOURCE_PROBLEMS.resourceNotFound,
								found === undefined ? undefined : RESOURCE_PROBLEMS.noAuthorityOnResource.code,
							);
				if (!principal.administrator && !standing.countedOwner) {
					refuseWithin(RESOURCE_PROBLEMS.noAuthorityOnResource);
				}
				const reader = principal.administrator ? 'administrator' : 'owner';
				const readBack = (): ReturnType<typeof readResource> =>
					readResource(connection, databaseSchema, {
						externalId,
						issuer: identityProviderIssuer,
						now,
						subject: principal.subject,
					});
				const resource = (await readBack()) ?? resourceVanished();
				const detailNames = Object.keys(input.details ?? {});
				const detailIds = await findResourceDetailIds(connection, databaseSchema, detailNames);
				if (!detailNames.every((name) => detailIds.has(name))) {
					refuseWithin(RESOURCE_PROBLEMS.unknownResourceDetail);
				}
				const accessLevel = input.accessLevel ?? resource.accessLevel;
				const accessLevelMoved = accessLevelChange(resource.accessLevel, accessLevel);
				const curatorsReach = input.curatorsReachStagedRecords ?? resource.curatorsReachStagedRecords;
				const curatorsReachMoved = curatorsReachChange(resource.curatorsReachStagedRecords, curatorsReach);
				const detailChanges = detailChangesOf(resource, input).flatMap(({ name, value }) => {
					const detailId = detailIds.get(name);
					return detailId === undefined ? [] : [{ detailId, name, value }];
				});
				const changed = changedMembers(resource, input, detailChanges);
				if (changed.length === 0) {
					return answered(200, resourceView(resource, reader));
				}
				const widening = accessLevelMoved === 'widened' || curatorsReachMoved === 'widened';
				// The caller's users.id, read only where a widening or a closing by the caller needs it.
				const callerOf = async (): Promise<string> =>
					(await findUserId(connection, databaseSchema, {
						issuer: identityProviderIssuer,
						subject: principal.subject,
					})) ?? callerWithoutPerson();
				const widenedMembers = [
					...(accessLevelMoved === 'widened' ? ['accessLevel'] : []),
					...(curatorsReachMoved === 'widened' ? ['curatorsReachStagedRecords'] : []),
				];
				if (widening && changed.some((name) => !widenedMembers.includes(name))) {
					refuseWithin(RESOURCE_PROBLEMS.wideningNotAlone);
				}
				if (widening && resource.retired) {
					refuseWithin(RESOURCE_PROBLEMS.wideningOfRetiredResource);
				}
				const closed = widening
					? await settleOpenWidening(connection, databaseSchema, { now, resourceId: standing.id })
					: await supersedeOpenWidening(connection, databaseSchema, {
							accessLevelNarrowed: accessLevelMoved === 'narrowed',
							callerId: callerOf,
							curatorsReachNarrowed: curatorsReachMoved === 'narrowed',
							now,
							resourceId: standing.id,
						});
				const movedMembers = {
					...(accessLevelMoved === 'kept'
						? {}
						: { accessLevelAfter: accessLevel, accessLevelBefore: resource.accessLevel }),
					...(curatorsReachMoved === 'kept'
						? {}
						: {
								curatorsReachStagedRecordsAfter: curatorsReach,
								curatorsReachStagedRecordsBefore: resource.curatorsReachStagedRecords,
							}),
				};
				if (widening) {
					const caller = await callerOf();
					const otherCountedOwners = await countOtherCountedOwners(connection, databaseSchema, {
						excludedUserId: caller,
						now,
						resourceId: standing.id,
					});
					const otherAdministrators = await countOtherLiveAdministrators(connection, databaseSchema, {
						excludedUserId: caller,
					});
					if (someoneElseCouldConfirm({ otherAdministrators, otherCountedOwners })) {
						const wideningRequestId = await insertWideningRequest(connection, databaseSchema, {
							accessLevel:
								accessLevelMoved === 'widened'
									? { after: accessLevel, before: resource.accessLevel }
									: null,
							requestedAt: now,
							requestedBy: caller,
							resourceId: standing.id,
							widensCuratorsReachStagedRecords: curatorsReachMoved === 'widened',
						});
						await record({
							data: {
								...movedMembers,
								...(closed === undefined
									? {}
									: {
											closedWideningRequestId: closed.id,
											closedWideningRequestOutcome: closed.outcome,
										}),
								resourceId: resource.externalId,
								result: 'succeeded',
								sourceIp,
								wideningRequestId,
							},
							severity: 'info',
							type: 'resource.wideningRequest',
						});
						return answered(
							202,
							wideningRequestView(
								{
									accessLevel:
										accessLevelMoved === 'widened'
											? { after: accessLevel, before: resource.accessLevel }
											: null,
									closedAt: null,
									id: wideningRequestId,
									outcome: null,
									requestedAt: now,
									requestedBySubject: principal.subject,
									resource: resource.externalId,
									widensCuratorsReachStagedRecords: curatorsReachMoved === 'widened',
								},
								{ askerLostStanding: false, now: now.getTime() },
							),
						);
					}
				}
				await updateResourceDetails(connection, databaseSchema, {
					accessLevel,
					curatorsReachStagedRecords: curatorsReach,
					description: input.description === undefined ? resource.description : input.description,
					displayName: input.displayName ?? resource.displayName,
					resourceId: standing.id,
					updatedAt: now,
				});
				await setResourceDetailValues(connection, databaseSchema, {
					resourceId: standing.id,
					values: detailChanges.flatMap(({ detailId, value }) =>
						value === null ? [] : [{ detailId, value }],
					),
				});
				await clearResourceDetailValues(connection, databaseSchema, {
					detailIds: detailChanges.filter(({ value }) => value === null).map(({ detailId }) => detailId),
					resourceId: standing.id,
				});
				await record({
					data: {
						...movedMembers,
						changed,
						...(widening ? { confirmation: 'nobodyElseCould' } : {}),
						...(closed === undefined
							? {}
							: {
									closedWideningRequestId: closed.id,
									...(widening ? { closedWideningRequestOutcome: closed.outcome } : {}),
								}),
						resourceId: resource.externalId,
						result: 'succeeded',
						sourceIp,
					},
					severity: accessLevelMoved === 'kept' && curatorsReachMoved === 'kept' ? 'info' : 'critical',
					type: 'resource.detailsUpdate',
				});
				return answered(200, resourceView((await readBack()) ?? resourceVanished(), reader));
			}),
		);
	},
});
