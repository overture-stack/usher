import assert from 'node:assert/strict';
import { suite, test, type TestContext } from 'node:test';

import pg from 'pg';

import {
	committedQuery,
	INSUFFICIENT_PRIVILEGE,
	INTEGRITY,
	migrateDatabaseInProcess,
	openEmptyDatabase,
	openSeededDatabase,
	readColumns,
	selectRows,
	violation,
	writeOutcome,
} from '../../testing/fixtures/database.js';
import { inTransactionAs, seededId, SYSTEM_ACTOR } from '../../testing/harness/policy.js';

const BEFORE = '0025_resource_field_names_any_case';

const AFTER = '0026_widening_requests';

// The rule refusing a change to a closed request is raised by the shared refusal function, so it reports the
// integrity class of PL/pgSQL's own raise.
const REFUSED_CHANGE = '23000';

const ASKED_AT = new Date('2026-12-01T10:00:00Z');

const CLOSED_AT = new Date('2026-12-02T10:00:00Z');

const EARLIER_THAN_ASKED = new Date('2026-11-30T10:00:00Z');

// A request to widen a resource's base tier from grant to open, asked by the given person.
const widening = (resourceId: string, askerId: string, overrides: Readonly<Record<string, unknown>> = {}) => ({
	base_tier_after: 'open',
	base_tier_before: 'grant',
	requested_at: ASKED_AT,
	requested_by: askerId,
	resource_id: resourceId,
	...overrides,
});

// Inserts one request by plain SQL, under the system actor, in a transaction of its own.
const insertRequest = (
	client: pg.ClientBase,
	schema: string,
	row: Readonly<Record<string, unknown>>,
): Promise<unknown> => {
	const columns = Object.keys(row);
	return committedQuery(
		client,
		`INSERT INTO ${pg.escapeIdentifier(schema)}.widening_requests (${columns.join(', ')})
     VALUES (${columns.map((_, index) => `$${index + 1}`).join(', ')})`,
		Object.values(row),
	);
};

const requestOf = (
	client: pg.ClientBase,
	schema: string,
	resourceId: string,
): Promise<readonly { outcome: string | null }[]> =>
	selectRows<{ outcome: string | null }>(
		client,
		`SELECT outcome FROM ${pg.escapeIdentifier(schema)}.widening_requests WHERE resource_id = $1 ORDER BY requested_at`,
		[resourceId],
	);

