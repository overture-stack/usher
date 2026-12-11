import assert from 'node:assert/strict';
import { suite, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { assertSucceeded, createGrant, withdrawInvitation } from '../../testing/harness/admin.js';
import { AUDIT_EVENT_TYPES, auditRows, auditRowTexts, dataOf, emittedType } from '../../testing/harness/auditEvents.js';
import { CONTROLLED, STUDY_A1 } from '../../testing/fixtures/grants.js';
import {
	DAY_MS,
	INVITED_ADDRESS,
	INVITED_TERMS,
	type InvitationWorld,
	storedInvitations,
	withInvitation,
} from '../../testing/fixtures/invitations.js';
import { RETENTION_SWEEP } from '../../testing/harness/policy.js';
import { eventually } from '../../testing/harness/waiting.js';
import { CLOCK_TOLERANCE_MILLISECONDS } from '../configuration/index.js';
import { INVITATION_LAPSE_DAYS } from '../resourceStanding/index.js';

const LAPSE_MS = INVITATION_LAPSE_DAYS * DAY_MS;

// Long enough for a run to begin after the one before has ended and to finish, twice over.
const RUNS_WITHIN_MILLISECONDS = 3 * RETENTION_SWEEP.intervalMilliseconds;

const WAIT_MILLISECONDS = 20_000;

const addressOf = async (world: InvitationWorld, id: string): Promise<string | null | undefined> =>
	(await storedInvitations(world.harness, { id }))[0]?.email;

const invitedTo = async (world: InvitationWorld, address: string, role: string): Promise<string> => {
	assertSucceeded(
		await createGrant(await world.owner(), {
			categories: [CONTROLLED],
			holder: { email: address },
			resource: STUDY_A1,
			role,
		}),
		`the invitation of ${address}`,
	);
	const written = (await storedInvitations(world.harness)).find((invitation) => invitation.role === role);
	assert.ok(written, 'the invitation was written');
	return written.id;
};

suite("the retention sweep and an invitation's address", () => {
	test('erases the address of an invitation that has lapsed, or been withdrawn, once the clock tolerance has passed, keeping its row and its categories, and leaves one still pending as it is', async (context) => {
		await withInvitation(context, async (world) => {
			const { clock, harness } = world;
			const lapsedId = world.invitationId;
			const withdrawnId = await invitedTo(world, 'withdrawn@example.org', 'editor');
			assertSucceeded(await withdrawInvitation(await world.owner(), withdrawnId), 'the withdrawal');
			clock.advance(CLOCK_TOLERANCE_MILLISECONDS - 1000);
			await delay(RUNS_WITHIN_MILLISECONDS);

			const withdrawnWithinTolerance = await addressOf(world, withdrawnId);
			clock.advance(2000);
			const withdrawnErased = await eventually(
				async () => (await addressOf(world, withdrawnId)) === null,
				WAIT_MILLISECONDS,
			);
			const erasedAt = (await storedInvitations(harness, { id: withdrawnId }))[0]?.addressErasedAt;
			const pendingThen = await addressOf(world, lapsedId);
			clock.advance(LAPSE_MS - 2000);
			const pendingId = await invitedTo(world, 'pending@example.org', 'curator');
			await delay(RUNS_WITHIN_MILLISECONDS);
			const lapsedWithinTolerance = await addressOf(world, lapsedId);
			clock.advance(2000);
			const lapsedErased = await eventually(
				async () => (await addressOf(world, lapsedId)) === null,
				WAIT_MILLISECONDS,
			);
			await delay(RUNS_WITHIN_MILLISECONDS);

			assert.equal(withdrawnWithinTolerance, 'withdrawn@example.org');
			assert.equal(withdrawnErased, true);
			assert.equal(erasedAt instanceof Date, true);
			assert.equal(pendingThen, 'fen@example.org');
			assert.equal(lapsedWithinTolerance, 'fen@example.org');
			assert.equal(lapsedErased, true);
			const kept = await storedInvitations(harness);
			assert.deepEqual(
				Object.fromEntries(
					kept.map(({ addressErasedAt, categories, email, id, role }) => [
						id,
						{ categories, email, erased: addressErasedAt !== null, role },
					]),
				),
				{
					[lapsedId]: { categories: INVITED_TERMS.categories, email: null, erased: true, role: 'viewer' },
					[pendingId]: {
						categories: [CONTROLLED],
						email: 'pending@example.org',
						erased: false,
						role: 'curator',
					},
					[withdrawnId]: { categories: [CONTROLLED], email: null, erased: true, role: 'editor' },
				},
			);
			const withdrawals = (await auditRows(harness.clients.migration)).filter(
				(row) => row.type === emittedType(AUDIT_EVENT_TYPES.invitationWithdrawal),
			);
			assert.deepEqual(
				withdrawals.map((row) => dataOf(row)['invitationId']),
				[withdrawnId],
			);
			assert.equal(
				(await auditRowTexts(harness.clients.migration)).some((text) =>
					text.toLowerCase().includes(INVITED_ADDRESS.toLowerCase()),
				),
				false,
			);
		});
	});
});
