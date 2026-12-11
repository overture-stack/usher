import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { suite, test } from 'node:test';

import pg from 'pg';

import { TEMPLATE_SETTINGS } from '../../testing/harness/database.js';
import { canonicalJson } from '../settings/index.js';
import {
	migrateDatabase,
	migrateDatabaseInProcess,
	openEmptyDatabase,
	selectRows,
} from '../../testing/fixtures/database.js';

const CAP_NAME = 'externalIdMaximumLength';

// What a store seeded by the release before this one holds: every setting but the cap, with the values the
// harness gives them.
const { externalIdMaximumLength: _cap, ...BEFORE_CAP } = TEMPLATE_SETTINGS;

const settingsHeld = (owner: pg.ClientBase, schema: string) =>
	selectRows<{ name: string; value: unknown }>(
		owner,
		`SELECT name, value FROM ${pg.escapeIdentifier(schema)}.settings ORDER BY name`,
	);

const seedRowHeld = (owner: pg.ClientBase, schema: string) =>
	selectRows<{ content: unknown; digest: Buffer; seeded_at: string }>(
		owner,
		`SELECT content, digest, seeded_at::text FROM ${pg.escapeIdentifier(schema)}.settings_seed`,
	);

const seedingEvents = (owner: pg.ClientBase, schema: string) =>
	selectRows<{ data: { seededFrom: Record<string, string>; settings: Record<string, unknown> } }>(
		owner,
		`SELECT data FROM ${pg.escapeIdentifier(schema)}.audit_log WHERE type = 'bio.overture.settings.seeding' ORDER BY occurred_at, id`,
	);

suite('the externalId maximum length migration', () => {
	test('applies to a seeded store, giving the cap its default 128, changing no other setting or the seed row, and recording it as migration', async (context) => {
		const database = await openEmptyDatabase(context);
		await migrateDatabaseInProcess(database, { target: '0028_grant_lapse_ends' });
		const owner = await database.connect('migration');
		const schema = pg.escapeIdentifier(database.schema);

		await owner.query('BEGIN');
		await owner.query(
			`SELECT set_config('usher.actor_type', 'system', true), set_config('usher.actor_id', '', true)`,
		);
		// One connection runs one query at a time, so the inserts run in turn, each after the one before.
		await Object.entries(BEFORE_CAP).reduce<Promise<unknown>>(
			(previous, [name, value]) =>
				previous.then(() =>
					owner.query(
						`INSERT INTO ${schema}.settings (name, value, changed_at) VALUES ($1, $2::jsonb, now())`,
						[name, JSON.stringify(value)],
					),
				),
			Promise.resolve(),
		);
		await owner.query(
			`INSERT INTO ${schema}.settings_seed (singleton, content, digest, seeded_at) VALUES (true, $1::jsonb, $2, now())`,
			[JSON.stringify(BEFORE_CAP), createHash('sha256').update(canonicalJson(BEFORE_CAP)).digest()],
		);
		await owner.query('COMMIT');
		const before = await settingsHeld(owner, database.schema);
		const seedBefore = await seedRowHeld(owner, database.schema);

		await migrateDatabaseInProcess(database, { target: '0029_external_id_maximum_length' });
		const after = await settingsHeld(owner, database.schema);
		const seedAfter = await seedRowHeld(owner, database.schema);
		const events = await seedingEvents(owner, database.schema);
		await owner.end();

		assert.deepEqual(
			after.filter(({ name }) => name === CAP_NAME),
			[{ name: CAP_NAME, value: 128 }],
		);
		assert.deepEqual(
			after.filter(({ name }) => name !== CAP_NAME),
			before,
		);
		assert.deepEqual(seedAfter, seedBefore);
		assert.equal(events.length, 1);
		assert.deepEqual(events[0]?.data.settings, { [CAP_NAME]: 128 });
		assert.deepEqual(events[0]?.data.seededFrom, { [CAP_NAME]: 'migration' });
	});

	test('leaves a store holding no settings to its first run, which seeds the cap from its default and records it as default, not as migration', async (context) => {
		const database = await openEmptyDatabase(context);
		await migrateDatabaseInProcess(database, { target: '0028_grant_lapse_ends' });
		const owner = await database.connect('migration');
		// A seed file omitting the cap, so the first run takes its value from the setting's default.
		const folder = await mkdtemp(join(tmpdir(), 'usher-cap-seed-'));
		const seedFile = join(folder, 'seed.json');
		await writeFile(
			seedFile,
			JSON.stringify(Object.fromEntries(Object.entries(TEMPLATE_SETTINGS).filter(([name]) => name !== CAP_NAME))),
		);

		await migrateDatabase(database, { seedFile });
		const after = await settingsHeld(owner, database.schema);
		const events = await seedingEvents(owner, database.schema);
		await owner.end();

		assert.deepEqual(
			after.filter(({ name }) => name === CAP_NAME),
			[{ name: CAP_NAME, value: 128 }],
		);
		assert.equal(events.length, 1);
		assert.equal(events[0]?.data.seededFrom[CAP_NAME], 'default');
	});
});
