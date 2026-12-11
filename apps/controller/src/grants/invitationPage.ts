import pg from 'pg';

import { invitationLapseCutoff } from '../resourceStanding/index.js';
import { subjectOfPerson } from './grantColumns.js';
import type { InvitationListing, ListedInvitation } from './types.js';
import type { StoreReader } from '../managementApi/index.js';

/**
 * Whose invitations a page lists: those pending to one resource, by its id; or those pending to one
 * address, in any letter case.
 */
export type InvitationListingScope = { address: string; kind: 'addressedTo' } | { kind: 'on'; resourceId: string };

// A pending invitation's row as read: its categories as JSON, its instant as the cursor writes it.
type ListedInvitationRow = Omit<ListedInvitation, 'categories' | 'place'> & {
	categories: readonly string[];
	placedAt: string;
};

/**
 * Reads one page of the pending invitations, neither withdrawn nor lapsed at the instant given, and
 * promising grants that have not expired by it, in one statement, ordered by the instant each was made and then by its id. Those to one resource are
 * read whatever its standing; those to an address, whatever the resource. Each is read with its
 * categories in the order the call named them and its inviter named by the subject of their
 * identity under the trusted issuer first.
 *
 * @param store where the statement runs, outside any transaction.
 * @param schema the Controller's schema.
 * @param question the page, the trusted issuer, the configured clock's instant, and whose
 *   invitations are read. One invitation more than the page holds is read, so the page knows whether
 *   another follows.
 * @returns up to one more invitation than the page holds.
 */
export const readInvitationPage = async (
	store: StoreReader,
	schema: string,
	{
		after,
		issuer,
		limit,
		now,
		scope,
	}: InvitationListing & { issuer: string; now: Date; scope: InvitationListingScope },
): Promise<readonly ListedInvitation[]> => {
	const table = (name: string): string => `${pg.escapeIdentifier(schema)}.${name}`;
	const { rows } = await store.query<ListedInvitationRow>(
		`SELECT coalesce((SELECT json_agg(category.scope || '.' || category.name ORDER BY link.position)
                        FROM ${table('invitation_categories')} link
                        JOIN ${table('categories')} category ON category.id = link.category_id
                       WHERE link.invitation_id = invitation.id), '[]'::json) AS categories,
            invitation.email AS email,
            invitation.expires_at AS "expiresAt",
            invitation.id::text AS id,
            invitation.invited_at AS "invitedAt",
            ${subjectOfPerson(schema, '$1', 'invitation.invited_by')} AS "inviterSubject",
            to_char(invitation.invited_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "placedAt",
            resource.external_id AS resource,
            role.name AS role
       FROM ${table('invitations')} invitation
       JOIN ${table('resources')} resource ON resource.id = invitation.resource_id
       JOIN ${table('roles')} role ON role.id = invitation.role_id
      WHERE invitation.withdrawn_at IS NULL AND invitation.invited_at > $2::timestamptz
        AND (invitation.expires_at IS NULL OR invitation.expires_at > $8::timestamptz)
        AND ($3::uuid IS NULL OR invitation.resource_id = $3::uuid)
        AND ($4::text IS NULL OR invitation.email = lower($4::text))
        AND ($5::timestamptz IS NULL OR (invitation.invited_at, invitation.id) > ($5::timestamptz, $6::uuid))
      ORDER BY invitation.invited_at, invitation.id
      LIMIT $7`,
		[
			issuer,
			invitationLapseCutoff(now),
			scope.kind === 'on' ? scope.resourceId : null,
			scope.kind === 'addressedTo' ? scope.address : null,
			after?.invitedAt ?? null,
			after?.id ?? null,
			limit + 1,
			now,
		],
	);
	return rows.map(({ placedAt, ...invitation }) => ({
		...invitation,
		place: { id: invitation.id, invitedAt: placedAt },
	}));
};
