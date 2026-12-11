import assert from 'node:assert/strict';
import { suite, test, type TestContext } from 'node:test';

import pg from 'pg';

import {
	committedQuery,
	migrateDatabaseInProcess,
	openEmptyDatabase,
	selectRows,
} from '../../testing/fixtures/database.js';
import { DATABASE_ROLES, type TestDatabase } from '../../testing/harness/database.js';
import { inTransactionAs, SYSTEM_ACTOR } from '../../testing/harness/policy.js';

const BEFORE = '0026_widening_requests';

const AFTER = '0027_resource_details';

interface Privileges {
	deletes: boolean;
	inserts: boolean;
	reads: boolean;
	updates: readonly string[];
}

interface Named {
	name: string;
}

// The two tables as migration 0026 left them: the names, and the column naming a definition in a value's row.
const OLD_NAMES = { definitions: 'resource_fields', idColumn: 'field_id', values: 'resource_field_values' };

// The two tables as this migration names them.
const NEW_NAMES = { definitions: 'resource_details', idColumn: 'detail_id', values: 'resource_detail_values' };

// A store as the release before this migration left it, holding one resource with a value for one definition, as
// the store's tables then named them.
const storeBefore = async (
	context: TestContext,
): Promise<{ database: TestDatabase; owner: pg.Client; resourceId: string }> => {
	const database = await openEmptyDatabase(context);
	await migrateDatabaseInProcess(database, { target: BEFORE });
	const owner = await database.connect('migration');
	const schema = pg.escapeIdentifier(database.schema);
	const resourceId = await inTransactionAs(owner, SYSTEM_ACTOR, async () => {
		const [user] = await selectRows<{ id: string }>(
			owner,
			`INSERT INTO ${schema}.users (created_at) VALUES (now()) RETURNING id`,
		);
		await owner.query(
			`INSERT INTO ${schema}.user_identities (user_id, idp_issuer, idp_subject_id, added_at)
       VALUES ($1, 'https://idp.example.org/realms/usher', 'subject-ana', now())`,
			[user?.id],
		);
		const [resource] = await selectRows<{ id: string }>(
			owner,
			`INSERT INTO ${schema}.resources (external_id, name, base_tier, registered_by, registered_at, updated_at)
       VALUES ('STUDY-D1', 'A study', 'grant', $1, now(), now()) RETURNING id`,
			[user?.id],
		);
		return resource?.id ?? '';
	});
	await committedQuery(
		owner,
		`INSERT INTO ${schema}.${OLD_NAMES.definitions} (name, description) VALUES ('organization', 'Who runs the study')`,
	);
	await committedQuery(
		owner,
		`INSERT INTO ${schema}.${OLD_NAMES.values} (resource_id, ${OLD_NAMES.idColumn}, value)
     SELECT $1, id, 'Institut Exemple du Sud' FROM ${schema}.${OLD_NAMES.definitions} WHERE name = 'organization'`,
		[resourceId],
	);
	return { database, owner, resourceId };
};

// What the runtime role may do with a table, each column it may update named.
const privilegesOn = async (
	client: pg.ClientBase,
	schema: string,
	table: string,
	columns: readonly string[],
): Promise<Privileges> => {
	const qualified = `${pg.escapeIdentifier(schema)}.${table}`;
	const [held] = await selectRows<{ deletes: boolean; inserts: boolean; reads: boolean }>(
		client,
		`SELECT has_table_privilege($1, $2, 'DELETE') AS deletes,
            has_table_privilege($1, $2, 'INSERT') AS inserts,
            has_table_privilege($1, $2, 'SELECT') AS reads`,
		[DATABASE_ROLES.runtime, qualified],
	);
	const updatable = await selectRows<{ column: string; updates: boolean }>(
		client,
		`SELECT column_name AS "column", has_column_privilege($1, $2, column_name, 'UPDATE') AS updates
       FROM unnest($3::text[]) AS column_name`,
		[DATABASE_ROLES.runtime, qualified, [...columns]],
	);
	return {
		deletes: held?.deletes ?? false,
		inserts: held?.inserts ?? false,
		reads: held?.reads ?? false,
		updates: updatable.filter(({ updates }) => updates).map(({ column }) => column),
	};
};

