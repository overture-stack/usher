import assert from 'node:assert/strict';
import { suite, test } from 'node:test';

import type pg from 'pg';

import {
	type AdminCaller,
	administratorCaller,
	answerGrant,
	assertRefused,
	assertSucceeded,
	createGrant,
	personCaller,
	PROBLEMS,
	RESOURCE_REVOCATION_REASONS,
	retireResource,
	revokeResourceUsers,
} from '../../testing/harness/admin.js';
import { AUDIT_EVENT_TYPES, auditRows, dataOf, emittedType } from '../../testing/harness/auditEvents.js';
import { selectRows } from '../../testing/fixtures/database.js';
import { createdId, grantFor, SHOWN } from '../../testing/fixtures/grants.js';
import { APPLICATIONS, CAST, RESOURCES, resourcesFixture } from '../../testing/fixtures/resources.js';
import { type Harness, withHarness } from '../../testing/harness/harness.js';
import { POLICY_TABLES, qualified } from '../../testing/harness/policy.js';
import { PENDING_GRANT_LAPSE_DAYS } from '../resourceStanding/index.js';

const DAY_MS = 86_400_000;

const LAPSE_MS = PENDING_GRANT_LAPSE_DAYS * DAY_MS;

// STUDY-R1 owned by Ana alone, by an accepted owner grant.
const OWNED_R1 = resourcesFixture({
	decisions: [{ decision: 'accepted', grant: 'anaOwnsR1' }],
	grants: {
		anaOwnsR1: { category: null, holder: { user: 'ana' }, resource: RESOURCES.r1, role: 'owner' },
	},
});

// A clock standing still until advanced, so an instant a millisecond short of a lapse is exactly that instant.
const steppedClock = (
	start = Date.now(),
): { advance: (milliseconds: number) => void; clock: { now: () => number } } => {
	const state = { instant: start };
	return {
		advance: (milliseconds) => {
			state.instant += milliseconds;
		},
		clock: { now: () => state.instant },
	};
};

type SteppedClock = ReturnType<typeof steppedClock>;

const mintAt = (clock: SteppedClock): { claims: Record<string, unknown> } => {
	const issuedAt = Math.floor(clock.clock.now() / 1000);
	return { claims: { exp: issuedAt + 300, iat: issuedAt } };
};

const ownerAt = (harness: Harness, clock: SteppedClock): Promise<AdminCaller> =>
	personCaller(harness, CAST.owner, { mint: mintAt(clock) });

const administratorAt = (harness: Harness, clock: SteppedClock): Promise<AdminCaller> =>
	administratorCaller(harness, { mint: mintAt(clock) });

const withSteppedClock = async (work: (harness: Harness, clock: SteppedClock) => Promise<void>): Promise<void> => {
	const clock = steppedClock();
	await withHarness(
		{ applications: APPLICATIONS, configuration: { clock: clock.clock }, fixture: OWNED_R1 },
		(harness) => work(harness, clock),
	);
};

// The outsider's viewer grant on STUDY-R1, given by its owner at the clock's instant and left unanswered.
const givenToOutsider = async (harness: Harness, clock: SteppedClock): Promise<string> =>
	createdId(
		await createGrant(await ownerAt(harness, clock), {
			...grantFor(CAST.outsider, { resource: RESOURCES.r1 }),
		}),
		'the grant',
	);

const endedAtOf = async (client: pg.ClientBase, grantId: string): Promise<number | undefined> => {
	const { grants } = POLICY_TABLES;
	const [row] = await selectRows<{ endedAt: Date | null; revokedAt: Date | null }>(
		client,
		`SELECT ${grants.columns.endedAt} AS "endedAt", ${grants.columns.revokedAt} AS "revokedAt"
       FROM ${qualified(grants)} WHERE ${grants.columns.id} = $1`,
		[grantId],
	);
	return row?.endedAt?.getTime();
};

const eventDataOf = async (
	client: pg.ClientBase,
	type: string,
): Promise<readonly Readonly<Record<string, unknown>>[]> =>
	(await auditRows(client))
		.filter((row) => row.type === emittedType(type))
		.map(dataOf)
		.filter((data) => data['resourceId'] === RESOURCES.r1);

