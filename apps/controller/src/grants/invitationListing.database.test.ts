import assert from 'node:assert/strict';
import { suite, test } from 'node:test';

import {
	type AdminCaller,
	type AdminResponse,
	assertRefused,
	assertSucceeded,
	createGrant,
	listOwnInvitations,
	listResourceInvitations,
	nextCursor,
	personCaller,
	PROBLEMS,
	withdrawInvitation,
} from '../../testing/harness/admin.js';
import {
	ANYONE,
	CAST,
	CONTROLLED,
	grantsFixture,
	HOUR_MS,
	OPEN_STUDY,
	STUDY_A1,
	STUDY_B2,
	withRealmRoles,
} from '../../testing/fixtures/grants.js';
import {
	administratorAt,
	callerAt,
	DAY_MS,
	type InvitationWorld,
	storedInvitations,
	withInvitation,
} from '../../testing/fixtures/invitations.js';
import { withHarness } from '../../testing/harness/harness.js';
import { directoryNamesOf, type DirectoryAccount } from '../../testing/peripherals/directory.js';
import { INVITATION_LAPSE_DAYS } from '../resourceStanding/index.js';

const LAPSE_MS = INVITATION_LAPSE_DAYS * DAY_MS;

const ANA_ACCOUNT: DirectoryAccount = { email: CAST.ownerOfA1.email, id: CAST.ownerOfA1.subject };

const DANA_ACCOUNT: DirectoryAccount = { email: CAST.ownerOfB2.email, id: CAST.ownerOfB2.subject };

const nameOf = (account: DirectoryAccount): string => {
	const { firstName, lastName } = directoryNamesOf(account);
	return [firstName, lastName].filter((part) => part !== null).join(' ');
};

interface Listed {
	invitations: readonly Readonly<Record<string, unknown>>[];
	next: string | null;
}

const listedOf = (answer: AdminResponse): Listed => {
	assertSucceeded(answer, 'the listing');
	return answer.body as Listed;
};

// Ana's invitation of the address given to the study given, made at the clock's instant.
const inviteTo = async (
	world: InvitationWorld,
	address: string,
	{ caller, categories = [CONTROLLED], resource = STUDY_A1, role = 'viewer' } = {} as {
		caller?: AdminCaller;
		categories?: readonly string[];
		resource?: string;
		role?: string;
	},
): Promise<string> => {
	const before = new Set((await storedInvitations(world.harness)).map(({ id }) => id));
	assertSucceeded(
		await createGrant(caller ?? (await world.owner()), { categories, holder: { email: address }, resource, role }),
		`the invitation of ${address}`,
	);
	const written = (await storedInvitations(world.harness)).find(({ id }) => !before.has(id));
	assert.ok(written, 'the invitation was written');
	return written.id;
};

