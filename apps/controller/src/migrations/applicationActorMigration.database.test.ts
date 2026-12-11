import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { suite, test, type TestContext } from 'node:test';

import pg from 'pg';

import {
	committedQuery,
	INTEGRITY,
	openSeededDatabase,
	selectRows,
	writeOutcome,
} from '../../testing/fixtures/database.js';

// A change record written by the trigger, for a change made by one actor to a table recording its changes.
const changeBy = async (
	owner: pg.ClientBase,
	schema: string,
	actor: { id: string; type: 'application' | 'human' | 'serviceAccount' },
): Promise<readonly { actorType: string; actorId: string | null }[]> => {
	await committedQuery(
		owner,
		`UPDATE ${pg.escapeIdentifier(schema)}.resources SET description = 'changed by an actor' WHERE external_id = 'STUDY-A1'`,
		[],
		actor,
	);
	return selectRows<{ actorId: string | null; actorType: string }>(
		owner,
		`SELECT actor_type AS "actorType", idp_subject_id AS "actorId"
       FROM ${pg.escapeIdentifier(schema)}.change_records
      WHERE table_name = 'resources' AND actor_type = $1 AND idp_subject_id = $2`,
		[actor.type, actor.id],
	);
};

suite('the application actor migration', () => {
	test("records a change an application made, naming the application's id as its actor, as it records a person's or a service account's", async (context: TestContext) => {
		const { database, owner } = await openSeededDatabase(context);
		const applicationId = randomUUID();

		const records = await changeBy(owner, database.schema, { id: applicationId, type: 'application' });

		assert.deepEqual(records, [{ actorId: applicationId, actorType: 'application' }]);
		await owner.end();
	});

	test('refuses a change record naming an application with no id, and an id on the kinds that name nobody, by the actor-named check', async (context: TestContext) => {
		const { database, owner } = await openSeededDatabase(context);
		const table = `${pg.escapeIdentifier(database.schema)}.change_records`;
		const insert = (actorType: string, subject: string | null): Promise<unknown> =>
			committedQuery(
				owner,
				`INSERT INTO ${table} (table_name, operation, row_key, new_row, actor_type, idp_subject_id)
         VALUES ('resources', 'INSERT', '{}'::jsonb, '{}'::jsonb, $1, $2)`,
				[actorType, subject],
			);

		const outcomes = [
			await writeOutcome(insert('application', null)),
			await writeOutcome(insert('application', '')),
			await writeOutcome(insert('system', randomUUID())),
			await writeOutcome(insert('application', randomUUID())),
		];

		assert.deepEqual(outcomes, [INTEGRITY.check, INTEGRITY.check, INTEGRITY.check, 'accepted']);
		await owner.end();
	});

	test('still refuses an actor kind it does not know', async (context: TestContext) => {
		const { database, owner } = await openSeededDatabase(context);

		const outcome = await writeOutcome(
			committedQuery(
				owner,
				`INSERT INTO ${pg.escapeIdentifier(database.schema)}.change_records (table_name, operation, row_key, new_row, actor_type, idp_subject_id)
         VALUES ('resources', 'INSERT', '{}'::jsonb, '{}'::jsonb, 'robot', $1)`,
				[randomUUID()],
			),
		);

		assert.equal(outcome, INTEGRITY.check);
		await owner.end();
	});
});
