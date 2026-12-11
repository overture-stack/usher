import assert from 'node:assert/strict';
import { suite, test, type TestContext } from 'node:test';

import pg from 'pg';

import {
	BASELINE_NOTICE,
	committedQuery,
	distinctContents,
	INSUFFICIENT_PRIVILEGE,
	migrateDatabaseInProcess,
	observeChange,
	type ObservedChange,
	openEmptyDatabase,
	openSeededDatabase,
	readColumns,
	selectRows,
	writeOutcome,
	writtenInItsTransaction,
} from '../../testing/fixtures/database.js';
import { TEMPLATE_SETTINGS } from '../../testing/harness/database.js';
import { inTransactionAs, POLICY_TABLES, qualified, SYSTEM_ACTOR } from '../../testing/harness/policy.js';

const { resources } = POLICY_TABLES;

const BEFORE = '0023_rule_categories_registered';

const AFTER = '0024_curators_reach_staged_records';

const updating =
	(assignments: string, externalId: string, parameters: readonly unknown[] = []) =>
	(client: pg.Client): Promise<unknown> =>
		client.query(`UPDATE ${qualified(resources)} SET ${assignments} WHERE ${resources.columns.externalId} = $1`, [
			externalId,
			...parameters,
		]);

const assertWrote = (observed: ObservedChange, expected: readonly (typeof BASELINE_NOTICE)[]): void => {
	assert.equal(writtenInItsTransaction(observed), true);
	assert.equal(observed.committed.notices.length, expected.length);
	assert.deepEqual(distinctContents(observed.committed.notices), distinctContents(expected));
};

interface Held {
	baselineNotices: number;
	changes: readonly { actorType: string; subject: string | null }[];
	settings: readonly { name: string; value: unknown }[];
}

// A store as the release before this migration left it, holding the submitter category given beside the harness's
// other settings, then what this migration leaves in it.
const migratedHolding = async (
	context: TestContext,
	submitterCategory: unknown,
): Promise<{ after: Held; before: Held }> => {
	const database = await openEmptyDatabase(context);
	await migrateDatabaseInProcess(database, { target: BEFORE });
	const owner = await database.connect('migration');
	const schema = pg.escapeIdentifier(database.schema);
	await owner.query('BEGIN');
	await owner.query(`SELECT set_config('usher.actor_type', 'system', true), set_config('usher.actor_id', '', true)`);
	// One connection runs one query at a time, so the inserts run in turn, each after the one before.
	// The cap is added by 0029, so a store at this target holds no row for it.
	const { externalIdMaximumLength: _added, ...settingsBefore } = TEMPLATE_SETTINGS;
	await Object.entries({ ...settingsBefore, submitterCategory }).reduce<Promise<unknown>>(
		(previous, [name, value]) =>
			previous.then(() =>
				owner.query(`INSERT INTO ${schema}.settings (name, value, changed_at) VALUES ($1, $2::jsonb, now())`, [
					name,
					JSON.stringify(value),
				]),
			),
		Promise.resolve(),
	);
	await owner.query('COMMIT');
	const held = async (): Promise<Held> => ({
		baselineNotices:
			(
				await selectRows<{ held: number }>(
					owner,
					`SELECT count(*)::int AS held FROM ${schema}.notices WHERE kind = 'baseline'`,
				)
			)[0]?.held ?? 0,
		changes: await selectRows<{ actorType: string; subject: string | null }>(
			owner,
			`SELECT actor_type AS "actorType", idp_subject_id AS subject FROM ${schema}.change_records
        WHERE table_name = 'settings' AND operation = 'UPDATE' ORDER BY recorded_at`,
		),
		settings: await selectRows<{ name: string; value: unknown }>(
			owner,
			`SELECT name, value FROM ${schema}.settings ORDER BY name`,
		),
	});
	const before = await held();
	await migrateDatabaseInProcess(database, { target: AFTER });
	const after = await held();
	await owner.end();
	return { after, before };
};

const valueOf = (held: Held, name: string): unknown => held.settings.find((setting) => setting.name === name)?.value;

