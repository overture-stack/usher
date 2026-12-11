import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { suite, test, type TestContext } from 'node:test';

import pg from 'pg';

import {
	type AdminCaller,
	assertSucceeded,
	changeGrantRules,
	readGrantRules,
	readSettings,
	registerResource,
	retireResource,
	updateSettings,
} from '../../testing/harness/admin.js';
import { auditRows, dataOf, emittedType } from '../../testing/harness/auditEvents.js';
import { exchange, PEOPLE, type Person } from '../../testing/harness/exchange.js';
import { type Harness, startInstance, withHarness } from '../../testing/harness/harness.js';
import { committedInsert, committedQuery, resourceRow } from '../../testing/fixtures/database.js';
import { POLICY_TABLES, qualified } from '../../testing/harness/policy.js';
import { cleanupFor } from '../../testing/harness/waiting.js';

// A list of grant rules other than the harness's: the signed-in recipient counts open resources' signed-in records
// alone, a category every harness registers.
const CHANGED_RULES = [
	{
		resources: [
			{
				accessLevel: 'open',
				categories: [{ actions: ['count'], name: 'global.signed_in' }],
			},
		],
		to: 'signedIn',
	},
];

// The stored list, and the generation and baseline notices the settings hold, as the store reads them.
const storedRulesOf = async (client: pg.ClientBase, schema: string): Promise<unknown> => {
	const { rows } = await client.query<{ value: unknown }>(
		`SELECT value FROM ${schema}.settings WHERE name = 'grantRules'`,
	);
	return rows[0]?.value;
};

const generationOf = async (client: pg.ClientBase, schema: string): Promise<number> => {
	const { rows } = await client.query<{ generation: string }>(`SELECT generation FROM ${schema}.settings_generation`);
	return Number(rows[0]?.generation);
};

const baselineNoticesOf = async (client: pg.ClientBase, schema: string): Promise<number> => {
	const { rows } = await client.query<{ held: number }>(
		`SELECT count(*)::int AS held FROM ${schema}.notices WHERE kind = 'baseline'`,
	);
	return rows[0]?.held ?? 0;
};

const eventsOf = async (harness: Harness, type: string) =>
	(await auditRows(harness.clients.migration))
		.filter((row) => row.type === emittedType(type))
		.map((row) => ({ data: dataOf(row), severity: row.severity }));

const eventCountOf = async (harness: Harness, type: string): Promise<number> => (await eventsOf(harness, type)).length;

const administratorOf = async (harness: Harness) =>
	harness.caller(await harness.tokens.administrator(PEOPLE.administrator));

