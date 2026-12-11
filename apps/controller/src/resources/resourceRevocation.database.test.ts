import assert from 'node:assert/strict';
import { suite, test } from 'node:test';

import type pg from 'pg';

import {
	administratorCaller,
	assertForbidden,
	assertNotFound,
	assertRefused,
	assertRuleBroken,
	assertSucceeded,
	claimInvitation,
	personCaller,
	PROBLEMS,
	RESOURCE_REVOCATION_REASONS,
	retireResource,
	revokeResourceUsers,
} from '../../testing/harness/admin.js';
import { AUDIT_EVENT_TYPES, auditRows, dataOf, emittedType } from '../../testing/harness/auditEvents.js';
import { selectRows } from '../../testing/fixtures/database.js';
import { CAST as GRANTS_CAST, STUDY_A1 } from '../../testing/fixtures/grants.js';
import {
	INVITED_TERMS,
	administratorAt,
	callerAt,
	storedInvitations,
	withInvitation,
} from '../../testing/fixtures/invitations.js';
import { ABSENT, APPLICATIONS, CAST, daysAgo, RESOURCES, resourcesFixture } from '../../testing/fixtures/resources.js';
import { type Harness, withHarness } from '../../testing/harness/harness.js';
import { inTurn, isRevoked, POLICY_TABLES, policySnapshot, qualified, seededId } from '../../testing/harness/policy.js';

const { invitations } = POLICY_TABLES;

const { grantRevocation, resourceRevocation } = AUDIT_EVENT_TYPES;

// STUDY-A1 holds Ana's owner grant, Bo's pending curator grant, Eli's accepted and Cy2's declined
// viewer grants, all live, beside Émile's revoked and Long's expired ones, and here a pending and a
// lapsed invitation. STUDY-B2 holds Dana's owner grant and, here, Eli's viewer grant and a pending
// invitation, which revoking STUDY-A1's access leaves alone.
const FIXTURE = resourcesFixture({
	decisions: [{ decision: 'accepted', grant: 'eliViewsB2' }],
	grants: {
		eliViewsB2: {
			category: 'controlled',
			holder: { user: 'eli' },
			resource: RESOURCES.b2,
			role: 'viewer',
		},
	},
	invitations: [
		{ category: 'controlled', email: 'pending@example.org', resource: RESOURCES.a1, role: 'viewer' },
		{
			category: 'controlled',
			email: 'lapsed@example.org',
			invitedAt: daysAgo(8),
			resource: RESOURCES.a1,
			role: 'viewer',
		},
		{ category: 'controlled', email: 'elsewhere@example.org', resource: RESOURCES.b2, role: 'viewer' },
	],
});

const REVOKED_ON_A1 = ['boCuratesA1', 'cy2DeclinedA1', 'eliViewsA1'] as const;

const KEPT = ['anaOwnsA1', 'danaOwnsB2', 'eliViewsB2'] as const;

const harnessOptions = { applications: APPLICATIONS, fixture: FIXTURE } as const;

const revokedStates = (harness: Harness, names: readonly string[]): Promise<readonly boolean[]> =>
	inTurn(names, (name) => isRevoked(harness.clients.migration, seededId(harness.seeded.grants, name)));

// Each invitation's address, and whether it is withdrawn, by address.
const withdrawals = async (client: pg.ClientBase): Promise<Readonly<Record<string, boolean>>> =>
	Object.fromEntries(
		(
			await selectRows<{ email: string; withdrawn: boolean }>(
				client,
				`SELECT ${invitations.columns.email} AS email, withdrawn_at IS NOT NULL AND withdrawn_by IS NOT NULL AS withdrawn
           FROM ${qualified(invitations)} ORDER BY ${invitations.columns.email}`,
			)
		).map(({ email, withdrawn }) => [email, withdrawn]),
	);

const eventsOfType = async (
	client: pg.ClientBase,
	type: string,
): Promise<readonly { data: Readonly<Record<string, unknown>>; id: string; severity: unknown }[]> =>
	(await auditRows(client))
		.filter((row) => row.type === emittedType(type))
		.map((row) => ({ data: dataOf(row), id: row.id, severity: row.severity }));

