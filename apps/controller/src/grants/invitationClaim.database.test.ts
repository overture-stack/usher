import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { suite, test } from 'node:test';

import {
	type AdminResponse,
	assertRefused,
	assertSucceeded,
	claimInvitation,
	comparableAnswer,
	createGrant,
	personCaller,
	PROBLEMS,
	revokeGrant,
	withdrawInvitation,
} from '../../testing/harness/admin.js';
import { AUDIT_EVENT_TYPES, auditRows, auditRowTexts, dataOf, emittedType } from '../../testing/harness/auditEvents.js';
import {
	ANYONE,
	CAST,
	CONTROLLED,
	answeredInFixture,
	fixtureGrant,
	grantFor,
	grantsFixture,
	HOUR_MS,
	rowCounts,
	STUDY_A1,
	storedGrants,
	UNMARKED,
	withRealmRoles,
} from '../../testing/fixtures/grants.js';
import { committedQuery } from '../../testing/fixtures/database.js';
import {
	administratorAt,
	callerAt,
	changeRecordTexts,
	DAY_MS,
	INVITED_ADDRESS,
	INVITED_TERMS,
	type InvitationWorld,
	storedInvitations,
	withInvitation,
} from '../../testing/fixtures/invitations.js';
import { type Harness, withHarness } from '../../testing/harness/harness.js';
import { inTransactionAs, POLICY_TABLES, qualified, SYSTEM_ACTOR } from '../../testing/harness/policy.js';
import type { DirectoryAccount } from '../../testing/peripherals/directory.js';
import { INVITATION_LAPSE_DAYS } from '../resourceStanding/index.js';

const FEN_ACCOUNT: DirectoryAccount = { email: CAST.newcomer.email, id: CAST.newcomer.subject };

const LAPSE_MS = INVITATION_LAPSE_DAYS * DAY_MS;

const UNKNOWN = '0c2d4e6f-1a3b-4c5d-8e9f-0a1b2c3d4e5f';

const claimAs = async (
	world: InvitationWorld,
	person = CAST.newcomer,
	invitationId = world.invitationId,
): Promise<AdminResponse> => claimInvitation(await callerAt(world.harness, world.clock, person), invitationId);

const eventsOfType = async (harness: Harness, type: string): Promise<readonly Readonly<Record<string, unknown>>[]> =>
	(await auditRows(harness.clients.migration))
		.filter((row) => row.type === emittedType(type))
		.map((row) => ({ ...dataOf(row), severity: row.severity }));