suite('the grant rules, read and replaced through the Management API', () => {
	test('replaces the whole list, recording grantRules.change at critical with the previous list and one baseline notice, the administrator changing it', async (context: TestContext) => {
		await withHarness(
			{ applications: [] },
			async (harness) => {
				const caller = await administratorOf(harness);
				const { schema } = harness.database;
				const previous = await readGrantRules(caller);
				assertSucceeded(previous, 'reading the grant rules');
				const baselinesBefore = await baselineNoticesOf(harness.clients.migration, schema);

				const answer = await changeGrantRules(caller, CHANGED_RULES);

				assertSucceeded(answer, 'changing the grant rules');
				assert.deepEqual(answer.body, { grantRules: CHANGED_RULES });
				assert.deepEqual(await storedRulesOf(harness.clients.migration, schema), CHANGED_RULES);
				const [recorded] = await eventsOf(harness, 'grantRules.change');
				assert.equal(await eventCountOf(harness, 'grantRules.change'), 1);
				assert.equal(recorded?.severity, 'critical');
				assert.deepEqual(recorded?.data, {
					actorId: PEOPLE.administrator.subject,
					actorType: 'human',
					grantRules: CHANGED_RULES,
					instance: recorded?.data.instance,
					previousGrantRules: (previous.body as { grantRules: unknown }).grantRules,
					result: 'succeeded',
					sourceIp: '127.0.0.1',
				});
				assert.equal(await baselineNoticesOf(harness.clients.migration, schema), baselinesBefore + 1);
			},
			context,
		);
	});

	test('writes nothing and records nothing for a list identical to the stored one, answering the current rules', async (context: TestContext) => {
		await withHarness(
			{ applications: [] },
			async (harness) => {
				const caller = await administratorOf(harness);
				const { schema } = harness.database;
				assertSucceeded(await changeGrantRules(caller, CHANGED_RULES), 'changing the grant rules');
				const generation = await generationOf(harness.clients.migration, schema);
				const baselines = await baselineNoticesOf(harness.clients.migration, schema);
				const events = await eventsOf(harness, 'grantRules.change');

				const answer = await changeGrantRules(caller, CHANGED_RULES);

				assertSucceeded(answer, 'changing the grant rules to the same list');
				assert.deepEqual(answer.body, { grantRules: CHANGED_RULES });
				assert.equal(await generationOf(harness.clients.migration, schema), generation);
				assert.equal(await baselineNoticesOf(harness.clients.migration, schema), baselines);
				assert.deepEqual(await eventsOf(harness, 'grantRules.change'), events);
			},
			context,
		);
	});

	test('stores each category a change names under the spelling its registration gave, whatever letter case the change used', async (context: TestContext) => {
		await withHarness(
			{ applications: [] },
			async (harness) => {
				const caller = await administratorOf(harness);
				const { schema } = harness.database;
				const respelled = [
					{
						resources: [
							{
								accessLevel: 'registered',
								categories: [{ actions: ['view'], name: 'global.Signed_IN' }],
							},
						],
						to: 'signedIn',
					},
				];
				const registered = [
					{
						resources: [
							{
								accessLevel: 'registered',
								categories: [{ actions: ['view'], name: 'global.signed_in' }],
							},
						],
						to: 'signedIn',
					},
				];

				const answer = await changeGrantRules(caller, respelled);

				assertSucceeded(answer, 'changing the grant rules');
				assert.deepEqual(answer.body, { grantRules: registered });
				assert.deepEqual(await storedRulesOf(harness.clients.migration, schema), registered);
				const [recorded] = await eventsOf(harness, 'grantRules.change');
				assert.deepEqual((recorded?.data as { grantRules: unknown }).grantRules, registered);
			},
			context,
		);
	});

	test('refuses 422 unregisteredRuleCategory a change naming a category the store does not hold, writing nothing and recording the refusal at warning', async (context: TestContext) => {
		await withHarness(
			{ applications: [] },
			async (harness) => {
				const caller = await administratorOf(harness);
				const { schema } = harness.database;
				const storedBefore = await storedRulesOf(harness.clients.migration, schema);
				const generation = await generationOf(harness.clients.migration, schema);
				const baselines = await baselineNoticesOf(harness.clients.migration, schema);

				const answer = await changeGrantRules(caller, [
					{
						resources: [
							{
								accessLevel: 'open',
								categories: [
									{ actions: ['view'], name: 'global.anyone' },
									{ actions: ['view'], name: 'global.never_registered' },
								],
							},
						],
						to: 'everyone',
					},
				]);

				assert.equal(answer.status, 422);
				assert.equal(answer.problem?.code, 'unregisteredRuleCategory');
				assert.doesNotMatch(answer.text, /never_registered/u);
				assert.deepEqual(await storedRulesOf(harness.clients.migration, schema), storedBefore);
				assert.equal(await generationOf(harness.clients.migration, schema), generation);
				assert.equal(await baselineNoticesOf(harness.clients.migration, schema), baselines);
				const [recorded] = await eventsOf(harness, 'grantRules.change');
				assert.equal(await eventCountOf(harness, 'grantRules.change'), 1);
				assert.equal(recorded?.severity, 'warning');
			},
			context,
		);
	});

	test('answers 503 storedSettingsInvalid, issuing nothing, when a hand-edited grant rules row breaks its rule', async (context: TestContext) => {
		await withHarness(
			{ applications: [] },
			async (harness) => {
				const caller = await administratorOf(harness);
				const { schema } = harness.database;
				await harness.clients.migration.query('BEGIN');
				await harness.clients.migration.query("SELECT set_config('usher.actor_type', 'system', true)");
				await harness.clients.migration.query(
					`UPDATE ${schema}.settings SET value = '"not a list"'::jsonb WHERE name = 'grantRules'`,
				);
				await harness.clients.migration.query('COMMIT');

				const answer = await readGrantRules(caller);

				assert.equal(answer.status, 503);
				assert.equal(answer.problem?.code, 'storedSettingsInvalid');
				assert.doesNotMatch(answer.text, /not a list/u);
			},
			context,
		);
	});
});

const APPLICATION = 'Settings operations';

