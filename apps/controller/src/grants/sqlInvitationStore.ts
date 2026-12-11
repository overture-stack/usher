import pg from 'pg';

import { invitationLapseCutoff } from '../resourceStanding/index.js';
import { subjectOfPerson } from './grantColumns.js';
import type { InvitationStore, StoredInvitation } from './types.js';

interface IdRow {
	id: string;
}

// An invitation's row as read for a claim or a withdrawal, its categories as JSON.
type InvitationRow = Omit<StoredInvitation, 'categories'> & {
	categories: readonly { id: string; scopedName: string }[];
};

/**
 * The statements reading an invitation for a change, naming it `invitation`, its resource
 * `resource` and its role `role`: its categories in the order the call named them, as JSON, and its
 * inviter by the subject of their identity under the trusted issuer first, bound at `$1`.
 *
 * @param schema the Controller's schema.
 */
const storedColumns = (schema: string): string => {
	const table = (name: string): string => `${pg.escapeIdentifier(schema)}.${name}`;
	return `coalesce((SELECT json_agg(json_build_object('id', category.id::text,
                                                      'scopedName', category.scope || '.' || category.name)
                                ORDER BY link.position)
                      FROM ${table('invitation_categories')} link
                      JOIN ${table('categories')} category ON category.id = link.category_id
                     WHERE link.invitation_id = invitation.id), '[]'::json) AS categories,
          invitation.expires_at AS "expiresAt",
          invitation.id::text AS id,
          invitation.invited_by::text AS "inviterUserId",
          ${subjectOfPerson(schema, '$1', 'invitation.invited_by')} AS "inviterSubject",
          resource.external_id AS resource,
          resource.id::text AS "resourceId",
          role.name AS role`;
};

/**
 * The invitation store over one transaction's connection, every statement binding its values and
 * naming the schema's tables. An invitation is pending while it is neither withdrawn nor lapsed,
 * lapsing at the cutoff {@link invitationLapseCutoff} gives, which the statements bind and never
 * compute, so the lapse holds the same instant in every session time zone.
 *
 * @param connection the transaction's connection.
 * @param settings the Controller's schema and the trusted issuer.
 */
export const sqlInvitationStore = (
	connection: pg.ClientBase,
	{ issuer, schema }: { issuer: string; schema: string },
): InvitationStore => {
	const table = (name: string): string => `${pg.escapeIdentifier(schema)}.${name}`;
	const columns = storedColumns(schema);
	const read = async (conditions: string, values: readonly unknown[]): Promise<StoredInvitation | undefined> =>
		(
			await connection.query<InvitationRow>(
				`SELECT ${columns}
           FROM ${table('invitations')} invitation
           JOIN ${table('resources')} resource ON resource.id = invitation.resource_id
           JOIN ${table('roles')} role ON role.id = invitation.role_id
          WHERE ${conditions}
            FOR UPDATE OF invitation`,
				[issuer, ...values],
			)
		).rows[0];

	return {
		deleteInvitation: async (invitationId) => {
			await connection.query(`DELETE FROM ${table('invitation_categories')} WHERE invitation_id = $1::uuid`, [
				invitationId,
			]);
			await connection.query(`DELETE FROM ${table('invitations')} WHERE id = $1::uuid`, [invitationId]);
		},
		insertInvitation: async ({ categoryIds, email, expiresAt, invitedAt, invitedBy, resourceId, roleId }) => {
			await connection.query(
				`SELECT pg_advisory_xact_lock(hashtextextended('invitation:' || $1::text || ':' || $2::text || ':' || lower($3::text), 0))`,
				[resourceId, roleId, email],
			);
			const repeated = await connection.query(
				`SELECT 1 FROM ${table('invitations')} invitation
          WHERE invitation.email = lower($1::text) AND invitation.resource_id = $2::uuid
            AND invitation.role_id = $3::uuid
            AND invitation.expires_at IS NOT DISTINCT FROM $4::timestamptz
            AND invitation.withdrawn_at IS NULL AND invitation.invited_at > $5::timestamptz
            AND ARRAY(SELECT link.category_id FROM ${table('invitation_categories')} link
                       WHERE link.invitation_id = invitation.id ORDER BY link.category_id)
                = ARRAY(SELECT named FROM unnest($6::uuid[]) AS named ORDER BY named)`,
				[email, resourceId, roleId, expiresAt, invitationLapseCutoff(invitedAt), [...categoryIds]],
			);
			if (repeated.rowCount !== 0) {
				return undefined;
			}
			const [inserted] = (
				await connection.query<IdRow>(
					`INSERT INTO ${table('invitations')} (email, resource_id, role_id, invited_by, invited_at, expires_at)
           VALUES (lower($1::text), $2::uuid, $3::uuid, $4::uuid, $5::timestamptz, $6::timestamptz)
           RETURNING id::text AS id`,
					[email, resourceId, roleId, invitedBy, invitedAt, expiresAt],
				)
			).rows;
			if (inserted === undefined) {
				return undefined;
			}
			await connection.query(
				`INSERT INTO ${table('invitation_categories')} (invitation_id, category_id, position)
         SELECT $1::uuid, named.category_id, named.position - 1
           FROM unnest($2::uuid[]) WITH ORDINALITY AS named (category_id, position)`,
				[inserted.id, [...categoryIds]],
			);
			return inserted.id;
		},
		locateInvitation: async (invitationId) =>
			(
				await connection.query<{ externalId: string; resourceId: string }>(
					`SELECT resource.external_id AS "externalId", resource.id::text AS "resourceId"
             FROM ${table('invitations')} invitation
             JOIN ${table('resources')} resource ON resource.id = invitation.resource_id
            WHERE invitation.id = $1::uuid`,
					[invitationId],
				)
			).rows[0],
		readClaimableInvitation: ({ address, invitationId, now }) =>
			read(
				`invitation.id = $2::uuid AND invitation.email = lower($3::text)
            AND invitation.withdrawn_at IS NULL AND invitation.invited_at > $4::timestamptz
            AND (invitation.expires_at IS NULL OR invitation.expires_at > $5::timestamptz)`,
				[invitationId, address, invitationLapseCutoff(now), now],
			),
		readPendingInvitation: ({ invitationId, now }) =>
			read(
				`invitation.id = $2::uuid AND invitation.withdrawn_at IS NULL AND invitation.invited_at > $3::timestamptz`,
				[invitationId, invitationLapseCutoff(now)],
			),
		withdrawInvitation: async ({ invitationId, now, withdrawnBy }) => {
			await connection.query(
				`UPDATE ${table('invitations')} SET withdrawn_at = $2, withdrawn_by = $3
          WHERE id = $1::uuid AND withdrawn_at IS NULL`,
				[invitationId, now, withdrawnBy],
			);
		},
	};
};