suite('claiming an invitation', () => {
	test('writes the grants it promises for the account holding its address, verified, in the order named, pending the holder, their granter the inviter, and deletes the invitation with its categories', async (context) => {
		await withInvitation(context, async (world) => {
			world.directory.setAccounts([FEN_ACCOUNT]);

			const claimed = await claimAs(world);

			assertSucceeded(claimed, 'the claim');
			assert.equal(claimed.status, 201);
			const { grants = [] } = claimed.body as { grants?: readonly Record<string, unknown>[] };
			assert.deepEqual(
				grants.map(({ category, decision, grantedBy, holder, kind, resource, role, selfGrant, state }) => ({
					category,
					decision,
					grantedBy,
					holder,
					kind,
					resource,
					role,
					selfGrant,
					state,
				})),
				[ANYONE, CONTROLLED].map((category) => ({
					category,
					decision: null,
					grantedBy: { subject: CAST.ownerOfA1.subject },
					holder: { hasAccount: true, subject: CAST.newcomer.subject },
					kind: 'grant',
					resource: STUDY_A1,
					role: 'viewer',
					selfGrant: false,
					state: 'pending',
				})),
			);
			const stored = await storedGrants(world.harness, { holder: CAST.newcomer.subject });
			assert.deepEqual(
				stored
					.map(({ category, granterSubject, role }) => ({ category, granterSubject, role }))
					.toSorted((first, second) => String(first.category).localeCompare(String(second.category))),
				[ANYONE, CONTROLLED].map((category) => ({
					category,
					granterSubject: CAST.ownerOfA1.subject,
					role: 'viewer',
				})),
			);
			assert.deepEqual(await storedInvitations(world.harness), []);
			assert.equal((await rowCounts(world.harness)).invitationCategories, 0);
			const creations = (await eventsOfType(world.harness, AUDIT_EVENT_TYPES.grantCreation)).filter(
				(data) => data['invitationId'] === world.invitationId,
			);
			assert.deepEqual(
				creations
					.map(({ actorId, category, granteeSubject, result }) => ({
						actorId,
						category,
						granteeSubject,
						result,
					}))
					.toSorted((first, second) => String(first.category).localeCompare(String(second.category))),
				[ANYONE, CONTROLLED].map((category) => ({
					actorId: CAST.newcomer.subject,
					category,
					granteeSubject: CAST.newcomer.subject,
					result: 'succeeded',
				})),
			);
			assert.deepEqual(await eventsOfType(world.harness, AUDIT_EVENT_TYPES.invitationClaim), [
				{
					actorId: CAST.newcomer.subject,
					actorType: 'human',
					grantIds: grants.map(({ id }) => id),
					instance: world.harness.configuration.instanceName,
					invitationId: world.invitationId,
					resourceId: STUDY_A1,
					result: 'succeeded',
					severity: 'info',
					sourceIp: '127.0.0.1',
				},
			]);
			const kept = [
				...(await auditRowTexts(world.harness.clients.migration)),
				...(await changeRecordTexts(world.harness)),
			];
			assert.equal(
				kept.some((text) => text.toLowerCase().includes('fen@example.org')),
				false,
			);
		});
	});

	test('writes each grant accepted under auto-accept, with the expiry the invitation promised', async (context) => {
		await withInvitation(
			context,
			async (world) => {
				world.directory.setAccounts([FEN_ACCOUNT]);

				const claimed = await claimAs(world);

				assertSucceeded(claimed, 'the claim');
				const { grants = [] } = claimed.body as { grants?: readonly Record<string, unknown>[] };
				assert.deepEqual(
					grants.map(({ expiresAt, state }) => [state, typeof expiresAt]),
					[
						['accepted', 'string'],
						['accepted', 'string'],
					],
				);
				assert.equal((await storedGrants(world.harness, { holder: CAST.newcomer.subject })).length, 2);
			},
			{ autoAccept: true, expiresAt: (now) => new Date(now + 30 * DAY_MS).toISOString() },
		);
	});

	test('answers every failure to claim alike, 404 invitationNotFound, writing nothing and keeping the invitation, whether the id names none, another address, an address no account has verified, a lapsed, withdrawn, claimed, expired or retired invitation, or one the caller made', async (context) => {
		await withInvitation(context, async (world) => {
			const { clock, directory, harness } = world;
			const second = await createGrant(await world.owner(), {
				categories: [CONTROLLED],
				holder: { email: INVITED_ADDRESS },
				resource: STUDY_A1,
				role: 'editor',
			});
			assertSucceeded(second, 'the second invitation');
			const third = await createGrant(await world.owner(), {
				categories: [CONTROLLED],
				holder: { email: INVITED_ADDRESS },
				resource: STUDY_A1,
				role: 'curator',
			});
			assertSucceeded(third, 'the third invitation');
			const idOfRole = async (role: string): Promise<string> =>
				(await storedInvitations(harness)).find((invitation) => invitation.role === role)?.id ?? '';
			const secondId = await idOfRole('editor');
			const thirdId = await idOfRole('curator');
			const bystander = { email: CAST.recipient.email, id: CAST.recipient.subject };
			const before = await rowCounts(harness);
			const rowsBefore = await storedInvitations(harness);
			const answers: Record<string, AdminResponse> = {};

			directory.setAccounts([bystander, FEN_ACCOUNT]);
			answers['unknown'] = await claimAs(world, CAST.newcomer, UNKNOWN);
			answers['malformed'] = await claimAs(world, CAST.newcomer, 'not-an-id');
			answers['another address'] = await claimAs(world, CAST.recipient);
			directory.setAccounts([{ ...FEN_ACCOUNT, emailVerified: false }]);
			answers['unverified'] = await claimAs(world);
			directory.setAccounts([{ email: CAST.newcomer.email, id: 'someone-else' }]);
			answers['no account for the subject'] = await claimAs(world);
			const rowsAfterFirstRefusals = await storedInvitations(harness);
			directory.setAccounts([FEN_ACCOUNT]);
			const withdrawn = await withdrawInvitation(await world.owner(), secondId);
			assertSucceeded(withdrawn, 'the withdrawal');
			const rowsWithdrawn = await storedInvitations(harness);
			answers['withdrawn'] = await claimAs(world, CAST.newcomer, secondId);
			const afterRefusals = await rowCounts(harness);
			const rowsAfterWithdrawnClaim = await storedInvitations(harness);

			clock.advance(LAPSE_MS - 1);
			const justBefore = await claimAs(world, CAST.newcomer, thirdId);
			clock.advance(1);
			answers['lapsed'] = await claimAs(world);
			answers['claimed'] = await claimAs(world, CAST.newcomer, thirdId);

			assertSucceeded(justBefore, 'the claim a millisecond before the lapse');
			assert.equal(Object.values(answers).length, 8, 'one answer for each way an invitation cannot be claimed');
			Object.entries(answers).forEach(([label, answer]) => {
				assertRefused(answer, PROBLEMS.invitationNotFound, label);
			});
			const [first, ...others] = Object.values(answers).map((answer) => comparableAnswer(answer));
			others.forEach((other) => {
				assert.deepEqual(other, first);
			});
			assert.deepEqual(afterRefusals, before);
			assert.deepEqual(rowsAfterFirstRefusals, rowsBefore);
			assert.deepEqual(rowsAfterWithdrawnClaim, rowsWithdrawn);
			assert.deepEqual(
				(await storedInvitations(harness, { id: world.invitationId })).map(
					({ addressErasedAt, withdrawnAt }) => ({
						addressErasedAt,
						withdrawnAt,
					}),
				),
				[{ addressErasedAt: null, withdrawnAt: null }],
			);
			assert.deepEqual(
				(await storedInvitations(harness, { id: world.invitationId }))[0],
				rowsBefore.find(({ id }) => id === world.invitationId),
			);
			const denied = (await eventsOfType(harness, AUDIT_EVENT_TYPES.invitationClaim)).filter(
				({ result }) => result === 'denied',
			);
			assert.deepEqual([...new Set(denied.map(({ reason }) => reason))], ['invitationNotFound']);
			assert.equal(
				(await auditRowTexts(harness.clients.migration)).some((text) =>
					text.toLowerCase().includes('fen@example.org'),
				),
				false,
			);
		});
	});

	test('answers the claim of an invitation to a retired resource, of one promising grants that have already expired and of one the caller made themself as it answers any other, 404 invitationNotFound', async (context) => {
		await withInvitation(
			context,
			async (world) => {
				const { clock, directory, harness } = world;
				const ana = { email: 'ana-invites@example.org', id: CAST.ownerOfA1.subject };
				const toSelf = await createGrant(await world.owner(), {
					...INVITED_TERMS,
					holder: { email: ana.email },
				});
				assertSucceeded(toSelf, 'the invitation to the inviter');
				directory.setAccounts([FEN_ACCOUNT, ana]);

				const rowsBefore = await storedInvitations(harness);
				const toSelfId = rowsBefore.find(({ email }) => email === ana.email)?.id ?? UNKNOWN;
				const bySelf = await claimAs(world, CAST.ownerOfA1, toSelfId);
				clock.advance(2 * HOUR_MS);
				const promisingExpired = await claimAs(world);
				clock.advance(-2 * HOUR_MS);
				const steward = (
					await harness.clients.migration.query<{ id: string }>(
						`SELECT ${POLICY_TABLES.users.columns.id}::text AS id FROM ${qualified(POLICY_TABLES.users)} LIMIT 1`,
					)
				).rows[0]?.id;
				await inTransactionAs(harness.clients.migration, SYSTEM_ACTOR, async () => {
					await harness.clients.migration.query(
						`UPDATE ${qualified(POLICY_TABLES.grants)} SET revoked_at = now(), revoked_by = $1 WHERE revoked_at IS NULL AND ${POLICY_TABLES.grants.columns.resourceId} = (SELECT id FROM ${qualified(POLICY_TABLES.resources)} WHERE external_id = $2)`,
						[steward, STUDY_A1],
					);
					await harness.clients.migration.query(
						`UPDATE ${qualified(POLICY_TABLES.resources)} SET retired_at = now(), retired_by = $1 WHERE external_id = $2`,
						[steward, STUDY_A1],
					);
				});
				directory.setAccounts([FEN_ACCOUNT]);
				const retired = await claimAs(world);

				assertRefused(bySelf, PROBLEMS.invitationNotFound, 'the inviter claiming their own invitation');
				assertRefused(promisingExpired, PROBLEMS.invitationNotFound, 'the claim of grants already expired');
				assertRefused(retired, PROBLEMS.invitationNotFound, 'the claim on a retired resource');
				assert.deepEqual(await storedGrants(harness, { holder: CAST.newcomer.subject }), []);
				assert.deepEqual(await storedInvitations(harness), rowsBefore);
			},
			{ expiresAt: (now) => new Date(now + HOUR_MS).toISOString() },
		);
	});

	test('refuses 409 alreadyHolds, naming the place of the category, a caller holding a live grant on one of the terms, writing nothing and keeping the invitation', async (context) => {
		await withInvitation(context, async (world) => {
			world.directory.setAccounts([FEN_ACCOUNT]);
			assertSucceeded(
				await createGrant(await world.owner(), grantFor(CAST.newcomer, { category: CONTROLLED })),
				'the grant the caller already holds',
			);
			const before = await rowCounts(world.harness);
			const rowsBefore = await storedInvitations(world.harness);

			const claimed = await claimAs(world);

			assertRefused(claimed, PROBLEMS.alreadyHolds, 'the claim');
			assert.equal(claimed.problem?.categoryIndex, 1);
			assert.deepEqual(await rowCounts(world.harness), before);
			assert.deepEqual(await storedInvitations(world.harness), rowsBefore);
			assert.equal((await storedGrants(world.harness, { holder: CAST.newcomer.subject })).length, 1);
		});
	});

	test('answers 503 for a directory that cannot answer, nothing written and the invitation kept, and 403 to a service account before any lookup', async (context) => {
		await withInvitation(context, async (world) => {
			world.directory.setAccounts([FEN_ACCOUNT]);
			world.directory.failLookupsById();
			const before = await rowCounts(world.harness);

			const unavailable = await claimAs(world);
			const serviceAccount = await claimInvitation(
				await personCaller(world.harness, CAST.newcomer, {
					mint: withRealmRoles(world.harness, CAST.newcomer, ['usher-service-account']),
				}),
				world.invitationId,
			);

			assertRefused(unavailable, PROBLEMS.directoryUnavailable, 'the claim while the directory cannot answer');
			assertRefused(serviceAccount, PROBLEMS.serviceAccountNotPermitted, 'the claim by a service account');
			assert.deepEqual(await rowCounts(world.harness), before);
			assert.equal((await storedInvitations(world.harness, { id: world.invitationId })).length, 1);
		});
	});

	test('answers 503 directoryNotConfigured on an instance with no directory, whatever id is named, so nothing tells a caller what exists', async () => {
		await withHarness({ fixture: grantsFixture() }, async (harness) => {
			const claimant = await personCaller(harness, CAST.newcomer);

			const unknown = await claimInvitation(claimant, randomUUID());
			const malformed = await claimInvitation(claimant, 'not-an-id');

			assertRefused(unknown, PROBLEMS.directoryNotConfigured, 'the claim of an unknown id');
			assertRefused(malformed, { status: 404 }, 'the claim of an id in no form');
		});
	});
});

