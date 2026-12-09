import { ControllerError } from '../failures/index.js';
import {
	type EventMembers,
	type ManagementOperation,
	type NamedByRequest,
	type OperationOutcome,
} from '../managementApi/index.js';
import { maySee, readResourceStanding } from '../resourceStanding/index.js';
import { accessLevelChange, accessLevelChangeRefusal, curatorsReachChange } from './accessLevelChange.js';
import { readResourceUpdate } from './readResourceUpdate.js';
import { actorOf, answered, changeOutcome, refuseWithin } from './operationOutcomes.js';
import { RESOURCE_PROBLEMS } from './resourceProblems.js';
import {
	clearResourceFieldValues,
	findResourceFieldIds,
	readNamedResource,
	readResource,
	setResourceFieldValues,
	updateResourceDetails,
} from './resourceStore.js';
import { resourceView } from './resourceView.js';
import type { ResourceOperationsSettings, ResourceUpdate, StoredResource } from './types.js';

const resourceVanished = (): never => {
	throw new ControllerError('a resource updated in its transaction was not found after it');
};

// The value a resource holds for a field, `null` for none.
const fieldValueOf = ({ fields }: StoredResource, name: string): string | null =>
	Object.hasOwn(fields, name) ? (fields[name] ?? null) : null;

// The field values an update changes against what the resource holds, by field name: a value sent
// that is the one held is no change, nor is a field cleared that holds none.
const fieldChangesOf = (
	resource: StoredResource,
	input: ResourceUpdate,
): readonly { name: string; value: string | null }[] =>
	Object.entries(input.fields ?? {})
		.filter(([name, value]) => value !== fieldValueOf(resource, name))
		.map(([name, value]) => ({ name, value }));

// The names of the members an update changes, each field as `fields.<name>` and never by its value.
const changedMembers = (
	resource: StoredResource,
	input: ResourceUpdate,
	fieldChanges: readonly { name: string }[],
): readonly string[] =>
	[
		...(input.accessLevel === undefined || input.accessLevel === resource.accessLevel ? [] : ['accessLevel']),
		...(input.curatorsReachStagedRecords === undefined ||
		input.curatorsReachStagedRecords === resource.curatorsReachStagedRecords
			? []
			: ['curatorsReachStagedRecords']),
		...(input.description === undefined || input.description === resource.description ? [] : ['description']),
		...(input.displayName === undefined || input.displayName === resource.displayName ? [] : ['displayName']),
		...fieldChanges.map(({ name }) => `fields.${name}`),
	].toSorted();

/**
 * Creates the operation updating a resource's details, `PATCH /admin/resources/{externalId}`
 * (`updateResource`), its body a JSON Merge Patch read with {@link readResourceUpdate}: it takes
 * `accessLevel`, `curatorsReachStagedRecords`, `description`, `displayName` and `fields`, and a member
 * left out keeps its value.
 *
 * In one transaction, the resource's row locked against every other change, it judges in turn: a
 * resource that does not exist, or one the caller may not see as a read judges it, a platform
 * administrator seeing a retired one, 404 `resourceNotFound`; a caller neither a platform
 * administrator nor a counted owner of it 403 `noAuthorityOnResource`; a field named that the store
 * does not define 422 `unknownResourceField`; and a change of the access level that widens it 403
 * `wideningNeedsConfirmation`, as {@link accessLevelChange} judges it, for an administrator and an
 * owner alike. A member whose value is the one held is no change, so a patch changing nothing, an
 * empty one included, writes nothing, records nothing and answers 200.
 *
 * Any other writes the details and the time they changed, at the configured clock's instant, and
 * each field value set or cleared; a change of the access level, or of `curatorsReachStagedRecords`,
 * writes the baseline notice, in the transaction, from the store's own trigger. It records
 * `resource.detailsUpdate` once, naming the resource and the members changed, each field as
 * `fields.<name>` and no value, at `info`; when the access level is among them, or
 * `curatorsReachStagedRecords` turned off, it records `critical`, with `accessLevelAfter` and
 * `accessLevelBefore`, or `curatorsReachStagedRecordsAfter` and `curatorsReachStagedRecordsBefore`,
 * too. It answers 200 with the resource as a read shows it to the caller. A
 * refusal rolls the transaction back whole, and is recorded as `resource.detailsUpdate` at warning,
 * its reason the code answered, except for a `404` answering a resource the caller may not see, whose
 * reason is `noAuthorityOnResource`, so the trail says what happened and the caller cannot tell.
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
				const fieldNames = Object.keys(input.fields ?? {});
				const fieldIds = await findResourceFieldIds(connection, databaseSchema, fieldNames);
				if (!fieldNames.every((name) => fieldIds.has(name))) {
					refuseWithin(RESOURCE_PROBLEMS.unknownResourceField);
				}
				const accessLevel = input.accessLevel ?? resource.accessLevel;
				const accessLevelMoved = accessLevelChange(resource.accessLevel, accessLevel);
				const curatorsReach = input.curatorsReachStagedRecords ?? resource.curatorsReachStagedRecords;
				const curatorsReachMoved = curatorsReachChange(resource.curatorsReachStagedRecords, curatorsReach);
				const widening =
					accessLevelChangeRefusal(accessLevelMoved) ?? accessLevelChangeRefusal(curatorsReachMoved);
				if (widening !== undefined) {
					refuseWithin(widening);
				}
				const fieldChanges = fieldChangesOf(resource, input).flatMap(({ name, value }) => {
					const fieldId = fieldIds.get(name);
					return fieldId === undefined ? [] : [{ fieldId, name, value }];
				});
				const changed = changedMembers(resource, input, fieldChanges);
				if (changed.length === 0) {
					return answered(200, resourceView(resource, reader));
				}
				await updateResourceDetails(connection, databaseSchema, {
					accessLevel,
					curatorsReachStagedRecords: curatorsReach,
					description: input.description === undefined ? resource.description : input.description,
					displayName: input.displayName ?? resource.displayName,
					resourceId: standing.id,
					updatedAt: now,
				});
				await setResourceFieldValues(connection, databaseSchema, {
					resourceId: standing.id,
					values: fieldChanges.flatMap(({ fieldId, value }) => (value === null ? [] : [{ fieldId, value }])),
				});
				await clearResourceFieldValues(connection, databaseSchema, {
					fieldIds: fieldChanges.filter(({ value }) => value === null).map(({ fieldId }) => fieldId),
					resourceId: standing.id,
				});
				await record({
					data: {
						...(accessLevelMoved === 'kept'
							? {}
							: { accessLevelAfter: accessLevel, accessLevelBefore: resource.accessLevel }),
						changed,
						...(curatorsReachMoved === 'kept'
							? {}
							: {
									curatorsReachStagedRecordsAfter: curatorsReach,
									curatorsReachStagedRecordsBefore: resource.curatorsReachStagedRecords,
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
