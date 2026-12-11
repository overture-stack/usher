import type pg from 'pg';

import { ControllerError } from '../failures/index.js';
import { type Problem } from '../http/index.js';
import { cursorAfterId } from '../grants/index.js';
import {
	type EventMembers,
	judgeStepUp,
	type ManagementOperation,
	type NamedByRequest,
	OperationDefect,
	type OperationOutcome,
	type StoreReader,
} from '../managementApi/index.js';
import { readResourceStanding, type ResourceStanding } from '../resourceStanding/index.js';
import {
	actorOf,
	answered,
	changeOutcome,
	noInput,
	refused,
	refuseWithin,
	steppedUpWithin,
} from './operationOutcomes.js';
import { readResource, updateResourceDetails } from './resourceStore.js';
import { readWideningDecision } from './readWideningDecision.js';
import { readWideningRequestListing } from './readWideningRequestListing.js';
import { readWideningRequestPage } from './readWideningRequestPage.js';
import { RESOURCE_PROBLEMS } from './resourceProblems.js';
import {
	closeWideningRequest,
	findUserId,
	hasCountedOwner,
	isCountedOwnerOf,
	isLiveAdministrator,
	locateWideningRequest,
	readWideningRequestLocked,
} from './wideningRequestStore.js';
import type {
	ResourceOperationsSettings,
	StoredWideningRequest,
	WideningDecision,
	WideningOutcome,
	WideningRequestListing,
} from './types.js';
import { wideningRequestView } from './wideningRequestView.js';
import { askerStandingOf, mayConfirm, WIDENING_LAPSE_DAYS, wideningLapsed } from './wideningRequest.js';

// An id in the form the store gives a widening request's, in any letter case as the store gives it in lower case.
const STORED_ID_FORM = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

// The refusal a request closed by an outcome answers: a decision and a withdrawal both answer the closed request by it.
const CLOSED_REFUSAL: Readonly<Record<WideningOutcome, Problem>> = Object.freeze({
	askerLostStanding: RESOURCE_PROBLEMS.wideningAskerLostStanding,
	confirmed: RESOURCE_PROBLEMS.wideningDecided,
	declined: RESOURCE_PROBLEMS.wideningDecided,
	lapsed: RESOURCE_PROBLEMS.wideningLapsed,
	superseded: RESOURCE_PROBLEMS.wideningSuperseded,
	withdrawn: RESOURCE_PROBLEMS.wideningWithdrawn,
});

const resourceVanished = (): never => {
	throw new ControllerError('a resource locked in its transaction was not found after it');
};

const callerWithoutPerson = (): never => {
	throw new ControllerError('a caller deciding a widening request holds no person record');
};

// The resource a widening request is on, locked first, then the request, the order every change takes; `undefined`
// when no request has the id, or its resource no longer exists.
const lockWidening = async (
	connection: pg.ClientBase,
	schema: string,
	{ issuer, now, requestId, subject }: { issuer: string; now: Date; requestId: string; subject: string },
): Promise<{ request: StoredWideningRequest; standing: ResourceStanding } | undefined> => {
	const externalId = await locateWideningRequest(connection, schema, requestId);
	if (externalId === undefined) {
		return undefined;
	}
	const standing = await readResourceStanding(connection, schema, {
		externalId,
		issuer,
		lock: 'noKeyUpdate',
		now,
		subject,
	});
	const request = await readWideningRequestLocked(connection, schema, { issuer, requestId });
	return standing === undefined || request === undefined ? undefined : { request, standing };
};

// The event naming a request by its id, when one has it: the resource's externalId, and the id, beside the decision
// named when the body is read as one.
const namedWidening = async (
	store: StoreReader,
	schema: string,
	{ body, params }: NamedByRequest,
): Promise<EventMembers> => {
	const reading = body === undefined ? undefined : readWideningDecision(body);
	const named = reading?.kind === 'read' ? { decision: reading.input.decision } : {};
	const requestId = params['wideningRequestId'] ?? '';
	if (!STORED_ID_FORM.test(requestId)) {
		return named;
	}
	const resourceId = await locateWideningRequest(store, schema, requestId);
	return resourceId === undefined ? named : { ...named, resourceId, wideningRequestId: requestId.toLowerCase() };
};

