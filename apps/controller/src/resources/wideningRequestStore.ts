import pg from 'pg';

import { liveAdministrator } from '../administrators/index.js';
import { ControllerError } from '../failures/index.js';
import type { StoreReader } from '../managementApi/index.js';
import { countedOwnerCondition } from '../resourceStanding/index.js';
import type { AccessLevel, StoredWideningRequest, WideningOutcome } from './types.js';

const tableIn =
	(schema: string) =>
	(name: string): string =>
		`${pg.escapeIdentifier(schema)}.${name}`;

/** The open widening request of a resource, locked, as the store holds it. */
export interface OpenWidening {
	/** The access level before and after the widening, or `null` when the request does not widen it. */
	accessLevel: { after: AccessLevel; before: AccessLevel } | null;

	id: string;

	/** The asker's users.id. */
	requestedById: string;

	requestedAt: Date;

	/** Whether the request turns on whether the curators reach the staged records, from off. */
	widensCuratorsReachStagedRecords: boolean;
}

/**
 * Reads the open widening request of a resource, the one with no outcome, locking its row against any other change
 * until the transaction ends.
 *
 * @param connection a connection in the change's transaction.
 * @param schema the Controller's schema.
 * @param resourceId the resource's id.
 * @returns the request, or `undefined` when the resource has none open.
 */
export const readOpenWidening = async (
	connection: StoreReader,
	schema: string,
	{ resourceId }: { resourceId: string },
): Promise<OpenWidening | undefined> => {
	const { rows } = await connection.query<{
		accessAfter: AccessLevel | null;
		accessBefore: AccessLevel | null;
		curatorsBefore: boolean | null;
		id: string;
		requestedAt: Date;
		requestedById: string;
	}>(
		`SELECT request.id::text AS id, request.requested_at AS "requestedAt",
            request.requested_by::text AS "requestedById",
            request.base_tier_before AS "accessBefore", request.base_tier_after AS "accessAfter",
            request.curators_reach_staged_records_before AS "curatorsBefore"
       FROM ${tableIn(schema)('widening_requests')} request
      WHERE request.resource_id = $1::uuid AND request.outcome IS NULL
      FOR UPDATE OF request`,
		[resourceId],
	);
	const row = rows[0];
	if (row === undefined) {
		return undefined;
	}
	return {
		accessLevel:
			row.accessBefore === null || row.accessAfter === null
				? null
				: { after: row.accessAfter, before: row.accessBefore },
		id: row.id,
		requestedAt: row.requestedAt,
		requestedById: row.requestedById,
		widensCuratorsReachStagedRecords: row.curatorsBefore !== null,
	};
};

/**
 * Writes a widening request, its pairs of values as given, each pair `null` for a member not widened.
 *
 * @param connection a connection in the change's transaction.
 * @param schema the Controller's schema.
 * @param accessLevel each access level pair, or `null` for a request not widening the access level.
 * @param requestedAt when it was asked for.
 * @param requestedBy the asker's users.id.
 * @param resourceId the resource's id.
 * @param widensCuratorsReachStagedRecords whether it widens whether the curators reach the staged records.
 * @returns the request's id.
 */
export const insertWideningRequest = async (
	connection: pg.ClientBase,
	schema: string,
	{
		accessLevel,
		requestedAt,
		requestedBy,
		resourceId,
		widensCuratorsReachStagedRecords,
	}: {
		accessLevel: { after: AccessLevel; before: AccessLevel } | null;
		requestedAt: Date;
		requestedBy: string;
		resourceId: string;
		widensCuratorsReachStagedRecords: boolean;
	},
): Promise<string> => {
	const { rows } = await connection.query<{ id: string }>(
		`INSERT INTO ${tableIn(schema)('widening_requests')}
         (resource_id, requested_by, requested_at, base_tier_before, base_tier_after,
          curators_reach_staged_records_before, curators_reach_staged_records_after)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id::text AS id`,
		[
			resourceId,
			requestedBy,
			requestedAt,
			accessLevel?.before ?? null,
			accessLevel?.after ?? null,
			widensCuratorsReachStagedRecords ? false : null,
			widensCuratorsReachStagedRecords ? true : null,
		],
	);
	const id = rows[0]?.id;
	if (id === undefined) {
		throw new ControllerError('a widening request inserted was not returned');
	}
	return id;
};