// The store's setting rows, read as the migration role reads them.
const storedValueOf = async (client: pg.ClientBase, schema: string, name: string): Promise<unknown> => {
	const { rows } = await client.query<{ value: unknown }>(`SELECT value FROM ${schema}.settings WHERE name = $1`, [
		name,
	]);
	return rows[0]?.value;
};

// A change of settings, sent as the merge patch the operation takes.
const patchOf = (_harness: Harness, caller: AdminCaller, update: Readonly<Record<string, unknown>>) =>
	updateSettings(caller, update);

// Issued instants are whole seconds: a token minted in the second a change was made in would count the change as after
// its issue, so the test waits a second first.
const WHOLE_SECOND_MILLISECONDS = 1100;

// The longest a change takes to reach another instance: the harness's notice reread interval, plus slack.
const REREAD_WAIT_MILLISECONDS = 4000;
const POLL_MILLISECONDS = 100;

suite('the settings, changed through the Management API', () => {
	test('applies a valid change of settings all at once, recording one settings.change with each change and its previous value, at critical when a critical setting changed', async (context: TestContext) => {
		await withHarness(
			{ applications: [] },
			async (harness) => {
				const caller = await administratorOf(harness);
				const { schema } = harness.database;
				const generation = await generationOf(harness.clients.migration, schema);

				const answer = await patchOf(harness, caller, { grantAutoAccept: true, noticePageLimit: 250 });

				assertSucceeded(answer, 'changing two settings');
				assert.equal(await storedValueOf(harness.clients.migration, schema, 'grantAutoAccept'), true);
				assert.equal(await storedValueOf(harness.clients.migration, schema, 'noticePageLimit'), 250);
				assert.ok((await generationOf(harness.clients.migration, schema)) > generation);
				assert.equal(await eventCountOf(harness, 'settings.change'), 1);
				const [recorded] = await eventsOf(harness, 'settings.change');
				assert.equal(recorded?.severity, 'critical');
				assert.deepEqual((recorded?.data as { changes: unknown }).changes, [
					{ name: 'grantAutoAccept', previousValue: false, value: true },
					{ name: 'noticePageLimit', previousValue: 500, value: 250 },
				]);
				assert.equal((recorded?.data as { actorId: unknown }).actorId, PEOPLE.administrator.subject);
			},
			context,
		);
	});

	test('records a change of warning settings alone at warning, and writes nothing and records nothing for values equal to the stored ones', async (context: TestContext) => {
		await withHarness(
			{ applications: [] },
			async (harness) => {
				const caller = await administratorOf(harness);
				const { schema } = harness.database;

				assertSucceeded(await patchOf(harness, caller, { noticePageLimit: 250 }), 'changing a warning setting');
				const [recorded] = await eventsOf(harness, 'settings.change');
				assert.equal(recorded?.severity, 'warning');

				const generation = await generationOf(harness.clients.migration, schema);
				const answer = await patchOf(harness, caller, { noticePageLimit: 250 });

				assertSucceeded(answer, 'changing a setting to its stored value');
				assert.equal((answer.body as { noticePageLimit: unknown }).noticePageLimit, 250);
				assert.equal(await generationOf(harness.clients.migration, schema), generation);
				assert.equal(await eventCountOf(harness, 'settings.change'), 1);
			},
			context,
		);
	});

	test('refuses a change whose values break a rule laid across settings, changing none of them and recording the refusal denied', async (context: TestContext) => {
		await withHarness(
			{ applications: [] },
			async (harness) => {
				const caller = await administratorOf(harness);
				const { schema } = harness.database;

				const answer = await patchOf(harness, caller, {
					noticePageLimit: 250,
					retentionGraceSeconds: 2147483647,
				});

				assert.equal(answer.status, 400);
				assert.equal(answer.problem?.code, 'unreadableBody');
				assert.equal(await storedValueOf(harness.clients.migration, schema, 'noticePageLimit'), 500);
				assert.equal(await eventCountOf(harness, 'settings.change'), 1);
				const [recorded] = await eventsOf(harness, 'settings.change');
				assert.equal((recorded?.data as { result: unknown }).result, 'denied');
			},
			context,
		);
	});

	test('stores a submitter category under the spelling its registration gave, whatever letter case the change used, and answers it so', async (context: TestContext) => {
		await withHarness(
			{ applications: [] },
			async (harness) => {
				const caller = await administratorOf(harness);
				const { schema } = harness.database;

				const answer = await patchOf(harness, caller, { submitterCategory: 'global.Signed_IN' });

				assertSucceeded(answer, 'changing the submitter category');
				assert.equal((answer.body as { submitterCategory: unknown }).submitterCategory, 'global.signed_in');
				assert.equal(
					await storedValueOf(harness.clients.migration, schema, 'submitterCategory'),
					'global.signed_in',
				);
				const [recorded] = await eventsOf(harness, 'settings.change');
				assert.deepEqual(
					(recorded?.data as { changes: { name: string; value: unknown }[] }).changes.map(
						({ name, value }) => ({ name, value }),
					),
					[{ name: 'submitterCategory', value: 'global.signed_in' }],
				);
			},
			context,
		);
	});

	test('refuses 422 unregisteredSubmitterCategory a submitter category the store does not hold, writing nothing', async (context: TestContext) => {
		await withHarness(
			{ applications: [] },
			async (harness) => {
				const caller = await administratorOf(harness);
				const { schema } = harness.database;
				const storedBefore = await storedValueOf(harness.clients.migration, schema, 'submitterCategory');
				const generation = await generationOf(harness.clients.migration, schema);

				const answer = await patchOf(harness, caller, {
					noticePageLimit: 250,
					submitterCategory: 'global.never_registered',
				});

				assert.equal(answer.status, 422);
				assert.equal(answer.problem?.code, 'unregisteredSubmitterCategory');
				assert.doesNotMatch(answer.text, /never_registered/u);
				assert.equal(await storedValueOf(harness.clients.migration, schema, 'submitterCategory'), storedBefore);
				assert.equal(await storedValueOf(harness.clients.migration, schema, 'noticePageLimit'), 500);
				assert.equal(await generationOf(harness.clients.migration, schema), generation);
			},
			context,
		);
	});

	test('unsets the submitter category when a change sends null', async (context: TestContext) => {
		await withHarness(
			{ applications: [] },
			async (harness) => {
				const caller = await administratorOf(harness);
				const { schema } = harness.database;
				assertSucceeded(
					await patchOf(harness, caller, { submitterCategory: 'global.signed_in' }),
					'setting the submitter category',
				);

				const answer = await patchOf(harness, caller, { submitterCategory: null });

				assertSucceeded(answer, 'unsetting the submitter category');
				assert.equal((answer.body as { submitterCategory: unknown }).submitterCategory, null);
				assert.equal(await storedValueOf(harness.clients.migration, schema, 'submitterCategory'), null);
			},
			context,
		);
	});

	test('refuses 400 a submitter category of global.unmarked in any letter case, the staged records, changing nothing', async (context: TestContext) => {
		await withHarness(
			{ applications: [] },
			async (harness) => {
				const caller = await administratorOf(harness);
				const { schema } = harness.database;
				const storedBefore = await storedValueOf(harness.clients.migration, schema, 'submitterCategory');

				const answers = await Promise.all(
					['global.unmarked', 'GLOBAL.Unmarked'].map((submitterCategory) =>
						patchOf(harness, caller, { submitterCategory }),
					),
				);

				assert.deepEqual(
					answers.map(({ problem, status }) => [status, problem?.code]),
					[
						[400, 'unreadableBody'],
						[400, 'unreadableBody'],
					],
				);
				assert.equal(await storedValueOf(harness.clients.migration, schema, 'submitterCategory'), storedBefore);
			},
			context,
		);
	});

	test('refuses a change that would lock out the caller 409 changeLocksOutCaller, changing nothing, while a maximum the caller can meet is applied', async (context: TestContext) => {
		await withHarness(
			{ applications: [] },
			async (harness) => {
				const caller = harness.caller(
					await harness.tokens.administrator(PEOPLE.administrator, { lifetimeSeconds: 900 }),
				);
				const { schema } = harness.database;

				const refused = await patchOf(harness, caller, { signInTokenMaximumLifetimeSeconds: 600 });

				assert.equal(refused.status, 409);
				assert.equal(refused.problem?.code, 'changeLocksOutCaller');
				assert.equal(
					await storedValueOf(harness.clients.migration, schema, 'signInTokenMaximumLifetimeSeconds'),
					3600,
				);

				assertSucceeded(
					await patchOf(harness, caller, { signInTokenMaximumLifetimeSeconds: 1200 }),
					'raising the maximum',
				);
			},
			context,
		);
	});

	test('refuses backChannelLogout on while the audiences are empty 409 backChannelLogoutNeedsAudiences, and allows it off', async (context: TestContext) => {
		await withHarness(
			{ applications: [] },
			async (harness) => {
				const caller = await administratorOf(harness);
				const { schema } = harness.database;
				assertSucceeded(await patchOf(harness, caller, { backChannelLogout: false }), 'switching relaying off');
				await harness.restart({ backChannelLogoutAudiences: [] });
				const freshCaller = await administratorOf(harness);

				const refused = await patchOf(harness, freshCaller, { backChannelLogout: true });

				assert.equal(refused.status, 409);
				assert.equal(refused.problem?.code, 'backChannelLogoutNeedsAudiences');
				assert.equal(await storedValueOf(harness.clients.migration, schema, 'backChannelLogout'), false);
			},
			context,
		);
	});

	test('applies a change to the signed-in token maximum at once on the instance making it, and reaches another instance within one notice reread interval', async (context: TestContext) => {
		await withHarness(
			{ applications: [APPLICATION] },
			async (harness) => {
				const other = await startInstance(cleanupFor(context), harness);
				const application = harness.application(APPLICATION);
				const caller = harness.caller(
					await harness.tokens.administrator(PEOPLE.administrator, { lifetimeSeconds: 300 }),
				);
				await delay(WHOLE_SECOND_MILLISECONDS);
				const person: Person = { email: 'reread@example.org', subject: randomUUID() };
				const token = await harness.tokens.signIn(person, {
					application: APPLICATION,
					mint: { lifetimeSeconds: 900 },
				});
				assert.equal((await exchange(other.url, { application, credential: token })).status, 200);

				assertSucceeded(
					await patchOf(harness, caller, { signInTokenMaximumLifetimeSeconds: 600 }),
					'lowering the maximum',
				);
				const atOnce = await exchange(harness.url, { application, credential: token });
				assert.equal(atOnce.status, 403, 'the instance making the change answered before its reread');

				const deadline = Date.now() + REREAD_WAIT_MILLISECONDS;
				let status = 0;
				while (Date.now() < deadline && status !== 403) {
					await delay(POLL_MILLISECONDS);
					status = (await exchange(other.url, { application, credential: token })).status;
				}
				assert.equal(status, 403, 'the other instance did not take the change within one reread interval');
			},
			context,
		);
	});
});

