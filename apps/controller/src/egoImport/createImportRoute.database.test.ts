import assert from 'node:assert/strict';
import { suite, test, type TestContext } from 'node:test';

import pg from 'pg';

import {
	administratorCaller,
	assertRefused,
	assertSucceeded,
	importFromEgo,
	updateSettings,
} from '../../testing/harness/admin.js';
import { rowCounts, storedGrants } from '../../testing/fixtures/grants.js';
import { type Harness, withHarness } from '../../testing/harness/harness.js';
import { POLICY_TABLES, qualified } from '../../testing/harness/policy.js';
import { startDirectory } from '../../testing/peripherals/directory.js';
import { cleanupFor } from '../../testing/harness/waiting.js';

const SUBMITTER = { email: 'ana@example.org', subject: 'subject-ana-import' };

const CONFIGURATION = { accessLevel: 'grant', allStudyPolicies: [], policyPrefixes: ['WW-STUDY-'] };

// EGO's export of one study, A1, whose one group holds the users given with write access: each of them is a
// submitter the run grants.
const exportOf = (members: readonly string[]) => ({
	formatVersion: 1,
	groups: [{ description: null, id: 'group-a1', members, name: 'a1-submitters' }],
	policies: [
		{
			groupPermissions: [{ accessLevel: 'WRITE', groupId: 'group-a1' }],
			id: 'policy-a1',
			name: 'WW-STUDY-A1',
			userPermissions: [],
		},
	],
	studiesHoldingData: [],
	users: [
		{
			email: SUBMITTER.email,
			id: 'ego-ana',
			providerSubjectId: SUBMITTER.subject,
			providerType: 'KEYCLOAK',
			status: 'APPROVED',
		},
	],
});

const runOn = async (harness: Harness, members: readonly string[], apply = true) =>
	importFromEgo(await administratorCaller(harness), exportOf(members), {
		apply,
		audiences: [harness.applications[0]?.id ?? ''],
		configuration: CONFIGURATION,
	});

const withDirectory = async (
	context: TestContext,
	submitterCategory: 'global.anyone' | null,
	work: (harness: Harness) => Promise<void>,
): Promise<void> => {
	const directory = await startDirectory({ accounts: [{ email: SUBMITTER.email, id: SUBMITTER.subject }] });
	cleanupFor(context).defer(() => directory.stop());
	await withHarness({ configuration: { ...directory.configuration, submitterCategory } }, work, context);
};

suite("the EGO import's real run and the instance's submitter category", () => {
	test('refuses a run writing submitter grants 422 submitterCategoryUnset while the instance sets none, writing nothing', async (context: TestContext) => {
		await withDirectory(context, null, async (harness) => {
			const before = await rowCounts(harness);

			const refused = await runOn(harness, ['ego-ana']);

			assertRefused(refused, { code: 'submitterCategoryUnset', status: 422 }, 'the run');
			assert.deepEqual(await rowCounts(harness), before);
		});
	});

	test('refuses a dry run of the same plan 422 submitterCategoryUnset, as it reports what a real run does', async (context: TestContext) => {
		await withDirectory(context, null, async (harness) => {
			const refused = await runOn(harness, ['ego-ana'], false);

			assertRefused(refused, { code: 'submitterCategoryUnset', status: 422 }, 'the dry run');
		});
	});

	test('gives each submitter a grant on the submitter category the instance sets, so the same run is written once one is set', async (context: TestContext) => {
		await withDirectory(context, 'global.anyone', async (harness) => {
			const answered = await runOn(harness, ['ego-ana']);

			assertSucceeded(answered, 'the run');
			assert.deepEqual(
				(await storedGrants(harness, { holder: SUBMITTER.subject })).map(({ category, resource, role }) => ({
					category,
					resource,
					role,
				})),
				[{ category: 'global.anyone', resource: 'A1', role: 'submitter' }],
			);
		});
	});

	test('registers a study and writes no grant for a run writing no submitter grant while the instance sets none', async (context: TestContext) => {
		await withDirectory(context, null, async (harness) => {
			const before = await rowCounts(harness);

			const answered = await runOn(harness, []);

			assertSucceeded(answered, 'the run');
			const after = await rowCounts(harness);
			assert.deepEqual(
				[after.resources, after.grants, after.decisions],
				[before.resources + 1, before.grants, before.decisions],
			);
		});
	});
});

// EGO's export of four studies, each with a policy and no permission, whose details break the rules
// registration applies to a name or a description, or sit at their limits.
const detailedExport = () => ({
	formatVersion: 1,
	groups: [],
	policies: ['B1', 'C1', 'D1', 'E1'].map((study) => ({
		groupPermissions: [],
		id: `policy-${study.toLowerCase()}`,
		name: `WW-STUDY-${study}`,
		userPermissions: [],
	})),
	studiesHoldingData: [],
	studyDetails: [
		{ displayName: '', studyId: 'B1' },
		{ displayName: 'a'.repeat(257), studyId: 'C1' },
		{ description: 'a'.repeat(4097), studyId: 'D1' },
		{ description: 'a'.repeat(4096), displayName: `e\u0301${'a'.repeat(255)}`, studyId: 'E1' },
	],
	users: [],
});

const runDetailed = async (harness: Harness, apply: boolean) =>
	importFromEgo(await administratorCaller(harness), detailedExport(), {
		apply,
		audiences: [harness.applications[0]?.id ?? ''],
		configuration: CONFIGURATION,
	});

