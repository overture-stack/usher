import assert from 'node:assert/strict';
import { suite, test } from 'node:test';

import {
	administratorCaller,
	assertCredentialRefused,
	assertForbidden,
	assertSucceeded,
	PROBLEMS,
	personCaller,
	readResourceValueRules,
	updateSettings,
} from '../../testing/harness/admin.js';
import { auditRows } from '../../testing/harness/auditEvents.js';
import { PEOPLE } from '../../testing/harness/exchange.js';
import { resourcesFixture } from '../../testing/fixtures/resources.js';
import { withHarness } from '../../testing/harness/harness.js';

const FIXTURE = resourcesFixture();

// The answer the route must give, pinned by value: the contract's `ResourceValueRules` as the drift guard reads it.
const PUBLISHED_RULES = {
	description: { maximumLength: 4096 },
	displayName: { blankRefused: true, maximumLength: 256 },
	externalId: {
		characters: [
			{ from: '-', to: '-' },
			{ from: '.', to: '.' },
			{ from: '0', to: '9' },
			{ from: 'A', to: 'Z' },
			{ from: '_', to: '_' },
			{ from: 'a', to: 'z' },
		],
		firstCharacters: [
			{ from: '0', to: '9' },
			{ from: 'A', to: 'Z' },
			{ from: 'a', to: 'z' },
		],
		maximumLength: 128,
		minimumLength: 1,
		nfcRequired: true,
		refusedSubstrings: ['*', '__missing__', 'set_id:'],
		refusedValues: ['__proto__'],
		uniqueIgnoringLetterCase: true,
	},
};

suite('the resource value rules operation', () => {
	test("answers the instance's externalIdMaximumLength as maximumLength, following a change of the setting without a restart", async (context) => {
		await withHarness(
			{ fixture: FIXTURE },
			async (harness) => {
				const administrator = await administratorCaller(harness);
				const before = await readResourceValueRules(administrator);
				assertSucceeded(before, 'reading the value rules at the default cap');
				assert.deepEqual(before.body, PUBLISHED_RULES);

				assertSucceeded(
					await updateSettings(administrator, { externalIdMaximumLength: 36 }),
					'capping the externalId length at 36',
				);
				const after = await readResourceValueRules(administrator);

				assertSucceeded(after, 'reading the value rules at the cap of 36');
				assert.deepEqual(after.body, {
					...PUBLISHED_RULES,
					externalId: { ...PUBLISHED_RULES.externalId, maximumLength: 36 },
				});
			},
			context,
		);
	});

	test('answers the published rules 200 to a signed-in person who is no administrator, and to an administrator alike, recording nothing', async (context) => {
		await withHarness(
			{ fixture: FIXTURE },
			async (harness) => {
				const { migration } = harness.clients;
				const before = (await auditRows(migration)).length;
				const outsider = await personCaller(harness, PEOPLE.bo);
				const administrator = await administratorCaller(harness);

				const answers = [await readResourceValueRules(outsider), await readResourceValueRules(administrator)];

				answers.forEach((answer) => assertSucceeded(answer, 'reading the value rules'));
				answers.forEach((answer) => assert.deepEqual(answer.body, PUBLISHED_RULES));
				assert.deepEqual(answers[0]?.body, answers[1]?.body);
				assert.equal((await auditRows(migration)).length, before);
			},
			context,
		);
	});

	test('refuses a signed-out caller 401, without the rules', async (context) => {
		await withHarness(
			{ fixture: FIXTURE },
			async (harness) => {
				const answer = await readResourceValueRules({ token: null, url: harness.url });

				assertCredentialRefused(answer, 'a read with no credential');
			},
			context,
		);
	});

	test('refuses a service account 403 serviceAccountNotPermitted, before anything is read', async (context) => {
		await withHarness(
			{ fixture: FIXTURE },
			async (harness) => {
				const service = await personCaller(harness, PEOPLE.bo, {
					mint: { claims: { client_id: 'lyric-svc' } },
				});

				assertForbidden(
					await readResourceValueRules(service),
					'a read by a service account',
					PROBLEMS.serviceAccountNotPermitted.code,
				);
			},
			context,
		);
	});

	test('refuses everyone 403 noAdministratorYet while Usher has no administrator, before the service account check', async (context) => {
		await withHarness(
			{ applications: [], seedsAdministrator: false },
			async (harness) => {
				const outsider = await personCaller(harness, PEOPLE.bo);
				const service = await personCaller(harness, PEOPLE.bo, {
					mint: { claims: { client_id: 'lyric-svc' } },
				});

				assertForbidden(
					await readResourceValueRules(outsider),
					'a read before any administrator',
					PROBLEMS.noAdministratorYet.code,
				);
				assertForbidden(
					await readResourceValueRules(service),
					'a service account read before any administrator',
					PROBLEMS.noAdministratorYet.code,
				);
			},
			context,
		);
	});
});