suite('a resource holding a grant that lapsed', () => {
	test('is retired though the grant stands, which retirement ends and counts, naming no one', async () => {
		await withSteppedClock(async (harness, clock) => {
			const grantId = await givenToOutsider(harness, clock);
			clock.advance(LAPSE_MS);

			const answer = await retireResource(await administratorAt(harness, clock), RESOURCES.r1);

			assertSucceeded(answer, 'the retirement');
			assert.equal(answer.status, 204);
			assert.equal(await endedAtOf(harness.clients.migration, grantId), clock.clock.now());
			const [event] = await eventDataOf(harness.clients.migration, AUDIT_EVENT_TYPES.resourceRetirement);
			assert.equal(event?.['lapsedGrantsEnded'], 1);
			assert.equal(event?.['grantCount'], 1);
			assert.equal(JSON.stringify(event).includes(CAST.outsider.subject), false);
		});
	});

	test('is refused retirement a millisecond before the grant lapses, the grant being pending and live', async () => {
		await withSteppedClock(async (harness, clock) => {
			const grantId = await givenToOutsider(harness, clock);
			clock.advance(LAPSE_MS - 1);

			const answer = await retireResource(await administratorAt(harness, clock), RESOURCES.r1);

			assertRefused(answer, PROBLEMS.grantsOrInvitationsRemain, 'the retirement before the lapse');
			assert.equal(await endedAtOf(harness.clients.migration, grantId), undefined);
		});
	});

	test('is refused retirement while an answered grant stands, however old, leaving the lapsed grant beside it unended', async () => {
		await withSteppedClock(async (harness, clock) => {
			const lapsedId = await givenToOutsider(harness, clock);
			const answeredId = createdId(
				await createGrant(await ownerAt(harness, clock), {
					...grantFor(CAST.outsider, { resource: RESOURCES.r1, role: 'curator' }),
				}),
				'the answered grant',
			);
			assertSucceeded(
				await answerGrant(await personCaller(harness, CAST.outsider, { mint: mintAt(clock) }), answeredId, {
					capabilities: [...SHOWN.curator],
					decision: 'accept',
				}),
				'the acceptance',
			);
			clock.advance(LAPSE_MS + DAY_MS);

			const answer = await retireResource(await administratorAt(harness, clock), RESOURCES.r1);

			assertRefused(answer, PROBLEMS.grantsOrInvitationsRemain, 'the retirement beside an accepted grant');
			assert.equal(await endedAtOf(harness.clients.migration, lapsedId), undefined);
		});
	});

	test('has the grant ended, not revoked, by a revocation of its access, which counts it beside the grants it revokes', async () => {
		await withSteppedClock(async (harness, clock) => {
			const lapsedId = await givenToOutsider(harness, clock);
			clock.advance(LAPSE_MS);

			const answer = await revokeResourceUsers(await administratorAt(harness, clock), RESOURCES.r1, {
				reason: RESOURCE_REVOCATION_REASONS.securityIncident,
			});

			assertSucceeded(answer, 'the revocation');
			assert.deepEqual(answer.body, { grantsRevoked: 0, invitationsWithdrawn: 0 });
			assert.equal(await endedAtOf(harness.clients.migration, lapsedId), clock.clock.now());
			const [event] = await eventDataOf(harness.clients.migration, AUDIT_EVENT_TYPES.resourceRevocation);
			assert.deepEqual(
				[event?.['lapsedGrantsEnded'], event?.['grantsRevoked'], event?.['ownerGrantsKept']],
				[1, 0, 1],
			);
			assert.equal(JSON.stringify(event).includes(CAST.outsider.subject), false);
		});
	});

	test('counts no lapsed grant in the event of a retirement or a revocation finding none', async () => {
		await withSteppedClock(async (harness, clock) => {
			const revoked = await revokeResourceUsers(await administratorAt(harness, clock), RESOURCES.r1, {
				reason: RESOURCE_REVOCATION_REASONS.securityIncident,
			});
			const retired = await retireResource(await administratorAt(harness, clock), RESOURCES.r1);

			assertSucceeded(revoked, 'the revocation');
			assertSucceeded(retired, 'the retirement');
			assert.deepEqual(
				(await eventDataOf(harness.clients.migration, AUDIT_EVENT_TYPES.resourceRevocation)).map(
					(data) => data['lapsedGrantsEnded'],
				),
				[0],
			);
			assert.deepEqual(
				(await eventDataOf(harness.clients.migration, AUDIT_EVENT_TYPES.resourceRetirement)).map(
					(data) => data['lapsedGrantsEnded'],
				),
				[0],
			);
		});
	});
});