// The names of one kind of object the schema holds on a table, sorted in byte order.
const indexesOn = (client: pg.ClientBase, schema: string, table: string): Promise<readonly Named[]> =>
	selectRows<Named>(
		client,
		`SELECT indexname AS name FROM pg_indexes WHERE schemaname = $1 AND tablename = $2 ORDER BY indexname COLLATE "C"`,
		[schema, table],
	);

const constraintsOn = (client: pg.ClientBase, schema: string, table: string): Promise<readonly Named[]> =>
	selectRows<Named>(
		client,
		`SELECT constraint_.conname AS name
       FROM pg_constraint constraint_
       JOIN pg_class relation ON relation.oid = constraint_.conrelid
       JOIN pg_namespace namespace ON namespace.oid = relation.relnamespace
      WHERE namespace.nspname = $1 AND relation.relname = $2
      ORDER BY constraint_.conname COLLATE "C"`,
		[schema, table],
	);

const triggersOn = (client: pg.ClientBase, schema: string, table: string): Promise<readonly Named[]> =>
	selectRows<Named>(
		client,
		`SELECT trigger_.tgname AS name
       FROM pg_trigger trigger_
       JOIN pg_class relation ON relation.oid = trigger_.tgrelid
       JOIN pg_namespace namespace ON namespace.oid = relation.relnamespace
      WHERE namespace.nspname = $1 AND relation.relname = $2 AND NOT trigger_.tgisinternal
      ORDER BY trigger_.tgname COLLATE "C"`,
		[schema, table],
	);

// Every relation, constraint and table column of the schema whose name still carries the old names.
const oldNamesLeft = (client: pg.ClientBase, schema: string): Promise<readonly Named[]> =>
	selectRows<Named>(
		client,
		`SELECT relation.relname AS name
       FROM pg_class relation JOIN pg_namespace namespace ON namespace.oid = relation.relnamespace
      WHERE namespace.nspname = $1 AND relation.relname ~ 'resource_field|field_id'
     UNION ALL
     SELECT constraint_.conname
       FROM pg_constraint constraint_ JOIN pg_namespace namespace ON namespace.oid = constraint_.connamespace
      WHERE namespace.nspname = $1 AND constraint_.conname ~ 'resource_field|field_id'
     UNION ALL
     SELECT attribute.attname
       FROM pg_attribute attribute
       JOIN pg_class relation ON relation.oid = attribute.attrelid
       JOIN pg_namespace namespace ON namespace.oid = relation.relnamespace
      WHERE namespace.nspname = $1 AND relation.relkind = 'r' AND attribute.attname = 'field_id'
     ORDER BY 1`,
		[schema],
	);