/**
 * Creates the operations of widening requests: listing them, confirming or declining one, and withdrawing one, each
 * over the store, the settings and the trail the resource operations share.
 *
 * - `listWideningRequests`, `GET /admin/widening-requests`, reads a page through {@link readWideningRequestPage} and
 *   answers 200 with `requests`, each as {@link wideningRequestView} shows it, and `next`. It records no event.
 * - `decideWideningRequest`, `POST /admin/widening-requests/{wideningRequestId}/decisions`, judges in turn, in one
 *   transaction, its resource's row locked before the request's: an id naming no request, or a request on a retired
 *   resource, 404 `wideningRequestNotFound`; the principal the asker 403 `ownWideningRequest`; a principal neither a
 *   counted owner of the resource nor a platform administrator 404 `wideningRequestNotFound`, recorded as
 *   `noAuthorityOnResource`; a closed request answers by its outcome, a decision 409 `wideningDecided`, a withdrawal
 *   `wideningWithdrawn`, a supersession `wideningSuperseded`, a lapse `wideningLapsed` and the asker losing standing
 *   `wideningAskerLostStanding`; an open request lapsed by time 409 `wideningLapsed`; the asker now neither a counted
 *   owner nor a live administrator 409 `wideningAskerLostStanding`; a principal who may not confirm it, as
 *   {@link mayConfirm} judges at the decision, 404 `wideningRequestNotFound`, recorded as `noAuthorityOnResource`; and,
 *   for a confirmation only, a step-up refused 401 `stepUpRequired` with its challenge.
 *
 *   A confirmation applies the widening. Should the resource no longer hold the request's before values, which no API
 *   change allows while the request is open, the invariant broke: it is an {@link OperationDefect}, answered 500
 *   `internalError`, which rolls the change back whole, so the request stays open. Otherwise it closes the request `confirmed`, records `resource.wideningDecision` at `info`
 *   and `resource.detailsUpdate` at `critical`, naming the members it widened. A decline closes it `declined` and records
 *   `resource.wideningDecision` at `info`. Either answers 200 with the request as it now stands. A refusal rolls the
 *   transaction back and records `resource.wideningDecision` at `warning` with its reason.
 * - `withdrawWideningRequest`, `DELETE /admin/widening-requests/{wideningRequestId}`, lets the asker withdraw their own
 *   request: a request not found, on a retired resource, or asked by someone else, 404 `wideningRequestNotFound`; a
 *   closed one by its outcome; an open one lapsed by time 409 `wideningLapsed`. Otherwise it closes `withdrawn`, records
 *   `resource.wideningWithdrawal` at `info` and answers 200 with the request. The asker may withdraw a request whose
 *   standing they lost.
 *
 * @param settings the resource operations' settings, the store reader and the trail.
 */
