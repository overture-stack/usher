import assert from 'node:assert/strict';
import { suite, test, type TestContext } from 'node:test';

import {
	checksOn,
	committedInsert,
	committedQuery,
	INSUFFICIENT_PRIVILEGE,
	INTEGRITY,
	invitationRow,
	openSeededDatabase,
	readColumns,
	selectRows,
	stewardOf,
	violation,
	writeOutcome,
} from '../../testing/fixtures/database.js';
import { inTurn, POLICY_TABLES, qualified, seededId } from '../../testing/harness/policy.js';
import { INVITATION_LAPSE_DAYS } from '../resourceStanding/index.js';

const { categories, changeRecords, invitationCategories, invitations } = POLICY_TABLES;

const move = (categoryId: string, resourceId: string): string =>
	`UPDATE ${qualified(categories)} SET ${categories.columns.resourceId} = '${resourceId}' WHERE ${categories.columns.id} = '${categoryId}'`;

const DAY_MILLISECONDS = 86_400_000;

// The code a trigger refusing a change raises with.
const KEPT_CODE = '23000';

// An invitation to STUDY-A1 for a viewer, made at the instant given, holding no link.
const seedInvitation = async (context: TestContext, { invitedAt = new Date() }: { invitedAt?: Date } = {}) => {
	const { database, owner, seeded } = await openSeededDatabase(context);
	const steward = stewardOf(seeded);
	const row = await committedInsert(owner, invitations, {
		...invitationRow({
			email: 'invitee@example.org',
			invitedBy: steward,
			resourceId: seededId(seeded.resources, 'STUDY-A1'),
			roleId: seededId(seeded.roles, 'viewer'),
		}),
		[invitations.columns.invitedAt]: invitedAt,
		[invitations.columns.linkTokenHash]: null,
	});
	return { database, id: String(row[invitations.columns.id]), owner, seeded, steward };
};

const longAgo = (): Date => new Date(Date.now() - (INVITATION_LAPSE_DAYS * DAY_MILLISECONDS + 1000));

const update = (id: string, assignments: string): string =>
	`UPDATE ${qualified(invitations)} SET ${assignments} WHERE id = '${id}'`;

const ERASED = 'email = NULL, address_erased_at = now()';