// The claim judges every rule of a creation again, in the resource's state at the claim: an invitation made
// while the rules allowed it, the state changed, the claim refused as a creation is, nothing written and the
// invitation kept.
suite('claiming an invitation whose terms the resource no longer allows', () => {
	const STAGED_TERMS = { categories: [UNMARKED], resource: STUDY_A1, role: 'curator' } as const;

	const SPARE_OWNER = grantsFixture({
		decisions: [answeredInFixture('spareOwnsA1')],
		grants: { spareOwnsA1: fixtureGrant('spare', 'owner', { category: null }) },
	});

	// Claims once the change is made, and shows a refusal wrote nothing and left the invitation as it was.
	const assertClaimRefused = async (
		world: InvitationWorld,
		expected: { categoryIndex?: number; code: string; status: number },
	): Promise<void> => {
		world.directory.setAccounts([FEN_ACCOUNT]);
		const counts = await rowCounts(world.harness);
		const rows = await storedInvitations(world.harness);

		const claimed = await claimAs(world);

		assertRefused(claimed, { code: expected.code, status: expected.status }, 'the claim');
		assert.equal(claimed.problem?.categoryIndex, expected.categoryIndex);
		assert.deepEqual(await rowCounts(world.harness), counts);
		assert.deepEqual(await storedInvitations(world.harness), rows);
		assert.deepEqual(await storedGrants(world.harness, { holder: CAST.newcomer.subject }), []);
	};

	const setCuratorsReachStagedRecords = (harness: Harness, reach: boolean): Promise<unknown> =>
		committedQuery(
			harness.clients.migration,
			`UPDATE ${qualified(POLICY_TABLES.resources)} SET ${POLICY_TABLES.resources.columns.curatorsReachStagedRecords} = $1 WHERE ${POLICY_TABLES.resources.columns.externalId} = $2`,
			[reach, STUDY_A1],
		);

	test('refuses 422 stagedRecordsCuratorOnly, naming the category, once the resource no longer lets its curators reach its staged records', async (context) => {
		await withInvitation(
			context,
			async (world) => {
				await setCuratorsReachStagedRecords(world.harness, false);

				await assertClaimRefused(world, { categoryIndex: 0, code: 'stagedRecordsCuratorOnly', status: 422 });
			},
			{
				before: (harness) => setCuratorsReachStagedRecords(harness, true).then(() => undefined),
				terms: STAGED_TERMS,
			},
		);
	});

	test('writes the grant while the resource still lets its curators reach its staged records', async (context) => {
		await withInvitation(
			context,
			async (world) => {
				world.directory.setAccounts([FEN_ACCOUNT]);

				const claimed = await claimAs(world);

				assertSucceeded(claimed, 'the claim');
			},
			{
				before: (harness) => setCuratorsReachStagedRecords(harness, true).then(() => undefined),
				terms: STAGED_TERMS,
			},
		);
	});

	test('answers 404 invitationNotFound once its inviter is no longer a counted owner of the resource', async (context) => {
		await withInvitation(
			context,
			async (world) => {
				assertSucceeded(
					await revokeGrant(
						await administratorAt(world.harness, world.clock),
						(await storedGrants(world.harness, { holder: CAST.ownerOfA1.subject, role: 'owner' }))[0]?.id ??
							'',
					),
					"the inviter's owner grant revoked",
				);

				await assertClaimRefused(world, { code: 'invitationNotFound', status: 404 });
			},
			{ fixture: SPARE_OWNER },
		);
	});

	test('answers 404 invitationNotFound once the resource is suppressed', async (context) => {
		await withInvitation(context, async (world) => {
			await committedQuery(
				world.harness.clients.migration,
				`UPDATE ${qualified(POLICY_TABLES.resources)} SET ${POLICY_TABLES.resources.columns.suppressed} = true WHERE ${POLICY_TABLES.resources.columns.externalId} = $1`,
				[STUDY_A1],
			);

			await assertClaimRefused(world, { code: 'invitationNotFound', status: 404 });
		});
	});
});
