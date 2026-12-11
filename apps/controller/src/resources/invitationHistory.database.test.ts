import assert from 'node:assert/strict';
import { suite, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import {
	assertRefused,
	assertSucceeded,
	createGrant,
	deleteResource,
	PROBLEMS,
	registerResource,
	withdrawInvitation,
} from '../../testing/harness/admin.js';
import {
	administratorAt,
	DAY_MS,
	type InvitationWorld,
	storedInvitations,
	withInvitation,
} from '../../testing/fixtures/invitations.js';
import { RETENTION_SWEEP } from '../../testing/harness/policy.js';
import { eventually } from '../../testing/harness/waiting.js';
import { CLOCK_TOLERANCE_MILLISECONDS } from '../configuration/index.js';
import { INVITATION_LAPSE_DAYS } from '../resourceStanding/index.js';

const LAPSE_MS = INVITATION_LAPSE_DAYS * DAY_MS;

const WAIT_MILLISECONDS = 20_000;

// A registration with no owner and no grant, which an administrator invites an owner to.
const registerEmpty = async (world: InvitationWorld, externalId: string): Promise<void> => {
	assertSucceeded(
		await registerResource(await administratorAt(world.harness, world.clock), {
			accessLevel: 'grant',
			displayName: externalId,
			externalId,
		}),
		`the registration of ${externalId}`,
	);
};

const invitedOwner = async (world: InvitationWorld, externalId: string): Promise<string> => {
	assertSucceeded(
		await createGrant(await administratorAt(world.harness, world.clock), {
			holder: { email: `owner-of-${externalId.toLowerCase()}@example.org` },
			resource: externalId,
			role: 'owner',
		}),
		`the invitation to own ${externalId}`,
	);
	const written = (await storedInvitations(world.harness, { resource: externalId }))[0];
	assert.ok(written, 'the invitation was written');
	return written.id;
};

const deletion = async (world: InvitationWorld, externalId: string) =>
	deleteResource(await administratorAt(world.harness, world.clock), externalId);

suite('a registration that held an invitation', () => {
	test('is refused deletion, as one that held a grant is, whether the invitation was withdrawn or lapsed, and still once the retention sweep has erased its address', async (context) => {
		await withInvitation(context, async (world) => {
			await registerEmpty(world, 'STUDY-X1');
			await registerEmpty(world, 'STUDY-X2');
			await registerEmpty(world, 'STUDY-X3');
			const withdrawnId = await invitedOwner(world, 'STUDY-X1');
			await invitedOwner(world, 'STUDY-X2');
			assertSucceeded(
				await withdrawInvitation(await administratorAt(world.harness, world.clock), withdrawnId),
				'the withdrawal',
			);
			const beforeTheLapse = await deletion(world, 'STUDY-X3');
			world.clock.advance(LAPSE_MS);

			const whileWithdrawn = await deletion(world, 'STUDY-X1');
			const whileLapsed = await deletion(world, 'STUDY-X2');
			world.clock.advance(CLOCK_TOLERANCE_MILLISECONDS + 1000);
			const erased = await eventually(
				async () =>
					(await storedInvitations(world.harness)).every(
						({ addressErasedAt, resource }) => !resource.startsWith('STUDY-X') || addressErasedAt !== null,
					),
				WAIT_MILLISECONDS,
			);
			await delay(RETENTION_SWEEP.intervalMilliseconds);
			const afterErasure = [await deletion(world, 'STUDY-X1'), await deletion(world, 'STUDY-X2')];

			assert.equal(beforeTheLapse.status, 204, 'a registration that never held anything is deleted');
			assert.equal(erased, true);
			[whileWithdrawn, whileLapsed, ...afterErasure].forEach((answer, index) => {
				assertRefused(answer, PROBLEMS.registrationHasHistory, `deletion ${index}`);
			});
		});
	});
});
