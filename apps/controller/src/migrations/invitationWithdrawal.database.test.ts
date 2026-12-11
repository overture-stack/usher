import assert from 'node:assert/strict';
import { suite, test } from 'node:test';

import {
	committedInsert,
	committedQuery,
	INSUFFICIENT_PRIVILEGE,
	INTEGRITY,
	invitationRow,
	openSeededDatabase,
	readColumns,
	selectRows,
	stewardOf,
	writeOutcome,
} from '../../testing/fixtures/database.js';
import { POLICY_TABLES, qualified, seededId } from '../../testing/harness/policy.js';

const { invitations } = POLICY_TABLES;

suite("an invitation's withdrawal", () => {
	test('gives invitations a withdrawal instant and the person who withdrew it, both empty until it is withdrawn', async (context) => {
		const { owner } = await openSeededDatabase(context);

		const columns = (await readColumns(owner)).filter(
			({ column, table }) => table === 'invitations' && column.startsWith('withdrawn'),
		);

		assert.deepEqual(
			columns.map(({ column, notNull, type }) => ({ column, notNull, type })),
			[
				{ column: 'withdrawn_at', notNull: false, type: 'timestamp with time zone' },
				{ column: 'withdrawn_by', notNull: false, type: 'uuid' },
			],
		);
	});

	test("lets the Controller's role record a withdrawal whole, and change nothing else of an invitation but its address's erasure", async (context) => {
		const { database, owner, seeded } = await openSeededDatabase(context);
		const steward = stewardOf(seeded);
		const invitation = await committedInsert(
			owner,
			invitations,
			invitationRow({
				email: 'invitee@example.org',
				invitedBy: steward,
				recordCategoryId: seededId(seeded.categories, 'controlled'),
				resourceId: seededId(seeded.resources, 'STUDY-A1'),
				roleId: seededId(seeded.roles, 'viewer'),
			}),
		);
		const id = String(invitation[invitations.columns.id]);
		const controller = await database.connect('runtime');
		const update = (assignments: string, values: readonly unknown[]) =>
			writeOutcome(
				committedQuery(controller, `UPDATE ${qualified(invitations)} SET ${assignments} WHERE id = $1`, [
					id,
					...values,
				]),
			);

		const outcomes = {
			halfRecorded: await update('withdrawn_at = now()', []),
			otherColumn: await update("invited_at = '2000-01-01T00:00:00Z'", []),
			whole: await update('withdrawn_at = now(), withdrawn_by = $2', [steward]),
		};
		const [stored] = await selectRows<{ withdrawn: boolean }>(
			owner,
			`SELECT withdrawn_at IS NOT NULL AND withdrawn_by IS NOT NULL AS withdrawn FROM ${qualified(invitations)} WHERE id = $1`,
			[id],
		);
		await controller.end();

		assert.deepEqual(outcomes, {
			halfRecorded: INTEGRITY.check,
			otherColumn: INSUFFICIENT_PRIVILEGE,
			whole: 'accepted',
		});
		assert.deepEqual(stored, { withdrawn: true });
	});
});
