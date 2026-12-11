import assert from 'node:assert/strict';
import { suite, test, type TestContext } from 'node:test';

import pg from 'pg';

import { TEMPLATE_SETTINGS } from '../../testing/harness/database.js';
import { migrateDatabaseInProcess, openEmptyDatabase, selectRows } from '../../testing/fixtures/database.js';

const BEFORE = '0022_invitation_withdrawal';

const AFTER = '0023_rule_categories_registered';

// The read actions the earlier default gave, on the staged records' category it named.
const UNMARKED_READ = [{ actions: ['count', 'view', 'export'], name: 'global.unmarked' }];

// The grant rules the earlier default gave: every recipient reading the staged records' category.
const EARLIER_DEFAULT_RULES = [
	{ resources: [{ accessLevel: 'open', categories: UNMARKED_READ }], to: 'everyone' },
	{
		resources: [
			{ accessLevel: 'open', categories: UNMARKED_READ },
			{ accessLevel: 'registered', categories: UNMARKED_READ },
		],
		to: 'signedIn',
	},
];

interface Held {
	baselineNotices: number;
	changes: readonly { actorType: string; subject: string | null }[];
	settings: readonly { name: string; value: unknown }[];
}

// A store as the release before this migration left it, holding the grant rules given beside the harness's
// other settings, then what this migration leaves in it.
const migratedHolding = async (context: TestContext, grantRules: unknown): Promise<{ after: Held; before: Held }> => {
	const database = await openEmptyDatabase(context);
	await migrateDatabaseInProcess(database, { target: BEFORE });
	const owner = await database.connect('migration');
	const schema = pg.escapeIdentifier(database.schema);
	await owner.query('BEGIN');
	await owner.query(`SELECT set_config('usher.actor_type', 'system', true), set_config('usher.actor_id', '', true)`);
	// One connection runs one query at a time, so the inserts run in turn, each after the one before.
	// The cap is added by 0029, so a store at this target holds no row for it.
	const { externalIdMaximumLength: _added, ...settingsBefore } = TEMPLATE_SETTINGS;
	await Object.entries({ ...settingsBefore, grantRules }).reduce<Promise<unknown>>(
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

suite('the rule categories migration on a store the release before it left', () => {
	test('replaces stored grant rules naming global.unmarked with none, as one change by the system with one baseline notice', async (context: TestContext) => {
		const { after, before } = await migratedHolding(context, EARLIER_DEFAULT_RULES);

		assert.deepEqual(valueOf(after, 'grantRules'), []);
		assert.deepEqual(after.changes.slice(before.changes.length), [{ actorType: 'system', subject: null }]);
		assert.equal(after.baselineNotices, before.baselineNotices + 1);
	});

	test('changes no other setting', async (context: TestContext) => {
		const { after, before } = await migratedHolding(context, EARLIER_DEFAULT_RULES);

		assert.deepEqual(
			after.settings.filter(({ name }) => name !== 'grantRules'),
			before.settings.filter(({ name }) => name !== 'grantRules'),
		);
	});

	test('leaves stored grant rules naming no category as they are, writing no change and no notice', async (context: TestContext) => {
		const namingNone = [{ resources: [{ accessLevel: 'open', categories: [] }], to: 'everyone' }];

		const { after, before } = await migratedHolding(context, namingNone);

		assert.deepEqual(valueOf(after, 'grantRules'), namingNone);
		assert.deepEqual(after.changes, before.changes);
		assert.equal(after.baselineNotices, before.baselineNotices);
	});

	test('applies on a store holding no settings, whose first run then seeds rules naming no category and changes none', async (context: TestContext) => {
		const database = await openEmptyDatabase(context);

		// A run seeds the settings only once it reaches the latest migration, so this one runs them all.
		await migrateDatabaseInProcess(database);
		const owner = await database.connect('migration');
		const schema = pg.escapeIdentifier(database.schema);
		const rules = await selectRows<{ value: unknown }>(
			owner,
			`SELECT value FROM ${schema}.settings WHERE name = 'grantRules'`,
		);
		const changes = await selectRows<{ held: number }>(
			owner,
			`SELECT count(*)::int AS held FROM ${schema}.change_records
        WHERE table_name = 'settings' AND operation = 'UPDATE'`,
		);
		await owner.end();

		assert.deepEqual(rules, [{ value: [] }]);
		assert.deepEqual(changes, [{ held: 0 }]);
	});
});
