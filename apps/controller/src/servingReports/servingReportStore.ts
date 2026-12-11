import pg from 'pg';

import type { ServingReportBody } from './types.js';

const tableIn =
	(schema: string) =>
	(name: string): string =>
		`${pg.escapeIdentifier(schema)}.${name}`;

/** The first key of the advisory locks serializing an application's report on a resource with its removal from the served set. */
const REPORT_LOCK_CLASS = 30;

/**
 * Takes, until the transaction ends, the lock that serializes changes to one application's report on
 * one resource with the removal of the application from the resource's served set, so a report is
 * never written for an application a concurrent removal has just taken out, and a removal always sees
 * the report a concurrent write has made. A row lock on the served row would do this but needs the
 * privilege to update it, which the runtime role does not hold, so an advisory lock does it.
 *
 * @param connection a connection in the change's transaction.
 * @param held the application's id and the resource's id, as the store gives them.
 */
export const holdServingReportLock = async (
	connection: pg.ClientBase,
	{ applicationId, resourceId }: { applicationId: string; resourceId: string },
): Promise<void> => {
	await connection.query('SELECT pg_advisory_xact_lock($1::int, hashtext($2::text || $3::text))', [
		REPORT_LOCK_CLASS,
		applicationId,
		resourceId,
	]);
};

const servedResourceIdOf = async (
	connection: pg.ClientBase,
	schema: string,
	{ applicationId, externalId }: { applicationId: string; externalId: string },
): Promise<string | undefined> => {
	const table = tableIn(schema);
	const { rows } = await connection.query<{ id: string }>(
		`SELECT resource.id::text AS id
       FROM ${table('resources')} resource
       JOIN ${table('application_resources')} served ON served.resource_id = resource.id
      WHERE resource.external_id = $1 AND served.application_id = $2::uuid`,
		[externalId, applicationId],
	);
	return rows[0]?.id;
};

/**
 * Finds the resource an application serves by its externalId, matched exactly, and holds the lock
 * {@link holdServingReportLock} names until the transaction ends, so the application cannot be removed
 * from the resource's served set between this read and the write of its report: once the lock is
 * held, the resource row is locked for key share, which waits for a retirement or a deletion of the
 * resource in progress, and the served set is read again.
 *
 * @param connection a connection in the change's transaction.
 * @param schema the Controller's schema.
 * @param served the application's id, and the externalId as sent.
 * @returns the resource's id, which never leaves the store's own statements, or `undefined` when the
 *   application serves no resource with the externalId, which is the same as none existing.
 */
export const findServedResource = async (
	connection: pg.ClientBase,
	schema: string,
	served: { applicationId: string; externalId: string },
): Promise<string | undefined> => {
	const found = await servedResourceIdOf(connection, schema, served);
	if (found === undefined) {
		return undefined;
	}
	await holdServingReportLock(connection, { applicationId: served.applicationId, resourceId: found });
	// A retirement and a deletion hold the resource row for update while they take it out of the served
	// sets, so a key-share lock on it waits for either to commit, and the served set read after sees it
	// gone: the report is then refused, as for a resource the application does not serve.
	await connection.query(`SELECT 1 FROM ${tableIn(schema)('resources')} WHERE id = $1::uuid FOR KEY SHARE`, [found]);
	return servedResourceIdOf(connection, schema, served);
};

/**
 * Sets an application's report on a resource, replacing the one it held.
 *
 * @param connection a connection in the change's transaction.
 * @param schema the Controller's schema.
 * @param report the application's id, the resource's id, the report and the instant it is made.
 */
export const writeServingReport = async (
	connection: pg.ClientBase,
	schema: string,
	{
		applicationId,
		report,
		reportedAt,
		resourceId,
	}: { applicationId: string; report: ServingReportBody; reportedAt: Date; resourceId: string },
): Promise<void> => {
	await connection.query(
		`INSERT INTO ${tableIn(schema)('serving_reports')} (application_id, resource_id, code, detail, reported_at)
     VALUES ($1::uuid, $2::uuid, $3, $4, $5)
     ON CONFLICT (application_id, resource_id)
     DO UPDATE SET code = EXCLUDED.code, detail = EXCLUDED.detail, reported_at = EXCLUDED.reported_at`,
		[applicationId, resourceId, report.code, report.detail, reportedAt],
	);
};

/**
 * Clears an application's report on a resource.
 *
 * @param connection a connection in the change's transaction.
 * @param schema the Controller's schema.
 * @param held the application's id and the resource's id.
 * @returns the code of the report cleared, or `undefined` when the application held none.
 */
export const removeServingReport = async (
	connection: pg.ClientBase,
	schema: string,
	{ applicationId, resourceId }: { applicationId: string; resourceId: string },
): Promise<string | undefined> =>
	(
		await connection.query<{ code: string }>(
			`DELETE FROM ${tableIn(schema)('serving_reports')}
        WHERE application_id = $1::uuid AND resource_id = $2::uuid
        RETURNING code`,
			[applicationId, resourceId],
		)
	).rows[0]?.code;