export const wideningRequestOperations = ({
	settings,
	store,
	trail,
}: Pick<ResourceOperationsSettings, 'settings' | 'store' | 'trail'>): {
	decision: ManagementOperation<WideningDecision>;
	listing: ManagementOperation<WideningRequestListing>;
	withdrawal: ManagementOperation<undefined>;
} => {
	const { clock, databaseSchema: schema, identityProviderIssuer: issuer } = settings;

	const decision: ManagementOperation<WideningDecision> = {
		administratorOnly: false,
		body: 'required',
		event: {
			named: (request) => namedWidening(store, schema, request),
			type: 'resource.wideningDecision',
		},
		method: 'POST',
		readInput: (body) => readWideningDecision(body ?? {}),
		route: '/admin/widening-requests/{wideningRequestId}/decisions',
		run: async ({ input, params, principal, sourceIp }) => {
			const requestId = params['wideningRequestId'] ?? '';
			if (!STORED_ID_FORM.test(requestId)) {
				return refused(RESOURCE_PROBLEMS.wideningRequestNotFound);
			}
			const now = new Date(clock.now());
			return changeOutcome(
				trail.inTransaction(actorOf(principal), async ({ connection, record }): Promise<OperationOutcome> => {
					const { request, standing } =
						(await lockWidening(connection, schema, {
							issuer,
							now,
							requestId,
							subject: principal.subject,
						})) ?? refuseWithin(RESOURCE_PROBLEMS.wideningRequestNotFound);
					if (standing.retired) {
						refuseWithin(RESOURCE_PROBLEMS.wideningRequestNotFound);
					}
					const callerId = await findUserId(connection, schema, { issuer, subject: principal.subject });
					if (callerId === request.requestedById) {
						refuseWithin(RESOURCE_PROBLEMS.ownWideningRequest);
					}
					if (!standing.countedOwner && !principal.administrator) {
						refuseWithin(
							RESOURCE_PROBLEMS.wideningRequestNotFound,
							RESOURCE_PROBLEMS.noAuthorityOnResource.code,
						);
					}
					if (request.outcome !== null) {
						refuseWithin(CLOSED_REFUSAL[request.outcome]);
					}
					if (wideningLapsed(request.requestedAt, now, WIDENING_LAPSE_DAYS)) {
						refuseWithin(RESOURCE_PROBLEMS.wideningLapsed);
					}
					const askerStanding = askerStandingOf({
						administrator: await isLiveAdministrator(connection, schema, { userId: request.requestedById }),
						countedOwner: await isCountedOwnerOf(connection, schema, {
							now,
							resourceId: request.resourceId,
							userId: request.requestedById,
						}),
					});
					if (askerStanding === 'none') {
						refuseWithin(RESOURCE_PROBLEMS.wideningAskerLostStanding);
					}
					const mayConfirmIt = mayConfirm({
						asker: askerStanding === 'owner' ? 'owner' : 'administrator',
						confirmer: { administrator: principal.administrator, countedOwner: standing.countedOwner },
						resourceHasCountedOwner: await hasCountedOwner(connection, schema, {
							now,
							resourceId: request.resourceId,
						}),
					});
					if (!mayConfirmIt) {
						refuseWithin(
							RESOURCE_PROBLEMS.wideningRequestNotFound,
							RESOURCE_PROBLEMS.noAuthorityOnResource.code,
						);
					}
					if (input.decision === 'confirmed') {
						steppedUpWithin(judgeStepUp(principal, settings, now.getTime()));
					}
					const closedBy = callerId ?? callerWithoutPerson();
					const requestedBySubject = request.requestedBySubject;
					const data = {
						decision: input.decision,
						requestedBySubject,
						resourceId: standing.externalId,
						result: 'succeeded',
						sourceIp,
						wideningRequestId: request.id,
					};
					if (input.decision === 'declined') {
						await closeWideningRequest(connection, schema, {
							closedAt: now,
							closedBy,
							id: request.id,
							outcome: 'declined',
						});
						await record({ data, severity: 'info', type: 'resource.wideningDecision' });
						return answered(
							200,
							wideningRequestView(
								{ ...request, closedAt: now, outcome: 'declined' },
								{ askerLostStanding: false, now: now.getTime() },
							),
						);
					}
					const resource =
						(await readResource(connection, schema, {
							externalId: standing.externalId,
							issuer,
							now,
							subject: principal.subject,
						})) ?? resourceVanished();
					const stillBefore =
						(request.accessLevel === null || resource.accessLevel === request.accessLevel.before) &&
						(!request.widensCuratorsReachStagedRecords || resource.curatorsReachStagedRecords === false);
					if (!stillBefore) {
						throw new OperationDefect(
							"an open widening request's resource no longer holds the values it was asked from",
						);
					}
					const accessLevel = request.accessLevel?.after ?? resource.accessLevel;
					const curatorsReach = request.widensCuratorsReachStagedRecords
						? true
						: resource.curatorsReachStagedRecords;
					await updateResourceDetails(connection, schema, {
						accessLevel,
						curatorsReachStagedRecords: curatorsReach,
						description: resource.description,
						displayName: resource.displayName,
						resourceId: resource.id,
						updatedAt: now,
					});
					await closeWideningRequest(connection, schema, {
						closedAt: now,
						closedBy,
						id: request.id,
						outcome: 'confirmed',
					});
					await record({ data, severity: 'info', type: 'resource.wideningDecision' });
					await record({
						data: {
							changed: [
								...(request.accessLevel === null ? [] : ['accessLevel']),
								...(request.widensCuratorsReachStagedRecords ? ['curatorsReachStagedRecords'] : []),
							],
							...(request.accessLevel === null
								? {}
								: {
										accessLevelAfter: request.accessLevel.after,
										accessLevelBefore: request.accessLevel.before,
									}),
							...(request.widensCuratorsReachStagedRecords
								? { curatorsReachStagedRecordsAfter: true, curatorsReachStagedRecordsBefore: false }
								: {}),
							requestedBySubject,
							resourceId: standing.externalId,
							result: 'succeeded',
							sourceIp,
							wideningRequestId: request.id,
						},
						severity: 'critical',
						type: 'resource.detailsUpdate',
					});
					return answered(
						200,
						wideningRequestView(
							{ ...request, closedAt: now, outcome: 'confirmed' },
							{ askerLostStanding: false, now: now.getTime() },
						),
					);
				}),
			);
		},
	};

	const listing: ManagementOperation<WideningRequestListing> = {
		administratorOnly: false,
		body: 'none',
		method: 'GET',
		readInput: (_body, context) => readWideningRequestListing(context),
		route: '/admin/widening-requests',
		run: async ({ input, principal }) => {
			const now = clock.now();
			const read = await readWideningRequestPage(store, schema, {
				...input,
				administrator: principal.administrator,
				issuer,
				now: new Date(now),
				subject: principal.subject,
			});
			const page = read.slice(0, input.limit);
			const last = page.at(-1);
			return answered(200, {
				next: read.length > page.length && last !== undefined ? cursorAfterId(last.id) : null,
				requests: page.map((request) =>
					wideningRequestView(request, { askerLostStanding: request.askerLostStanding, now }),
				),
			});
		},
		takesQuery: true,
	};

	const withdrawal: ManagementOperation<undefined> = {
		administratorOnly: false,
		body: 'none',
		event: {
			named: async ({ params }) => {
				const requestId = params['wideningRequestId'] ?? '';
				const resourceId = STORED_ID_FORM.test(requestId)
					? await locateWideningRequest(store, schema, requestId)
					: undefined;
				return resourceId === undefined ? {} : { resourceId, wideningRequestId: requestId.toLowerCase() };
			},
			type: 'resource.wideningWithdrawal',
		},
		method: 'DELETE',
		readInput: noInput,
		route: '/admin/widening-requests/{wideningRequestId}',
		run: async ({ params, principal, sourceIp }) => {
			const requestId = params['wideningRequestId'] ?? '';
			if (!STORED_ID_FORM.test(requestId)) {
				return refused(RESOURCE_PROBLEMS.wideningRequestNotFound);
			}
			const now = new Date(clock.now());
			return changeOutcome(
				trail.inTransaction(actorOf(principal), async ({ connection, record }): Promise<OperationOutcome> => {
					const { request, standing } =
						(await lockWidening(connection, schema, {
							issuer,
							now,
							requestId,
							subject: principal.subject,
						})) ?? refuseWithin(RESOURCE_PROBLEMS.wideningRequestNotFound);
					if (standing.retired) {
						refuseWithin(RESOURCE_PROBLEMS.wideningRequestNotFound);
					}
					const callerId = await findUserId(connection, schema, { issuer, subject: principal.subject });
					if (callerId !== request.requestedById) {
						refuseWithin(RESOURCE_PROBLEMS.wideningRequestNotFound);
					}
					if (request.outcome !== null) {
						refuseWithin(CLOSED_REFUSAL[request.outcome]);
					}
					if (wideningLapsed(request.requestedAt, now, WIDENING_LAPSE_DAYS)) {
						refuseWithin(RESOURCE_PROBLEMS.wideningLapsed);
					}
					await closeWideningRequest(connection, schema, {
						closedAt: now,
						closedBy: request.requestedById,
						id: request.id,
						outcome: 'withdrawn',
					});
					await record({
						data: {
							resourceId: standing.externalId,
							result: 'succeeded',
							sourceIp,
							wideningRequestId: request.id,
						},
						severity: 'info',
						type: 'resource.wideningWithdrawal',
					});
					return answered(
						200,
						wideningRequestView(
							{ ...request, closedAt: now, outcome: 'withdrawn' },
							{ askerLostStanding: false, now: now.getTime() },
						),
					);
				}),
			);
		},
	};

	return { decision, listing, withdrawal };
};
