import assert from 'node:assert/strict';
import { suite, test } from 'node:test';

import {
	assertRefused,
	assertSucceeded,
	claimInvitation,
	comparableAnswer,
	createGrant,
	personCaller,
	PROBLEMS,
	withdrawInvitation,
} from '../../testing/harness/admin.js';
import { AUDIT_EVENT_TYPES, auditRows, auditRowTexts, dataOf, emittedType } from '../../testing/harness/auditEvents.js';
import { selectRows } from '../../testing/fixtures/database.js';
import { CAST, CONTROLLED, rowCounts, STUDY_A1, storedGrants, withRealmRoles } from '../../testing/fixtures/grants.js';
import {
	administratorAt,
	callerAt,
	DAY_MS,
	INVITED_ADDRESS,
	INVITED_TERMS,
	storedInvitations,
	withInvitation,
} from '../../testing/fixtures/invitations.js';
import { holdTable, untilBlocked } from '../../testing/harness/database.js';
import type { Harness } from '../../testing/harness/harness.js';
import { GRANT_OPERATIONS, POLICY_TABLES, qualified } from '../../testing/harness/policy.js';
import { INVITATION_LAPSE_DAYS } from '../resourceStanding/index.js';

const WITHDRAWAL = emittedType(AUDIT_EVENT_TYPES.invitationWithdrawal);

const LAPSE_MS = INVITATION_LAPSE_DAYS * DAY_MS;

// The invitation.withdrawal events the trail holds, each by its data and its severity.
const withdrawalEvents = async (harness: Harness): Promise<readonly Readonly<Record<string, unknown>>[]> =>
	(await auditRows(harness.clients.migration))
		.filter(({ type }) => type === WITHDRAWAL)
		.map((row) => ({ ...dataOf(row), severity: row.severity }));

// Each withdrawal event's result and reason, sorted, since the events of one clock instant have no order.
const outcomesOf = async (harness: Harness): Promise<readonly string[]> =>
	(await withdrawalEvents(harness))
		.map(({ reason, result }) => `${String(result)}: ${typeof reason === 'string' ? reason : 'none'}`)
		.toSorted();