suite("listing a resource's invitations", () => {
	test('lists the pending invitations only, to an owner and to a platform administrator, each with its address, role, categories, inviter, instants and expiry, and no token', async (context) => {
		await withInvitation(context, async (world) => {
			world.directory.setAccounts([ANA_ACCOUNT]);
			world.clock.advance(LAPSE_MS);
			const pending = await inviteTo(world, 'gil@example.org', {
				categories: [ANYONE, CONTROLLED],
				role: 'editor',
			});
			const withdrawn = await inviteTo(world, 'hal@example.org');
			assertSucceeded(await withdrawInvitation(await world.owner(), withdrawn), 'the withdrawal');
			const [lapsed] = await storedInvitations(world.harness, { id: world.invitationId });

			const toOwner = listedOf(await listResourceInvitations(await world.owner(), STUDY_A1));
			const toAdministrator = listedOf(
				await listResourceInvitations(await administratorAt(world.harness, world.clock), STUDY_A1),
			);

			assert.ok(lapsed, 'the lapsed invitation is still stored');
			const invitedAt = new Date(world.clock.clock.now()).toISOString();
			const shown = (inviter: unknown) => ({
				address: 'gil@example.org',
				categories: [ANYONE, CONTROLLED],
				expiresAt: null,
				id: pending,
				invitedAt,
				invitedBy: inviter,
				kind: 'invitation',
				lapsesAt: new Date(world.clock.clock.now() + LAPSE_MS).toISOString(),
				resource: STUDY_A1,
				role: 'editor',
			});
			assert.deepEqual(toOwner, { invitations: [shown({ name: nameOf(ANA_ACCOUNT) })], next: null });
			assert.deepEqual(toAdministrator, {
				invitations: [shown({ subject: CAST.ownerOfA1.subject })],
				next: null,
			});
			assert.equal(JSON.stringify([toOwner, toAdministrator]).toLowerCase().includes('token'), false);
		});
	});

	test("orders the invitations by the instant each was made, then by id, and pages them as the resource's grants are paged, a cursor continuing where the page ended", async (context) => {
		await withInvitation(context, async (world) => {
			world.directory.setAccounts([ANA_ACCOUNT]);
			await inviteTo(world, 'gil@example.org');
			world.clock.advance(HOUR_MS);
			await inviteTo(world, 'hal@example.org');
			await inviteTo(world, 'ida@example.org');
			const stored = await storedInvitations(world.harness);
			const expected = stored
				.toSorted(
					(first, second) =>
						first.invitedAt.getTime() - second.invitedAt.getTime() ||
						first.id.localeCompare(second.id, 'en'),
				)
				.map(({ id }) => id);
			const owner = await world.owner();

			const pages: string[][] = [];
			const cursors: (string | undefined)[] = [undefined];
			while (cursors.length > 0) {
				const cursor = cursors.pop();
				const answer = await listResourceInvitations(owner, STUDY_A1, {
					query: { limit: '2', ...(cursor === undefined ? {} : { cursor }) },
				});
				pages.push(listedOf(answer).invitations.map(({ id }) => String(id)));
				const next = nextCursor(answer);
				if (next !== undefined) {
					cursors.push(next);
				}
			}

			assert.deepEqual(pages.flat(), expected);
			assert.deepEqual(
				pages.map(({ length }) => length),
				[2, 2],
			);
			const refused = await listResourceInvitations(owner, STUDY_A1, { query: { cursor: 'not-a-cursor' } });
			assertRefused(refused, { status: 400 }, 'a cursor no page named');
		});
	});

	test("answers as the resource's grant listing does: 403 noAuthorityOnResource to someone who sees the resource and does not own it, 404 resourceNotFound to someone who may not see it or to any caller of a resource that does not exist, and 403 to a service account", async (context) => {
		await withInvitation(context, async (world) => {
			const { harness, clock } = world;

			const curator = await listResourceInvitations(await callerAt(harness, clock, CAST.curator), STUDY_A1);
			const onOpen = await listResourceInvitations(await callerAt(harness, clock, CAST.outsider), OPEN_STUDY);
			const outsider = await listResourceInvitations(await callerAt(harness, clock, CAST.outsider), STUDY_A1);
			const otherOwner = await listResourceInvitations(await callerAt(harness, clock, CAST.ownerOfB2), STUDY_A1);
			const unknown = await listResourceInvitations(await callerAt(harness, clock, CAST.ownerOfA1), 'STUDY-ZZ');
			const serviceAccount = await listResourceInvitations(
				await personCaller(harness, CAST.ownerOfA1, {
					mint: withRealmRoles(harness, CAST.ownerOfA1, ['usher-service-account']),
				}),
				STUDY_A1,
			);

			assertRefused(curator, PROBLEMS.noAuthorityOnResource, 'a curator');
			assertRefused(onOpen, PROBLEMS.noAuthorityOnResource, 'a caller of an open study owned by nobody');
			assertRefused(outsider, PROBLEMS.resourceNotFound, 'an outsider');
			assertRefused(otherOwner, PROBLEMS.resourceNotFound, 'the owner of another study');
			assertRefused(unknown, PROBLEMS.resourceNotFound, 'a resource that does not exist');
			assertRefused(serviceAccount, PROBLEMS.serviceAccountNotPermitted, 'a service account');
		});
	});
});