suite('the invitation claims migration', () => {
	test('lets an invitation hold no address and no link token, and records when its address was erased', async (context) => {
		const { owner } = await openSeededDatabase(context);

		const columns = (await readColumns(owner)).filter(
			({ column, table }) =>
				table === 'invitations' && ['address_erased_at', 'email', 'link_token_hash'].includes(column),
		);

		assert.deepEqual(
			columns.map(({ column, notNull, type }) => ({ column, notNull, type })),
			[
				{ column: 'email', notNull: false, type: 'text' },
				{ column: 'link_token_hash', notNull: false, type: 'bytea' },
				{ column: 'address_erased_at', notNull: false, type: 'timestamp with time zone' },
			],
		);
	});

	test('holds the categories an invitation promises in a table of their own, each once and each in a place of its own', async (context) => {
		const { id, owner, seeded } = await seedInvitation(context);
		const first = seededId(seeded.categories, 'controlled');
		const second = seededId(seeded.categories, 'unmarked');
		const place = (categoryId: string, position: number) =>
			writeOutcome(
				committedInsert(owner, invitationCategories, {
					[invitationCategories.columns.categoryId]: categoryId,
					[invitationCategories.columns.invitationId]: id,
					[invitationCategories.columns.position]: position,
				}),
			);

		const outcomes = [
			await place(first, 0),
			await place(first, 1),
			await place(second, 0),
			await place(second, -1),
			await place(second, 1),
		];

		assert.deepEqual(outcomes, ['accepted', INTEGRITY.unique, INTEGRITY.unique, INTEGRITY.check, 'accepted']);
		assert.deepEqual(
			await selectRows(
				owner,
				`SELECT ${invitationCategories.columns.position} AS position FROM ${qualified(invitationCategories)} ORDER BY position`,
			),
			[{ position: 0 }, { position: 1 }],
		);
	});

	test('refuses erasing an address apart from the instant it was erased, and the other way about', async (context) => {
		const { id, owner } = await seedInvitation(context, { invitedAt: longAgo() });

		const outcomes = [
			await writeOutcome(committedQuery(owner, update(id, 'email = NULL'))),
			await writeOutcome(committedQuery(owner, update(id, 'address_erased_at = now()'))),
			await writeOutcome(committedQuery(owner, update(id, ERASED))),
		];

		assert.deepEqual(outcomes, [INTEGRITY.check, INTEGRITY.check, 'accepted']);
	});

	test('refuses erasing the address of an invitation still pending, and lets it be erased once it has lapsed or been withdrawn', async (context) => {
		const pending = await seedInvitation(context);
		const lapsed = await seedInvitation(context, { invitedAt: longAgo() });
		const withdrawn = await seedInvitation(context);

		const outcomes = [
			await writeOutcome(committedQuery(pending.owner, update(pending.id, ERASED))),
			await writeOutcome(committedQuery(lapsed.owner, update(lapsed.id, ERASED))),
			await writeOutcome(
				committedQuery(
					withdrawn.owner,
					update(withdrawn.id, `withdrawn_at = now(), withdrawn_by = '${withdrawn.steward}', ${ERASED}`),
				),
			),
		];

		assert.deepEqual(outcomes, [INTEGRITY.check, 'accepted', 'accepted']);
	});

	test('holds in that refusal the hours of the days the Controller lets an invitation lapse in, so a change to INVITATION_LAPSE_DAYS fails until the check follows', async (context) => {
		const { owner } = await openSeededDatabase(context);

		const definitions = await checksOn(owner, invitations, invitations.columns.addressErasedAt);
		const hours = definitions.flatMap((definition) =>
			Array.from(definition.matchAll(/'(\d+):00:00'::interval/gu), ([, held]) => Number(held)),
		);

		assert.deepEqual(hours, [INVITATION_LAPSE_DAYS * 24]);
	});

	test("refuses an invitation naming another resource's own category, and a move of a category to another resource while an invitation names it, and lets an invitation name its own resource's and a global one", async (context) => {
		const { owner, seeded } = await openSeededDatabase(context);
		const steward = stewardOf(seeded);
		const invitationTo = async (externalId: string): Promise<string> =>
			String(
				(
					await committedInsert(
						owner,
						invitations,
						invitationRow({
							email: `${externalId.toLowerCase()}@example.org`,
							invitedBy: steward,
							resourceId: seededId(seeded.resources, externalId),
							roleId: seededId(seeded.roles, 'viewer'),
						}),
					)
				)[invitations.columns.id],
			);
		const name = (invitationId: string, categoryId: string) =>
			writeOutcome(
				committedInsert(owner, invitationCategories, {
					[invitationCategories.columns.categoryId]: categoryId,
					[invitationCategories.columns.invitationId]: invitationId,
					[invitationCategories.columns.position]: 0,
				}),
			);
		const onA1 = await invitationTo('STUDY-A1');
		const onB2 = await invitationTo('STUDY-B2');
		const internal = String(
			(
				await committedInsert(owner, categories, {
					[categories.columns.description]: null,
					[categories.columns.name]: 'internal',
					[categories.columns.resourceId]: seededId(seeded.resources, 'STUDY-B2'),
					[categories.columns.scope]: 'resource',
				})
			)[categories.columns.id],
		);

		const outcomes = [
			await name(onA1, internal),
			await name(onB2, internal),
			await name(onA1, seededId(seeded.categories, 'controlled')),
			await writeOutcome(committedQuery(owner, move(internal, seededId(seeded.resources, 'STUDY-A1')))),
		];

		assert.deepEqual(outcomes, [INTEGRITY.check, 'accepted', 'accepted', INTEGRITY.check]);
	});

	test('keeps an address as written: erased and never changed, nor the instant it was erased', async (context) => {
		const { id, owner } = await seedInvitation(context, { invitedAt: longAgo() });

		await assert.rejects(
			committedQuery(owner, update(id, "email = 'someone-else@example.org'")),
			violation(KEPT_CODE, 'invitations_address_kept'),
		);
		await committedQuery(owner, update(id, ERASED));
		await assert.rejects(
			committedQuery(owner, update(id, "email = 'invitee@example.org', address_erased_at = NULL")),
			violation(KEPT_CODE, 'invitations_address_kept'),
		);
		await assert.rejects(
			committedQuery(owner, update(id, "address_erased_at = now() + interval '1 hour'")),
			violation(KEPT_CODE, 'invitations_address_kept'),
		);
	});

	test("lets the Controller's role write an invitation with its categories, delete both, erase an address and record a withdrawal, and change no other column of an invitation", async (context) => {
		const { database, id, owner, seeded, steward } = await seedInvitation(context, { invitedAt: longAgo() });
		const controller = await database.connect('runtime');
		const asRuntime = (text: string, values: readonly unknown[] = []) =>
			writeOutcome(committedQuery(controller, text, values));
		const resourceId = seededId(seeded.resources, 'STUDY-A1');
		const roleId = seededId(seeded.roles, 'viewer');
		const category = seededId(seeded.categories, 'controlled');
		const otherColumns = [
			'expires_at = now()',
			'invited_at = now()',
			`invited_by = '${steward}'`,
			`link_token_hash = '\\x00'`,
			`resource_id = '${resourceId}'`,
			`role_id = '${roleId}'`,
		];

		const inserted = await asRuntime(
			`INSERT INTO ${qualified(invitations)} (email, resource_id, role_id, invited_by, invited_at)
       VALUES ('runtime@example.org', $1, $2, $3, now())`,
			[resourceId, roleId, steward],
		);
		const [written] = await selectRows<{ id: string }>(
			owner,
			`SELECT id::text AS id FROM ${qualified(invitations)} WHERE email = 'runtime@example.org'`,
		);
		const categorized = await asRuntime(
			`INSERT INTO ${qualified(invitationCategories)} (invitation_id, category_id, position) VALUES ($1, $2, 0)`,
			[written?.id, category],
		);
		const rewritten = await inTurn(otherColumns, (assignment) => asRuntime(update(id, assignment)));
		const erased = await asRuntime(update(id, ERASED));
		const withdrawn = await asRuntime(update(id, `withdrawn_at = now(), withdrawn_by = '${steward}'`));
		const removedCategories = await asRuntime(
			`DELETE FROM ${qualified(invitationCategories)} WHERE invitation_id = $1`,
			[written?.id],
		);
		const removed = await asRuntime(`DELETE FROM ${qualified(invitations)} WHERE id = $1`, [written?.id]);
		await controller.end();

		assert.deepEqual(
			[inserted, categorized, erased, withdrawn, removedCategories, removed],
			['accepted', 'accepted', 'accepted', 'accepted', 'accepted', 'accepted'],
		);
		assert.deepEqual(
			rewritten,
			otherColumns.map(() => INSUFFICIENT_PRIVILEGE),
		);
	});

	test("records no address in an invitation's change records, whether it was written, erased or deleted", async (context) => {
		const { id, owner } = await seedInvitation(context, { invitedAt: longAgo() });
		await committedQuery(owner, update(id, ERASED));
		await committedQuery(owner, `DELETE FROM ${qualified(invitations)} WHERE id = '${id}'`);

		const records = await selectRows<{ newRow: object | null; oldRow: object | null; operation: string }>(
			owner,
			`SELECT ${changeRecords.columns.newRow} AS "newRow", ${changeRecords.columns.oldRow} AS "oldRow", ${changeRecords.columns.operation} AS operation
         FROM ${qualified(changeRecords)} WHERE ${changeRecords.columns.tableName} = 'invitations' AND ${changeRecords.columns.rowKey} = $1::jsonb
        ORDER BY ${changeRecords.columns.recordedAt}`,
			[JSON.stringify({ id })],
		);

		assert.deepEqual(
			records.map(({ operation }) => operation),
			['INSERT', 'UPDATE', 'DELETE'],
		);
		assert.equal(
			records.some((record) => JSON.stringify(record).includes('invitee@example.org')),
			false,
		);
		assert.equal(
			records.every(({ newRow, oldRow }) => [newRow, oldRow].every((row) => row === null || !('email' in row))),
			true,
		);
		assert.equal(
			records.some(({ newRow }) => newRow !== null && 'address_erased_at' in newRow),
			true,
		);
	});
});
