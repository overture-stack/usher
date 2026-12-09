import pg from 'pg';

import type { AuditEvent } from '../eventLog/index.js';
import { findOrRecordPerson } from '../findOrRecordPerson.js';
import {
	type EventMembers,
	type InputReading,
	type ManagementOperation,
	type NamedByRequest,
	type OperationOutcome,
	type Principal,
	unreadableBody,
} from '../managementApi/index.js';
import { actorOf, answered, changeOutcome, noInput, refuseWithin } from './operationOutcomes.js';
import { type LifecycleStore, type LiveGrant, sqlLifecycleStore } from './resourceLifecycleStore.js';
import { RESOURCE_PROBLEMS } from './resourceProblems.js';
import { readNamedResource } from './resourceStore.js';
import type { ResourceOperationsSettings } from './types.js';
import { closeWideningRequest, readOpenWidening } from './wideningRequestStore.js';

/** The reasons revoking a resource's access may name, each recorded on its `resource.revocation`. */
export const RESOURCE_REVOCATION_REASONS = Object.freeze([
	'credentialCompromise',
	'custodianRequest',
	'securityIncident',
] as const);

/** A reason revoking a resource's access may name. */
export type ResourceRevocationReason = (typeof RESOURCE_REVOCATION_REASONS)[number];

/** A request to revoke a resource's access, as read. */
export interface ResourceRevocation {
	reason: ResourceRevocationReason;
}

/** The reason recorded on each owner grant a retirement ends; no request may give it. */
export const RESOURCE_RETIRED_REASON = 'resourceRetired';

const OWNER_ROLE = 'owner';

const isResourceRevocationReason = (reason: string): reason is ResourceRevocationReason =>
	(RESOURCE_REVOCATION_REASONS as readonly string[]).includes(reason);

const refusedReading = (rule: string): InputReading<never> => ({
	kind: 'refused',
	problem: unreadableBody(rule),
});

/**
 * Reads a body revoking a resource's access strictly: `reason`, a string, and no other member. A
 * reason outside {@link RESOURCE_REVOCATION_REASONS} is refused 422 once the shape is read.
 *
 * @param body the body's object, none for a request sending none.
 */
export const readResourceRevocation = (
	body: Readonly<Record<string, unknown>> | undefined,
): InputReading<ResourceRevocation> => {
	const { reason, ...others } = body ?? {};
	if (Object.keys(others).length > 0) {
		return refusedReading('holds a member this operation does not take: it takes reason');
	}
	if (reason === undefined) {
		return refusedReading('lacks the member reason');
	}
	if (typeof reason !== 'string') {
		return refusedReading('holds reason as something other than a string');
	}
	if (!isResourceRevocationReason(reason)) {
		return { kind: 'refused', problem: RESOURCE_PROBLEMS.invalidResourceRevocationReason };
	}
	return { input: { reason }, kind: 'read' };
};

const isOwnerGrant = ({ role }: LiveGrant): boolean => role === OWNER_ROLE;

// The `grant.revocation` of one grant a change to a resource's lifecycle ended, caused by that change.
const grantRevocation = (
	grant: LiveGrant,
	{
		causedBy,
		externalId,
		reason,
		sourceIp,
	}: { causedBy: string; externalId: string; reason: string; sourceIp: string },
): AuditEvent => ({
	data: {
		category: grant.category,
		causedBy,
		grantId: grant.id,
		granteeSubject: grant.holderSubject,
		reason,
		resourceId: externalId,
		result: 'succeeded',
		role: grant.role,
		sourceIp,
	},
	severity: 'info',
	type: 'grant.revocation',
});

const recordInTurn = (
	record: (event: AuditEvent) => Promise<string>,
	events: readonly AuditEvent[],
): Promise<unknown> =>
	events.reduce<Promise<unknown>>((earlier, event) => earlier.then(() => record(event)), Promise.resolve());

/** The operations ending a resource's life. */
export interface ResourceLifecycleOperations {
	deletion: ManagementOperation<undefined>;
	retirement: ManagementOperation<undefined>;
	revocation: ManagementOperation<ResourceRevocation>;
}

