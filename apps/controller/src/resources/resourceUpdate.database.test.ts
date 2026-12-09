import assert from 'node:assert/strict';
import { suite, test } from 'node:test';

import type pg from 'pg';

import {
	type AdminCaller,
	administratorCaller,
	assertForbidden,
	assertNotFound,
	assertRuleBroken,
	assertSucceeded,
	comparableRefusal,
	instantOf,
	personCaller,
	PROBLEMS,
	type ProblemCode,
	readResource,
	readResourceView,
	retireResource,
	type ResourceUpdate,
	updateResource,
} from '../../testing/harness/admin.js';
import { AUDIT_EVENT_TYPES, auditRows, dataOf, emittedType } from '../../testing/harness/auditEvents.js';
import type { Person } from '../../testing/harness/exchange.js';
import {
	ABSENT,
	APPLICATIONS,
	CAST,
	FUNDER,
	LIMITS,
	ORGANIZATION,
	RESOURCES,
	resourcesFixture,
	STUDY_A1,
} from '../../testing/fixtures/resources.js';
import { committedQuery, selectRows } from '../../testing/fixtures/database.js';
import { withHarness } from '../../testing/harness/harness.js';
import {
	highestPosition,
	inTurn,
	noticesAfter,
	policySnapshot,
	POLICY_TABLES,
	qualified,
} from '../../testing/harness/policy.js';
import { eventually } from '../../testing/harness/waiting.js';

const { resourceDetailsUpdate } = AUDIT_EVENT_TYPES;

const { resources } = POLICY_TABLES;

// The shared fixture with Ana, STUDY-A1's owner, also an accepted owner of STUDY-R1 (registered), and Cy
// holding a pending owner grant on it that they have not accepted, so they are no counted owner.
const FIXTURE = resourcesFixture({
	decisions: [{ decision: 'accepted', grant: 'anaOwnsR1' }],
	grants: {
		anaOwnsR1: { category: null, holder: { user: 'ana' }, resource: RESOURCES.r1, role: 'owner' },
		cyOwnsR1Unaccepted: { category: null, holder: { user: 'cy' }, resource: RESOURCES.r1, role: 'owner' },
	},
});

const harnessOptions = { applications: APPLICATIONS, fixture: FIXTURE } as const;

const NEW_DESCRIPTION = 'Échantillons « bruts », "cinq" stations d\'épuration';

const NEW_DISPLAY_NAME = 'Surveillance des eaux usées, Québec';

const NEW_FIELD_VALUE = 'Riverside "Example" Collective, Montréal';

// The events of a change to a resource's details, each with its severity and data.
const detailsEvents = async (
	client: pg.ClientBase,
): Promise<readonly { data: Readonly<Record<string, unknown>>; severity: unknown }[]> =>
	(await auditRows(client))
		.filter((row) => row.type === emittedType(resourceDetailsUpdate))
		.map((row) => ({ data: dataOf(row), severity: row.severity }));

// What an event of a change carries beyond the members every event carries.
const changeOf = ({ data }: { data: Readonly<Record<string, unknown>> }): Readonly<Record<string, unknown>> => ({
	...(Object.hasOwn(data, 'accessLevelAfter') ? { accessLevelAfter: data['accessLevelAfter'] } : {}),
	...(Object.hasOwn(data, 'accessLevelBefore') ? { accessLevelBefore: data['accessLevelBefore'] } : {}),
	changed: data['changed'],
	...(Object.hasOwn(data, 'curatorsReachStagedRecordsAfter')
		? { curatorsReachStagedRecordsAfter: data['curatorsReachStagedRecordsAfter'] }
		: {}),
	...(Object.hasOwn(data, 'curatorsReachStagedRecordsBefore')
		? { curatorsReachStagedRecordsBefore: data['curatorsReachStagedRecordsBefore'] }
		: {}),
	resourceId: data['resourceId'],
	result: data['result'],
});

