import assert from 'node:assert/strict';
import { suite, test } from 'node:test';

import type pg from 'pg';

import {
	BASE_FIXTURE,
	committedInsert,
	committedQuery,
	decisionRow,
	type GrantParts,
	grantRow,
	INSUFFICIENT_PRIVILEGE,
	INTEGRITY,
	openSeededDatabase,
	type Row,
	selectRows,
	stewardOf,
	writeOutcome,
} from '../../testing/fixtures/database.js';
import {
	inTurn,
	POLICY_CONSTRAINTS,
	POLICY_TABLES,
	type PolicyFixture,
	qualified,
	seededId,
	type SeededPolicy,
} from '../../testing/harness/policy.js';

const { grants } = POLICY_TABLES;

const HOUR_MS = 3_600_000;

// The base seed with a group of readers on STUDY-A1, Cy among them.
const WITH_READERS: PolicyFixture = {
	...BASE_FIXTURE,
	groups: { readers: { members: ['cy'], resource: 'STUDY-A1' } },
};

// Cy's viewer grant on STUDY-A1 under `unmarked`, on the terms each test grants again.
const cyViewing = (seeded: SeededPolicy, over: Partial<GrantParts> = {}): Row =>
	grantRow({
		grantedBy: stewardOf(seeded),
		holderUserId: seededId(seeded.users, 'cy'),
		recordCategoryId: seededId(seeded.categories, 'unmarked'),
		resourceId: seededId(seeded.resources, 'STUDY-A1'),
		roleId: seededId(seeded.roles, 'viewer'),
		...over,
	});

// The holder's acceptance of a grant, as the store holds it.
const answeredBy = async (client: pg.ClientBase, seeded: SeededPolicy, grantId: string): Promise<void> => {
	await committedInsert(
		client,
		POLICY_TABLES.grantDecisions,
		decisionRow({ decision: 'accepted', grantId, userId: seededId(seeded.users, 'cy') }),
	);
};

const insertedId = async (client: pg.ClientBase, row: Row): Promise<string> =>
	String((await committedInsert(client, grants, row))[grants.columns.id]);

const ending = (client: pg.ClientBase, grantId: string, endedAt: Date): Promise<string> =>
	writeOutcome(
		committedQuery(
			client,
			`UPDATE ${qualified(grants)} SET ${grants.columns.endedAt} = $1 WHERE ${grants.columns.id} = $2`,
			[endedAt, grantId],
		),
	);

const endedAtOf = async (client: pg.ClientBase, grantId: string): Promise<Date | null> => {
	const [row] = await selectRows<{ endedAt: Date | null }>(
		client,
		`SELECT ${grants.columns.endedAt} AS "endedAt" FROM ${qualified(grants)} WHERE ${grants.columns.id} = $1`,
		[grantId],
	);
	return row?.endedAt ?? null;
};

const constraintOf = async (attempt: Promise<unknown>): Promise<unknown> =>
	attempt.then(
		() => 'accepted',
		(error: unknown) =>
			typeof error === 'object' && error !== null ? Reflect.get(error, 'constraint') : undefined,
	);

