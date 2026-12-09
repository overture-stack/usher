import assert from 'node:assert/strict';
import { suite, test, type TestContext } from 'node:test';

import type pg from 'pg';

import {
	BASE_FIXTURE,
	committedQuery,
	INTEGRITY,
	migrateDatabaseInProcess,
	openEmptyDatabase,
	openSeededDatabase,
	selectRows,
	violation,
} from '../../testing/fixtures/database.js';
import { type PolicyFixture, POLICY_TABLES, qualified } from '../../testing/harness/policy.js';

const { resourceDetails } = POLICY_TABLES;

// The unique index a resource detail's name is held to, in any letter case.
const NAME_INDEX = 'resource_details_name_unique';

// The same index as migration 0025 made it, before migration 0027 renamed the table it is on.
const NAME_INDEX_AT_0025 = 'resource_fields_name_unique';

// The base policy, with the two details the resource tests share.
const WITH_DETAILS: PolicyFixture = {
	...BASE_FIXTURE,
	details: { funder: { description: 'Who funds the study' }, organization: { description: 'Who runs the study' } },
};

const BEFORE = '0024_curators_reach_staged_records';

const AFTER = '0025_resource_field_names_any_case';

// Writes a resource detail directly in the store.
const insertDetail = (owner: pg.ClientBase, name: string) =>
	committedQuery(owner, `INSERT INTO ${qualified(resourceDetails)} (${resourceDetails.columns.name}) VALUES ($1)`, [
		name,
	]);

// The last two tests migrate to 0025 alone, where the table was still resource_fields and the names were a resource
// field's, so they keep those names; the others run on the store as it stands.
suite("a resource detail's name, from migration 0025", () => {
	test('refuses a detail whose name another holds in another letter case, by the index resource_details_name_unique, and keeps the letter case of the one stored', async (context: TestContext) => {
		const { owner } = await openSeededDatabase(context, WITH_DETAILS);
		await insertDetail(owner, 'Programme');

		await assert.rejects(insertDetail(owner, 'programme'), violation(INTEGRITY.unique, NAME_INDEX));
		await assert.rejects(insertDetail(owner, 'PROGRAMME'), violation(INTEGRITY.unique, NAME_INDEX));
		await assert.rejects(insertDetail(owner, 'Organization'), violation(INTEGRITY.unique, NAME_INDEX));
		assert.deepEqual(
			(
				await selectRows<{ name: string }>(
					owner,
					`SELECT ${resourceDetails.columns.name} AS name FROM ${qualified(resourceDetails)} ORDER BY name COLLATE "C"`,
				)
			).map(({ name }) => name),
			['Programme', 'funder', 'organization'],
		);
	});

	test("folds letters beyond ASCII alike under ICU's root collation, as an externalId is, so É against é is one name and a dotless ı apart from I", async (context: TestContext) => {
		const { owner } = await openSeededDatabase(context, WITH_DETAILS);
		await insertDetail(owner, 'édition');

		await assert.rejects(insertDetail(owner, 'ÉDITION'), violation(INTEGRITY.unique, NAME_INDEX));
		await insertDetail(owner, 'Iteration');
		await insertDetail(owner, 'ıteration');
	});

	test('keeps refusing a name held exactly, by the constraint the first migration gave the column', async (context: TestContext) => {
		const { owner } = await openSeededDatabase(context, WITH_DETAILS);

		await assert.rejects(insertDetail(owner, 'funder'), { code: INTEGRITY.unique });
	});

	test('migrates a store holding resource fields, as migration 0025 met them, whose names differ beyond letter case, leaving them as they are', async (context: TestContext) => {
		const database = await openEmptyDatabase(context);
		await migrateDatabaseInProcess(database, { target: BEFORE });
		const owner = await database.connect('migration');
		// One connection runs one transaction at a time, so the inserts run in turn.
		await ['organization', 'funder'].reduce<Promise<unknown>>(
			(earlier, name) =>
				earlier.then(() =>
					committedQuery(owner, `INSERT INTO ${database.schema}.resource_fields (name) VALUES ($1)`, [name]),
				),
			Promise.resolve(),
		);

		await migrateDatabaseInProcess(database, { target: AFTER });

		assert.deepEqual(
			(
				await selectRows<{ name: string }>(
					owner,
					`SELECT name FROM ${database.schema}.resource_fields ORDER BY name COLLATE "C"`,
				)
			).map(({ name }) => name),
			['funder', 'organization'],
		);
		await owner.end();
	});

	test('aborts on a store holding two resource fields, as migration 0025 met them, whose names differ only in letter case, changing nothing: both rows stay, and no index is made', async (context: TestContext) => {
		const database = await openEmptyDatabase(context);
		await migrateDatabaseInProcess(database, { target: BEFORE });
		const owner = await database.connect('migration');
		// One connection runs one transaction at a time, so the inserts run in turn.
		await ['Programme', 'programme'].reduce<Promise<unknown>>(
			(earlier, name) =>
				earlier.then(() =>
					committedQuery(owner, `INSERT INTO ${database.schema}.resource_fields (name) VALUES ($1)`, [name]),
				),
			Promise.resolve(),
		);

		await assert.rejects(migrateDatabaseInProcess(database, { target: AFTER }));

		assert.deepEqual(
			(
				await selectRows<{ name: string }>(
					owner,
					`SELECT name FROM ${database.schema}.resource_fields ORDER BY name COLLATE "C"`,
				)
			).map(({ name }) => name),
			['Programme', 'programme'],
		);
		assert.deepEqual(
			await selectRows<{ indexname: string }>(
				owner,
				`SELECT indexname FROM pg_indexes WHERE tablename = 'resource_fields' AND indexname = $1`,
				[NAME_INDEX_AT_0025],
			),
			[],
		);
		await owner.end();
	});
});
