import pg from 'pg';

import { PENDING_GRANT_LAPSE_DAYS, pendingGrantLapseCutoff } from '../resourceStanding/index.js';
import type { StoreReader } from '../managementApi/index.js';

import type { ImportStore } from './types.js';

/** A store's resources as a run reads them: the snapshot's view, with each resource's id. */
export interface StoredImportState extends ImportStore {
	/** Each resource's id, by its externalId exactly as stored. */
	resourceIds: ReadonlyMap<string, string>;
}

type Querying = StoreReader;

/**
 * Reads what a run of the import judges against: every resource, retired ones included; every
 * person's submitter grants on any of them, the holder named by their subject under the trusted
 * issuer; and the resource details the instance defines. A grant revoked reads as revoked; one whose
 * holder's latest answer declined it reads as declined; one neither ended, expired nor lapsed at the
 * instant given reads as live; and an expired, ended or lapsed grant is not read at all, so a run
 * may write its holder a new one. Where a person holds several grants on a resource, one state stands for
 * them all: live if any is, else declined if any is, else revoked.
 *
 * @param store a connection or pool.
 * @param settings the Controller's schema, the trusted issuer, the run's instant, and the instance's cap on an
 *   externalId's length.
 */
export const readImportState = async (
	store: Querying,
	{
		externalIdMaximumLength,
		issuer,
		now,
		schema,
	}: { externalIdMaximumLength: number; issuer: string; now: Date; schema: string },
): Promise<StoredImportState> => {
	const table = (name: string): string => `${pg.escapeIdentifier(schema)}.${name}`;
	const resources = (
		await store.query<{ externalId: string; id: string; retired: boolean }>(
			`SELECT id::text AS id, external_id AS "externalId", retired_at IS NOT NULL AS retired
         FROM ${table('resources')} ORDER BY external_id`,
		)
	).rows;
	const grants = (
		await store.query<{ externalId: string; state: 'declined' | 'live' | 'revoked'; subject: string }>(
			`SELECT DISTINCT ON (resource.external_id, identity.idp_subject_id)
              resource.external_id AS "externalId", identity.idp_subject_id AS subject,
              CASE
                WHEN held.revoked_at IS NOT NULL THEN 'revoked'
                WHEN latest.decision = 'declined' THEN 'declined'
                ELSE 'live'
              END AS state
         FROM ${table('grants')} held
         JOIN ${table('roles')} role ON role.id = held.role_id AND role.name = 'submitter'
         JOIN ${table('resources')} resource ON resource.id = held.resource_id
         JOIN ${table('user_identities')} identity
           ON identity.user_id = held.holder_user_id AND identity.idp_issuer = $1
         LEFT JOIN LATERAL (
           SELECT answer.decision FROM ${table('grant_decisions')} answer
            WHERE answer.grant_id = held.id ORDER BY answer.decided_at DESC LIMIT 1
         ) latest ON true
        WHERE held.revoked_at IS NOT NULL
           OR latest.decision = 'declined'
           OR (held.ended_at IS NULL AND (held.expires_at IS NULL OR held.expires_at > $2)
               AND NOT (latest.decision IS NULL AND held.granted_at <= $3))
        ORDER BY resource.external_id, identity.idp_subject_id,
                 CASE
                   WHEN held.revoked_at IS NOT NULL THEN 2
                   WHEN latest.decision = 'declined' THEN 1
                   ELSE 0
                 END`,
			[issuer, now, pendingGrantLapseCutoff(now, PENDING_GRANT_LAPSE_DAYS)],
		)
	).rows;
	const definitions = (
		await store.query<{ name: string }>(`SELECT name FROM ${table('resource_details')} ORDER BY name`)
	).rows;
	return {
		definedDetailNames: definitions.map(({ name }) => name),
		externalIdMaximumLength,
		resourceIds: new Map(resources.map(({ externalId, id }) => [externalId, id])),
		resources: resources.map(({ externalId, retired }) => ({ externalId, retired })),
		submitterGrants: grants,
	};
};

/**
 * Writes a registered resource's values for the details the instance defines.
 *
 * @param connection the run's transaction's connection.
 * @param schema the Controller's schema.
 * @param resourceId the resource.
 * @param detailValues the values, by detail name, each a detail the instance defines.
 */
export const writeDetailValues = async (
	connection: Querying,
	schema: string,
	resourceId: string,
	detailValues: Readonly<Record<string, string>>,
): Promise<void> => {
	const entries = Object.entries(detailValues);
	if (entries.length === 0) {
		return;
	}
	const table = (name: string): string => `${pg.escapeIdentifier(schema)}.${name}`;
	await connection.query(
		`INSERT INTO ${table('resource_detail_values')} (resource_id, detail_id, value)
     SELECT $1::uuid, definition.id, given.value
       FROM unnest($2::text[], $3::text[]) AS given(name, value)
       JOIN ${table('resource_details')} definition ON definition.name = given.name`,
		[resourceId, entries.map(([name]) => name), entries.map(([, value]) => value)],
	);
};
