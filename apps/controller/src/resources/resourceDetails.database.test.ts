import assert from 'node:assert/strict';
import { suite, test } from 'node:test';

import type pg from 'pg';

import {
	type AdminResponse,
	administratorCaller,
	assertConflict,
	assertForbidden,
	assertRuleBroken,
	assertSucceeded,
	defineResourceDetail,
	listResourceDetails,
	personCaller,
	PROBLEMS,
	resourceDetailsOf,
	resourceViewOf,
	updateResource,
} from '../../testing/harness/admin.js';
import { AUDIT_EVENT_TYPES, auditRows, dataOf, emittedType } from '../../testing/harness/auditEvents.js';
import { holdTable, untilBlocked } from '../../testing/harness/database.js';
import { PEOPLE } from '../../testing/harness/exchange.js';
import { selectRows } from '../../testing/fixtures/database.js';
import { ORGANIZATION, RESOURCES, resourcesFixture, STUDY_A1 } from '../../testing/fixtures/resources.js';
import { type Harness, withHarness } from '../../testing/harness/harness.js';
import {
	highestPosition,
	noticesAfter,
	POLICY_TABLES,
	policySnapshot,
	qualified,
} from '../../testing/harness/policy.js';

const { resourceDetails } = POLICY_TABLES;

const { resourceDetailDefinition } = AUDIT_EVENT_TYPES;

const FIXTURE = resourcesFixture();

// The details the store holds, by name in byte order, each with its description.
const storedDetails = (client: pg.ClientBase): Promise<readonly { description: string | null; name: string }[]> =>
	selectRows<{ description: string | null; name: string }>(
		client,
		`SELECT ${resourceDetails.columns.name} AS name, ${resourceDetails.columns.description} AS description
       FROM ${qualified(resourceDetails)} ORDER BY ${resourceDetails.columns.name} COLLATE "C"`,
	);

// The events the audit log holds of resource detail definitions, each with its severity and its data.
const definitionEvents = async (
	client: pg.ClientBase,
): Promise<readonly { data: Readonly<Record<string, unknown>>; severity: unknown }[]> =>
	(await auditRows(client))
		.filter((row) => row.type === emittedType(resourceDetailDefinition))
		.map((row) => ({ data: dataOf(row), severity: row.severity }));

// Sends definitions at once while the details table is held, releasing it once each waits on it, so each is in
// flight before any can commit.
const definedTogether = async (harness: Harness, names: readonly string[]): Promise<readonly AdminResponse[]> => {
	const administrator = await administratorCaller(harness);
	const held = await holdTable(harness.database, resourceDetails);
	const answers = Promise.all(names.map((name) => defineResourceDetail(administrator, { name })));
	const waited = await (async (): Promise<boolean> => {
		try {
			return await untilBlocked(harness.clients.migration, answers, { count: names.length });
		} finally {
			await held.release();
		}
	})();
	const settled = await answers;
	assert.ok(waited, 'each definition waits on the held details table');
	return settled;
};