/**
 * Closes an open widening request with its outcome, the instant and the person closing it, `null` for the Controller.
 *
 * @param connection a connection in the change's transaction.
 * @param schema the Controller's schema.
 * @param closedAt the instant it closed.
 * @param closedBy the users.id of the person closing it, `null` for the Controller.
 * @param id the request's id.
 * @param outcome how it closed.
 */
export const closeWideningRequest = async (
	connection: pg.ClientBase,
	schema: string,
	{
		closedAt,
		closedBy,
		id,
		outcome,
	}: { closedAt: Date; closedBy: string | null; id: string; outcome: WideningOutcome },
): Promise<void> => {
	await connection.query(
		`UPDATE ${tableIn(schema)('widening_requests')}
        SET outcome = $2, closed_at = $3, closed_by = $4
      WHERE id = $1::uuid AND outcome IS NULL`,
		[id, outcome, closedAt, closedBy],
	);
};

/**
 * How many counted owners of a resource other than one person there are, counted at the instant given.
 *
 * @param connection a connection in the change's transaction.
 * @param schema the Controller's schema.
 * @param excludedUserId the person left out, by users.id.
 * @param now the configured clock's instant.
 * @param resourceId the resource's id.
 */
export const countOtherCountedOwners = async (
	connection: StoreReader,
	schema: string,
	{ excludedUserId, now, resourceId }: { excludedUserId: string; now: Date; resourceId: string },
): Promise<number> =>
	(
		await connection.query<{ count: number }>(
			`SELECT count(DISTINCT owned.holder_user_id)::int AS count FROM ${tableIn(schema)('grants')} owned
        WHERE owned.resource_id = $1::uuid AND owned.holder_user_id <> $2::uuid
          AND ${countedOwnerCondition(schema, 'owned', '$3::timestamptz')}`,
			[resourceId, excludedUserId, now],
		)
	).rows[0]?.count ?? 0;

/**
 * How many live platform administrators other than one person there are.
 *
 * @param connection a connection in the change's transaction.
 * @param schema the Controller's schema.
 * @param excludedUserId the person left out, by users.id.
 */
export const countOtherLiveAdministrators = async (
	connection: StoreReader,
	schema: string,
	{ excludedUserId }: { excludedUserId: string },
): Promise<number> =>
	(
		await connection.query<{ count: number }>(
			`SELECT count(DISTINCT held.user_id)::int AS count FROM ${tableIn(schema)('administrators')} held
        WHERE held.user_id <> $1::uuid AND ${liveAdministrator(schema, 'held')}`,
			[excludedUserId],
		)
	).rows[0]?.count ?? 0;

/**
 * Whether a person, by users.id, is a counted owner of a resource at the instant given.
 *
 * @param connection a connection in the change's transaction.
 * @param schema the Controller's schema.
 * @param now the configured clock's instant.
 * @param resourceId the resource's id.
 * @param userId the person's users.id.
 */
export const isCountedOwnerOf = async (
	connection: StoreReader,
	schema: string,
	{ now, resourceId, userId }: { now: Date; resourceId: string; userId: string },
): Promise<boolean> =>
	(
		await connection.query<{ held: boolean }>(
			`SELECT EXISTS (SELECT 1 FROM ${tableIn(schema)('grants')} owned
         WHERE owned.resource_id = $1::uuid AND owned.holder_user_id = $2::uuid
           AND ${countedOwnerCondition(schema, 'owned', '$3::timestamptz')}) AS held`,
			[resourceId, userId, now],
		)
	).rows[0]?.held === true;

/**
 * Whether a person, by users.id, is a live platform administrator.
 *
 * @param connection a connection in the change's transaction.
 * @param schema the Controller's schema.
 * @param userId the person's users.id.
 */
export const isLiveAdministrator = async (
	connection: StoreReader,
	schema: string,
	{ userId }: { userId: string },
): Promise<boolean> =>
	(
		await connection.query<{ held: boolean }>(
			`SELECT EXISTS (SELECT 1 FROM ${tableIn(schema)('administrators')} held
         WHERE held.user_id = $1::uuid AND ${liveAdministrator(schema, 'held')}) AS held`,
			[userId],
		)
	).rows[0]?.held === true;

/**
 * The users.id of the person holding an identity under the trusted issuer, or `undefined` when none holds it.
 *
 * @param connection a connection in the change's transaction.
 * @param schema the Controller's schema.
 * @param issuer the trusted issuer.
 * @param subject the subject under that issuer.
 */