suite("revoking a resource's access", () => {
	test("revokes each live grant except its owners' and withdraws each pending invitation, answering the counts", async () => {
		await withHarness(harnessOptions, async (harness) => {
			const { migration } = harness.clients;
			const before = {
				invitations: await withdrawals(migration),
				kept: await revokedStates(harness, KEPT),
				revoked: await revokedStates(harness, REVOKED_ON_A1),
			};

			const answer = await revokeResourceUsers(await administratorCaller(harness), RESOURCES.a1, {
				reason: RESOURCE_REVOCATION_REASONS.securityIncident,
			});

			assertSucceeded(answer, 'the revocation');
			assert.equal(answer.status, 200);
			assert.deepEqual(answer.body, { grantsRevoked: 3, invitationsWithdrawn: 1 });
			assert.deepEqual(before, {
				invitations: {
					'elsewhere@example.org': false,
					'lapsed@example.org': false,
					'pending@example.org': false,
				},
				kept: [false, false, false],
				revoked: [false, false, false],
			});
			assert.deepEqual(await revokedStates(harness, REVOKED_ON_A1), [true, true, true]);
			assert.deepEqual(await revokedStates(harness, KEPT), [false, false, false]);
			assert.deepEqual(await withdrawals(migration), {
				'elsewhere@example.org': false,
				'lapsed@example.org': false,
				'pending@example.org': true,
			});
		});
	});

	test('records resource.revocation at critical with its counts, and a grant.revocation it caused for each grant revoked', async () => {
		await withHarness(harnessOptions, async (harness) => {
			const { migration } = harness.clients;

			assertSucceeded(
				await revokeResourceUsers(await administratorCaller(harness), RESOURCES.a1, {
					reason: RESOURCE_REVOCATION_REASONS.custodianRequest,
				}),
				'the revocation',
			);
			const [revocation, ...others] = await eventsOfType(migration, resourceRevocation);
			const revokedIds = REVOKED_ON_A1.map((name) => seededId(harness.seeded.grants, name)).toSorted();
			const grantEvents = (await eventsOfType(migration, grantRevocation)).filter(({ data }) =>
				revokedIds.includes(String(data['grantId'])),
			);

			assert.deepEqual(others, []);
			assert.equal(revocation?.severity, 'critical');
			assert.deepEqual(
				{
					grantsRevoked: revocation?.data['grantsRevoked'],
					invitationsWithdrawn: revocation?.data['invitationsWithdrawn'],
					ownerGrantsKept: revocation?.data['ownerGrantsKept'],
					reason: revocation?.data['reason'],
					resourceId: revocation?.data['resourceId'],
					result: revocation?.data['result'],
				},
				{
					grantsRevoked: 3,
					invitationsWithdrawn: 1,
					ownerGrantsKept: 1,
					reason: 'custodianRequest',
					resourceId: RESOURCES.a1,
					result: 'succeeded',
				},
			);
			assert.deepEqual(grantEvents.map(({ data }) => String(data['grantId'])).toSorted(), revokedIds);
			grantEvents.forEach(({ data }) => {
				assert.equal(data['causedBy'], revocation?.id);
				assert.equal(data['reason'], 'custodianRequest');
				assert.equal(data['resourceId'], RESOURCES.a1);
			});
		});
	});

	test("lets a resource whose users were revoked be retired, ending its owners' grants", async () => {
		await withHarness(harnessOptions, async (harness) => {
			const administrator = await administratorCaller(harness);
			const refusedFirst = await retireResource(administrator, RESOURCES.a1);

			assertSucceeded(
				await revokeResourceUsers(administrator, RESOURCES.a1, {
					reason: RESOURCE_REVOCATION_REASONS.credentialCompromise,
				}),
				'the revocation',
			);
			const retired = await retireResource(administrator, RESOURCES.a1);

			assert.equal(refusedFirst.status, PROBLEMS.grantsOrInvitationsRemain.status);
			assertSucceeded(retired, 'the retirement once its users are revoked');
			assert.deepEqual(await revokedStates(harness, ['anaOwnsA1']), [true]);
		});
	});

	test('refuses a reason outside the resource revocation reasons, a principal other than an administrator, and an absent resource, changing nothing', async () => {
		await withHarness(harnessOptions, async (harness) => {
			const administrator = await administratorCaller(harness);
			const owner = await personCaller(harness, CAST.owner);
			const before = await policySnapshot(harness.clients.migration);

			const reasons = await inTurn(['accessReview', 'termsViolation', 'SecurityIncident', ''], (reason) =>
				revokeResourceUsers(administrator, RESOURCES.a1, { reason }),
			);
			const byOwner = await revokeResourceUsers(owner, RESOURCES.a1, {
				reason: RESOURCE_REVOCATION_REASONS.securityIncident,
			});
			const absent = await revokeResourceUsers(administrator, ABSENT, {
				reason: RESOURCE_REVOCATION_REASONS.securityIncident,
			});

			reasons.forEach((answer, index) =>
				assertRuleBroken(answer, `reason ${index}`, PROBLEMS.invalidResourceRevocationReason.code),
			);
			assertForbidden(byOwner, "the owner's revocation", PROBLEMS.administratorOnly.code);
			assertNotFound(absent, 'an absent resource', PROBLEMS.resourceNotFound.code);
			assert.deepEqual(await policySnapshot(harness.clients.migration), before);
		});
	});

	test('withdraws an invitation made by an address with its categories kept, which can then no longer be claimed', async (context) => {
		await withInvitation(context, async (world) => {
			world.directory.setAccounts([{ email: GRANTS_CAST.newcomer.email, id: GRANTS_CAST.newcomer.subject }]);

			const revoked = await revokeResourceUsers(await administratorAt(world.harness, world.clock), STUDY_A1, {
				reason: RESOURCE_REVOCATION_REASONS.securityIncident,
			});
			const claimed = await claimInvitation(
				await callerAt(world.harness, world.clock, GRANTS_CAST.newcomer),
				world.invitationId,
			);

			assertSucceeded(revoked, 'the revocation');
			assert.equal((revoked.body as { invitationsWithdrawn?: number }).invitationsWithdrawn, 1);
			const [invitation] = await storedInvitations(world.harness, { id: world.invitationId });
			assert.deepEqual(
				{
					categories: invitation?.categories,
					withdrawn:
						invitation?.withdrawnAt !== null &&
						invitation?.withdrawnBySubject === GRANTS_CAST.administrator.subject,
				},
				{ categories: INVITED_TERMS.categories, withdrawn: true },
			);
			assertRefused(
				claimed,
				PROBLEMS.invitationNotFound,
				'the claim of an invitation withdrawn with the resource',
			);
		});
	});
});