suite('the resource details in the store', () => {
	test('defines a detail for a platform administrator, answering 201 with its name and description, writing its row and recording resourceDetail.definition at info, and no notice', async (context) => {
		await withHarness(
			{ fixture: FIXTURE },
			async (harness) => {
				const { migration } = harness.clients;
				const administrator = await administratorCaller(harness);
				const since = await highestPosition(migration);

				const answer = await defineResourceDetail(administrator, {
					description: 'Which programme funds it',
					name: 'programme',
				});

				assertSucceeded(answer, 'defining a detail');
				assert.equal(answer.status, 201);
				assert.deepEqual(answer.body, { description: 'Which programme funds it', name: 'programme' });
				assert.deepEqual(
					(await storedDetails(migration)).find(({ name }) => name === 'programme'),
					{ description: 'Which programme funds it', name: 'programme' },
				);
				assert.deepEqual(
					(await definitionEvents(migration)).map(({ data, severity }) => ({
						description: data['description'],
						detailName: data['detailName'],
						result: data['result'],
						severity,
					})),
					[
						{
							description: 'Which programme funds it',
							detailName: 'programme',
							result: 'succeeded',
							severity: 'info',
						},
					],
				);
				assert.deepEqual(await noticesAfter(migration, since), []);
			},
			context,
		);
	});

	test('defines a detail by its name alone, storing no description and answering a null one', async (context) => {
		await withHarness(
			{ fixture: FIXTURE },
			async (harness) => {
				const administrator = await administratorCaller(harness);

				const answer = await defineResourceDetail(administrator, { name: 'Programme_2' });

				assertSucceeded(answer, 'defining a detail');
				assert.deepEqual(answer.body, { description: null, name: 'Programme_2' });
				assert.deepEqual(
					(await storedDetails(harness.clients.migration)).find(({ name }) => name === 'Programme_2'),
					{ description: null, name: 'Programme_2' },
				);
			},
			context,
		);
	});

	test('lists each definition to an administrator and to a person who is none, by name and description, never a value any resource holds', async (context) => {
		await withHarness(
			{ fixture: FIXTURE },
			async (harness) => {
				const administrator = await administratorCaller(harness);
				const outsider = await personCaller(harness, PEOPLE.bo);

				const answers = await Promise.all([listResourceDetails(administrator), listResourceDetails(outsider)]);

				answers.forEach((answer) => assertSucceeded(answer, 'listing the details'));
				answers.forEach((answer) =>
					assert.deepEqual(resourceDetailsOf(answer), [
						{ description: 'Who funds the study', name: 'funder' },
						{ description: 'Who runs the study', name: ORGANIZATION },
					]),
				);
				answers.forEach((answer) =>
					assert.equal(JSON.stringify(answer.body).includes(STUDY_A1.organization), false),
				);
				assert.deepEqual(await definitionEvents(harness.clients.migration), []);
			},
			context,
		);
	});

	test('makes a detail it defines one a resource update may set at once, and lists it with the others', async (context) => {
		await withHarness(
			{ fixture: FIXTURE },
			async (harness) => {
				const administrator = await administratorCaller(harness);

				assertSucceeded(await defineResourceDetail(administrator, { name: 'programme' }), 'defining a detail');
				const updated = await updateResource(administrator, RESOURCES.a1, { details: { programme: 'Pilot' } });
				const listed = await listResourceDetails(administrator);

				assertSucceeded(updated, 'setting the new detail');
				assert.equal(resourceViewOf(updated, 'the update').details['programme'], 'Pilot');
				assert.deepEqual(
					resourceDetailsOf(listed).map(({ name }) => name),
					['funder', ORGANIZATION, 'programme'],
				);
			},
			context,
		);
	});

	test('refuses anyone but a platform administrator 403 administratorOnly, writing nothing and recording it denied', async (context) => {
		await withHarness(
			{ fixture: FIXTURE },
			async (harness) => {
				const { migration } = harness.clients;
				const outsider = await personCaller(harness, PEOPLE.bo);
				const before = await policySnapshot(migration);

				const answer = await defineResourceDetail(outsider, { name: 'programme' });

				assertForbidden(answer, 'a definition by a non-administrator', PROBLEMS.administratorOnly.code);
				assert.deepEqual(await policySnapshot(migration), before);
				assert.deepEqual(
					(await definitionEvents(migration)).map(({ data, severity }) => ({
						reason: data['reason'],
						result: data['result'],
						severity,
					})),
					[{ reason: 'administratorOnly', result: 'denied', severity: 'warning' }],
				);
			},
			context,
		);
	});

	test('refuses a name breaking its form 422, by the rule it breaks, writing nothing', async (context) => {
		await withHarness(
			{ fixture: FIXTURE },
			async (harness) => {
				const { migration } = harness.clients;
				const administrator = await administratorCaller(harness);
				const before = await policySnapshot(migration);
				const sent = [
					{ code: PROBLEMS.resourceDetailNameLength.code, name: '' },
					{ code: PROBLEMS.resourceDetailNameLength.code, name: 'a'.repeat(129) },
					{ code: PROBLEMS.resourceDetailNameCharacters.code, name: '__proto__' },
					{ code: PROBLEMS.resourceDetailNameCharacters.code, name: '2fast' },
					{ code: PROBLEMS.resourceDetailNameCharacters.code, name: 'org-name' },
					{ code: PROBLEMS.resourceDetailNameCharacters.code, name: 'org name' },
				] as const;

				const answers = await Promise.all(
					sent.map(({ name }) => defineResourceDetail(administrator, { name })),
				);

				answers.forEach((answer, index) =>
					assertRuleBroken(answer, `defining "${sent[index]?.name ?? ''}"`, sent[index]?.code),
				);
				assert.deepEqual(await policySnapshot(migration), before);
				assert.equal((await storedDetails(migration)).length, 2);
			},
			context,
		);
	});

	test('refuses a name a detail holds in some letter case 409 alreadyExists, writing nothing and recording each refusal denied under the name sent', async (context) => {
		await withHarness(
			{ fixture: FIXTURE },
			async (harness) => {
				const { migration } = harness.clients;
				const administrator = await administratorCaller(harness);
				const before = await policySnapshot(migration);
				const sent = ['organization', 'Organization', 'FUNDER'];

				const answers = await Promise.all(sent.map((name) => defineResourceDetail(administrator, { name })));

				answers.forEach((answer, index) =>
					assertConflict(answer, `defining ${sent[index] ?? ''}`, PROBLEMS.alreadyExists.code),
				);
				assert.deepEqual(await policySnapshot(migration), before);
				assert.deepEqual(
					(await definitionEvents(migration))
						.map(({ data }) => ({
							reason: data['reason'],
							detailName: data['detailName'],
							result: data['result'],
						}))
						.toSorted((left, right) => String(left.detailName).localeCompare(String(right.detailName))),
					sent
						.toSorted((left, right) => left.localeCompare(right))
						.map((detailName) => ({ detailName, reason: 'alreadyExists', result: 'denied' })),
				);
			},
			context,
		);
	});

	test('answers two definitions racing for one name in two letter cases once 201 and once 409 alreadyExists, holding one detail', async (context) => {
		await withHarness(
			// Longer than the hold these changes wait on: each waits it out rather than timing out.
			{ configuration: { storeTimeoutMilliseconds: 15_000 }, fixture: FIXTURE },
			async (harness) => {
				const answers = await definedTogether(harness, ['Race', 'race']);

				assert.deepEqual(answers.map(({ problem, status }) => `${status} ${problem?.code ?? ''}`).toSorted(), [
					'201 ',
					`409 ${PROBLEMS.alreadyExists.code}`,
				]);
				assert.equal(
					(await storedDetails(harness.clients.migration)).filter(({ name }) => name.toLowerCase() === 'race')
						.length,
					1,
				);
			},
			context,
		);
	});
});