export const findUserId = async (
	connection: StoreReader,
	schema: string,
	{ issuer, subject }: { issuer: string; subject: string },
): Promise<string | undefined> =>
	(
		await connection.query<{ id: string }>(
			`SELECT DISTINCT identity.user_id::text AS id FROM ${tableIn(schema)('user_identities')} identity
        WHERE identity.idp_issuer = $1 AND identity.idp_subject_id = $2`,
			[issuer, subject],
		)
	).rows[0]?.id;

/**
 * The resource a widening request is on, by its externalId, read without a lock, so a change can lock the resource
 * first and then the request, the order every change takes.
 *
 * @param connection a connection in the change's transaction.
 * @param schema the Controller's schema.
 * @param requestId the request's id.
 * @returns the resource's externalId, or `undefined` when no request has the id.
 */
export const locateWideningRequest = async (
	connection: StoreReader,
	schema: string,
	requestId: string,
): Promise<string | undefined> =>
	(
		await connection.query<{ resource: string }>(
			`SELECT resource.external_id AS resource
         FROM ${tableIn(schema)('widening_requests')} request
         JOIN ${tableIn(schema)('resources')} resource ON resource.id = request.resource_id
        WHERE request.id = $1::uuid`,
			[requestId],
		)
	).rows[0]?.resource;

/**
 * A widening request by its id, open or closed, locked against any other change until the transaction ends. Read
 * after its resource is locked.
 *
 * @param connection a connection in the change's transaction.
 * @param schema the Controller's schema.
 * @param issuer the trusted issuer, whose identity names the asker when they hold several.
 * @param requestId the request's id.
 * @returns the request as the store holds it, or `undefined` when no request has the id.
 */
export const readWideningRequestLocked = async (
	connection: StoreReader,
	schema: string,
	{ issuer, requestId }: { issuer: string; requestId: string },
): Promise<StoredWideningRequest | undefined> => {
	const { rows } = await connection.query<{
		accessAfter: AccessLevel | null;
		accessBefore: AccessLevel | null;
		closedAt: Date | null;
		id: string;
		outcome: WideningOutcome | null;
		requestedAt: Date;
		requestedById: string;
		requestedBySubject: string;
		resource: string;
		resourceId: string;
		widensCuratorsReachStagedRecords: boolean;
	}>(
		`SELECT request.id::text AS id, resource.id::text AS "resourceId", resource.external_id AS resource,
            request.requested_by::text AS "requestedById", request.requested_at AS "requestedAt",
            request.closed_at AS "closedAt", request.outcome,
            request.base_tier_before AS "accessBefore", request.base_tier_after AS "accessAfter",
            request.curators_reach_staged_records_before IS NOT NULL AS "widensCuratorsReachStagedRecords",
            (SELECT identity.idp_subject_id FROM ${tableIn(schema)('user_identities')} identity
              WHERE identity.user_id = request.requested_by
              ORDER BY identity.idp_issuer = $2 DESC, identity.added_at, identity.id LIMIT 1) AS "requestedBySubject"
       FROM ${tableIn(schema)('widening_requests')} request
       JOIN ${tableIn(schema)('resources')} resource ON resource.id = request.resource_id
      WHERE request.id = $1::uuid
      FOR UPDATE OF request`,
		[requestId, issuer],
	);
	const row = rows[0];
	if (row === undefined) {
		return undefined;
	}
	return {
		accessLevel:
			row.accessBefore === null || row.accessAfter === null
				? null
				: { after: row.accessAfter, before: row.accessBefore },
		closedAt: row.closedAt,
		id: row.id,
		outcome: row.outcome,
		requestedAt: row.requestedAt,
		requestedById: row.requestedById,
		requestedBySubject: row.requestedBySubject,
		resource: row.resource,
		resourceId: row.resourceId,
		widensCuratorsReachStagedRecords: row.widensCuratorsReachStagedRecords,
	};
};

/**
 * Whether a resource has a counted owner at the instant given, whoever they are.
 *
 * @param connection a connection in the change's transaction.
 * @param schema the Controller's schema.
 * @param now the configured clock's instant.
 * @param resourceId the resource's id.
 */
export const hasCountedOwner = async (
	connection: StoreReader,
	schema: string,
	{ now, resourceId }: { now: Date; resourceId: string },
): Promise<boolean> =>
	(
		await connection.query<{ held: boolean }>(
			`SELECT EXISTS (SELECT 1 FROM ${tableIn(schema)('grants')} owned
         WHERE owned.resource_id = $1::uuid AND ${countedOwnerCondition(schema, 'owned', '$2::timestamptz')}) AS held`,
			[resourceId, now],
		)
	).rows[0]?.held === true;