/**
 * Creates the operations ending a resource's life, each for platform administrators alone and each
 * committing in one transaction with its events, the resource's row locked first.
 *
 * Revoking a resource's access (`revokeResourceAccess`) first ends each lapsed grant on it, a
 * grant its holder never answered that was given `PENDING_GRANT_LAPSE_DAYS` or more days before,
 * setting its end to the change's instant, so a grant conferring nothing is neither revoked nor
 * kept. It then revokes each live grant on it except its owner grants, for the reason given, and
 * withdraws each pending invitation to it, an invitation having lapsed once `INVITATION_LAPSE_DAYS`
 * have passed since it was made. It records `resource.revocation` at `critical` severity, counting
 * the grants revoked, the owner grants kept, the invitations withdrawn and the lapsed grants ended
 * as `lapsedGrantsEnded`, naming no one, then a `grant.revocation` for each grant revoked, caused
 * by it, and answers 200 with `grantsRevoked` and `invitationsWithdrawn`. Owners keep their grants so the
 * resource keeps someone answerable for it; retiring the resource ends the owners' grants.
 *
 * Retiring a resource (`retireResource`) first ends each lapsed grant on it, as revoking its access
 * does, so a grant conferring nothing never blocks it. It is then refused 409
 * `grantsOrInvitationsRemain` while a live grant other than an owner grant, or a pending invitation,
 * names it. Otherwise it revokes each
 * owner grant, takes the resource out of every application's served set, each application told once
 * by its servedResources notice, closes its open widening request, if it has one, as `superseded`,
 * closed by the retiring administrator at the retirement's instant, marks it retired, records
 * `resource.retirement` counting the owner grants ended and the lapsed grants ended as
 * `lapsedGrantsEnded`, naming no one, naming the request closed as
 * `closedWideningRequestId` when one was, then a `grant.revocation` for each, reason
 * `resourceRetired` and caused by it, and an `application.servedResourcesChange` for each application
 * that served it, and answers 204. A resource retired already is answered 204 and nothing is written.
 * A retired resource therefore never holds an open widening request.
 *
 * Deleting a registration (`deleteResource`) is refused 422 `registrationHasHistory` when the resource
 * is retired, or a grant, an invitation, a grant request or a group ever named it. Otherwise it
 * removes the resource from every application's served set, deletes its category links, its detail
 * values, its widening requests, its own categories and its row, records `resource.deletion` and an
 * `application.servedResourcesChange` for each application that served it, and answers 204.
 *
 * Each answers 404 `resourceNotFound` for an externalId that matches no resource exactly.
 *
 * @param settings the clock, the schema, the trusted issuer, the store and the trail.
 */
