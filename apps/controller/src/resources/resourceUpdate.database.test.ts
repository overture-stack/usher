import assert from 'node:assert/strict';
import { suite, test } from 'node:test';

import type pg from 'pg';

import {
	type AdminCaller,
	administratorCaller,
	assertForbidden,
	assertNotFound,
	assertRefused,
	assertRuleBroken,
	assertSucceeded,
	bodyObjectOf,
	comparableRefusal,
	instantOf,
	personCaller,
	PROBLEMS,
	type ProblemCode,
	readResource,
	readResourceView,
	revokeGrant,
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
	userIdOf,
	inTurn,
	noticesAfter,
	policySnapshot,
	POLICY_TABLES,
	qualified,
} from '../../testing/harness/policy.js';
import { eventually } from '../../testing/harness/waiting.js';
import { WIDENING_LAPSE_DAYS } from './wideningRequest.js';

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

const NEW_DETAIL_VALUE = 'Riverside "Example" Collective, Montréal';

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
	test("lets an administrator update a resource's display name, description and a detail value, answering the resource as a read shows it", async () => {
		await withHarness(harnessOptions, async (harness) => {
			const administrator = await administratorCaller(harness);
			const before = await readResourceView(administrator, RESOURCES.a1);
			const seededAt = instantOf(before.updatedAt, 'updatedAt');
			// An update time kept to whole seconds advances only once the second has turned.
			const secondTurned = await eventually(async () => Date.now() >= seededAt + 1000, 5000);

			const answer = await updateResource(administrator, RESOURCES.a1, {
				description: NEW_DESCRIPTION,
				displayName: NEW_DISPLAY_NAME,
				details: { [ORGANIZATION]: NEW_DETAIL_VALUE },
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
			assert.equal(after.details[ORGANIZATION], NEW_DETAIL_VALUE);
			assert.equal(after.details[FUNDER], STUDY_A1.funder);
			assert.ok(instantOf(after.updatedAt, 'updatedAt') > seededAt);
			assert.equal(after.registrantSubject, before.registrantSubject);
			assert.equal(after.registeredAt, before.registeredAt);
		});
	});

	test('leaves each member the update does not name as it was, and clears a description and a detail value sent as null', async () => {
		await withHarness(harnessOptions, async (harness) => {
			const administrator = await administratorCaller(harness);

			assertSucceeded(
				await updateResource(administrator, RESOURCES.a1, { details: { [ORGANIZATION]: NEW_DETAIL_VALUE } }),
				'updating the organization alone',
			);
			const organizationOnly = await readResourceView(administrator, RESOURCES.a1);
			assertSucceeded(
				await updateResource(administrator, RESOURCES.a1, { description: null, details: { [FUNDER]: null } }),
				'clearing the description and the funder',
			);
			const cleared = await readResourceView(administrator, RESOURCES.a1);

			assert.equal(organizationOnly.description, STUDY_A1.description);
			assert.equal(organizationOnly.displayName, STUDY_A1.displayName);
			assert.equal(organizationOnly.accessLevel, 'grant');
			assert.equal(organizationOnly.details[FUNDER], STUDY_A1.funder);
			assert.equal(organizationOnly.details[ORGANIZATION], NEW_DETAIL_VALUE);
			assert.equal(cleared.description, null);
			assert.equal(cleared.displayName, STUDY_A1.displayName);
			assert.equal(cleared.accessLevel, 'grant');
			assert.deepEqual(cleared.details, { [ORGANIZATION]: NEW_DETAIL_VALUE });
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
					details: { [ORGANIZATION]: NEW_DETAIL_VALUE },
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
					details: { [FUNDER]: null, [ORGANIZATION]: NEW_DETAIL_VALUE },
				}),
				'a change of details',
			);
			const events = await detailsEvents(harness.clients.migration);

			assert.equal(events.length, 1);
			assert.equal(events[0]?.severity, 'info');
			assert.deepEqual(events[0] === undefined ? undefined : changeOf(events[0]), {
				changed: ['description', `details.${FUNDER}`, `details.${ORGANIZATION}`, 'displayName'],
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
					details: { [ORGANIZATION]: NEW_DETAIL_VALUE },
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
				changed: ['accessLevel', 'description', `details.${ORGANIZATION}`, 'displayName'],
				resourceId: RESOURCES.r1,
				result: 'succeeded',
			});
			[NEW_DESCRIPTION, NEW_DISPLAY_NAME, NEW_DETAIL_VALUE].forEach((value) => {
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
					details: { [FUNDER]: STUDY_A1.funder, [ORGANIZATION]: STUDY_A1.organization },
				},
			];

			const answers = await inTurn(patches, (patch) => updateResource(administrator, RESOURCES.a1, patch));
			const clearing = await updateResource(administrator, RESOURCES.o1, { details: { [FUNDER]: null } });

			answers.forEach((answer, index) => {
				assertSucceeded(answer, `patch ${index}`);
				assert.equal(answer.status, 200);
			});
			assertSucceeded(clearing, 'clearing a detail the resource holds no value for');
			assert.equal(clearing.status, 200);
			assert.deepEqual(await policySnapshot(migration), snapshot);
			assert.deepEqual(await noticesAfter(migration, start), []);
			assert.equal((await auditRows(migration)).length, eventsBefore);
			assert.equal((await readResourceView(administrator, RESOURCES.a1)).updatedAt, before.updatedAt);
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

	test('refuses a detail the store does not define 422 unknownResourceDetail, changing nothing of what else the update names', async () => {
		await withHarness(harnessOptions, async (harness) => {
			const administrator = await administratorCaller(harness);
			const before = await policySnapshot(harness.clients.migration);

			const refused = await inTurn(
				[
					{ details: { programme: NEW_DETAIL_VALUE } },
					{ description: NEW_DESCRIPTION, details: { [ORGANIZATION]: NEW_DETAIL_VALUE, programme: null } },
				] satisfies readonly ResourceUpdate[],
				(update) => updateResource(administrator, RESOURCES.a1, update),
			);

			refused.forEach((answer, index) =>
				assertRuleBroken(answer, `update ${index}`, PROBLEMS.unknownResourceDetail.code),
			);
			assert.deepEqual(await policySnapshot(harness.clients.migration), before);
			assert.deepEqual(
				(await detailsEvents(harness.clients.migration)).map(({ data, severity }) => [
					severity,
					data['reason'],
					data['resourceId'],
				]),
				refused.map(() => ['warning', 'unknownResourceDetail', RESOURCES.a1]),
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

	test('refuses an administrator widening a retired resource 409 wideningOfRetiredResource, writing no widening request, leaving it unchanged and recording the refusal at warning, and still lets the same administrator narrow it', async () => {
		await withHarness(harnessOptions, async (harness) => {
			const { migration } = harness.clients;
			const administrator = await administratorCaller(harness);
			assertSucceeded(await retireResource(administrator, RESOURCES.r1), 'retiring STUDY-R1');
			const before = await readResourceView(administrator, RESOURCES.r1);
			const snapshot = await policySnapshot(migration);

			const widening = await updateResource(administrator, RESOURCES.r1, { accessLevel: 'open' });
			const events = await detailsEvents(migration);
			const after = await readResourceView(administrator, RESOURCES.r1);

			assertRefused(widening, PROBLEMS.wideningOfRetiredResource, 'widening STUDY-R1 after its retirement');
			assert.deepEqual(after, before);
			assert.deepEqual(await policySnapshot(migration), snapshot);
			assert.deepEqual(await wideningRowsOf(migration), []);
			assert.deepEqual(
				events.map(({ data, severity }) => [severity, data['resourceId'], data['reason'], data['result']]),
				[['warning', RESOURCES.r1, 'wideningOfRetiredResource', 'denied']],
			);

			const narrowing = await updateResource(administrator, RESOURCES.r1, { accessLevel: 'grant' });

			assertSucceeded(narrowing, 'narrowing STUDY-R1 after its retirement');
			assert.equal((await readResourceView(administrator, RESOURCES.r1)).accessLevel, 'grant');
		});
	});
});

const DAY_MS = 86_400_000;

// Ana and Dana both own STUDY-A1 by accepted grants, so a counted owner remains when Ana's grant is revoked.
const TWO_OWNERS_OF_A1 = resourcesFixture({
	decisions: [{ decision: 'accepted', grant: 'danaOwnsA1' }],
	grants: {
		danaOwnsA1: { category: null, holder: { user: 'dana' }, resource: RESOURCES.a1, role: 'owner' },
	},
});

// A widening request as its row holds it, with its resource's externalId, its outcome and its closing.
interface WideningRow {
	accessAfter: string | null;
	accessBefore: string | null;
	closed: boolean;
	closedBy: string | null;
	curatorsAfter: boolean | null;
	curatorsBefore: boolean | null;
	id: string;
	outcome: string | null;
	requestedBy: string;
	resource: string;
}

const wideningRowsOf = (client: pg.ClientBase): Promise<readonly WideningRow[]> =>
	selectRows<WideningRow>(
		client,
		`SELECT request.id::text AS id, request.requested_by::text AS "requestedBy", resource.external_id AS resource,
            request.base_tier_before AS "accessBefore", request.base_tier_after AS "accessAfter",
            request.curators_reach_staged_records_before AS "curatorsBefore",
            request.curators_reach_staged_records_after AS "curatorsAfter",
            request.outcome, request.closed_by::text AS "closedBy", request.closed_at IS NOT NULL AS closed
       FROM ${qualified(POLICY_TABLES.wideningRequests)} request
       JOIN ${qualified(POLICY_TABLES.resources)} resource ON resource.id = request.resource_id
      ORDER BY request.requested_at, request.id`,
	);

// The events recording an asked widening, each with its severity and data.
const wideningEvents = async (
	client: pg.ClientBase,
): Promise<readonly { data: Readonly<Record<string, unknown>>; severity: unknown }[]> =>
	(await auditRows(client))
		.filter((row) => row.type === emittedType(AUDIT_EVENT_TYPES.resourceWideningRequest))
		.map((row) => ({ data: dataOf(row), severity: row.severity }));

// A clock standing still until advanced, so an instant a millisecond short of a lapse is exactly that instant.
const steppedClock = (): { advance: (milliseconds: number) => void; clock: { now: () => number } } => {
	const state = { instant: Date.now() };
	return {
		advance: (milliseconds) => {
			state.instant += milliseconds;
		},
		clock: { now: () => state.instant },
	};
};

// The owner's management token, minted on the stepped clock the Controller runs on: issued at its instant and expiring
// within the lifetime the Controller accepts.
const ownerOn = (
	harness: Parameters<typeof personCaller>[0],
	clock: ReturnType<typeof steppedClock>,
): Promise<AdminCaller> => {
	const issuedAt = Math.floor(clock.clock.now() / 1000);
	return personCaller(harness, CAST.owner, { mint: { claims: { exp: issuedAt + 300, iat: issuedAt } } });
};

// The id of the owner grant a person holds on a resource, unrevoked, as the store holds it.
const ownerGrantIdOf = async (client: pg.ClientBase, subject: string, externalId: string): Promise<string> => {
	const [row] = await selectRows<{ id: string }>(
		client,
		`SELECT grant_row.id::text AS id FROM ${qualified(POLICY_TABLES.grants)} grant_row
          JOIN ${qualified(POLICY_TABLES.userIdentities)} identity ON identity.user_id = grant_row.holder_user_id
          JOIN ${qualified(POLICY_TABLES.roles)} role ON role.id = grant_row.role_id
          JOIN ${qualified(POLICY_TABLES.resources)} resource ON resource.id = grant_row.resource_id
         WHERE identity.idp_subject_id = $1 AND resource.external_id = $2 AND role.name = 'owner'
           AND grant_row.revoked_at IS NULL`,
		[subject, externalId],
	);
	if (row === undefined) {
		throw new Error(`no owner grant of ${externalId} held by the person named`);
	}
	return row.id;
};

suite("asking to widen a resource's access", () => {
	test('asks for a widening of the access level by an owner: answers 202 with a pending request naming both levels, leaves the resource as it was, writes no notice, and records resource.wideningRequest at info', async () => {
		await withHarness(harnessOptions, async (harness) => {
			const { migration } = harness.clients;
			const owner = await callerOf(harness, CAST.owner);
			const before = await readResourceView(owner, RESOURCES.a1);
			const start = await highestPosition(migration);

			const answer = await updateResource(owner, RESOURCES.a1, { accessLevel: 'open' });
			const after = await readResourceView(owner, RESOURCES.a1);
			const requests = await wideningRowsOf(migration);
			const events = await wideningEvents(migration);

			assertSucceeded(answer, 'asking to widen STUDY-A1');
			assert.equal(answer.status, 202);
			const body = bodyObjectOf(answer, 'the asked widening');
			assert.deepEqual(
				[
					body['kind'],
					body['state'],
					body['accessLevel'],
					body['curatorsReachStagedRecords'],
					body['resource'],
				],
				['wideningRequest', 'pending', { after: 'open', before: 'grant' }, null, RESOURCES.a1],
			);
			assert.deepEqual(after, before);
			assert.deepEqual(
				requests.map(
					({ accessAfter, accessBefore, closed, curatorsAfter, curatorsBefore, requestedBy, resource }) => [
						resource,
						accessBefore,
						accessAfter,
						curatorsBefore,
						curatorsAfter,
						closed,
						requestedBy,
					],
				),
				[[RESOURCES.a1, 'grant', 'open', null, null, false, await userIdOf(migration, CAST.owner.subject)]],
			);
			assert.deepEqual(await noticesAfter(migration, start), []);
			assert.deepEqual(await detailsEvents(migration), []);
			assert.deepEqual(
				events.map(({ data, severity }) => [
					severity,
					data['resourceId'],
					data['accessLevelBefore'],
					data['accessLevelAfter'],
					data['wideningRequestId'] === requests[0]?.id,
					data['result'],
				]),
				[['info', RESOURCES.a1, 'grant', 'open', true, 'succeeded']],
			);
		});
	});

	test('asks for a widening of whether the curators reach the staged records by an owner: answers 202 with the pair off and on, leaving the resource as it was', async () => {
		await withHarness(harnessOptions, async (harness) => {
			const { migration } = harness.clients;
			const owner = await callerOf(harness, CAST.owner);
			const before = await readResourceView(owner, RESOURCES.r1);

			const answer = await updateResource(owner, RESOURCES.r1, { curatorsReachStagedRecords: true });
			const after = await readResourceView(owner, RESOURCES.r1);
			const requests = await wideningRowsOf(migration);

			assertSucceeded(answer, 'asking to widen STUDY-R1');
			assert.equal(answer.status, 202);
			assert.deepEqual(bodyObjectOf(answer, 'the asked widening')['curatorsReachStagedRecords'], {
				after: true,
				before: false,
			});
			assert.deepEqual(after, before);
			assert.deepEqual(
				requests.map(({ accessAfter, accessBefore, curatorsAfter, curatorsBefore, resource }) => [
					resource,
					accessBefore,
					accessAfter,
					curatorsBefore,
					curatorsAfter,
				]),
				[[RESOURCES.r1, null, null, false, true]],
			);
		});
	});

	test('asks for one request holding both pairs when the access level and whether the curators reach the staged records widen together', async () => {
		await withHarness(harnessOptions, async (harness) => {
			const { migration } = harness.clients;
			const owner = await callerOf(harness, CAST.owner);

			const answer = await updateResource(owner, RESOURCES.r1, {
				accessLevel: 'open',
				curatorsReachStagedRecords: true,
			});
			const requests = await wideningRowsOf(migration);

			assertSucceeded(answer, 'asking to widen STUDY-R1 twice over');
			assert.equal(answer.status, 202);
			const body = bodyObjectOf(answer, 'the asked widening');
			assert.deepEqual(
				[body['accessLevel'], body['curatorsReachStagedRecords']],
				[
					{ after: 'open', before: 'registered' },
					{ after: true, before: false },
				],
			);
			assert.deepEqual(
				requests.map(({ accessAfter, accessBefore, curatorsAfter, curatorsBefore }) => [
					accessBefore,
					accessAfter,
					curatorsBefore,
					curatorsAfter,
				]),
				[['registered', 'open', false, true]],
			);
		});
	});

	test('refuses a widening sent with another change 422 wideningNotAlone, writing nothing and recording resource.detailsUpdate at warning, whether the other change is a description, a detail value or the other member narrowing', async () => {
		await withHarness(harnessOptions, async (harness) => {
			const { migration } = harness.clients;
			const administrator = await administratorCaller(harness);
			await setCuratorsReach(migration, RESOURCES.r1, true);
			const snapshot = await policySnapshot(migration);
			const stored = await storedCuratorsReach(migration);
			const start = await highestPosition(migration);
			// Each widens the access level or turns the curators' reach on, and changes another member too.
			const updates: readonly (readonly [string, ResourceUpdate])[] = [
				[RESOURCES.a1, { accessLevel: 'open', description: NEW_DESCRIPTION }],
				[RESOURCES.a1, { accessLevel: 'open', details: { [ORGANIZATION]: NEW_DETAIL_VALUE } }],
				[RESOURCES.r1, { accessLevel: 'open', curatorsReachStagedRecords: false }],
				[RESOURCES.o1, { accessLevel: 'registered', curatorsReachStagedRecords: true }],
			];

			const refused = await inTurn(updates, ([externalId, update]) =>
				updateResource(administrator, externalId, update),
			);
			const events = await detailsEvents(migration);

			refused.forEach((answer, index) => assertRefused(answer, PROBLEMS.wideningNotAlone, `update ${index}`));
			assert.deepEqual(await policySnapshot(migration), snapshot);
			assert.deepEqual(await storedCuratorsReach(migration), stored);
			assert.deepEqual(await noticesAfter(migration, start), []);
			assert.deepEqual(await wideningRowsOf(migration), []);
			assert.deepEqual(
				events.map(({ data, severity }) => [severity, data['resourceId'], data['reason'], data['result']]),
				[
					['warning', RESOURCES.a1, 'wideningNotAlone', 'denied'],
					['warning', RESOURCES.a1, 'wideningNotAlone', 'denied'],
					['warning', RESOURCES.r1, 'wideningNotAlone', 'denied'],
					['warning', RESOURCES.o1, 'wideningNotAlone', 'denied'],
				],
			);
		});
	});

	test('does not count a member sent with the value it holds as another change, so the widening alone is asked for', async () => {
		await withHarness(harnessOptions, async (harness) => {
			const { migration } = harness.clients;
			const owner = await callerOf(harness, CAST.owner);

			const answer = await updateResource(owner, RESOURCES.a1, {
				accessLevel: 'open',
				description: STUDY_A1.description,
				displayName: STUDY_A1.displayName,
			});

			assertSucceeded(answer, 'asking to widen STUDY-A1 with its own description sent');
			assert.equal(answer.status, 202);
			assert.equal((await wideningRowsOf(migration)).length, 1);
			assert.deepEqual(await detailsEvents(migration), []);
		});
	});

	test('refuses a second ask while a widening is pending 409 wideningPending, leaving the first open', async () => {
		await withHarness(harnessOptions, async (harness) => {
			const { migration } = harness.clients;
			const owner = await callerOf(harness, CAST.owner);
			assertSucceeded(await updateResource(owner, RESOURCES.a1, { accessLevel: 'open' }), 'the first ask');

			const second = await updateResource(owner, RESOURCES.a1, { accessLevel: 'open' });

			assertRefused(second, PROBLEMS.wideningPending, 'a second ask');
			assert.deepEqual(
				(await wideningRowsOf(migration)).map(({ outcome }) => outcome),
				[null],
			);
		});
	});

	test('keeps a pending widening open one millisecond before its lapse, refusing a second ask 409 wideningPending', async () => {
		const clock = steppedClock();
		await withHarness({ ...harnessOptions, configuration: { clock: clock.clock } }, async (harness) => {
			const { migration } = harness.clients;
			assertSucceeded(
				await updateResource(await ownerOn(harness, clock), RESOURCES.a1, { accessLevel: 'open' }),
				'the first ask',
			);
			clock.advance(WIDENING_LAPSE_DAYS * DAY_MS - 1);

			const second = await updateResource(await ownerOn(harness, clock), RESOURCES.a1, {
				accessLevel: 'open',
			});

			assertRefused(second, PROBLEMS.wideningPending, 'a second ask one millisecond before the lapse');
			assert.deepEqual(
				(await wideningRowsOf(migration)).map(({ closed }) => closed),
				[false],
			);
		});
	});

	test('closes a pending widening as lapsed at exactly its lapse, and writes the new request, the event naming the closed one and its outcome', async () => {
		const clock = steppedClock();
		await withHarness({ ...harnessOptions, configuration: { clock: clock.clock } }, async (harness) => {
			const { migration } = harness.clients;
			assertSucceeded(
				await updateResource(await ownerOn(harness, clock), RESOURCES.a1, { accessLevel: 'open' }),
				'the first ask',
			);
			clock.advance(WIDENING_LAPSE_DAYS * DAY_MS);

			const answer = await updateResource(await ownerOn(harness, clock), RESOURCES.a1, {
				accessLevel: 'open',
			});
			const requests = await wideningRowsOf(migration);
			const events = await wideningEvents(migration);

			assertSucceeded(answer, 'the ask after the lapse');
			assert.equal(answer.status, 202);
			assert.deepEqual(
				requests.map(({ closed, closedBy, outcome }) => [outcome, closed, closedBy]),
				[
					['lapsed', true, null],
					[null, false, null],
				],
			);
			assert.deepEqual(
				events.map(({ data }) => [data['closedWideningRequestId'], data['closedWideningRequestOutcome']]),
				[
					[undefined, undefined],
					[requests[0]?.id, 'lapsed'],
				],
			);
		});
	});

	test('closes a pending widening as askerLostStanding once its asker loses their owner grant, and writes the new request', async () => {
		await withHarness({ applications: APPLICATIONS, fixture: TWO_OWNERS_OF_A1 }, async (harness) => {
			const { migration } = harness.clients;
			const administrator = await administratorCaller(harness);
			assertSucceeded(
				await updateResource(await callerOf(harness, CAST.owner), RESOURCES.a1, { accessLevel: 'open' }),
				'the first ask',
			);
			assertSucceeded(
				await revokeGrant(administrator, await ownerGrantIdOf(migration, CAST.owner.subject, RESOURCES.a1)),
				'revoking the asker owner grant',
			);

			const answer = await updateResource(administrator, RESOURCES.a1, { accessLevel: 'open' });
			const requests = await wideningRowsOf(migration);
			const events = await wideningEvents(migration);

			assertSucceeded(answer, 'the ask after the asker lost standing');
			assert.equal(answer.status, 202);
			assert.deepEqual(
				requests.map(({ closed, closedBy, outcome }) => [outcome, closed, closedBy]),
				[
					['askerLostStanding', true, null],
					[null, false, null],
				],
			);
			assert.equal(events[1]?.data['closedWideningRequestOutcome'], 'askerLostStanding');
		});
	});

	test('lets an administrator widen a resource with no counted owner as its only live administrator at once, writing the change and recording it as confirmed by nobody else', async () => {
		await withHarness(harnessOptions, async (harness) => {
			const { migration } = harness.clients;
			const administrator = await administratorCaller(harness);
			const start = await highestPosition(migration);

			const answer = await updateResource(administrator, RESOURCES.o1, { curatorsReachStagedRecords: true });

			assertSucceeded(answer, 'widening STUDY-O1 as the only administrator');
			assert.equal(answer.status, 200);
			assert.equal(bodyObjectOf(answer, 'the widened resource')['curatorsReachStagedRecords'], true);
			assert.equal((await storedCuratorsReach(migration))[RESOURCES.o1], true);
			assert.deepEqual(
				(await noticesAfter(migration, start)).map(({ kind }) => kind),
				['baseline'],
			);
			assert.deepEqual(await wideningRowsOf(migration), []);
			const [event] = await detailsEvents(migration);
			assert.equal(event?.severity, 'critical');
			assert.equal(event?.data['confirmation'], 'nobodyElseCould');
			assert.deepEqual(event === undefined ? undefined : changeOf(event), {
				changed: ['curatorsReachStagedRecords'],
				curatorsReachStagedRecordsAfter: true,
				curatorsReachStagedRecordsBefore: false,
				resourceId: RESOURCES.o1,
				result: 'succeeded',
			});
		});
	});

	test('asks for a widening by an administrator where the resource has a counted owner, and where it has none while another administrator exists', async () => {
		await withHarness(harnessOptions, async (harness) => {
			const { migration } = harness.clients;
			const administrator = await administratorCaller(harness);

			const owned = await updateResource(administrator, RESOURCES.r1, { accessLevel: 'open' });
			await administratorCaller(harness, { person: CAST.secondAdministrator });
			const ownerless = await updateResource(administrator, RESOURCES.o1, { curatorsReachStagedRecords: true });

			assertSucceeded(owned, 'asking to widen STUDY-R1 as an administrator');
			assertSucceeded(ownerless, 'asking to widen STUDY-O1 as an administrator');
			assert.deepEqual([owned.status, ownerless.status], [202, 202]);
			assert.deepEqual(
				(await wideningRowsOf(migration)).map(({ resource }) => resource),
				[RESOURCES.r1, RESOURCES.o1],
			);
		});
	});

	test('closes a pending widening of the access level as superseded, by the caller, when a patch narrows the access level', async () => {
		await withHarness(harnessOptions, async (harness) => {
			const { migration } = harness.clients;
			const administrator = await administratorCaller(harness);
			assertSucceeded(
				await updateResource(await callerOf(harness, CAST.owner), RESOURCES.r1, { accessLevel: 'open' }),
				'the ask',
			);

			const narrowed = await updateResource(administrator, RESOURCES.r1, { accessLevel: 'grant' });
			const requests = await wideningRowsOf(migration);
			const [event] = await detailsEvents(migration);

			assertSucceeded(narrowed, 'narrowing STUDY-R1 while a widening waits');
			assert.equal(narrowed.status, 200);
			assert.deepEqual(
				requests.map(({ closed, closedBy, outcome }) => [outcome, closed, closedBy]),
				[['superseded', true, await userIdOf(migration, CAST.administrator.subject)]],
			);
			assert.equal(event?.data['closedWideningRequestId'], requests[0]?.id);
		});
	});

	test('closes a pending widening of whether the curators reach the staged records as superseded, by the caller, when a patch turns that off', async () => {
		await withHarness(harnessOptions, async (harness) => {
			const { migration } = harness.clients;
			const administrator = await administratorCaller(harness);
			assertSucceeded(
				await updateResource(await callerOf(harness, CAST.owner), RESOURCES.r1, {
					curatorsReachStagedRecords: true,
				}),
				'the ask',
			);
			// Through the API the curators reach the staged records stays off while its widening waits, so this state
			// is set directly to test the supersede.
			await setCuratorsReach(migration, RESOURCES.r1, true);

			const turned = await updateResource(administrator, RESOURCES.r1, { curatorsReachStagedRecords: false });
			const requests = await wideningRowsOf(migration);
			const [event] = await detailsEvents(migration);

			assertSucceeded(turned, 'turning off the curators reach on STUDY-R1 while its widening waits');
			assert.equal(turned.status, 200);
			assert.deepEqual(
				requests.map(({ closed, closedBy, outcome }) => [outcome, closed, closedBy]),
				[['superseded', true, await userIdOf(migration, CAST.administrator.subject)]],
			);
			assert.equal(event?.data['closedWideningRequestId'], requests[0]?.id);
		});
	});

	test('leaves a pending widening of the access level open when a patch turns off whether the curators reach the staged records', async () => {
		await withHarness(harnessOptions, async (harness) => {
			const { migration } = harness.clients;
			const administrator = await administratorCaller(harness);
			await setCuratorsReach(migration, RESOURCES.r1, true);
			assertSucceeded(
				await updateResource(await callerOf(harness, CAST.owner), RESOURCES.r1, { accessLevel: 'open' }),
				'the ask',
			);

			const turned = await updateResource(administrator, RESOURCES.r1, { curatorsReachStagedRecords: false });
			const [event] = await detailsEvents(migration);

			assertSucceeded(turned, 'turning off the curators reach on STUDY-R1');
			assert.equal(turned.status, 200);
			assert.deepEqual(
				(await wideningRowsOf(migration)).map(({ outcome }) => outcome),
				[null],
			);
			assert.equal(event === undefined ? undefined : Object.hasOwn(event.data, 'closedWideningRequestId'), false);
		});
	});
});