suite("the migration adding whether a resource's curators reach its staged records", () => {
	test('replaces a stored submitter category of global.unmarked with null, as one change by the system writing no notice, changing no other setting', async (context: TestContext) => {
		const { after, before } = await migratedHolding(context, 'global.unmarked');

		assert.equal(valueOf(before, 'submitterCategory'), 'global.unmarked');
		assert.equal(valueOf(after, 'submitterCategory'), null);
		assert.deepEqual(after.changes.slice(before.changes.length), [{ actorType: 'system', subject: null }]);
		assert.equal(after.baselineNotices, before.baselineNotices);
		assert.deepEqual(
			after.settings.filter(({ name }) => name !== 'submitterCategory'),
			before.settings.filter(({ name }) => name !== 'submitterCategory'),
		);
	});

	test('leaves any other stored submitter category as it is, writing no change and no notice', async (context: TestContext) => {
		await ['global.controlled', null].reduce<Promise<unknown>>(async (earlier, stored) => {
			await earlier;
			const { after, before } = await migratedHolding(context, stored);

			assert.equal(valueOf(after, 'submitterCategory'), stored);
			assert.deepEqual(after.changes, before.changes);
			assert.equal(after.baselineNotices, before.baselineNotices);
		}, Promise.resolve());
	});

	test('gives resources a boolean column that refuses null and defaults to false', async (context: TestContext) => {
		const { owner } = await openSeededDatabase(context);

		const columns = (await readColumns(owner)).filter(
			({ column, table }) => table === 'resources' && column === 'curators_reach_staged_records',
		);
		const [stored] = await selectRows<{ columnDefault: string | null }>(
			owner,
			`SELECT column_default AS "columnDefault" FROM information_schema.columns
        WHERE table_name = 'resources' AND column_name = 'curators_reach_staged_records'`,
		);

		assert.deepEqual(
			columns.map(({ notNull, type }) => ({ notNull, type })),
			[{ notNull: true, type: 'boolean' }],
		);
		assert.deepEqual(stored, { columnDefault: 'false' });
	});

	test('leaves a resource registered before it holding false', async (context: TestContext) => {
		const database = await openEmptyDatabase(context);
		await migrateDatabaseInProcess(database, { target: BEFORE });
		const owner = await database.connect('migration');
		const schema = pg.escapeIdentifier(database.schema);
		await inTransactionAs(owner, SYSTEM_ACTOR, async () => {
			const [user] = (
				await owner.query<{ id: string }>(
					`INSERT INTO ${schema}.users (created_at) VALUES (now()) RETURNING id`,
				)
			).rows;
			await owner.query(
				`INSERT INTO ${schema}.user_identities (user_id, idp_issuer, idp_subject_id, added_at)
         VALUES ($1, 'https://idp.example.org/realms/usher', 'subject-ana', now())`,
				[user?.id],
			);
			await owner.query(
				`INSERT INTO ${schema}.resources (external_id, name, base_tier, registered_by, registered_at, updated_at)
         VALUES ('STUDY-O1', 'A study', 'grant', $1, now(), now())`,
				[user?.id],
			);
		});

		await migrateDatabaseInProcess(database, { target: AFTER });
		const held = await selectRows<{ reach: boolean }>(
			owner,
			`SELECT curators_reach_staged_records AS reach FROM ${schema}.resources WHERE external_id = 'STUDY-O1'`,
		);
		await owner.end();

		assert.deepEqual(held, [{ reach: false }]);
	});

	test("lets the Controller's role change the column and refuses it a change of a resource's identifier", async (context: TestContext) => {
		const { database, owner } = await openSeededDatabase(context);
		const controller = await database.connect('runtime');
		const update = (assignments: string): Promise<unknown> =>
			writeOutcome(
				committedQuery(
					controller,
					`UPDATE ${qualified(resources)} SET ${assignments} WHERE ${resources.columns.externalId} = 'STUDY-A1'`,
				),
			);

		const outcomes = {
			column: await update(`${resources.columns.curatorsReachStagedRecords} = true`),
			identifier: await update(`${resources.columns.externalId} = 'STUDY-Z9'`),
		};
		const [stored] = await selectRows<{ reach: boolean }>(
			owner,
			`SELECT ${resources.columns.curatorsReachStagedRecords} AS reach FROM ${qualified(resources)}
        WHERE ${resources.columns.externalId} = 'STUDY-A1'`,
		);
		await controller.end();

		assert.deepEqual(outcomes, { column: 'accepted', identifier: INSUFFICIENT_PRIVILEGE });
		assert.deepEqual(stored, { reach: true });
	});

	test("writes one baseline notice, in the changing transaction, when a resource's setting changes in either direction", async (context: TestContext) => {
		const { database } = await openSeededDatabase(context);

		const turnedOn = await observeChange(
			database,
			updating(`${resources.columns.curatorsReachStagedRecords} = $2`, 'STUDY-A1', [true]),
		);

		assertWrote(turnedOn, [BASELINE_NOTICE]);

		const { database: other, owner } = await openSeededDatabase(context);
		await committedQuery(
			owner,
			`UPDATE ${qualified(resources)} SET ${resources.columns.curatorsReachStagedRecords} = true
        WHERE ${resources.columns.externalId} = 'STUDY-A1'`,
		);
		const turnedOff = await observeChange(
			other,
			updating(`${resources.columns.curatorsReachStagedRecords} = $2`, 'STUDY-A1', [false]),
		);

		assertWrote(turnedOff, [BASELINE_NOTICE]);
	});

	test('writes no notice for a write of the setting holding the value it holds', async (context: TestContext) => {
		const { database } = await openSeededDatabase(context);

		const unchanged = await observeChange(
			database,
			updating(`${resources.columns.curatorsReachStagedRecords} = $2`, 'STUDY-A1', [false]),
		);

		assertWrote(unchanged, []);
	});

	test("still writes a baseline notice when a resource's base tier changes", async (context: TestContext) => {
		const { database } = await openSeededDatabase(context);

		const narrowed = await observeChange(
			database,
			updating(`${resources.columns.baseTier} = $2`, 'STUDY-B2', ['grant']),
		);

		assertWrote(narrowed, [BASELINE_NOTICE]);
	});

	test("writes no notice when a resource's name changes", async (context: TestContext) => {
		const { database } = await openSeededDatabase(context);

		const renamed = await observeChange(
			database,
			updating(`${resources.columns.name} = $2`, 'STUDY-A1', ['A renamed study']),
		);

		assertWrote(renamed, []);
	});
});