suite('withdrawing an invitation', () => {
	test("sets the withdrawal's instant and the person who withdrew it, for a counted owner of its resource, keeping the row and its categories, recording the withdrawal without the address, and answers 204", async (context) => {
		await withInvitation(context, async ({ clock, harness, invitationId, owner }) => {
			const withdrawn = await withdrawInvitation(await owner(), invitationId);

			assert.equal(withdrawn.status, 204);
			const [invitation, ...others] = await storedInvitations(harness);
			assert.deepEqual(others, []);
			assert.deepEqual(
				{
					categories: invitation?.categories,
					withdrawnAt: invitation?.withdrawnAt,
					withdrawnBySubject: invitation?.withdrawnBySubject,
				},
				{
					categories: INVITED_TERMS.categories,
					withdrawnAt: new Date(clock.clock.now()),
					withdrawnBySubject: CAST.ownerOfA1.subject,
				},
			);
			assert.deepEqual(await withdrawalEvents(harness), [
				{
					actorId: CAST.ownerOfA1.subject,
					actorType: 'human',
					instance: harness.configuration.instanceName,
					invitationId,
					resourceId: STUDY_A1,
					result: 'succeeded',
					role: 'viewer',
					severity: 'info',
					sourceIp: '127.0.0.1',
				},
			]);
			assert.equal(
				(await auditRowTexts(harness.clients.migration)).some((text) =>
					text.toLowerCase().includes(INVITED_ADDRESS.toLowerCase()),
				),
				false,
			);
		});
	});

	test('lets a platform administrator withdraw it too', async (context) => {
		await withInvitation(context, async ({ clock, harness, invitationId }) => {
			const withdrawn = await withdrawInvitation(await administratorAt(harness, clock), invitationId);

			assert.equal(withdrawn.status, 204);
			assert.equal((await storedInvitations(harness))[0]?.withdrawnBySubject, CAST.administrator.subject);
		});
	});

	test('answers a second withdrawal, a lapsed invitation, a claimed one, an unknown id and one in no form alike, 404 invitationNotFound, changing nothing', async (context) => {
		await withInvitation(context, async ({ clock, directory, harness, invitationId, owner }) => {
			const toClaim = await createGrant(await owner(), {
				categories: [CONTROLLED],
				holder: { email: INVITED_ADDRESS },
				resource: STUDY_A1,
				role: 'editor',
			});
			assertSucceeded(toClaim, 'the second invitation');
			const claimable = (await storedInvitations(harness)).find(({ role }) => role === 'editor')?.id ?? '';
			directory.setAccounts([{ email: CAST.newcomer.email, id: CAST.newcomer.subject }]);
			const claimed = await claimInvitation(await callerAt(harness, clock, CAST.newcomer), claimable);
			assertSucceeded(claimed, 'the claim');
			assertSucceeded(await withdrawInvitation(await owner(), invitationId), 'the first withdrawal');
			const afterFirst = await rowCounts(harness);

			const twice = await withdrawInvitation(await owner(), invitationId);
			const afterClaim = await withdrawInvitation(await owner(), claimable);
			const unknown = await withdrawInvitation(await owner(), '0c2d4e6f-1a3b-4c5d-8e9f-0a1b2c3d4e5f');
			const malformed = await withdrawInvitation(await owner(), 'not-an-id');

			[twice, afterClaim, unknown, malformed].forEach((answer, index) => {
				assertRefused(answer, PROBLEMS.invitationNotFound, `refusal ${index}`);
			});
			assert.equal(
				new Set(
					[twice, afterClaim, unknown, malformed].map((answer) => JSON.stringify(comparableAnswer(answer))),
				).size,
				1,
			);
			assert.deepEqual(await rowCounts(harness), afterFirst);
			assert.deepEqual(await outcomesOf(harness), [
				'denied: invitationNotFound',
				'denied: invitationNotFound',
				'denied: invitationNotFound',
				'denied: invitationNotFound',
				'succeeded: none',
			]);
		});
	});

	test('answers a lapsed invitation 404 invitationNotFound, and one a millisecond short of its lapse 204', async (context) => {
		await withInvitation(context, async ({ clock, harness, invitationId, owner }) => {
			const second = await createGrant(await owner(), {
				...INVITED_TERMS,
				holder: { email: INVITED_ADDRESS },
				role: 'editor',
			});
			assertSucceeded(second, 'the second invitation');
			const secondId = (await storedInvitations(harness)).find(({ role }) => role === 'editor')?.id ?? '';
			clock.advance(LAPSE_MS - 1);

			const justBefore = await withdrawInvitation(await owner(), secondId);
			clock.advance(1);
			const lapsed = await withdrawInvitation(await owner(), invitationId);

			assert.equal(justBefore.status, 204);
			assertRefused(lapsed, PROBLEMS.invitationNotFound, 'the withdrawal at the lapse');
			assert.equal((await storedInvitations(harness, { id: invitationId }))[0]?.withdrawnAt, null);
		});
	});

	test('answers anyone without authority on its resource 404 invitationNotFound as for an invitation that does not exist, recording noAuthorityOnResource as the reason, and a service account 403', async (context) => {
		await withInvitation(context, async ({ clock, harness, invitationId }) => {
			const curator = await withdrawInvitation(await callerAt(harness, clock, CAST.curator), invitationId);
			const otherOwner = await withdrawInvitation(await callerAt(harness, clock, CAST.ownerOfB2), invitationId);
			const outsider = await withdrawInvitation(await callerAt(harness, clock, CAST.outsider), invitationId);
			const serviceAccount = await withdrawInvitation(
				await personCaller(harness, CAST.ownerOfA1, {
					mint: withRealmRoles(harness, CAST.ownerOfA1, ['usher-service-account']),
				}),
				invitationId,
			);

			const unknown = await withdrawInvitation(
				await callerAt(harness, clock, CAST.ownerOfA1),
				'0c2d4e6f-1a3b-4c5d-8e9f-0a1b2c3d4e5f',
			);
			[curator, otherOwner, outsider].forEach((answer, index) => {
				assertRefused(answer, PROBLEMS.invitationNotFound, `refusal ${index}`);
			});
			assert.equal(
				new Set(
					[curator, otherOwner, outsider, unknown].map((answer) => JSON.stringify(comparableAnswer(answer))),
				).size,
				1,
			);
			assertRefused(serviceAccount, PROBLEMS.serviceAccountNotPermitted, 'the withdrawal by a service account');
			assert.equal((await storedInvitations(harness))[0]?.withdrawnAt, null);
			assert.deepEqual(await outcomesOf(harness), [
				'denied: invitationNotFound',
				'denied: noAuthorityOnResource',
				'denied: noAuthorityOnResource',
				'denied: noAuthorityOnResource',
				'denied: serviceAccountNotPermitted',
			]);
		});
	});

	test('counts each withdrawal request against the grant rate once, by its caller, a refused one included', async (context) => {
		await withInvitation(context, async (world) => {
			const { harness, invitationId } = world;
			const countedFor = async (subject: string): Promise<number> =>
				(
					await selectRows<{ counted: number }>(
						harness.clients.migration,
						`SELECT count(*)::int AS counted FROM ${qualified(GRANT_OPERATIONS)} WHERE ${GRANT_OPERATIONS.columns.idpSubjectId} = $1`,
						[subject],
					)
				)[0]?.counted ?? 0;
			const before = await countedFor(CAST.ownerOfA1.subject);

			await withdrawInvitation(await callerAt(harness, world.clock, CAST.curator), invitationId);
			const afterRefused = await countedFor(CAST.curator.subject);
			await withdrawInvitation(await world.owner(), invitationId);

			assert.equal(afterRefused, 1);
			assert.equal(await countedFor(CAST.ownerOfA1.subject), before + 1);
		});
	});

	test('ends a claim and a withdrawal of one invitation sent together in exactly one outcome: the grants written and the invitation deleted, or the invitation withdrawn and no grant written', async (context) => {
		await withInvitation(context, async (world) => {
			const { clock, directory, harness, invitationId } = world;
			directory.setAccounts([{ email: CAST.newcomer.email, id: CAST.newcomer.subject }]);
			const claimant = await callerAt(harness, clock, CAST.newcomer);
			const owner = await world.owner();
			const held = await holdTable(harness.database, POLICY_TABLES.grants);
			const sending = Promise.all([
				claimInvitation(claimant, invitationId),
				withdrawInvitation(owner, invitationId),
			]);
			const blocked = await untilBlocked(harness.clients.migration, sending, { count: 2 });
			await held.release();

			const [claimed, withdrawn] = await sending;

			assert.equal(blocked, true, 'both requests waited on the grants table together');
			const grants = await storedGrants(harness, { holder: CAST.newcomer.subject });
			const invitations = await storedInvitations(harness);
			if (claimed.status === 201) {
				assertRefused(withdrawn, PROBLEMS.invitationNotFound, 'the withdrawal after the claim');
				assert.equal(grants.length, INVITED_TERMS.categories.length);
				assert.deepEqual(invitations, []);
			} else {
				assert.equal(withdrawn.status, 204, 'the withdrawal won');
				assertRefused(claimed, PROBLEMS.invitationNotFound, 'the claim after the withdrawal');
				assert.deepEqual(grants, []);
				assert.equal(invitations[0]?.withdrawnBySubject, CAST.ownerOfA1.subject);
			}
		});
	});
});