// The stored name and description of a resource, read from the store under the migration role.
const storedDetails = async (harness: Harness, externalId: string) => {
	const { resources } = POLICY_TABLES;
	const { rows } = await harness.clients.migration.query<{ description: string | null; name: string }>(
		`SELECT ${pg.escapeIdentifier(resources.columns.name)} AS name, ${pg.escapeIdentifier(resources.columns.description)} AS description FROM ${qualified(resources)} WHERE ${pg.escapeIdentifier(resources.columns.externalId)} = $1`,
		[externalId],
	);
	return rows[0];
};

suite("the EGO import's study details", () => {
	test("reports each study whose details break registration's rules in a dry run, and the real run registers only the study at the limits", async (context: TestContext) => {
		await withDirectory(context, null, async (harness) => {
			const before = await rowCounts(harness);

			const dry = await runDetailed(harness, false);

			assertSucceeded(dry, 'the dry run');
			const { studies } = dry.body as { studies: { outcome: string; reasons: string[]; studyId: string }[] };
			assert.deepEqual(
				studies.map(({ outcome, reasons, studyId }) => ({ outcome, reasons, studyId })),
				[
					{ outcome: 'reported', reasons: ['displayNameBlank'], studyId: 'B1' },
					{ outcome: 'reported', reasons: ['displayNameTooLong'], studyId: 'C1' },
					{ outcome: 'reported', reasons: ['descriptionTooLong'], studyId: 'D1' },
					{ outcome: 'registered', reasons: [], studyId: 'E1' },
				],
			);
			assert.deepEqual(await rowCounts(harness), before);

			const real = await runDetailed(harness, true);

			assertSucceeded(real, 'the run');
			const after = await rowCounts(harness);
			assert.deepEqual([after.resources, after.grants], [before.resources + 1, before.grants]);
			assert.deepEqual(await storedDetails(harness, 'E1'), {
				description: 'a'.repeat(4096),
				name: `e\u0301${'a'.repeat(255)}`,
			});
		});
	});
});

suite("the EGO import's study ids under an instance's cap on an externalId's length", () => {
	const LONG_STUDY = 'A'.repeat(37);

	// EGO's export of one study whose id is 37 characters, holding data, with no member and no grant to write.
	const longStudyExport = () => ({
		formatVersion: 1,
		groups: [],
		policies: [
			{
				groupPermissions: [],
				id: 'policy-long',
				name: `WW-STUDY-${LONG_STUDY}`,
				userPermissions: [],
			},
		],
		studiesHoldingData: [LONG_STUDY],
		users: [],
	});

	test('reports a dry run study holding data whose id is 37 characters as tooLong under an instance cap of 36', async (context: TestContext) => {
		await withDirectory(context, 'global.anyone', async (harness) => {
			const administrator = await administratorCaller(harness);
			assertSucceeded(
				await updateSettings(administrator, { externalIdMaximumLength: 36 }),
				'capping the externalId length at 36',
			);

			const dry = await importFromEgo(administrator, longStudyExport(), {
				apply: false,
				audiences: [harness.applications[0]?.id ?? ''],
				configuration: CONFIGURATION,
			});

			assertSucceeded(dry, 'the dry run');
			const { studies } = dry.body as { studies: { outcome: string; reasons: string[]; studyId: string }[] };
			assert.deepEqual(
				studies.map(({ outcome, reasons, studyId }) => ({ outcome, reasons, studyId })),
				[{ outcome: 'reported', reasons: ['tooLong'], studyId: LONG_STUDY }],
			);
		});
	});

	test('registers a 36-character study and reports a data-holding 37-character one, writing no resource for it, under a cap of 36', async (context: TestContext) => {
		await withDirectory(context, 'global.anyone', async (harness) => {
			const administrator = await administratorCaller(harness);
			assertSucceeded(
				await updateSettings(administrator, { externalIdMaximumLength: 36 }),
				'capping the externalId length at 36',
			);
			const fitting = 'A'.repeat(36);
			const long = 'B'.repeat(37);
			const exported = {
				formatVersion: 1,
				groups: [],
				policies: [fitting, long].map((studyId) => ({
					groupPermissions: [],
					id: `policy-${studyId.length}-${studyId.slice(0, 1)}`,
					name: `WW-STUDY-${studyId}`,
					userPermissions: [],
				})),
				studiesHoldingData: [long],
				users: [],
			};
			const externalIdsHeld = async (): Promise<string[]> =>
				(
					await harness.clients.migration.query<{ externalId: string }>(
						`SELECT external_id AS "externalId" FROM ${pg.escapeIdentifier(harness.database.schema)}.resources`,
					)
				).rows.map(({ externalId }) => externalId);
			const before = await externalIdsHeld();

			const real = await importFromEgo(administrator, exported, {
				apply: true,
				audiences: [harness.applications[0]?.id ?? ''],
				configuration: CONFIGURATION,
			});

			assertSucceeded(real, 'the run');
			const { studies } = real.body as { studies: { outcome: string; reasons: string[]; studyId: string }[] };
			assert.deepEqual(
				studies.map(({ outcome, reasons, studyId }) => ({ outcome, reasons, studyId })),
				[
					{ outcome: 'registered', reasons: [], studyId: fitting },
					{ outcome: 'reported', reasons: ['tooLong'], studyId: long },
				],
			);
			assert.deepEqual((await externalIdsHeld()).toSorted(), [...before, fitting].toSorted());
		});
	});
});