// Sets whether a resource's curators reach its staged records at the database, as a change made by the
// system, since no operation turns it on.
const setCuratorsReach = async (client: pg.ClientBase, externalId: string, reach: boolean): Promise<void> => {
	await committedQuery(
		client,
		`UPDATE ${qualified(resources)} SET ${resources.columns.curatorsReachStagedRecords} = $1 WHERE ${resources.columns.externalId} = $2`,
		[reach, externalId],
	);
};

// What the database holds of whether each resource's curators reach its staged records, by externalId.
const storedCuratorsReach = async (client: pg.ClientBase): Promise<Readonly<Record<string, boolean>>> =>
	Object.fromEntries(
		(
			await selectRows<{ externalId: string; reach: boolean }>(
				client,
				`SELECT ${resources.columns.externalId} AS "externalId", ${resources.columns.curatorsReachStagedRecords} AS reach FROM ${qualified(resources)}`,
			)
		).map(({ externalId, reach }) => [externalId, reach]),
	);

const callerOf = (harness: Parameters<typeof personCaller>[0], person: Person): Promise<AdminCaller> =>
	personCaller(harness, person);

suite("updating a resource's details", () => {
	test("lets an administrator update a resource's display name, description and a field value, answering the resource as a read shows it", async () => {
		await withHarness(harnessOptions, async (harness) => {
			const administrator = await administratorCaller(harness);
			const before = await readResourceView(administrator, RESOURCES.a1);
			const seededAt = instantOf(before.updatedAt, 'updatedAt');
			// An update time kept to whole seconds advances only once the second has turned.
			const secondTurned = await eventually(async () => Date.now() >= seededAt + 1000, 5000);

			const answer = await updateResource(administrator, RESOURCES.a1, {
				description: NEW_DESCRIPTION,
				displayName: NEW_DISPLAY_NAME,
				fields: { [ORGANIZATION]: NEW_FIELD_VALUE },
			});
			const read = await readResource(administrator, RESOURCES.a1);
			const after = await readResourceView(administrator, RESOURCES.a1);

			assertSucceeded(answer, 'updating STUDY-A1');
			assert.ok(secondTurned, 'a second passes after the seeding');
			assert.equal(answer.status, 200);
			assert.deepEqual(answer.body, read.body);
			assert.equal(before.displayName, STUDY_A1.displayName);
			assert.equal(after.displayName, NEW_DISPLAY_NAME);
			assert.equal(after.description, NEW_DESCRIPTION);
			assert.equal(after.fields[ORGANIZATION], NEW_FIELD_VALUE);
			assert.equal(after.fields[FUNDER], STUDY_A1.funder);
			assert.ok(instantOf(after.updatedAt, 'updatedAt') > seededAt);
			assert.equal(after.registrantSubject, before.registrantSubject);
			assert.equal(after.registeredAt, before.registeredAt);
		});
	});

	test('leaves each member the update does not name as it was, and clears a description and a field value sent as null', async () => {
		await withHarness(harnessOptions, async (harness) => {
			const administrator = await administratorCaller(harness);

			assertSucceeded(
				await updateResource(administrator, RESOURCES.a1, { fields: { [ORGANIZATION]: NEW_FIELD_VALUE } }),
				'updating the organization alone',
			);
			const organizationOnly = await readResourceView(administrator, RESOURCES.a1);
			assertSucceeded(
				await updateResource(administrator, RESOURCES.a1, { description: null, fields: { [FUNDER]: null } }),
				'clearing the description and the funder',
			);
			const cleared = await readResourceView(administrator, RESOURCES.a1);

			assert.equal(organizationOnly.description, STUDY_A1.description);
			assert.equal(organizationOnly.displayName, STUDY_A1.displayName);
			assert.equal(organizationOnly.accessLevel, 'grant');
			assert.equal(organizationOnly.fields[FUNDER], STUDY_A1.funder);
			assert.equal(organizationOnly.fields[ORGANIZATION], NEW_FIELD_VALUE);
			assert.equal(cleared.description, null);
			assert.equal(cleared.displayName, STUDY_A1.displayName);
			assert.equal(cleared.accessLevel, 'grant');
			assert.deepEqual(cleared.fields, { [ORGANIZATION]: NEW_FIELD_VALUE });
		});
	});

	test('refuses an externalId in the update 422 memberNotSettable, writing nothing and renaming nothing', async () => {
		await withHarness(harnessOptions, async (harness) => {
			const administrator = await administratorCaller(harness);
			const before = await policySnapshot(harness.clients.migration);

			const renaming = await updateResource(
				administrator,
				RESOURCES.a1,
				{ description: NEW_DESCRIPTION },
				{ extraMembers: { externalId: 'STUDY-A2' } },
			);
			const unchanged = await policySnapshot(harness.clients.migration);
			const kept = await readResource(administrator, RESOURCES.a1);
			const renamed = await readResource(administrator, 'STUDY-A2');

			assertRuleBroken(renaming, 'an update naming another externalId', PROBLEMS.memberNotSettable.code);
			assert.deepEqual(unchanged, before);
			assertSucceeded(kept, 'reading STUDY-A1');
			assertNotFound(renamed, 'reading STUDY-A2', PROBLEMS.resourceNotFound.code);
		});
	});

	test('lets an administrator narrow STUDY-O1 from open to registered and STUDY-R1 from registered to grant', async () => {
		await withHarness(harnessOptions, async (harness) => {
			const administrator = await administratorCaller(harness);

			const answers = await inTurn(
				[
					[RESOURCES.o1, 'registered'],
					[RESOURCES.r1, 'grant'],
				] as const,
				([externalId, accessLevel]) => updateResource(administrator, externalId, { accessLevel }),
			);
			const levels = await inTurn(
				[RESOURCES.o1, RESOURCES.r1],
				async (externalId) => (await readResourceView(administrator, externalId)).accessLevel,
			);

			answers.forEach((answer, index) => assertSucceeded(answer, `narrowing ${index}`));
			assert.deepEqual(levels, ['registered', 'grant']);
		});
	});

	test('lets an owner narrow their resource from registered to grant', async () => {
		await withHarness(harnessOptions, async (harness) => {
			const owner = await callerOf(harness, CAST.owner);
			const administrator = await administratorCaller(harness);

			const answer = await updateResource(owner, RESOURCES.r1, { accessLevel: 'grant' });
			const after = await readResourceView(administrator, RESOURCES.r1);

			assertSucceeded(answer, "Ana's narrowing of STUDY-R1");
			assert.equal(after.accessLevel, 'grant');
		});
	});

	test('writes exactly one baseline notice for each change of the access level, and none for a change of details alone', async () => {
		await withHarness(harnessOptions, async (harness) => {
			const { migration } = harness.clients;
			const administrator = await administratorCaller(harness);
			const start = await highestPosition(migration);

			assertSucceeded(
				await updateResource(administrator, RESOURCES.a1, {
					description: NEW_DESCRIPTION,
					fields: { [ORGANIZATION]: NEW_FIELD_VALUE },
				}),
				'a change of details',
			);
			const afterDetails = await noticesAfter(migration, start);
			assertSucceeded(
				await updateResource(administrator, RESOURCES.o1, { accessLevel: 'registered' }),
				'a change of the access level',
			);
			const afterLevel = await noticesAfter(migration, start);
			assertSucceeded(
				await updateResource(administrator, RESOURCES.r1, {
					accessLevel: 'grant',
					description: NEW_DESCRIPTION,
				}),
				'a change of both',
			);
			const afterBoth = await noticesAfter(migration, start);

			assert.deepEqual(afterDetails, []);
			assert.deepEqual(
				afterLevel.map(({ kind }) => kind),
				['baseline'],
			);
			assert.deepEqual(
				afterBoth.map(({ kind }) => kind),
				['baseline', 'baseline'],
			);
			assert.equal(new Set(afterBoth.map(({ transaction }) => transaction)).size, 2);
		});
	});

	test('records a change of the access level as resource.detailsUpdate at critical, with the level before and after and the members changed', async () => {
		await withHarness(harnessOptions, async (harness) => {
			const administrator = await administratorCaller(harness);

			assertSucceeded(
				await updateResource(administrator, RESOURCES.o1, { accessLevel: 'grant' }),
				'narrowing STUDY-O1',
			);
			const events = await detailsEvents(harness.clients.migration);

			assert.equal(events.length, 1);
			assert.equal(events[0]?.severity, 'critical');
			assert.deepEqual(events[0] === undefined ? undefined : changeOf(events[0]), {
				accessLevelAfter: 'grant',
				accessLevelBefore: 'open',
				changed: ['accessLevel'],
				resourceId: RESOURCES.o1,
				result: 'succeeded',
			});
		});
	});

	test('records a change of details alone as resource.detailsUpdate at info, with the members changed and no access level', async () => {
		await withHarness(harnessOptions, async (harness) => {
			const administrator = await administratorCaller(harness);

			assertSucceeded(
				await updateResource(administrator, RESOURCES.a1, {
					description: NEW_DESCRIPTION,
					displayName: NEW_DISPLAY_NAME,
					fields: { [FUNDER]: null, [ORGANIZATION]: NEW_FIELD_VALUE },
				}),
				'a change of details',
			);
			const events = await detailsEvents(harness.clients.migration);

			assert.equal(events.length, 1);
			assert.equal(events[0]?.severity, 'info');
			assert.deepEqual(events[0] === undefined ? undefined : changeOf(events[0]), {
				changed: ['description', 'displayName', `fields.${FUNDER}`, `fields.${ORGANIZATION}`],
				resourceId: RESOURCES.a1,
				result: 'succeeded',
			});
		});
	});

	test('records one change of the access level and a detail together as a single resource.detailsUpdate at critical naming both, and holds none of the values sent', async () => {
		await withHarness(harnessOptions, async (harness) => {
			const administrator = await administratorCaller(harness);

			assertSucceeded(
				await updateResource(administrator, RESOURCES.r1, {
					accessLevel: 'grant',
					description: NEW_DESCRIPTION,
					displayName: NEW_DISPLAY_NAME,
					fields: { [ORGANIZATION]: NEW_FIELD_VALUE },
				}),
				'a change of the access level and of details',
			);
			const events = await detailsEvents(harness.clients.migration);
			const [event] = events;
			const serialized = events.map(({ data }) => JSON.stringify(data)).join('\n');

			assert.equal(events.length, 1);
			assert.equal(event?.severity, 'critical');
			assert.deepEqual(event === undefined ? undefined : changeOf(event), {
				accessLevelAfter: 'grant',
				accessLevelBefore: 'registered',
				changed: ['accessLevel', 'description', 'displayName', `fields.${ORGANIZATION}`],
				resourceId: RESOURCES.r1,
				result: 'succeeded',
			});
			[NEW_DESCRIPTION, NEW_DISPLAY_NAME, NEW_FIELD_VALUE].forEach((value) => {
				assert.ok(!serialized.includes(value), `the event holds ${value}`);
			});
		});
	});

	test('writes nothing, records nothing, keeps the update time and answers 200 for a patch changing nothing', async () => {
		await withHarness(harnessOptions, async (harness) => {
			const { migration } = harness.clients;
			const administrator = await administratorCaller(harness);
			const before = await readResourceView(administrator, RESOURCES.a1);
			const snapshot = await policySnapshot(migration);
			const start = await highestPosition(migration);
			const eventsBefore = (await auditRows(migration)).length;
			const patches: readonly ResourceUpdate[] = [
				{},
				{
					accessLevel: 'grant',
					description: STUDY_A1.description,
					displayName: STUDY_A1.displayName,
					fields: { [FUNDER]: STUDY_A1.funder, [ORGANIZATION]: STUDY_A1.organization },
				},
			];

			const answers = await inTurn(patches, (patch) => updateResource(administrator, RESOURCES.a1, patch));
			const clearing = await updateResource(administrator, RESOURCES.o1, { fields: { [FUNDER]: null } });

			answers.forEach((answer, index) => {
				assertSucceeded(answer, `patch ${index}`);
				assert.equal(answer.status, 200);
			});
			assertSucceeded(clearing, 'clearing a field the resource holds no value for');
			assert.equal(clearing.status, 200);
			assert.deepEqual(await policySnapshot(migration), snapshot);
			assert.deepEqual(await noticesAfter(migration, start), []);
			assert.equal((await auditRows(migration)).length, eventsBefore);
			assert.equal((await readResourceView(administrator, RESOURCES.a1)).updatedAt, before.updatedAt);
		});
	});

	test('refuses every widening, by an administrator and by an owner, 403 wideningNeedsConfirmation, changing nothing and recording the refusal', async () => {
		await withHarness(harnessOptions, async (harness) => {
			const { migration } = harness.clients;
			const widenings = [
				[RESOURCES.r1, 'open'],
				[RESOURCES.a1, 'registered'],
				[RESOURCES.a1, 'open'],
			] as const;
			const callers = [await administratorCaller(harness), await callerOf(harness, CAST.owner)];
			const snapshot = await policySnapshot(migration);
			const start = await highestPosition(migration);

			const refused = await inTurn(callers, (caller) =>
				inTurn(widenings, ([externalId, accessLevel]) => updateResource(caller, externalId, { accessLevel })),
			);
			const events = await detailsEvents(migration);

			refused.forEach((answers, caller) =>
				answers.forEach((answer, widening) =>
					assertForbidden(
						answer,
						`caller ${caller}, widening ${widening}`,
						PROBLEMS.wideningNeedsConfirmation.code,
					),
				),
			);
			assert.deepEqual(await policySnapshot(migration), snapshot);
			assert.deepEqual(await noticesAfter(migration, start), []);
			assert.deepEqual(
				events.map(({ data, severity }) => [severity, data['resourceId'], data['reason'], data['result']]),
				callers.flatMap(() =>
					widenings.map(([externalId]) => ['warning', externalId, 'wideningNeedsConfirmation', 'denied']),
				),
			);
		});
	});

	test('refuses turning on whether the curators reach the staged records, by an administrator and by an owner, 403 wideningNeedsConfirmation, writing nothing and recording the refusal', async () => {
		await withHarness(harnessOptions, async (harness) => {
			const { migration } = harness.clients;
			const callers = [await administratorCaller(harness), await callerOf(harness, CAST.owner)];
			const snapshot = await policySnapshot(migration);
			const stored = await storedCuratorsReach(migration);
			const start = await highestPosition(migration);

			const refused = await inTurn(callers, (caller) =>
				updateResource(caller, RESOURCES.r1, { curatorsReachStagedRecords: true }),
			);
			const events = await detailsEvents(migration);

			refused.forEach((answer, caller) =>
				assertForbidden(answer, `caller ${caller}`, PROBLEMS.wideningNeedsConfirmation.code),
			);
			assert.deepEqual(await policySnapshot(migration), snapshot);
			assert.deepEqual(await storedCuratorsReach(migration), stored);
			assert.equal(stored[RESOURCES.r1], false);
			assert.deepEqual(await noticesAfter(migration, start), []);
			assert.deepEqual(
				events.map(({ data, severity }) => [severity, data['resourceId'], data['reason'], data['result']]),
				callers.map(() => ['warning', RESOURCES.r1, 'wideningNeedsConfirmation', 'denied']),
			);
		});
	});

	test('turns off whether the curators reach the staged records, answering 200 with it off, recording resource.detailsUpdate at critical with its value before and after, and writing one baseline notice', async () => {
		await withHarness(harnessOptions, async (harness) => {
			const { migration } = harness.clients;
			const administrator = await administratorCaller(harness);
			await setCuratorsReach(migration, RESOURCES.r1, true);
			const before = await readResourceView(administrator, RESOURCES.r1);
			const start = await highestPosition(migration);

			const answer = await updateResource(administrator, RESOURCES.r1, { curatorsReachStagedRecords: false });
			const after = await readResourceView(administrator, RESOURCES.r1);
			const events = await detailsEvents(migration);
			const notices = await noticesAfter(migration, start);

			assertSucceeded(answer, 'turning it off on STUDY-R1');
			assert.equal(answer.status, 200);
			assert.equal(before.curatorsReachStagedRecords, true);
			assert.equal(after.curatorsReachStagedRecords, false);
			assert.deepEqual(answer.body, (await readResource(administrator, RESOURCES.r1)).body);
			assert.equal(events.length, 1);
			assert.equal(events[0]?.severity, 'critical');
			assert.deepEqual(events[0] === undefined ? undefined : changeOf(events[0]), {
				changed: ['curatorsReachStagedRecords'],
				curatorsReachStagedRecordsAfter: false,
				curatorsReachStagedRecordsBefore: true,
				resourceId: RESOURCES.r1,
				result: 'succeeded',
			});
			assert.deepEqual(
				notices.map(({ kind }) => kind),
				['baseline'],
			);
		});
	});

	test('lets an owner turn off whether the curators reach the staged records, and names it among the members changed beside a detail', async () => {
		await withHarness(harnessOptions, async (harness) => {
			const { migration } = harness.clients;
			const owner = await callerOf(harness, CAST.owner);
			await setCuratorsReach(migration, RESOURCES.r1, true);

			const answer = await updateResource(owner, RESOURCES.r1, {
				curatorsReachStagedRecords: false,
				description: NEW_DESCRIPTION,
			});
			const [event] = await detailsEvents(migration);

			assertSucceeded(answer, "Ana's update of STUDY-R1");
			assert.equal(event?.severity, 'critical');
			assert.deepEqual(event === undefined ? undefined : changeOf(event), {
				changed: ['curatorsReachStagedRecords', 'description'],
				curatorsReachStagedRecordsAfter: false,
				curatorsReachStagedRecordsBefore: true,
				resourceId: RESOURCES.r1,
				result: 'succeeded',
			});
		});
	});

	test('changes nothing, records nothing and answers 200 for whether the curators reach the staged records sent as the value held, off or on', async () => {
		await withHarness(harnessOptions, async (harness) => {
			const { migration } = harness.clients;
			const administrator = await administratorCaller(harness);
			await setCuratorsReach(migration, RESOURCES.r1, true);
			const before = await readResourceView(administrator, RESOURCES.r1);
			const snapshot = await policySnapshot(migration);
			const stored = await storedCuratorsReach(migration);
			const start = await highestPosition(migration);
			const eventsBefore = (await auditRows(migration)).length;

			const answers = await inTurn(
				[
					[RESOURCES.a1, false],
					[RESOURCES.r1, true],
				] as const,
				([externalId, curatorsReachStagedRecords]) =>
					updateResource(administrator, externalId, { curatorsReachStagedRecords }),
			);

			answers.forEach((answer, index) => {
				assertSucceeded(answer, `patch ${index}`);
				assert.equal(answer.status, 200);
			});
			assert.deepEqual(await policySnapshot(migration), snapshot);
			assert.deepEqual(await storedCuratorsReach(migration), stored);
			assert.deepEqual(await noticesAfter(migration, start), []);
			assert.equal((await auditRows(migration)).length, eventsBefore);
			assert.equal((await readResourceView(administrator, RESOURCES.r1)).updatedAt, before.updatedAt);
		});
	});

	test('refuses whole a request carrying a widening whatever else it narrows, writing nothing', async () => {
		await withHarness(harnessOptions, async (harness) => {
			const { migration } = harness.clients;
			const administrator = await administratorCaller(harness);
			await setCuratorsReach(migration, RESOURCES.r1, true);
			const snapshot = await policySnapshot(migration);
			const stored = await storedCuratorsReach(migration);
			const start = await highestPosition(migration);
			// STUDY-R1 holds the setting on: widening its access level while turning the setting off. STUDY-O1
			// holds it off: narrowing its access level while turning the setting on.
			const updates: readonly (readonly [string, ResourceUpdate])[] = [
				[RESOURCES.r1, { accessLevel: 'open', curatorsReachStagedRecords: false }],
				[RESOURCES.o1, { accessLevel: 'grant', curatorsReachStagedRecords: true }],
			];

			const refused = await inTurn(updates, ([externalId, update]) =>
				updateResource(administrator, externalId, { ...update, description: NEW_DESCRIPTION }),
			);
			const events = await detailsEvents(migration);

			refused.forEach((answer, index) =>
				assertForbidden(answer, `update ${index}`, PROBLEMS.wideningNeedsConfirmation.code),
			);
			assert.deepEqual(await policySnapshot(migration), snapshot);
			assert.deepEqual(await storedCuratorsReach(migration), stored);
			assert.deepEqual(await noticesAfter(migration, start), []);
			assert.deepEqual(
				events.map(({ data, severity }) => [severity, data['reason'], data['result']]),
				updates.map(() => ['warning', 'wideningNeedsConfirmation', 'denied']),
			);
		});
	});

	test('refuses a principal who may see the resource and holds no authority on it 403 noAuthorityOnResource, changing nothing', async () => {
		await withHarness(harnessOptions, async (harness) => {
			const { migration } = harness.clients;
			const seeing: readonly (readonly [Person, string])[] = [
				[CAST.holder, RESOURCES.a1],
				[CAST.curator, RESOURCES.a1],
				[CAST.outsider, RESOURCES.o1],
				[CAST.otherOwner, RESOURCES.o1],
				[CAST.outsider, RESOURCES.r1],
			];
			const updates: readonly ResourceUpdate[] = [
				{ description: 'Changed by a reader, « sans droit »' },
				{ accessLevel: 'grant' },
			];
			const before = await policySnapshot(migration);

			const refused = await inTurn(seeing, async ([person, externalId]) => {
				const caller = await callerOf(harness, person);
				return inTurn(updates, (update) => updateResource(caller, externalId, update));
			});
			const events = await detailsEvents(migration);

			refused.forEach((answers, index) =>
				answers.forEach((answer, attempt) =>
					assertForbidden(
						answer,
						`principal ${index}, update ${attempt}`,
						PROBLEMS.noAuthorityOnResource.code,
					),
				),
			);
			assert.deepEqual(await policySnapshot(migration), before);
			assert.deepEqual(
				events.map(({ data, severity }) => [severity, data['reason']]),
				refused.flatMap((answers) => answers.map(() => ['warning', 'noAuthorityOnResource'])),
			);
		});
	});

	test('answers an update by a principal who may not see the resource exactly as for one that does not exist, recording the refusal for what it was', async () => {
		await withHarness(harnessOptions, async (harness) => {
			const { migration } = harness.clients;
			const update: ResourceUpdate = { description: 'Changed by a stranger, « sans droit »' };
			const before = await policySnapshot(migration);

			const pairs = await inTurn([CAST.owner, CAST.curator, CAST.outsider], async (person) => {
				const caller = await callerOf(harness, person);
				return {
					absent: await updateResource(caller, ABSENT, update),
					held: await updateResource(caller, RESOURCES.b2, update),
				};
			});
			const events = await detailsEvents(migration);
			const unchanged = await policySnapshot(migration);
			const byOwner = await updateResource(await callerOf(harness, CAST.otherOwner), RESOURCES.b2, {
				description: 'Changed by its owner',
			});

			pairs.forEach(({ absent, held }, index) => {
				assertNotFound(absent, `principal ${index}, absent`, PROBLEMS.resourceNotFound.code);
				assertNotFound(held, `principal ${index}, held`, PROBLEMS.resourceNotFound.code);
				assert.deepEqual(comparableRefusal(held), comparableRefusal(absent), `principal ${index}`);
			});
			assert.deepEqual(unchanged, before);
			assert.deepEqual(
				events.map(({ data }) => [data['resourceId'] ?? null, data['reason']]),
				pairs.flatMap(() => [
					[null, 'resourceNotFound'],
					[RESOURCES.b2, 'noAuthorityOnResource'],
				]),
			);
			assertSucceeded(byOwner, "Dana's update of STUDY-B2");
		});
	});

	test('refuses a field the store does not define 422 unknownResourceField, changing nothing of what else the update names', async () => {
		await withHarness(harnessOptions, async (harness) => {
			const administrator = await administratorCaller(harness);
			const before = await policySnapshot(harness.clients.migration);

			const refused = await inTurn(
				[
					{ fields: { programme: NEW_FIELD_VALUE } },
					{ description: NEW_DESCRIPTION, fields: { [ORGANIZATION]: NEW_FIELD_VALUE, programme: null } },
				] satisfies readonly ResourceUpdate[],
				(update) => updateResource(administrator, RESOURCES.a1, update),
			);

			refused.forEach((answer, index) =>
				assertRuleBroken(answer, `update ${index}`, PROBLEMS.unknownResourceField.code),
			);
			assert.deepEqual(await policySnapshot(harness.clients.migration), before);
			assert.deepEqual(
				(await detailsEvents(harness.clients.migration)).map(({ data, severity }) => [
					severity,
					data['reason'],
					data['resourceId'],
				]),
				refused.map(() => ['warning', 'unknownResourceField', RESOURCES.a1]),
			);
		});
	});

	test("refuses registration's rules 422, writing nothing", async () => {
		await withHarness(harnessOptions, async (harness) => {
			const administrator = await administratorCaller(harness);
			const before = await policySnapshot(harness.clients.migration);
			const cases: readonly {
				code: ProblemCode<422>;
				extraMembers?: Readonly<Record<string, unknown>>;
				update: ResourceUpdate;
			}[] = [
				{ code: PROBLEMS.displayNameBlank.code, update: { displayName: '   ' } },
				{ code: PROBLEMS.displayNameBlank.code, extraMembers: { displayName: null }, update: {} },
				{ code: PROBLEMS.displayNameTooLong.code, update: { displayName: 'D'.repeat(LIMITS.displayName + 1) } },
				{ code: PROBLEMS.descriptionTooLong.code, update: { description: 'd'.repeat(LIMITS.description + 1) } },
				{ code: PROBLEMS.unknownAccessLevel.code, extraMembers: { accessLevel: 'public' }, update: {} },
				{ code: PROBLEMS.unknownAccessLevel.code, extraMembers: { accessLevel: null }, update: {} },
			];

			const refused = await inTurn(cases, async ({ code, extraMembers, update }) => ({
				answer: await updateResource(administrator, RESOURCES.a1, update, { extraMembers: extraMembers ?? {} }),
				code,
			}));

			refused.forEach(({ answer, code }, index) => assertRuleBroken(answer, `update ${index}`, code));
			assert.deepEqual(await policySnapshot(harness.clients.migration), before);
		});
	});

	test('lets an administrator update a retired resource, and answers its former owner 404 as for a resource that does not exist', async () => {
		await withHarness(harnessOptions, async (harness) => {
			const administrator = await administratorCaller(harness);
			const owner = await callerOf(harness, CAST.owner);
			assertSucceeded(await retireResource(administrator, RESOURCES.r1), 'retiring STUDY-R1');

			const byAdministrator = await updateResource(administrator, RESOURCES.r1, {
				description: NEW_DESCRIPTION,
			});
			const byOwner = await updateResource(owner, RESOURCES.r1, { description: 'Changed by a former owner' });
			const absent = await updateResource(owner, ABSENT, { description: 'Changed by a former owner' });
			const after = await readResourceView(administrator, RESOURCES.r1);

			assertSucceeded(byAdministrator, "an administrator's update of the retired STUDY-R1");
			assertNotFound(byOwner, "the former owner's update", PROBLEMS.resourceNotFound.code);
			assert.deepEqual(comparableRefusal(byOwner), comparableRefusal(absent));
			assert.equal(after.retired, true);
			assert.equal(after.description, NEW_DESCRIPTION);
		});
	});
});
