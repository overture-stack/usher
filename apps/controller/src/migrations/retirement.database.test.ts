import assert from 'node:assert/strict';
import { suite, test } from 'node:test';

import pg from 'pg';

import {
	type ChangeRecord,
	committedChange,
	committedInsert,
	committedQuery,
	INTEGRITY,
	openSeededDatabase,
	readChangeRecords,
	resourceRow,
	RESTRICTED_DELETE_CODES,
	selectRows,
	stewardOf,
	writeOutcome,
} from '../../testing/fixtures/database.js';
import {
	administratorCaller,
	assertRefused,
	assertSucceeded,
	bodyObjectOf,
	decideWideningRequest,
	deleteResource,
	PROBLEMS,
	personCaller,
	registerResource,
	retireResource,
	steppedUpSignIn,
	updateResource,
} from '../../testing/harness/admin.js';
import { AUDIT_EVENT_TYPES, auditRows, dataOf, emittedType } from '../../testing/harness/auditEvents.js';
import { USHER_SCHEMA } from '../../testing/harness/database.js';
import { APPLICATIONS, CAST, RESOURCES, registration, resourcesFixture } from '../../testing/fixtures/resources.js';
import { withHarness } from '../../testing/harness/harness.js';
import { inTurn, POLICY_TABLES, qualified, seededId, userIdOf } from '../../testing/harness/policy.js';

const { applicationResources, grants, resourceCategories, resources } = POLICY_TABLES;

const resourcesLike = async (client: pg.ClientBase, lowered: string): Promise<readonly string[]> =>
	(
		await selectRows<{ externalId: string }>(
			client,
			`SELECT ${resources.columns.externalId} AS "externalId" FROM ${qualified(resources)} WHERE lower(${resources.columns.externalId}) = $1`,
			[lowered],
		)
	).map(({ externalId }) => externalId);

suite('retiring and deleting a resource', () => {
	test('keeps a resource that ever held a grant', async (context) => {
		const { owner, seeded } = await openSeededDatabase(context);
		const studyA1 = seededId(seeded.resources, 'STUDY-A1');
		await committedQuery(
			owner,
			`UPDATE ${qualified(grants)} SET ${grants.columns.revokedAt} = now(), ${grants.columns.revokedBy} = $1 WHERE ${grants.columns.resourceId} = $2 AND ${grants.columns.revokedAt} IS NULL`,
			[stewardOf(seeded), studyA1],
		);

		const outcome = await writeOutcome(
			committedChange(owner, async () => {
				await owner.query(
					`DELETE FROM ${qualified(resourceCategories)} WHERE ${resourceCategories.columns.resourceId} = $1`,
					[studyA1],
				);
				await owner.query(
					`DELETE FROM ${qualified(applicationResources)} WHERE ${applicationResources.columns.resourceId} = $1`,
					[studyA1],
				);
				await owner.query(`DELETE FROM ${qualified(resources)} WHERE ${resources.columns.id} = $1`, [studyA1]);
			}),
		);

		assert.ok(RESTRICTED_DELETE_CODES.has(outcome), `the delete came to ${outcome}`);
		assert.deepEqual(await resourcesLike(owner, 'study-a1'), ['STUDY-A1']);
	});

	test('deletes a registration that never held a grant, freeing its external identifier and keeping its creation and deletion on record', async (context) => {
		const { owner, seeded } = await openSeededDatabase(context);
		const studyC3 = seededId(seeded.resources, 'study.c_3');
		const creationOf = (records: readonly ChangeRecord[]): readonly ChangeRecord[] =>
			records.filter(
				({ newRow, oldRow, tableName }) =>
					tableName === resources.name && oldRow === null && newRow?.[resources.columns.id] === studyC3,
			);
		const createdBefore = creationOf(await readChangeRecords(owner));

		const deletion = await committedChange(owner, async () => {
			await owner.query(
				`DELETE FROM ${qualified(resourceCategories)} WHERE ${resourceCategories.columns.resourceId} = $1`,
				[studyC3],
			);
			await owner.query(`DELETE FROM ${qualified(resources)} WHERE ${resources.columns.id} = $1`, [studyC3]);
		});
		await committedInsert(owner, resources, resourceRow('study.c_3', stewardOf(seeded)));

		assert.equal(createdBefore.length, 1);
		assert.deepEqual(creationOf(await readChangeRecords(owner)), createdBefore);
		assert.deepEqual(
			deletion.changeRecords
				.filter(({ tableName }) => tableName === resources.name)
				.map(({ newRow, oldRow }) => ({
					deleted: oldRow?.[resources.columns.externalId],
					left: newRow,
				})),
			[{ deleted: 'study.c_3', left: null }],
		);
		assert.deepEqual(await resourcesLike(owner, 'study.c_3'), ['study.c_3']);
	});

	test("reserves a retired resource's external identifier, case variants included", async (context) => {
		const { owner, seeded } = await openSeededDatabase(context);
		const steward = stewardOf(seeded);
		await committedQuery(
			owner,
			`UPDATE ${qualified(resources)} SET ${resources.columns.retiredAt} = now(), ${resources.columns.retiredBy} = $1 WHERE ${resources.columns.externalId} = 'STUDY-B2'`,
			[steward],
		);

		const outcomes = await inTurn(['STUDY-B2', 'study-b2', 'Study-B2'], (externalId) =>
			writeOutcome(committedInsert(owner, resources, resourceRow(externalId, steward))),
		);

		assert.deepEqual(outcomes, [INTEGRITY.unique, INTEGRITY.unique, INTEGRITY.unique]);
		assert.deepEqual(await resourcesLike(owner, 'study-b2'), ['STUDY-B2']);
	});

	test('deletes a registration holding a widening request, leaving no widening request for it', async () => {
		await withHarness({}, async (harness) => {
			const { migration } = harness.clients;
			const schema = pg.escapeIdentifier(USHER_SCHEMA);
			const administrator = await administratorCaller(harness);
			assertSucceeded(await registerResource(administrator, registration('STUDY-W1')), 'registering STUDY-W1');
			const [resource] = await selectRows<{ id: string; registeredBy: string }>(
				migration,
				`SELECT id::text AS id, registered_by::text AS "registeredBy" FROM ${schema}.resources WHERE external_id = 'STUDY-W1'`,
			);
			await committedQuery(
				migration,
				`INSERT INTO ${schema}.widening_requests (resource_id, requested_by, requested_at, base_tier_before, base_tier_after)
         VALUES ($1, $2, now() - interval '1 day', 'grant', 'open')`,
				[resource?.id, resource?.registeredBy],
			);

			assertSucceeded(await deleteResource(administrator, 'STUDY-W1'), 'deleting STUDY-W1');

			assert.deepEqual(
				await selectRows<{ id: string }>(
					migration,
					`SELECT id::text AS id FROM ${schema}.widening_requests WHERE resource_id = $1`,
					[resource?.id],
				),
				[],
			);
			assert.deepEqual(
				await selectRows<{ id: string }>(
					migration,
					`SELECT id::text AS id FROM ${schema}.resources WHERE external_id = 'STUDY-W1'`,
				),
				[],
			);
		});
	});
});