suite("listing the caller's own invitations", () => {
	test("lists the pending invitations to the address the caller's account holds, verified, in any letter case, naming each inviter by name, and no other's", async (context) => {
		await withInvitation(context, async (world) => {
			const danas = await inviteTo(world, 'FEN@example.org', {
				caller: await callerAt(world.harness, world.clock, CAST.ownerOfB2),
				resource: STUDY_B2,
			});
			await inviteTo(world, 'gil@example.org');
			world.directory.setAccounts([
				ANA_ACCOUNT,
				DANA_ACCOUNT,
				{ email: CAST.newcomer.email, id: CAST.newcomer.subject },
			]);

			const own = listedOf(await listOwnInvitations(await callerAt(world.harness, world.clock, CAST.newcomer)));

			assert.deepEqual(
				own.invitations
					.map(({ address, id, invitedBy, resource }) => ({ address, id, invitedBy, resource }))
					.toSorted((first, second) => String(first.resource).localeCompare(String(second.resource))),
				[
					{
						address: 'fen@example.org',
						id: world.invitationId,
						invitedBy: { name: nameOf(ANA_ACCOUNT) },
						resource: STUDY_A1,
					},
					{
						address: 'fen@example.org',
						id: danas,
						invitedBy: { name: nameOf(DANA_ACCOUNT) },
						resource: STUDY_B2,
					},
				],
			);
			assert.equal(own.next, null);
		});
	});

	test('lists none for an address the caller has not verified, for an invitation to another address, and for an account the directory no longer holds', async (context) => {
		await withInvitation(context, async (world) => {
			const fen = await callerAt(world.harness, world.clock, CAST.newcomer);

			world.directory.setAccounts([
				{ email: CAST.newcomer.email, emailVerified: false, id: CAST.newcomer.subject },
			]);
			const unverified = listedOf(await listOwnInvitations(fen));
			world.directory.setAccounts([{ email: CAST.recipient.email, id: CAST.newcomer.subject }]);
			const another = listedOf(await listOwnInvitations(fen));
			world.directory.setAccounts([]);
			const absent = listedOf(await listOwnInvitations(fen));

			assert.deepEqual(
				[unverified, another, absent].map(({ invitations }) => invitations),
				[[], [], []],
			);
		});
	});

	test('answers 503 directoryNotConfigured with no directory configured, as a claim does', async () => {
		await withHarness({ fixture: grantsFixture() }, async (harness) => {
			const unconfigured = await listOwnInvitations(await personCaller(harness, CAST.newcomer));

			assertRefused(unconfigured, PROBLEMS.directoryNotConfigured, 'the listing with no directory');
		});
	});

	test('lists neither to an owner nor to the invitee an invitation promising grants that have already expired', async (context) => {
		await withInvitation(
			context,
			async (world) => {
				world.clock.advance(2 * HOUR_MS);
				const lasting = await inviteTo(world, 'gil@example.org');
				const toFen = await inviteTo(world, 'fen@example.org', { categories: [CONTROLLED], role: 'editor' });
				world.directory.setAccounts([ANA_ACCOUNT, { email: CAST.newcomer.email, id: CAST.newcomer.subject }]);

				const toOwner = listedOf(await listResourceInvitations(await world.owner(), STUDY_A1));
				const toInvitee = listedOf(
					await listOwnInvitations(await callerAt(world.harness, world.clock, CAST.newcomer)),
				);

				assert.deepEqual(toOwner.invitations.map(({ id }) => id).toSorted(), [lasting, toFen].toSorted());
				assert.deepEqual(
					toInvitee.invitations.map(({ id }) => id),
					[toFen],
				);
			},
			{ expiresAt: (now) => new Date(now + HOUR_MS).toISOString() },
		);
	});

	test('answers 503 directoryUnavailable while the directory cannot answer, and 403 to a service account', async (context) => {
		await withInvitation(context, async (world) => {
			world.directory.failLookupsById();

			const unavailable = await listOwnInvitations(await callerAt(world.harness, world.clock, CAST.newcomer));
			const serviceAccount = await listOwnInvitations(
				await personCaller(world.harness, CAST.newcomer, {
					mint: withRealmRoles(world.harness, CAST.newcomer, ['usher-service-account']),
				}),
			);

			assertRefused(unavailable, PROBLEMS.directoryUnavailable, 'the listing while the directory cannot answer');
			assertRefused(serviceAccount, PROBLEMS.serviceAccountNotPermitted, 'a service account');
		});
	});
});
