import assert from 'node:assert/strict';
import { suite, test } from 'node:test';

import pg from 'pg';

import {
	committedInsert,
	committedQuery,
	decisionRow,
	grantRow,
	INSUFFICIENT_PRIVILEGE,
	INTEGRITY,
	migrateDatabaseInProcess,
	openEmptyDatabase,
	openSeededDatabase,
	readColumns,
	selectRows,
	stewardOf,
	writeOutcome,
} from '../../testing/fixtures/database.js';
import {
	inTransactionAs,
	POLICY_CONSTRAINTS,
	POLICY_TABLES,
	qualified,
	seededId,
	SYSTEM_ACTOR,
} from '../../testing/harness/policy.js';

const { grantDecisions, grants } = POLICY_TABLES;

// A row with its origin as given, or with none where none is given.
const withOrigin = (row: Readonly<Record<string, unknown>>, origin: string | undefined) => {
	const { origin: _omitted, ...withoutOrigin } = row;
	return origin === undefined ? withoutOrigin : { ...withoutOrigin, origin };
};

suite("the migration recording each grant's and each decision's origin", () => {
	test('gives grants and their decisions an origin column of text that refuses null and holds no default', async (context) => {
		const { owner } = await openSeededDatabase(context);

		const columns = (await readColumns(owner)).filter(({ column }) => column === 'origin');
		const defaults = await selectRows<{ columnDefault: string | null; table: string }>(
			owner,
			`SELECT table_name AS table, column_default AS "columnDefault" FROM information_schema.columns
        WHERE column_name = 'origin' AND table_name IN ('grant_decisions', 'grants') ORDER BY table_name`,
		);

		assert.deepEqual(
			columns.map(({ notNull, table, type }) => ({ notNull, table, type })),
			[
				{ notNull: true, table: 'grant_decisions', type: 'text' },
				{ notNull: true, table: 'grants', type: 'text' },
			],
		);
		assert.deepEqual(defaults, [
			{ columnDefault: null, table: 'grant_decisions' },
			{ columnDefault: null, table: 'grants' },
		]);
	});

	test('takes a grant from the Management API and one from the EGO import, and refuses one naming no origin or another', async (context) => {
		const { owner, seeded } = await openSeededDatabase(context);
		const grantOn = (resource: string, origin: string | undefined) =>
			withOrigin(
				grantRow({
					grantedBy: stewardOf(seeded),
					holderUserId: seededId(seeded.users, 'cy'),
					recordCategoryId: seededId(seeded.categories, 'unmarked'),
					resourceId: seededId(seeded.resources, resource),
					roleId: seededId(seeded.roles, 'viewer'),
				}),
				origin,
			);

		const outcomes = {
			egoImport: await writeOutcome(committedInsert(owner, grants, grantOn('STUDY-A1', 'egoImport'))),
			managementApi: await writeOutcome(committedInsert(owner, grants, grantOn('STUDY-B2', 'managementApi'))),
			none: await writeOutcome(committedInsert(owner, grants, grantOn('STUDY-A1', undefined))),
			other: await writeOutcome(committedInsert(owner, grants, grantOn('STUDY-A1', 'passport'))),
			wrongCase: await writeOutcome(committedInsert(owner, grants, grantOn('STUDY-A1', 'EgoImport'))),
		};

		assert.deepEqual(outcomes, {
			egoImport: 'accepted',
			managementApi: 'accepted',
			none: INTEGRITY.notNull,
			other: INTEGRITY.check,
			wrongCase: INTEGRITY.check,
		});
		await assert.rejects(committedInsert(owner, grants, grantOn('STUDY-A1', 'passport')), {
			constraint: POLICY_CONSTRAINTS.grantOriginKnown,
		});
	});

	test('takes a decision from the Management API and one from the EGO import, and refuses one naming no origin or another', async (context) => {
		const { owner, seeded } = await openSeededDatabase(context);
		const grantId = seededId(seeded.grants, 'anaViews');
		const userId = seededId(seeded.users, 'ana');
		const decisionAt = (minute: number, origin: string | undefined) =>
			withOrigin(
				decisionRow({
					decidedAt: new Date(Date.UTC(2026, 10, 1, 12, minute)),
					decision: 'accepted',
					grantId,
					userId,
				}),
				origin,
			);

		const outcomes = {
			egoImport: await writeOutcome(committedInsert(owner, grantDecisions, decisionAt(1, 'egoImport'))),
			managementApi: await writeOutcome(committedInsert(owner, grantDecisions, decisionAt(2, 'managementApi'))),
			none: await writeOutcome(committedInsert(owner, grantDecisions, decisionAt(3, undefined))),
			other: await writeOutcome(committedInsert(owner, grantDecisions, decisionAt(4, 'passport'))),
			wrongCase: await writeOutcome(committedInsert(owner, grantDecisions, decisionAt(5, 'EgoImport'))),
		};

		assert.deepEqual(outcomes, {
			egoImport: 'accepted',
			managementApi: 'accepted',
			none: INTEGRITY.notNull,
			other: INTEGRITY.check,
			wrongCase: INTEGRITY.check,
		});
		await assert.rejects(committedInsert(owner, grantDecisions, decisionAt(6, 'passport')), {
			constraint: POLICY_CONSTRAINTS.grantDecisionOriginKnown,
		});
	});

	test("refuses the Controller's role a change of either origin once written", async (context) => {
		const { database } = await openSeededDatabase(context);
		const controller = await database.connect('runtime');

		const onGrants = await writeOutcome(
			committedQuery(controller, `UPDATE ${qualified(grants)} SET origin = 'egoImport'`),
		);
		const onDecisions = await writeOutcome(
			committedQuery(controller, `UPDATE ${qualified(grantDecisions)} SET origin = 'egoImport'`),
		);
		await controller.end();

		assert.deepEqual([onGrants, onDecisions], [INSUFFICIENT_PRIVILEGE, INSUFFICIENT_PRIVILEGE]);
	});

	test('records every grant and decision written before it as written through the Management API', async (context) => {
		const database = await openEmptyDatabase(context);
		await migrateDatabaseInProcess(database, { target: '0020_step_up_settings' });
		const owner = await database.connect('migration');
		const schema = pg.escapeIdentifier(database.schema);
		await inTransactionAs(owner, SYSTEM_ACTOR, async () => {
			const [user] = (
				await owner.query<{ id: string }>(
					`INSERT INTO ${schema}.users (created_at) VALUES (now()) RETURNING id`,
				)
			).rows;
			await owner.query(
				`INSERT INTO ${schema}.user_identities (user_id, idp_issuer, idp_subject_id, added_at)
         VALUES ($1, 'https://idp.example.org/realms/usher', 'subject-ana', now())`,
				[user?.id],
			);
			const [resource] = (
				await owner.query<{ id: string }>(
					`INSERT INTO ${schema}.resources (external_id, name, base_tier, registered_by, registered_at, updated_at)
           VALUES ('STUDY-O1', 'A study', 'grant', $1, now(), now()) RETURNING id`,
					[user?.id],
				)
			).rows;
			const [role] = (
				await owner.query<{ id: string }>(
					`INSERT INTO ${schema}.roles (name, plane) VALUES ('owner', 'control') RETURNING id`,
				)
			).rows;
			const [grant] = (
				await owner.query<{ id: string }>(
					`INSERT INTO ${schema}.grants (resource_id, holder_user_id, role_id, granted_by, granted_at)
           VALUES ($1, $2, $3, $2, now()) RETURNING id`,
					[resource?.id, user?.id, role?.id],
				)
			).rows;
			await owner.query(
				`INSERT INTO ${schema}.grant_decisions (user_id, grant_id, decision, capabilities, decided_at)
         VALUES ($1, $2, 'accepted', '{}', now())`,
				[user?.id, grant?.id],
			);
		});

		const before = await selectRows<{ decisions: number; grants: number }>(
			owner,
			`SELECT (SELECT count(*)::int FROM ${schema}.grants) AS grants,
              (SELECT count(*)::int FROM ${schema}.grant_decisions) AS decisions`,
		);

		await migrateDatabaseInProcess(database, { target: '0021_grant_origins' });
		const origins = await selectRows<{ decision: string; grant: string }>(
			owner,
			`SELECT (SELECT origin FROM ${schema}.grants) AS grant, (SELECT origin FROM ${schema}.grant_decisions) AS decision`,
		);
		await owner.end();

		assert.deepEqual(before, [{ decisions: 1, grants: 1 }]);
		assert.deepEqual(origins, [{ decision: 'managementApi', grant: 'managementApi' }]);
	});
});