suite('the externalId length cap, changed through the Management API', () => {
	// A resource holding an externalId of the length given, registered by the administrator.
	const holdingExternalId = (caller: AdminCaller, length: number, externalId = 'A'.repeat(length)) =>
		registerResource(caller, { accessLevel: 'registered', displayName: 'Synthetic study', externalId });

	test('applies a change to 36 at warning, recording the previous 128, and reads it back', async (context: TestContext) => {
		await withHarness(
			{ applications: [] },
			async (harness) => {
				const caller = await administratorOf(harness);
				const { schema } = harness.database;

				const answer = await patchOf(harness, caller, { externalIdMaximumLength: 36 });

				assertSucceeded(answer, 'changing the externalId maximum length');
				assert.equal(await storedValueOf(harness.clients.migration, schema, 'externalIdMaximumLength'), 36);
				const [recorded] = await eventsOf(harness, 'settings.change');
				assert.equal(recorded?.severity, 'warning');
				assert.deepEqual((recorded?.data as { changes: unknown }).changes, [
					{ name: 'externalIdMaximumLength', previousValue: 128, value: 36 },
				]);
				const read = await readSettings(caller);
				assertSucceeded(read, 'reading the settings');
				assert.equal((read.body as { externalIdMaximumLength: unknown }).externalIdMaximumLength, 36);
			},
			context,
		);
	});

	test('refuses a change to 36 while a resource holds a 40-character externalId 409 longerExternalIdHeld, writing nothing and recording no change', async (context: TestContext) => {
		await withHarness(
			{ applications: [] },
			async (harness) => {
				const caller = await administratorOf(harness);
				const { schema } = harness.database;
				assertSucceeded(await holdingExternalId(caller, 40), 'registering a 40-character externalId');
				const events = await eventsOf(harness, 'settings.change');

				const refused = await patchOf(harness, caller, { externalIdMaximumLength: 36 });

				assert.equal(refused.status, 409);
				assert.equal(refused.problem?.code, 'longerExternalIdHeld');
				assert.equal(
					refused.problem?.detail,
					'A resource holds an externalId of 40 characters, a retired one included, so externalIdMaximumLength cannot be set below 40.',
				);
				assert.equal(JSON.stringify(refused.body).includes('A'.repeat(40)), false);
				assert.equal(await storedValueOf(harness.clients.migration, schema, 'externalIdMaximumLength'), 128);
				const after = await eventsOf(harness, 'settings.change');
				assert.deepEqual(
					after.filter(({ data }) => (data as { result: unknown }).result === 'succeeded'),
					events.filter(({ data }) => (data as { result: unknown }).result === 'succeeded'),
				);
				assert.equal((after.at(-1)?.data as { reason: unknown }).reason, 'longerExternalIdHeld');
			},
			context,
		);
	});

	test('refuses the same change while the resource holding a 40-character externalId is retired, a retired one counting', async (context: TestContext) => {
		await withHarness(
			{ applications: [] },
			async (harness) => {
				const caller = await administratorOf(harness);
				const { schema } = harness.database;
				const externalId = 'A'.repeat(40);
				assertSucceeded(
					await holdingExternalId(caller, 40, externalId),
					'registering a 40-character externalId',
				);
				assertSucceeded(await retireResource(caller, externalId), 'retiring the resource');

				const refused = await patchOf(harness, caller, { externalIdMaximumLength: 36 });

				assert.equal(refused.status, 409);
				assert.equal(refused.problem?.code, 'longerExternalIdHeld');
				assert.equal(refused.problem?.detail?.includes('40 characters'), true);
				assert.equal(JSON.stringify(refused.body).includes('A'.repeat(40)), false);
				assert.equal(await storedValueOf(harness.clients.migration, schema, 'externalIdMaximumLength'), 128);
			},
			context,
		);
	});

	test('applies a change to 36 while the longest externalId held is exactly 36 characters', async (context: TestContext) => {
		await withHarness(
			{ applications: [] },
			async (harness) => {
				const caller = await administratorOf(harness);
				const { schema } = harness.database;
				assertSucceeded(await holdingExternalId(caller, 36), 'registering a 36-character externalId');

				assertSucceeded(await patchOf(harness, caller, { externalIdMaximumLength: 36 }), 'changing to 36');
				assert.equal(await storedValueOf(harness.clients.migration, schema, 'externalIdMaximumLength'), 36);
			},
			context,
		);
	});

	test('counts a character outside the Basic Multilingual Plane once: a 30-character externalId of 60 UTF-16 units lets the maximum reach 30, and no lower', async (context: TestContext) => {
		await withHarness(
			{ applications: [] },
			async (harness) => {
				const caller = await administratorOf(harness);
				const { schema } = harness.database;
				const externalId = '\u{1F600}'.repeat(30);
				const { rows } = await harness.clients.migration.query<{ id: string }>(
					`SELECT id::text AS id FROM ${qualified(POLICY_TABLES.users)} LIMIT 1`,
				);
				await committedInsert(
					harness.clients.migration,
					POLICY_TABLES.resources,
					resourceRow(externalId, rows[0]?.id ?? ''),
				);

				assertSucceeded(await patchOf(harness, caller, { externalIdMaximumLength: 30 }), 'changing to 30');
				const refused = await patchOf(harness, caller, { externalIdMaximumLength: 29 });

				assert.equal(refused.status, 409);
				assert.equal(refused.problem?.code, 'longerExternalIdHeld');
				assert.equal(
					refused.problem?.detail,
					'A resource holds an externalId of 30 characters, a retired one included, so externalIdMaximumLength cannot be set below 30.',
				);
				assert.equal(await storedValueOf(harness.clients.migration, schema, 'externalIdMaximumLength'), 30);
			},
			context,
		);
	});

	test('runs only when the change alters the setting: an unrelated change and the value held already both succeed beside a longer externalId', async (context: TestContext) => {
		await withHarness(
			{ applications: [] },
			async (harness) => {
				const caller = await administratorOf(harness);
				const { schema } = harness.database;
				assertSucceeded(await holdingExternalId(caller, 40), 'registering a 40-character externalId');
				await committedQuery(
					harness.clients.migration,
					`UPDATE ${pg.escapeIdentifier(schema)}.settings SET value = '36'::jsonb WHERE name = 'externalIdMaximumLength'`,
				);

				assertSucceeded(
					await patchOf(harness, caller, { noticePageLimit: 250 }),
					'changing an unrelated setting',
				);
				assertSucceeded(
					await patchOf(harness, caller, { externalIdMaximumLength: 36 }),
					'changing to the value held',
				);
				assert.equal(await storedValueOf(harness.clients.migration, schema, 'externalIdMaximumLength'), 36);
			},
			context,
		);
	});
});
