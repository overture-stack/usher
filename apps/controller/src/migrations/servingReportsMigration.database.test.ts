import assert from 'node:assert/strict';
import { suite, test, type TestContext } from 'node:test';

import pg from 'pg';

import {
	committedQuery,
	INTEGRITY,
	openSeededDatabase,
	selectRows,
	violation,
	writeOutcome,
} from '../../testing/fixtures/database.js';
import { seededId } from '../../testing/harness/policy.js';

const REPORTED_AT = new Date('2026-12-11T10:00:00Z');

// One report by plain SQL under the migration role, in a transaction of its own.
const insertReport = (
	client: pg.ClientBase,
	schema: string,
	row: Readonly<{ applicationId: string; code: string; detail?: string | null | undefined; resourceId: string }>,
): Promise<unknown> =>
	committedQuery(
		client,
		`INSERT INTO ${pg.escapeIdentifier(schema)}.serving_reports (application_id, resource_id, code, detail, reported_at)
     VALUES ($1, $2, $3, $4, $5)`,
		[row.applicationId, row.resourceId, row.code, row.detail ?? null, REPORTED_AT],
	);

suite('the serving reports migration', () => {
	test('creates serving_reports keyed by the application and the resource, so an application holds one report on a resource', async (context: TestContext) => {
		const { database, owner, seeded } = await openSeededDatabase(context);
		const resourceId = seededId(seeded.resources, 'STUDY-A1');
		const [application] = await selectRows<{ id: string }>(
			owner,
			`SELECT id FROM ${pg.escapeIdentifier(database.schema)}.applications LIMIT 1`,
		);
		const applicationId = application?.id ?? assert.fail('the fixture seeds no application');

		await insertReport(owner, database.schema, { applicationId, code: 'resourceRefused', resourceId });

		await assert.rejects(
			insertReport(owner, database.schema, { applicationId, code: 'submissionsClosed', resourceId }),
			violation(INTEGRITY.unique, 'serving_reports_pkey'),
		);
		await owner.end();
	});

	test("refuses a code that is no camelCase identifier of 1 to 64 characters, and a detail past 256 characters or holding a control character, by the table's own checks", async (context: TestContext) => {
		const { database, owner, seeded } = await openSeededDatabase(context);
		const resourceId = seededId(seeded.resources, 'STUDY-A1');
		const [application] = await selectRows<{ id: string }>(
			owner,
			`SELECT id FROM ${pg.escapeIdentifier(database.schema)}.applications LIMIT 1`,
		);
		const applicationId = application?.id ?? assert.fail('the fixture seeds no application');
		const outcome = (code: string, detail?: string): Promise<unknown> =>
			writeOutcome(insertReport(owner, database.schema, { applicationId, code, detail, resourceId }));

		const refused: readonly (readonly [string, string | undefined])[] = [
			['Upper', undefined],
			['', undefined],
			['a'.repeat(65), undefined],
			['has-dash', undefined],
			['fine', 'x'.repeat(257)],
			['fine', 'bell\u0007'],
			['fine', 'newline\n'],
			['fine', 'c1\u0085'],
		];
		const outcomes = await refused.reduce<Promise<readonly unknown[]>>(
			async (earlier, [code, detail]) => [...(await earlier), await outcome(code, detail)],
			Promise.resolve([]),
		);

		assert.deepEqual(
			outcomes,
			Array.from({ length: 8 }, () => INTEGRITY.check),
		);
		assert.equal(await outcome('fine', '\u{1F600}'.repeat(256)), 'accepted', '256 code points are 256 characters');
		await owner.end();
	});

	test('lets the runtime role set, replace and clear a report, and change nothing else of one', async (context: TestContext) => {
		const { database, owner, seeded } = await openSeededDatabase(context);
		const resourceId = seededId(seeded.resources, 'STUDY-A1');
		const [application] = await selectRows<{ id: string }>(
			owner,
			`SELECT id FROM ${pg.escapeIdentifier(database.schema)}.applications LIMIT 1`,
		);
		const applicationId = application?.id ?? assert.fail('the fixture seeds no application');
		const runtime = await database.connect('runtime');
		const table = `${pg.escapeIdentifier(database.schema)}.serving_reports`;

		const outcomes = [
			await writeOutcome(
				runtime.query(
					`INSERT INTO ${table} (application_id, resource_id, code, reported_at) VALUES ($1, $2, 'resourceRefused', now())`,
					[applicationId, resourceId],
				),
			),
			await writeOutcome(
				runtime.query(`UPDATE ${table} SET code = 'submissionsClosed', detail = 'closed', reported_at = now()`),
			),
			await writeOutcome(runtime.query(`UPDATE ${table} SET application_id = application_id`)),
			await writeOutcome(runtime.query(`UPDATE ${table} SET resource_id = resource_id`)),
			await writeOutcome(runtime.query(`DELETE FROM ${table}`)),
			await writeOutcome(runtime.query(`TRUNCATE ${table}`)),
		];

		assert.deepEqual(outcomes, ['accepted', 'accepted', '42501', '42501', 'accepted', '42501']);
		await runtime.end();
		await owner.end();
	});
});
