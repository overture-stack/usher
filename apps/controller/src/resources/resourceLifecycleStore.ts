import pg from 'pg';

import { lapsedGrantCondition, PENDING_GRANT_LAPSE_DAYS, pendingGrantLapseCutoff } from '../resourceStanding/index.js';

/**
 * How long an invitation stays open, in days from its `invited_at`: unclaimed by then, it has
 * lapsed (`.dev/design/permissions-model.md`, "An invitation lapses seven days after it is
 * created"). A pending invitation was made fewer than `INVITATION_LAPSE_DAYS` days ago and is
 * neither claimed nor withdrawn; a lapsed or withdrawn one is history alone.
 */
export const INVITATION_LAPSE_DAYS = 7;

/** A resource as a change to its lifecycle reads it, its row locked for the change. */
export interface LifecycleResource {
	externalId: string;
	id: string;
	retired: boolean;
}

/** A live grant on a resource, as revoking or retiring reads it. */
export interface LiveGrant {
	/** Its record category as a payload names it; `null` for the whole resource. */
	category: string | null;

	/** The holder's subject, under the trusted issuer first; `null` for a group's grant. */
	holderSubject: string | null;

	id: string;
	role: string;
}

/** Where each change to a resource's lifecycle reads and writes, on its transaction's connection. */
export interface LifecycleStore {
	/**
	 * Ends every grant on the resource that has lapsed at the instant given, a person's grant that
	 * was never answered, was given at least `PENDING_GRANT_LAPSE_DAYS` days before it, and is
	 * neither revoked, ended nor expired, setting its end to that instant. Such a grant confers
	 * nothing, so it blocks nothing, and no grant that is not lapsed is ended.
	 *
	 * @returns how many grants were ended.
	 */
	endLapsedGrants(resourceId: string, now: Date): Promise<number>;

	/** Whether a grant, an invitation, a grant request or a group ever named the resource. */
	everHeldAccess(resourceId: string): Promise<boolean>;

	/** Every grant on the resource neither revoked, nor ended, nor expired at the instant given. */
	liveGrants(resourceId: string, now: Date): Promise<readonly LiveGrant[]>;

	/** The resource holding the externalId exactly, its row locked; `undefined` for none. */
	lockResource(externalId: string): Promise<LifecycleResource | undefined>;

	/** The ids of the invitations to the resource still pending at the instant given. */
	pendingInvitations(resourceId: string, now: Date): Promise<readonly string[]>;

	/** Deletes a registration no application serves, with its category links, its detail values, its widening requests and its own categories. */
	removeRegistration(resourceId: string): Promise<void>;

	/** Marks the resource retired. */
	retire(resourceId: string, now: Date, retiredBy: string): Promise<void>;

	/** Revokes each grant given. */
	revokeGrants(grantIds: readonly string[], now: Date, revokedBy: string): Promise<void>;

	/** Takes the resource out of every application's served set, answering the applications that served it. */
	stopServing(resourceId: string): Promise<readonly string[]>;

	/** Withdraws each invitation given. */
	withdrawInvitations(invitationIds: readonly string[], now: Date, withdrawnBy: string): Promise<void>;
}

/**
 * The lifecycle store over one transaction's connection.
 *
 * @param connection the transaction's connection.
 * @param settings the Controller's schema and the trusted issuer.
 */
