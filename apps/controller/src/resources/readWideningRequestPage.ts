import pg from 'pg';

import { liveAdministrator } from '../administrators/index.js';
import type { StoreReader } from '../managementApi/index.js';
import { countedOwnerCondition } from '../resourceStanding/index.js';
import type { AccessLevel, ViewedWideningRequest, WideningOutcome } from './types.js';
import { WIDENING_LAPSE_DAYS, wideningLapseCutoff } from './wideningRequest.js';

/** A widening request as the listing reads it, with whether its asker lost the standing they asked with. */
export interface ListedWideningRequest extends ViewedWideningRequest {
	/** Whether the asker is neither a counted owner of the resource nor a live platform administrator now. */
	askerLostStanding: boolean;
}

/** The principal and the page a listing reads: the page begins after the id given, and holds up to the limit. */
export interface ListedRequestQuestion {
	/** Whether the principal is a platform administrator. */
	administrator: boolean;

	/** The id the page begins after, exclusive, or `undefined` for the first page. */
	after: string | undefined;

	/** The trusted issuer. */
	issuer: string;

	/** The most requests on the page, one more read so the page knows whether another follows. */
	limit: number;

	/** The configured clock's instant. */
	now: Date;

	/** The principal's subject. */
	subject: string;
}

/**
 * Reads one page of the widening requests a principal is listed, in one statement, in the order of their ids: those on a
 * resource not retired that the principal asked for, in any state; and those open, not lapsed on the configured clock,
 * whose asker is still a counted owner of the resource or a live platform administrator, not the principal, and that the
 * principal may confirm now. Whether the principal may confirm follows {@link mayConfirm}: an owner's request is for a
 * counted owner or a platform administrator; an administrator's is for a counted owner where the resource has one, and
 * for a platform administrator only where it has none.
 *
 * @param store where the statement runs, outside any transaction.
 * @param schema the controller's schema.
 * @param question the principal and the page; see {@link ListedRequestQuestion}.
 * @returns up to one more request than the page holds.
 */
export const readWideningRequestPage = async (
	store: StoreReader,
	schema: string,
	{ administrator, after, issuer, limit, now, subject }: ListedRequestQuestion,
): Promise<readonly ListedWideningRequest[]> => {
	const table = (name: string): string => `${pg.escapeIdentifier(schema)}.${name}`;
	// Whether a counted owner of the resource, at the configured clock's instant, is held by the holder the test names.
	const countedOwnerOf = (alias: string, holder: string): string =>
		`EXISTS (SELECT 1 FROM ${table('grants')} ${alias}
          WHERE ${alias}.resource_id = resource.id AND ${alias}.holder_user_id ${holder}
            AND ${countedOwnerCondition(schema, alias, '$3::timestamptz')})`;
	const askerIsOwner = countedOwnerOf('asker_grant', '= request.requested_by');
	const askerIsAdministrator = `EXISTS (SELECT 1 FROM ${table('administrators')} held
          WHERE held.user_id = request.requested_by AND ${liveAdministrator(schema, 'held')})`;
	const principalIsOwner = countedOwnerOf('principal_grant', 'IN (SELECT user_id FROM caller)');
	const resourceHasOwner = countedOwnerOf('any_grant', 'IS NOT NULL');
	const subjectOf = (column: string): string =>
		`(SELECT identity.idp_subject_id FROM ${table('user_identities')} identity
          WHERE identity.user_id = ${column}
          ORDER BY identity.idp_issuer = $1 DESC, identity.added_at, identity.id LIMIT 1)`;
	const { rows } = await store.query<{
		accessAfter: AccessLevel | null;
		accessBefore: AccessLevel | null;
		askerLostStanding: boolean;
		closedAt: Date | null;
		id: string;
		outcome: WideningOutcome | null;
		requestedAt: Date;
		requestedBySubject: string;
		resource: string;
		widensCuratorsReachStagedRecords: boolean;
	}>(
		`WITH caller AS (
       SELECT identity.user_id FROM ${table('user_identities')} identity
        WHERE identity.idp_issuer = $1 AND identity.idp_subject_id = $2
     )
     SELECT request.id::text AS id, request.requested_at AS "requestedAt", request.closed_at AS "closedAt",
            request.outcome,
            request.base_tier_before AS "accessBefore", request.base_tier_after AS "accessAfter",
            request.curators_reach_staged_records_before IS NOT NULL AS "widensCuratorsReachStagedRecords",
            resource.external_id AS resource,
            ${subjectOf('request.requested_by')} AS "requestedBySubject",
            NOT (${askerIsOwner} OR ${askerIsAdministrator}) AS "askerLostStanding"
       FROM ${table('widening_requests')} request
       JOIN ${table('resources')} resource ON resource.id = request.resource_id
      WHERE resource.retired_at IS NULL
        AND ($5::text IS NULL OR request.id::text COLLATE "C" > $5::text)
        AND (
          request.requested_by IN (SELECT user_id FROM caller)
          OR (
            request.outcome IS NULL
            AND request.requested_at > $7::timestamptz
            AND request.requested_by NOT IN (SELECT user_id FROM caller)
            AND (${askerIsOwner} OR ${askerIsAdministrator})
            AND CASE
              WHEN ${askerIsOwner} THEN (${principalIsOwner} OR $4::boolean)
              WHEN ${resourceHasOwner} THEN ${principalIsOwner}
              ELSE $4::boolean
            END
          )
        )
      ORDER BY request.id::text COLLATE "C"
      LIMIT $6`,
		[issuer, subject, now, administrator, after ?? null, limit + 1, wideningLapseCutoff(now, WIDENING_LAPSE_DAYS)],
	);
	return rows.map((row) => ({
		accessLevel:
			row.accessBefore === null || row.accessAfter === null
				? null
				: { after: row.accessAfter, before: row.accessBefore },
		askerLostStanding: row.askerLostStanding,
		closedAt: row.closedAt,
		id: row.id,
		outcome: row.outcome,
		requestedAt: row.requestedAt,
		requestedBySubject: row.requestedBySubject,
		resource: row.resource,
		widensCuratorsReachStagedRecords: row.widensCuratorsReachStagedRecords,
	}));
};