suite('the widening requests migration', () => {
	test('creates widening_requests with the columns the base and curator widenings need, and no others', async (context: TestContext) => {
		const { owner } = await openSeededDatabase(context);

		const columns = (await readColumns(owner))
			.filter(({ table }) => table === 'widening_requests')
			.map(({ column, notNull }) => ({ column, notNull }))
			.sort((left, right) => left.column.localeCompare(right.column));

		assert.deepEqual(
			columns.map(({ column }) => column),
			[
				'base_tier_after',
				'base_tier_before',
				'closed_at',
				'closed_by',
				'curators_reach_staged_records_after',
				'curators_reach_staged_records_before',
				'id',
				'outcome',
				'requested_at',
				'requested_by',
				'resource_id',
			],
		);
		assert.deepEqual(
			columns.filter(({ notNull }) => notNull).map(({ column }) => column),
			['id', 'requested_at', 'requested_by', 'resource_id'],
		);
		await owner.end();
	});

	test('leaves a resource registered before it as it was, with no widening request', async (context: TestContext) => {
		const database = await openEmptyDatabase(context);
		await migrateDatabaseInProcess(database, { target: BEFORE });
		const owner = await database.connect('migration');
		const schema = pg.escapeIdentifier(database.schema);
		await inTransactionAs(owner, SYSTEM_ACTOR, async () => {
			const [user] = await selectRows<{ id: string }>(
				owner,
				`INSERT INTO ${schema}.users (created_at) VALUES (now()) RETURNING id`,
			);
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
		const resources = await selectRows<{ baseTier: string; externalId: string; reach: boolean }>(
			owner,
			`SELECT external_id AS "externalId", base_tier AS "baseTier", curators_reach_staged_records AS reach
         FROM ${schema}.resources ORDER BY external_id`,
		);
		const requests = await selectRows<{ id: string }>(owner, `SELECT id FROM ${schema}.widening_requests`);
		await owner.end();

		assert.deepEqual(resources, [{ baseTier: 'grant', externalId: 'STUDY-O1', reach: false }]);
		assert.deepEqual(requests, []);
	});

	test('refuses a base tier change that narrows access, by the constraint naming the widening pairs', async (context: TestContext) => {
		const { database, owner, seeded } = await openSeededDatabase(context);
		const asker = seededId(seeded.users, 'ana');
		const resource = seededId(seeded.resources, 'STUDY-A1');

		await assert.rejects(
			insertRequest(
				owner,
				database.schema,
				widening(resource, asker, { base_tier_after: 'grant', base_tier_before: 'open' }),
			),
			violation(INTEGRITY.check, 'widening_requests_base_tier_widens'),
		);
		await owner.end();
	});

	test('refuses a base tier that is set on one side alone, by the constraint requiring both or neither', async (context: TestContext) => {
		const { database, owner, seeded } = await openSeededDatabase(context);
		const asker = seededId(seeded.users, 'ana');
		const resource = seededId(seeded.resources, 'STUDY-A1');

		await assert.rejects(
			insertRequest(owner, database.schema, widening(resource, asker, { base_tier_after: null })),
			violation(INTEGRITY.check, 'widening_requests_base_tier_pair'),
		);
		await owner.end();
	});

	test('refuses a curator widening whose before is true, by the constraint requiring it false and then true', async (context: TestContext) => {
		const { database, owner, seeded } = await openSeededDatabase(context);
		const asker = seededId(seeded.users, 'ana');
		const resource = seededId(seeded.resources, 'STUDY-A1');

		await assert.rejects(
			insertRequest(
				owner,
				database.schema,
				widening(resource, asker, {
					base_tier_after: null,
					base_tier_before: null,
					curators_reach_staged_records_after: true,
					curators_reach_staged_records_before: true,
				}),
			),
			violation(INTEGRITY.check, 'widening_requests_curators_widens'),
		);
		await owner.end();
	});

	test('refuses a request that widens neither the base tier nor the curators, by the constraint requiring one pair', async (context: TestContext) => {
		const { database, owner, seeded } = await openSeededDatabase(context);
		const asker = seededId(seeded.users, 'ana');
		const resource = seededId(seeded.resources, 'STUDY-A1');

		await assert.rejects(
			insertRequest(
				owner,
				database.schema,
				widening(resource, asker, { base_tier_after: null, base_tier_before: null }),
			),
			violation(INTEGRITY.check, 'widening_requests_changes_something'),
		);
		await owner.end();
	});

	test('refuses an outcome without a closing instant, by the constraint keeping them together', async (context: TestContext) => {
		const { database, owner, seeded } = await openSeededDatabase(context);
		const asker = seededId(seeded.users, 'ana');
		const resource = seededId(seeded.resources, 'STUDY-A1');

		await assert.rejects(
			insertRequest(
				owner,
				database.schema,
				widening(resource, asker, {
					closed_by: seededId(seeded.users, 'cy'),
					outcome: 'declined',
				}),
			),
			violation(INTEGRITY.check, 'widening_requests_closed_pair'),
		);
		await owner.end();
	});

	test('refuses a confirmed request that names no one closing it, by the constraint tying closed_by to the outcome', async (context: TestContext) => {
		const { database, owner, seeded } = await openSeededDatabase(context);
		const asker = seededId(seeded.users, 'ana');
		const resource = seededId(seeded.resources, 'STUDY-A1');

		await assert.rejects(
			insertRequest(
				owner,
				database.schema,
				widening(resource, asker, { closed_at: CLOSED_AT, outcome: 'confirmed' }),
			),
			violation(INTEGRITY.check, 'widening_requests_closed_by_when_closed'),
		);
		await owner.end();
	});

	test('refuses a lapsed request that names someone closing it, since the Controller closes it and nobody does', async (context: TestContext) => {
		const { database, owner, seeded } = await openSeededDatabase(context);
		const asker = seededId(seeded.users, 'ana');
		const resource = seededId(seeded.resources, 'STUDY-A1');

		await assert.rejects(
			insertRequest(
				owner,
				database.schema,
				widening(resource, asker, {
					closed_at: CLOSED_AT,
					closed_by: seededId(seeded.users, 'cy'),
					outcome: 'lapsed',
				}),
			),
			violation(INTEGRITY.check, 'widening_requests_closed_by_when_closed'),
		);
		await owner.end();
	});

	test('refuses a request confirmed by the person who asked for it, by the constraint keeping the closer another person', async (context: TestContext) => {
		const { database, owner, seeded } = await openSeededDatabase(context);
		const asker = seededId(seeded.users, 'ana');
		const resource = seededId(seeded.resources, 'STUDY-A1');

		await assert.rejects(
			insertRequest(
				owner,
				database.schema,
				widening(resource, asker, { closed_at: CLOSED_AT, closed_by: asker, outcome: 'confirmed' }),
			),
			violation(INTEGRITY.check, 'widening_requests_closed_by_another'),
		);
		await owner.end();
	});

	test('refuses a request withdrawn by someone other than the person who asked for it', async (context: TestContext) => {
		const { database, owner, seeded } = await openSeededDatabase(context);
		const asker = seededId(seeded.users, 'ana');
		const resource = seededId(seeded.resources, 'STUDY-A1');

		await assert.rejects(
			insertRequest(
				owner,
				database.schema,
				widening(resource, asker, {
					closed_at: CLOSED_AT,
					closed_by: seededId(seeded.users, 'cy'),
					outcome: 'withdrawn',
				}),
			),
			violation(INTEGRITY.check, 'widening_requests_closed_by_another'),
		);
		await owner.end();
	});

	test('refuses a request closed before the instant it was asked', async (context: TestContext) => {
		const { database, owner, seeded } = await openSeededDatabase(context);
		const asker = seededId(seeded.users, 'ana');
		const resource = seededId(seeded.resources, 'STUDY-A1');

		await assert.rejects(
			insertRequest(
				owner,
				database.schema,
				widening(resource, asker, { closed_at: EARLIER_THAN_ASKED, outcome: 'lapsed' }),
			),
			violation(INTEGRITY.check, 'widening_requests_closed_after_requested'),
		);
		await owner.end();
	});

	test('refuses a second open request for a resource while the first is open, and allows one once the first is closed', async (context: TestContext) => {
		const { database, owner, seeded } = await openSeededDatabase(context);
		const asker = seededId(seeded.users, 'ana');
		const resource = seededId(seeded.resources, 'STUDY-A1');
		await insertRequest(owner, database.schema, widening(resource, asker));

		await assert.rejects(
			insertRequest(owner, database.schema, widening(resource, asker, { base_tier_after: 'registered' })),
			violation(INTEGRITY.unique, 'widening_requests_one_open_per_resource'),
		);
		await committedQuery(
			owner,
			`UPDATE ${pg.escapeIdentifier(database.schema)}.widening_requests
          SET outcome = 'withdrawn', closed_at = $2, closed_by = $1
        WHERE resource_id = $3`,
			[asker, CLOSED_AT, resource],
		);
		await insertRequest(owner, database.schema, widening(resource, asker, { base_tier_after: 'registered' }));

		assert.deepEqual(await requestOf(owner, database.schema, resource), [
			{ outcome: 'withdrawn' },
			{ outcome: null },
		]);
		await owner.end();
	});

	test('refuses any change to the outcome, closing instant or closer of a request once its outcome is set', async (context: TestContext) => {
		const { database, owner, seeded } = await openSeededDatabase(context);
		const asker = seededId(seeded.users, 'ana');
		const resource = seededId(seeded.resources, 'STUDY-A1');
		const schema = pg.escapeIdentifier(database.schema);
		await insertRequest(owner, database.schema, widening(resource, asker));
		await committedQuery(
			owner,
			`UPDATE ${schema}.widening_requests SET outcome = 'confirmed', closed_at = $2, closed_by = $3 WHERE resource_id = $1`,
			[resource, CLOSED_AT, seededId(seeded.users, 'cy')],
		);
		const change = (assignments: string, parameters: readonly unknown[]) =>
			committedQuery(owner, `UPDATE ${schema}.widening_requests SET ${assignments} WHERE resource_id = $1`, [
				resource,
				...parameters,
			]);

		await assert.rejects(
			change('outcome = $2', ['declined']),
			violation(REFUSED_CHANGE, 'widening_requests_outcome_kept'),
		);
		await assert.rejects(
			change('closed_at = $2', [new Date('2026-12-03T10:00:00Z')]),
			violation(REFUSED_CHANGE, 'widening_requests_outcome_kept'),
		);
		await assert.rejects(
			change('closed_by = $2', [asker]),
			violation(REFUSED_CHANGE, 'widening_requests_outcome_kept'),
		);
		assert.deepEqual(await requestOf(owner, database.schema, resource), [{ outcome: 'confirmed' }]);
		await owner.end();
	});

	test('lets the Controller role insert, select, close and delete a request, and refuses it an update of any other column', async (context: TestContext) => {
		const { database, owner, seeded } = await openSeededDatabase(context);
		const controller = await database.connect('runtime');
		const asker = seededId(seeded.users, 'ana');
		const resource = seededId(seeded.resources, 'STUDY-A1');
		const schema = pg.escapeIdentifier(database.schema);

		await insertRequest(controller, database.schema, widening(resource, asker));
		const closing = await writeOutcome(
			committedQuery(
				controller,
				`UPDATE ${schema}.widening_requests SET outcome = 'withdrawn', closed_at = $2, closed_by = $1 WHERE resource_id = $3`,
				[asker, CLOSED_AT, resource],
			),
		);
		const asked = await writeOutcome(
			committedQuery(
				controller,
				`UPDATE ${schema}.widening_requests SET requested_at = $2 WHERE resource_id = $1`,
				[resource, CLOSED_AT],
			),
		);
		await insertRequest(controller, database.schema, widening(resource, asker));
		const deleted = await writeOutcome(
			committedQuery(
				controller,
				`DELETE FROM ${schema}.widening_requests WHERE outcome IS NULL AND resource_id = $1`,
				[resource],
			),
		);
		const remaining = await requestOf(controller, database.schema, resource);
		await controller.end();
		await owner.end();

		assert.equal(closing, 'accepted');
		assert.equal(asked, INSUFFICIENT_PRIVILEGE);
		assert.equal(deleted, 'accepted');
		assert.deepEqual(remaining, [{ outcome: 'withdrawn' }]);
	});
});