export const sqlLifecycleStore = (
	connection: pg.ClientBase,
	{ issuer, schema }: { issuer: string; schema: string },
): LifecycleStore => {
	const table = (name: string): string => `${pg.escapeIdentifier(schema)}.${name}`;
	return {
		endLapsedGrants: async (resourceId, now) =>
			(
				await connection.query(
					`UPDATE ${table('grants')} held SET ended_at = $2::timestamptz
            WHERE held.resource_id = $1
              AND ${lapsedGrantCondition(schema, 'held', { cutoff: '$3::timestamptz', now: '$2::timestamptz' })}`,
					[resourceId, now, pendingGrantLapseCutoff(now, PENDING_GRANT_LAPSE_DAYS)],
				)
			).rowCount ?? 0,
		everHeldAccess: async (resourceId) =>
			(
				await connection.query<{ held: boolean }>(
					`SELECT EXISTS (SELECT 1 FROM ${table('grants')} WHERE resource_id = $1)
              OR EXISTS (SELECT 1 FROM ${table('invitations')} WHERE resource_id = $1)
              OR EXISTS (SELECT 1 FROM ${table('grant_requests')} WHERE resource_id = $1)
              OR EXISTS (SELECT 1 FROM ${table('groups')} WHERE resource_id = $1) AS held`,
					[resourceId],
				)
			).rows[0]?.held === true,
		liveGrants: async (resourceId, now) =>
			(
				await connection.query<LiveGrant>(
					`SELECT held.id::text AS id, role.name AS role,
                  CASE WHEN category.id IS NULL THEN NULL ELSE category.scope || '.' || category.name END AS category,
                  (SELECT identity.idp_subject_id FROM ${table('user_identities')} identity
                    WHERE identity.user_id = held.holder_user_id
                    ORDER BY identity.idp_issuer = $3 DESC, identity.added_at, identity.id LIMIT 1)
                    AS "holderSubject"
             FROM ${table('grants')} held
             JOIN ${table('roles')} role ON role.id = held.role_id
             LEFT JOIN ${table('categories')} category ON category.id = held.record_category_id
            WHERE held.resource_id = $1 AND held.revoked_at IS NULL AND held.ended_at IS NULL
              AND (held.expires_at IS NULL OR held.expires_at > $2)
            ORDER BY held.granted_at, held.id`,
					[resourceId, now, issuer],
				)
			).rows,
		lockResource: async (externalId) =>
			(
				await connection.query<LifecycleResource>(
					`SELECT id::text AS id, external_id AS "externalId", retired_at IS NOT NULL AS retired
             FROM ${table('resources')} WHERE external_id = $1 FOR UPDATE`,
					[externalId],
				)
			).rows[0],
		pendingInvitations: async (resourceId, now) =>
			(
				await connection.query<{ id: string }>(
					`SELECT id::text AS id FROM ${table('invitations')}
            WHERE resource_id = $1 AND withdrawn_at IS NULL
              AND invited_at > $2::timestamptz - make_interval(days => $3)
            ORDER BY invited_at, id`,
					[resourceId, now, INVITATION_LAPSE_DAYS],
				)
			).rows.map(({ id }) => id),
		removeRegistration: async (resourceId) => {
			await connection.query(`DELETE FROM ${table('resource_categories')} WHERE resource_id = $1`, [resourceId]);
			await connection.query(`DELETE FROM ${table('resource_detail_values')} WHERE resource_id = $1`, [
				resourceId,
			]);
			await connection.query(`DELETE FROM ${table('widening_requests')} WHERE resource_id = $1`, [resourceId]);
			await connection.query(`DELETE FROM ${table('categories')} WHERE resource_id = $1`, [resourceId]);
			await connection.query(`DELETE FROM ${table('serving_reports')} WHERE resource_id = $1`, [resourceId]);
			await connection.query(`DELETE FROM ${table('resources')} WHERE id = $1`, [resourceId]);
		},
		retire: async (resourceId, now, retiredBy) => {
			await connection.query(`UPDATE ${table('resources')} SET retired_at = $2, retired_by = $3 WHERE id = $1`, [
				resourceId,
				now,
				retiredBy,
			]);
		},
		revokeGrants: async (grantIds, now, revokedBy) => {
			if (grantIds.length > 0) {
				await connection.query(
					`UPDATE ${table('grants')} SET revoked_at = $2, revoked_by = $3
            WHERE id = ANY ($1::uuid[]) AND revoked_at IS NULL`,
					[[...grantIds], now, revokedBy],
				);
			}
		},
		stopServing: async (resourceId) =>
			(
				await connection.query<{ id: string }>(
					`DELETE FROM ${table('application_resources')} WHERE resource_id = $1
           RETURNING application_id::text AS id`,
					[resourceId],
				)
			).rows
				.map(({ id }) => id)
				.toSorted(),
		withdrawInvitations: async (invitationIds, now, withdrawnBy) => {
			if (invitationIds.length > 0) {
				await connection.query(
					`UPDATE ${table('invitations')} SET withdrawn_at = $2, withdrawn_by = $3
            WHERE id = ANY ($1::uuid[]) AND withdrawn_at IS NULL`,
					[[...invitationIds], now, withdrawnBy],
				);
			}
		},
	};
};