export const resourceLifecycleOperations = ({
	settings: { clock, databaseSchema, identityProviderIssuer },
	store,
	trail,
}: Pick<ResourceOperationsSettings, 'settings' | 'store' | 'trail'>): ResourceLifecycleOperations => {
	const lifecycleOf = (connection: pg.ClientBase): LifecycleStore =>
		sqlLifecycleStore(connection, { issuer: identityProviderIssuer, schema: databaseSchema });

	const namedResource = ({ params }: NamedByRequest): Promise<EventMembers> =>
		readNamedResource(store, databaseSchema, params['externalId'] ?? '');

	const actingPerson = (connection: pg.ClientBase, principal: Principal, now: Date): Promise<string> =>
		findOrRecordPerson(
			connection,
			databaseSchema,
			{ issuer: identityProviderIssuer, subject: principal.subject },
			now,
		);

	const servingChanges = (applicationIds: readonly string[], externalId: string, sourceIp: string): AuditEvent[] =>
		applicationIds.map((applicationId) => ({
			data: { applicationId, change: 'removed', resourceId: externalId, result: 'succeeded', sourceIp },
			severity: 'info',
			type: 'application.servedResourcesChange',
		}));

	const revocation: ManagementOperation<ResourceRevocation> = {
		administratorOnly: true,
		body: 'required',
		event: { named: namedResource, type: 'resource.revocation' },
		method: 'POST',
		readInput: readResourceRevocation,
		route: '/admin/resources/{externalId}/revocations',
		run: ({ input, params, principal, sourceIp }) => {
			const now = new Date(clock.now());
			return changeOutcome(
				trail.inTransaction(actorOf(principal), async ({ connection, record }): Promise<OperationOutcome> => {
					const lifecycle = lifecycleOf(connection);
					const resource =
						(await lifecycle.lockResource(params['externalId'] ?? '')) ??
						refuseWithin(RESOURCE_PROBLEMS.resourceNotFound);
					const lapsedGrantsEnded = await lifecycle.endLapsedGrants(resource.id, now);
					const live = await lifecycle.liveGrants(resource.id, now);
					const revoked = live.filter((grant) => !isOwnerGrant(grant));
					const invitations = await lifecycle.pendingInvitations(resource.id, now);
					const actor = await actingPerson(connection, principal, now);
					await lifecycle.revokeGrants(
						revoked.map(({ id }) => id),
						now,
						actor,
					);
					await lifecycle.withdrawInvitations(invitations, now, actor);
					const causedBy = await record({
						data: {
							grantsRevoked: revoked.length,
							invitationsWithdrawn: invitations.length,
							lapsedGrantsEnded,
							ownerGrantsKept: live.length - revoked.length,
							reason: input.reason,
							resourceId: resource.externalId,
							result: 'succeeded',
							sourceIp,
						},
						severity: 'critical',
						type: 'resource.revocation',
					});
					await recordInTurn(
						record,
						revoked.map((grant) =>
							grantRevocation(grant, {
								causedBy,
								externalId: resource.externalId,
								reason: input.reason,
								sourceIp,
							}),
						),
					);
					return answered(200, {
						grantsRevoked: revoked.length,
						invitationsWithdrawn: invitations.length,
					});
				}),
			);
		},
	};

	const retirement: ManagementOperation<undefined> = {
		administratorOnly: true,
		body: 'none',
		event: { named: namedResource, type: 'resource.retirement' },
		method: 'POST',
		readInput: noInput,
		route: '/admin/resources/{externalId}/retirement',
		run: ({ params, principal, sourceIp }) => {
			const now = new Date(clock.now());
			return changeOutcome(
				trail.inTransaction(actorOf(principal), async ({ connection, record }): Promise<OperationOutcome> => {
					const lifecycle = lifecycleOf(connection);
					const resource =
						(await lifecycle.lockResource(params['externalId'] ?? '')) ??
						refuseWithin(RESOURCE_PROBLEMS.resourceNotFound);
					if (resource.retired) {
						return answered(204, undefined);
					}
					const lapsedGrantsEnded = await lifecycle.endLapsedGrants(resource.id, now);
					const live = await lifecycle.liveGrants(resource.id, now);
					if (
						live.some((grant) => !isOwnerGrant(grant)) ||
						(await lifecycle.pendingInvitations(resource.id, now)).length > 0
					) {
						refuseWithin(RESOURCE_PROBLEMS.grantsOrInvitationsRemain);
					}
					const actor = await actingPerson(connection, principal, now);
					await lifecycle.revokeGrants(
						live.map(({ id }) => id),
						now,
						actor,
					);
					// Taken out of every served set before it is retired, so each application that served it
					// is told once, by the notice its served row's removal writes.
					const servedBy = await lifecycle.stopServing(resource.id);
					// Read after the resource is locked above, the order every change takes.
					const open = await readOpenWidening(connection, databaseSchema, { resourceId: resource.id });
					if (open !== undefined) {
						await closeWideningRequest(connection, databaseSchema, {
							closedAt: now,
							closedBy: actor,
							id: open.id,
							outcome: 'superseded',
						});
					}
					await lifecycle.retire(resource.id, now, actor);
					const causedBy = await record({
						data: {
							grantCount: live.length,
							...(open === undefined ? {} : { closedWideningRequestId: open.id }),
							lapsedGrantsEnded,
							resourceId: resource.externalId,
							result: 'succeeded',
							sourceIp,
						},
						severity: 'info',
						type: 'resource.retirement',
					});
					await recordInTurn(record, [
						...live.map((grant) =>
							grantRevocation(grant, {
								causedBy,
								externalId: resource.externalId,
								reason: RESOURCE_RETIRED_REASON,
								sourceIp,
							}),
						),
						...servingChanges(servedBy, resource.externalId, sourceIp),
					]);
					return answered(204, undefined);
				}),
			);
		},
	};

	const deletion: ManagementOperation<undefined> = {
		administratorOnly: true,
		body: 'none',
		event: { named: namedResource, type: 'resource.deletion' },
		method: 'DELETE',
		readInput: noInput,
		route: '/admin/resources/{externalId}',
		run: ({ params, sourceIp, principal }) =>
			changeOutcome(
				trail.inTransaction(actorOf(principal), async ({ connection, record }): Promise<OperationOutcome> => {
					const lifecycle = lifecycleOf(connection);
					const resource =
						(await lifecycle.lockResource(params['externalId'] ?? '')) ??
						refuseWithin(RESOURCE_PROBLEMS.resourceNotFound);
					if (resource.retired || (await lifecycle.everHeldAccess(resource.id))) {
						refuseWithin(RESOURCE_PROBLEMS.registrationHasHistory);
					}
					const servedBy = await lifecycle.stopServing(resource.id);
					await lifecycle.removeRegistration(resource.id);
					await record({
						data: { resourceId: resource.externalId, result: 'succeeded', sourceIp },
						severity: 'info',
						type: 'resource.deletion',
					});
					await recordInTurn(record, servingChanges(servedBy, resource.externalId, sourceIp));
					return answered(204, undefined);
				}),
			),
	};

	return { deletion, retirement, revocation };
};