// STUDY-R1 owned by Ana by an accepted owner grant, and no one else holding it.
const OWNED_R1 = resourcesFixture({
	decisions: [{ decision: 'accepted', grant: 'anaOwnsR1' }],
	grants: {
		anaOwnsR1: { category: null, holder: { user: 'ana' }, resource: RESOURCES.r1, role: 'owner' },
	},
});

// The data of each resource.retirement event the trail holds, in the order written.
const retirementsOf = async (client: pg.ClientBase): Promise<readonly Readonly<Record<string, unknown>>[]> =>
	(await auditRows(client))
		.filter((row) => row.type === emittedType(AUDIT_EVENT_TYPES.resourceRetirement))
		.map((row) => dataOf(row));

suite('retiring a resource holding an open widening request', () => {
	test('closes the request superseded, closed by the retiring administrator at the retirement instant, and names it in the retirement event', async () => {
		await withHarness({ applications: APPLICATIONS, fixture: OWNED_R1 }, async (harness) => {
			const { migration } = harness.clients;
			const administrator = await administratorCaller(harness);
			const asked = await updateResource(await personCaller(harness, CAST.owner), RESOURCES.r1, {
				accessLevel: 'open',
			});
			assert.equal(asked.status, 202, 'a widening asked for is answered 202');
			const requestId = String(bodyObjectOf(asked, 'the asked widening')['id']);

			assertSucceeded(await retireResource(administrator, RESOURCES.r1), 'retiring STUDY-R1');

			assert.deepEqual(
				await selectRows<{
					closed: boolean;
					closedBy: string | null;
					outcome: string | null;
					sameInstant: boolean;
				}>(
					migration,
					`SELECT request.outcome, request.closed_by::text AS "closedBy", request.closed_at IS NOT NULL AS closed,
            request.closed_at = resource.retired_at AS "sameInstant"
       FROM ${qualified(POLICY_TABLES.wideningRequests)} request
       JOIN ${qualified(POLICY_TABLES.resources)} resource ON resource.id = request.resource_id
      WHERE request.id = $1::uuid`,
					[requestId],
				),
				[
					{
						closed: true,
						closedBy: await userIdOf(migration, CAST.administrator.subject),
						outcome: 'superseded',
						sameInstant: true,
					},
				],
			);
			assert.deepEqual(
				(await retirementsOf(migration)).map((data) => data['closedWideningRequestId']),
				[requestId],
			);
			assertRefused(
				await decideWideningRequest(
					await administratorCaller(harness, { mint: steppedUpSignIn() }),
					requestId,
					'confirm',
				),
				PROBLEMS.wideningRequestNotFound,
				'confirming the request closed by the retirement of STUDY-R1',
			);
		});
	});

	test('records no closedWideningRequestId when no widening request was open', async () => {
		await withHarness({ applications: APPLICATIONS, fixture: OWNED_R1 }, async (harness) => {
			const { migration } = harness.clients;
			const administrator = await administratorCaller(harness);

			assertSucceeded(await retireResource(administrator, RESOURCES.r1), 'retiring STUDY-R1');

			assert.deepEqual(
				(await retirementsOf(migration)).map((data) => Object.hasOwn(data, 'closedWideningRequestId')),
				[false],
			);
		});
	});
});