suite("a grant's end, once a grant on its terms replaced it", () => {
	test('ends a grant its holder answered only once it has expired, no earlier than its expiry, for the controller role and the owner alike', async (context) => {
		const { database, owner, seeded } = await openSeededDatabase(context, BASE_FIXTURE);
		const controller = await database.connect('runtime');
		const now = Date.now();
		const expiry = new Date(now - HOUR_MS);
		const openEnded = await insertedId(owner, cyViewing(seeded));
		const expired = await insertedId(
			owner,
			cyViewing(seeded, {
				expiresAt: expiry,
				grantedAt: new Date(now - 3 * HOUR_MS),
				recordCategoryId: seededId(seeded.categories, 'controlled'),
			}),
		);
		await answeredBy(owner, seeded, openEnded);
		await answeredBy(owner, seeded, expired);

		const refused = await inTurn(
			[
				{ client: owner, endedAt: new Date(now), grantId: openEnded },
				{ client: controller, endedAt: new Date(now), grantId: openEnded },
				{
					client: controller,
					endedAt: new Date(expiry.getTime() - 1000),
					grantId: expired,
				},
			],
			({ client, endedAt, grantId }) =>
				constraintOf(
					committedQuery(
						client,
						`UPDATE ${qualified(grants)} SET ${grants.columns.endedAt} = $1 WHERE ${grants.columns.id} = $2`,
						[endedAt, grantId],
					),
				),
		);
		const atExpiry = await ending(controller, expired, expiry);

		assert.deepEqual(
			refused,
			refused.map(() => POLICY_CONSTRAINTS.grantEndedAfterExpiry),
		);
		assert.equal(await endedAtOf(owner, openEnded), null);
		assert.equal(atExpiry, 'accepted');
		assert.equal((await endedAtOf(owner, expired))?.getTime(), expiry.getTime());
	});

	test('ends a grant its holder never answered before its expiry, or with none, for the controller role and the owner alike, but never before it was given', async (context) => {
		const { database, owner, seeded } = await openSeededDatabase(context, BASE_FIXTURE);
		const controller = await database.connect('runtime');
		const now = Date.now();
		const grantedAt = new Date(now - 15 * 24 * HOUR_MS);
		const unexpiring = await insertedId(owner, cyViewing(seeded, { grantedAt }));
		const expiring = await insertedId(
			owner,
			cyViewing(seeded, {
				expiresAt: new Date(now + HOUR_MS),
				grantedAt,
				recordCategoryId: seededId(seeded.categories, 'controlled'),
			}),
		);
		const early = await insertedId(
			owner,
			cyViewing(seeded, { grantedAt, roleId: seededId(seeded.roles, 'submitter') }),
		);

		const beforeGiven = await constraintOf(
			committedQuery(
				controller,
				`UPDATE ${qualified(grants)} SET ${grants.columns.endedAt} = $1 WHERE ${grants.columns.id} = $2`,
				[new Date(grantedAt.getTime() - 1000), early],
			),
		);
		const ended = await inTurn(
			[
				{ client: controller, grantId: unexpiring },
				{ client: owner, grantId: expiring },
			],
			({ client, grantId }) => ending(client, grantId, new Date(now)),
		);

		assert.equal(beforeGiven, POLICY_CONSTRAINTS.grantEndedAfterGrant);
		assert.deepEqual(ended, ['accepted', 'accepted']);
		assert.equal((await endedAtOf(owner, unexpiring))?.getTime(), now);
		assert.equal((await endedAtOf(owner, expiring))?.getTime(), now);
		assert.equal(await endedAtOf(owner, early), null);
	});

	test("ends a group's grant only once it has expired, however long it has stood, since no one answers it and it never lapses", async (context) => {
		const { database, owner, seeded } = await openSeededDatabase(context, WITH_READERS);
		const controller = await database.connect('runtime');
		const now = Date.now();
		const expiry = new Date(now + HOUR_MS);
		const groupHeld = (over: Partial<GrantParts>): Row =>
			grantRow({
				grantedAt: new Date(now - 15 * 24 * HOUR_MS),
				grantedBy: stewardOf(seeded),
				holderGroupId: seededId(seeded.groups, 'readers'),
				recordCategoryId: seededId(seeded.categories, 'unmarked'),
				resourceId: seededId(seeded.resources, 'STUDY-A1'),
				roleId: seededId(seeded.roles, 'viewer'),
				...over,
			});
		const unexpiring = await insertedId(owner, groupHeld({}));
		const expiring = await insertedId(
			owner,
			groupHeld({ expiresAt: expiry, recordCategoryId: seededId(seeded.categories, 'controlled') }),
		);

		const refused = await inTurn([unexpiring, expiring], (grantId) =>
			constraintOf(
				committedQuery(
					controller,
					`UPDATE ${qualified(grants)} SET ${grants.columns.endedAt} = $1 WHERE ${grants.columns.id} = $2`,
					[new Date(now), grantId],
				),
			),
		);
		const atExpiry = await ending(controller, expiring, expiry);

		assert.deepEqual(refused, [POLICY_CONSTRAINTS.grantEndedAfterExpiry, POLICY_CONSTRAINTS.grantEndedAfterExpiry]);
		assert.equal(await endedAtOf(owner, unexpiring), null);
		assert.equal(atExpiry, 'accepted');
		assert.equal((await endedAtOf(owner, expiring))?.getTime(), expiry.getTime());
	});

	test("keeps an ended grant's end, expiry and role as written, and still lets it be revoked", async (context) => {
		const { database, owner, seeded } = await openSeededDatabase(context, BASE_FIXTURE);
		const controller = await database.connect('runtime');
		const now = Date.now();
		const grantId = await insertedId(owner, cyViewing(seeded, { expiresAt: new Date(now - HOUR_MS) }));
		assert.equal(await ending(controller, grantId, new Date(now)), 'accepted');
		const rewrites: readonly (readonly [string, unknown])[] = [
			[grants.columns.endedAt, new Date(now + HOUR_MS)],
			[grants.columns.endedAt, null],
			[grants.columns.expiresAt, new Date(now + HOUR_MS)],
			[grants.columns.roleId, seededId(seeded.roles, 'submitter')],
		];

		const refused = await inTurn(
			[owner, controller].flatMap((client) => rewrites.map(([column, value]) => ({ client, column, value }))),
			({ client, column, value }) =>
				constraintOf(
					committedQuery(
						client,
						`UPDATE ${qualified(grants)} SET ${column} = $1 WHERE ${grants.columns.id} = $2`,
						[value, grantId],
					),
				),
		);
		const revoked = await writeOutcome(
			committedQuery(
				controller,
				`UPDATE ${qualified(grants)} SET ${grants.columns.revokedAt} = now(), ${grants.columns.revokedBy} = $1 WHERE ${grants.columns.id} = $2`,
				[stewardOf(seeded), grantId],
			),
		);

		assert.deepEqual(
			refused,
			refused.map(() => POLICY_CONSTRAINTS.grantEndKept),
		);
		assert.equal(revoked, 'accepted');
		assert.equal((await endedAtOf(owner, grantId))?.getTime(), now);
	});

	test('holds a grant on the same terms beside an ended one, and refuses one beside an expired grant not yet ended', async (context) => {
		const { database, owner, seeded } = await openSeededDatabase(context, BASE_FIXTURE);
		const controller = await database.connect('runtime');
		const now = Date.now();
		const expired = await insertedId(owner, cyViewing(seeded, { expiresAt: new Date(now - HOUR_MS) }));

		const beforeEnding = await writeOutcome(committedInsert(controller, grants, cyViewing(seeded)));
		await ending(controller, expired, new Date(now));
		const afterEnding = await writeOutcome(committedInsert(controller, grants, cyViewing(seeded)));
		const again = await constraintOf(committedInsert(controller, grants, cyViewing(seeded)));

		assert.equal(beforeEnding, INTEGRITY.unique);
		assert.equal(afterEnding, 'accepted');
		assert.equal(again, POLICY_CONSTRAINTS.liveGrant);
	});

	test("lets the controller's role write a grant's end and no other column it was refused before", async (context) => {
		const { database, owner, seeded } = await openSeededDatabase(context, BASE_FIXTURE);
		const controller = await database.connect('runtime');
		const grantId = await insertedId(owner, cyViewing(seeded, { expiresAt: new Date(Date.now() - HOUR_MS) }));

		const granted = await ending(controller, grantId, new Date());
		const grantedAt = await writeOutcome(
			committedQuery(
				controller,
				`UPDATE ${qualified(grants)} SET ${grants.columns.grantedAt} = now() WHERE ${grants.columns.id} = $1`,
				[grantId],
			),
		);

		assert.equal(granted, 'accepted');
		assert.equal(grantedAt, INSUFFICIENT_PRIVILEGE);
	});
});