suite("the migration renaming a resource's instance-defined fields its details", () => {
	test('keeps every definition and every value held before it, under the new names', async (context: TestContext) => {
		const { database, owner, resourceId } = await storeBefore(context);
		const schema = pg.escapeIdentifier(database.schema);

		await migrateDatabaseInProcess(database, { target: AFTER });

		assert.deepEqual(await selectRows(owner, `SELECT description, name FROM ${schema}.${NEW_NAMES.definitions}`), [
			{ description: 'Who runs the study', name: 'organization' },
		]);
		assert.deepEqual(
			await selectRows(
				owner,
				`SELECT definition.name, held.resource_id AS "resourceId", held.value
           FROM ${schema}.${NEW_NAMES.values} held
           JOIN ${schema}.${NEW_NAMES.definitions} definition ON definition.id = held.${NEW_NAMES.idColumn}`,
			),
			[{ name: 'organization', resourceId, value: 'Institut Exemple du Sud' }],
		);
		await owner.end();
	});

	test('leaves no table, column, index or constraint carrying the old names, each of the two tables holding those named after its new name', async (context: TestContext) => {
		const { database, owner } = await storeBefore(context);

		await migrateDatabaseInProcess(database, { target: AFTER });

		assert.deepEqual(await oldNamesLeft(owner, database.schema), []);
		assert.deepEqual(await indexesOn(owner, database.schema, NEW_NAMES.definitions), [
			{ name: 'resource_details_name_key' },
			{ name: 'resource_details_name_unique' },
			{ name: 'resource_details_pkey' },
		]);
		assert.deepEqual(await constraintsOn(owner, database.schema, NEW_NAMES.definitions), [
			{ name: 'resource_details_name_check' },
			{ name: 'resource_details_name_key' },
			{ name: 'resource_details_pkey' },
		]);
		assert.deepEqual(await indexesOn(owner, database.schema, NEW_NAMES.values), [
			{ name: 'resource_detail_values_detail_id' },
			{ name: 'resource_detail_values_pkey' },
		]);
		assert.deepEqual(await constraintsOn(owner, database.schema, NEW_NAMES.values), [
			{ name: 'resource_detail_values_detail_id_fkey' },
			{ name: 'resource_detail_values_pkey' },
			{ name: 'resource_detail_values_resource_id_fkey' },
		]);
		assert.deepEqual(
			await selectRows(owner, `SELECT to_regclass($1) AS "oldTable"`, [
				`${database.schema}.${OLD_NAMES.definitions}`,
			]),
			[{ oldTable: null }],
		);
		await owner.end();
	});

	test('keeps the triggers of both tables, so a change after it is recorded under the new names, and earlier records keep the names they were written under', async (context: TestContext) => {
		const { database, owner } = await storeBefore(context);
		const schema = pg.escapeIdentifier(database.schema);
		const triggersBefore = [
			await triggersOn(owner, database.schema, OLD_NAMES.definitions),
			await triggersOn(owner, database.schema, OLD_NAMES.values),
		];

		await migrateDatabaseInProcess(database, { target: AFTER });
		await committedQuery(owner, `INSERT INTO ${schema}.${NEW_NAMES.definitions} (name) VALUES ('funder')`);

		assert.deepEqual(triggersBefore, [
			[{ name: 'raise_policy_generation' }, { name: 'record_change' }],
			[{ name: 'raise_policy_generation' }, { name: 'record_change' }],
		]);
		assert.deepEqual(
			[
				await triggersOn(owner, database.schema, NEW_NAMES.definitions),
				await triggersOn(owner, database.schema, NEW_NAMES.values),
			],
			triggersBefore,
		);
		assert.deepEqual(
			await selectRows(
				owner,
				`SELECT table_name AS "tableName", operation FROM ${schema}.change_records
          WHERE table_name = ANY ($1::text[]) ORDER BY recorded_at`,
				[[OLD_NAMES.definitions, OLD_NAMES.values, NEW_NAMES.definitions, NEW_NAMES.values]],
			),
			[
				{ operation: 'INSERT', tableName: 'resource_fields' },
				{ operation: 'INSERT', tableName: 'resource_field_values' },
				{ operation: 'INSERT', tableName: 'resource_details' },
			],
		);
		await owner.end();
	});

	test('leaves the runtime role exactly the privileges it held on both tables', async (context: TestContext) => {
		const { database, owner } = await storeBefore(context);
		const before = {
			definitions: await privilegesOn(owner, database.schema, OLD_NAMES.definitions, [
				'description',
				'id',
				'name',
			]),
			values: await privilegesOn(owner, database.schema, OLD_NAMES.values, [
				OLD_NAMES.idColumn,
				'resource_id',
				'value',
			]),
		};

		await migrateDatabaseInProcess(database, { target: AFTER });

		assert.deepEqual(before, {
			definitions: { deletes: true, inserts: true, reads: true, updates: ['description'] },
			values: { deletes: true, inserts: true, reads: true, updates: ['value'] },
		});
		assert.deepEqual(
			{
				definitions: await privilegesOn(owner, database.schema, NEW_NAMES.definitions, [
					'description',
					'id',
					'name',
				]),
				values: await privilegesOn(owner, database.schema, NEW_NAMES.values, [
					NEW_NAMES.idColumn,
					'resource_id',
					'value',
				]),
			},
			before,
		);
		await owner.end();
	});
});
