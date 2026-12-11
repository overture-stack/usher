import assert from 'node:assert/strict';
import { suite, test } from 'node:test';

import type pg from 'pg';

import {
	type AdminCaller,
	type AdminResponse,
	administratorCaller,
	answerGrant,
	assertRefused,
	assertSucceeded,
	bodyObjectOf,
	createGrant,
	decideWideningRequest,
	listWideningRequests,
	PROBLEMS,
	personCaller,
	readResourceView,
	retireResource,
	revokeGrant,
	STEP_UP_LEVEL,
	steppedUpSignIn,
	updateResource,
	withdrawWideningRequest,
} from '../../testing/harness/admin.js';
import { AUDIT_EVENT_TYPES, auditRows, dataOf, emittedType } from '../../testing/harness/auditEvents.js';
import type { Person } from '../../testing/harness/exchange.js';
import { SHOWN } from '../../testing/fixtures/grants.js';
import { APPLICATIONS, CAST, ORGANIZATION, RESOURCES, resourcesFixture } from '../../testing/fixtures/resources.js';
import { withHarness } from '../../testing/harness/harness.js';
import { highestPosition, noticesAfter, POLICY_TABLES, qualified, userIdOf } from '../../testing/harness/policy.js';
import { committedQuery, selectRows } from '../../testing/fixtures/database.js';
import { cursorAfterId } from '../grants/index.js';
import { readWideningRequestPage } from './readWideningRequestPage.js';
import { WIDENING_LAPSE_DAYS } from './wideningRequest.js';

const { resources } = POLICY_TABLES;

const DAY_MS = 86_400_000;

// STUDY-R1 owned by Ana by an accepted owner grant; STUDY-A1 owned by Ana alone, and by Dana too once a fellow owner
// is added; STUDY-O1 with no owner at all.
const OWNED_R1 = resourcesFixture({
	decisions: [{ decision: 'accepted', grant: 'anaOwnsR1' }],
	grants: {
		anaOwnsR1: { category: null, holder: { user: 'ana' }, resource: RESOURCES.r1, role: 'owner' },
	},
});

const TWO_OWNERS_OF_A1 = resourcesFixture({
	decisions: [{ decision: 'accepted', grant: 'danaOwnsA1' }],
	grants: {
		danaOwnsA1: { category: null, holder: { user: 'dana' }, resource: RESOURCES.a1, role: 'owner' },
	},
});

const harnessOptions = { applications: APPLICATIONS, fixture: TWO_OWNERS_OF_A1 } as const;

// A widening request as its row holds it, with its resource's externalId, its outcome and its closing.
interface WideningRow {
	accessAfter: string | null;
	accessBefore: string | null;
	closed: boolean;
	closedBy: string | null;
	id: string;
	outcome: string | null;
	requestedBy: string;
	resource: string;
}

const wideningRowsOf = (client: pg.ClientBase): Promise<readonly WideningRow[]> =>
	selectRows<WideningRow>(
		client,
		`SELECT request.id::text AS id, request.requested_by::text AS "requestedBy", resource.external_id AS resource,
            request.base_tier_before AS "accessBefore", request.base_tier_after AS "accessAfter",
            request.outcome, request.closed_by::text AS "closedBy", request.closed_at IS NOT NULL AS closed
       FROM ${qualified(POLICY_TABLES.wideningRequests)} request
       JOIN ${qualified(resources)} resource ON resource.id = request.resource_id
      ORDER BY request.requested_at, request.id`,
	);

// The events of one type, each with its severity and data.
const eventsOf = async (
	client: pg.ClientBase,
	type: string,
): Promise<readonly { data: Readonly<Record<string, unknown>>; severity: unknown }[]> =>
	(await auditRows(client))
		.filter((row) => row.type === emittedType(type))
		.map((row) => ({ data: dataOf(row), severity: row.severity }));

// The kinds of the notices written after a position.
const noticeKindsAfter = async (client: pg.ClientBase, start: bigint): Promise<readonly string[]> =>
	(await noticesAfter(client, start)).map(({ kind }) => kind);

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

// The id and state of each request a listing answers.
const listedOf = (answer: AdminResponse): readonly { id: string; state: unknown }[] => {
	assertSucceeded(answer, 'the listing');
	const requests = bodyObjectOf(answer, 'the listing')['requests'];
	assert.ok(Array.isArray(requests), 'the listing holds requests');
	return requests.flatMap((request: unknown) =>
		isRecord(request) ? [{ id: String(request['id']), state: request['state'] }] : [],
	);
};

// The id of a widening request an ask answered 202 with.
const askedId = (answer: AdminResponse): string => {
	assertSucceeded(answer, 'asking for a widening');
	assert.equal(answer.status, 202, 'a widening asked for is answered 202');
	return String(bodyObjectOf(answer, 'the asked widening')['id']);
};

// Orders two listed requests by id, the order the listing gives them in.
const byId = (first: { id: string }, second: { id: string }): number =>
	first.id < second.id ? -1 : first.id > second.id ? 1 : 0;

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

// A person's management token minted on the stepped clock, issued at its instant and expiring within the lifetime the
// Controller accepts; a sign-in at the step-up level at that instant too, when `stepped` is true.
const personAt = (
	harness: Parameters<typeof personCaller>[0],
	clock: SteppedClock,
	person: Person,
	{ stepped = false }: { stepped?: boolean } = {},
): Promise<AdminCaller> => {
	const issuedAt = Math.floor(clock.clock.now() / 1000);
	return personCaller(harness, person, {
		mint: {
			claims: {
				exp: issuedAt + 300,
				iat: issuedAt,
				...(stepped ? { acr: STEP_UP_LEVEL, auth_time: issuedAt - 1 } : {}),
			},
		},
	});
};

// An administrator's management token minted on the stepped clock, as `personAt` mints a person's; a sign-in at the
// step-up level at that instant too, when `stepped` is true.
const administratorAt = (
	harness: Parameters<typeof administratorCaller>[0],
	clock: SteppedClock,
	{ stepped = false }: { stepped?: boolean } = {},
): Promise<AdminCaller> => {
	const issuedAt = Math.floor(clock.clock.now() / 1000);
	return administratorCaller(harness, {
		mint: {
			claims: {
				exp: issuedAt + 300,
				iat: issuedAt,
				...(stepped ? { acr: STEP_UP_LEVEL, auth_time: issuedAt - 1 } : {}),
			},
		},
	});
};

// The id of the owner grant a person holds on a resource, unrevoked, as the store holds it.
const ownerGrantIdOf = async (client: pg.ClientBase, subject: string, externalId: string): Promise<string> => {
	const [row] = await selectRows<{ id: string }>(
		client,
		`SELECT grant_row.id::text AS id FROM ${qualified(POLICY_TABLES.grants)} grant_row
          JOIN ${qualified(POLICY_TABLES.userIdentities)} identity ON identity.user_id = grant_row.holder_user_id
          JOIN ${qualified(POLICY_TABLES.roles)} role ON role.id = grant_row.role_id
          JOIN ${qualified(resources)} resource ON resource.id = grant_row.resource_id
         WHERE identity.idp_subject_id = $1 AND resource.external_id = $2 AND role.name = 'owner'
           AND grant_row.revoked_at IS NULL`,
		[subject, externalId],
	);
	if (row === undefined) {
		throw new Error(`no owner grant of ${externalId} held by the person named`);
	}
	return row.id;
};

// Asks for the access level of a resource to widen to open, as the person asking.
const askOpen = (caller: AdminCaller, externalId: string): Promise<AdminResponse> =>
	updateResource(caller, externalId, { accessLevel: 'open' });

suite('confirming a widening someone else asked for', () => {
	test("confirms an owner's widening by a fellow owner: writes the change, closes the request confirmed, records both events, and writes the baseline notice", async () => {
		await withHarness(harnessOptions, async (harness) => {
			const { migration } = harness.clients;
			const id = askedId(await askOpen(await personCaller(harness, CAST.owner), RESOURCES.a1));
			const start = await highestPosition(migration);
			const confirmer = await personCaller(harness, CAST.otherOwner, { mint: steppedUpSignIn() });

			const answer = await decideWideningRequest(confirmer, id, 'confirm');
			const after = await readResourceView(confirmer, RESOURCES.a1);

			assertSucceeded(answer, 'confirming the widening');
			assert.equal(answer.status, 200);
			assert.equal(bodyObjectOf(answer, 'the decided request')['state'], 'confirmed');
			assert.equal(after.accessLevel, 'open');
			assert.deepEqual(
				(await wideningRowsOf(migration)).map(({ closed, closedBy, outcome }) => [outcome, closed, closedBy]),
				[['confirmed', true, await userIdOf(migration, CAST.otherOwner.subject)]],
			);
			assert.deepEqual(
				(await eventsOf(migration, AUDIT_EVENT_TYPES.resourceWideningDecision)).map(({ data, severity }) => [
					severity,
					data['decision'],
					data['requestedBySubject'],
					data['wideningRequestId'] === id,
					data['result'],
				]),
				[['info', 'confirmed', CAST.owner.subject, true, 'succeeded']],
			);
			assert.deepEqual(
				(await eventsOf(migration, AUDIT_EVENT_TYPES.resourceDetailsUpdate)).map(({ data, severity }) => [
					severity,
					data['changed'],
					data['accessLevelBefore'],
					data['accessLevelAfter'],
					data['wideningRequestId'] === id,
					data['requestedBySubject'],
				]),
				[['critical', ['accessLevel'], 'grant', 'open', true, CAST.owner.subject]],
			);
			assert.deepEqual(await noticeKindsAfter(migration, start), ['baseline']);
		});
	});

	test("confirms an owner's widening by an administrator: writes the change, closes the request confirmed, records both events, and writes the baseline notice", async () => {
		await withHarness({ applications: APPLICATIONS, fixture: OWNED_R1 }, async (harness) => {
			const { migration } = harness.clients;
			const confirmer = await administratorCaller(harness, { mint: steppedUpSignIn() });
			const id = askedId(await askOpen(await personCaller(harness, CAST.owner), RESOURCES.r1));
			const start = await highestPosition(migration);

			const answer = await decideWideningRequest(confirmer, id, 'confirm');
			const after = await readResourceView(confirmer, RESOURCES.r1);

			assertSucceeded(answer, 'confirming the widening');
			assert.equal(answer.status, 200);
			assert.equal(after.accessLevel, 'open');
			assert.deepEqual(
				(await wideningRowsOf(migration)).map(({ outcome, closedBy }) => [outcome, closedBy]),
				[['confirmed', await userIdOf(migration, CAST.administrator.subject)]],
			);
			assert.deepEqual(
				(await eventsOf(migration, AUDIT_EVENT_TYPES.resourceWideningDecision)).map(({ data, severity }) => [
					severity,
					data['decision'],
				]),
				[['info', 'confirmed']],
			);
			assert.deepEqual(
				(await eventsOf(migration, AUDIT_EVENT_TYPES.resourceDetailsUpdate)).map(({ severity }) => severity),
				['critical'],
			);
			assert.deepEqual(await noticeKindsAfter(migration, start), ['baseline']);
		});
	});

	test("confirms an administrator's widening by an owner where the resource has one: writes the change, closes the request confirmed, records both events, and writes the baseline notice", async () => {
		await withHarness({ applications: APPLICATIONS, fixture: OWNED_R1 }, async (harness) => {
			const { migration } = harness.clients;
			const id = askedId(await askOpen(await administratorCaller(harness), RESOURCES.r1));
			const start = await highestPosition(migration);
			const confirmer = await personCaller(harness, CAST.owner, { mint: steppedUpSignIn() });

			const answer = await decideWideningRequest(confirmer, id, 'confirm');
			const after = await readResourceView(confirmer, RESOURCES.r1);

			assertSucceeded(answer, 'confirming the widening');
			assert.equal(answer.status, 200);
			assert.equal(after.accessLevel, 'open');
			assert.deepEqual(
				(await wideningRowsOf(migration)).map(({ outcome, closedBy }) => [outcome, closedBy]),
				[['confirmed', await userIdOf(migration, CAST.owner.subject)]],
			);
			assert.deepEqual(
				(await eventsOf(migration, AUDIT_EVENT_TYPES.resourceWideningDecision)).map(({ data, severity }) => [
					severity,
					data['decision'],
					data['requestedBySubject'],
				]),
				[['info', 'confirmed', CAST.administrator.subject]],
			);
			assert.deepEqual(
				(await eventsOf(migration, AUDIT_EVENT_TYPES.resourceDetailsUpdate)).map(({ severity }) => severity),
				['critical'],
			);
			assert.deepEqual(await noticeKindsAfter(migration, start), ['baseline']);
		});
	});

	test("confirms an administrator's widening by another administrator where the resource has no owner: writes the change, closes the request confirmed, records both events, and writes the baseline notice", async () => {
		await withHarness({ applications: APPLICATIONS, fixture: OWNED_R1 }, async (harness) => {
			const { migration } = harness.clients;
			const secondAdministrator = await administratorCaller(harness, { person: CAST.secondAdministrator });
			const id = askedId(
				await updateResource(await administratorCaller(harness), RESOURCES.o1, {
					curatorsReachStagedRecords: true,
				}),
			);
			const start = await highestPosition(migration);
			const confirmer = await administratorCaller(harness, {
				mint: steppedUpSignIn(),
				person: CAST.secondAdministrator,
			});

			const answer = await decideWideningRequest(confirmer, id, 'confirm');
			const after = await readResourceView(secondAdministrator, RESOURCES.o1);

			assertSucceeded(answer, 'confirming the widening');
			assert.equal(answer.status, 200);
			assert.equal(after.curatorsReachStagedRecords, true);
			assert.equal(after.accessLevel, 'open', 'the access level is left as it was, a curators-only request');
			assert.deepEqual(
				(await wideningRowsOf(migration)).map(({ outcome, closedBy }) => [outcome, closedBy]),
				[['confirmed', await userIdOf(migration, CAST.secondAdministrator.subject)]],
			);
			assert.deepEqual(
				(await eventsOf(migration, AUDIT_EVENT_TYPES.resourceWideningDecision)).map(({ data, severity }) => [
					severity,
					data['decision'],
				]),
				[['info', 'confirmed']],
			);
			assert.deepEqual(
				(await eventsOf(migration, AUDIT_EVENT_TYPES.resourceDetailsUpdate)).map(({ data, severity }) => [
					severity,
					data['changed'],
					data['curatorsReachStagedRecordsAfter'],
				]),
				[['critical', ['curatorsReachStagedRecords'], true]],
			);
			assert.deepEqual(await noticeKindsAfter(migration, start), ['baseline']);
		});
	});

	test('keeps a description, a display name and a detail value changed while the widening waits, and confirms the widened member at its after value', async () => {
		await withHarness(harnessOptions, async (harness) => {
			const { migration } = harness.clients;
			const owner = await personCaller(harness, CAST.owner);
			const id = askedId(await askOpen(owner, RESOURCES.a1));
			assertSucceeded(
				await updateResource(owner, RESOURCES.a1, {
					description: 'Described while the widening waits',
					displayName: 'Renamed while the widening waits',
					details: { [ORGANIZATION]: 'Changed while the widening waits' },
				}),
				'changing the details while the widening waits',
			);

			const answer = await decideWideningRequest(
				await personCaller(harness, CAST.otherOwner, { mint: steppedUpSignIn() }),
				id,
				'confirm',
			);
			const after = await readResourceView(owner, RESOURCES.a1);

			assertSucceeded(answer, 'confirming the widening');
			assert.equal(after.accessLevel, 'open');
			assert.equal(after.description, 'Described while the widening waits');
			assert.equal(after.displayName, 'Renamed while the widening waits');
			assert.equal(after.details[ORGANIZATION], 'Changed while the widening waits');
			assert.deepEqual(
				(await wideningRowsOf(migration)).map(({ outcome }) => outcome),
				['confirmed'],
			);
		});
	});

	test('applies both pairs of a confirmed request holding both, the access level and whether the curators reach the staged records', async () => {
		await withHarness(harnessOptions, async (harness) => {
			const { migration } = harness.clients;
			const id = askedId(
				await updateResource(await personCaller(harness, CAST.owner), RESOURCES.a1, {
					accessLevel: 'open',
					curatorsReachStagedRecords: true,
				}),
			);
			const confirmer = await personCaller(harness, CAST.otherOwner, { mint: steppedUpSignIn() });

			const answer = await decideWideningRequest(confirmer, id, 'confirm');
			const after = await readResourceView(confirmer, RESOURCES.a1);

			assertSucceeded(answer, 'confirming the widening of both members');
			assert.equal(after.accessLevel, 'open');
			assert.equal(after.curatorsReachStagedRecords, true);
			assert.deepEqual(
				(await eventsOf(migration, AUDIT_EVENT_TYPES.resourceDetailsUpdate)).map(({ data, severity }) => [
					severity,
					data['changed'],
				]),
				[['critical', ['accessLevel', 'curatorsReachStagedRecords']]],
			);
		});
	});
});

suite('wrong confirmers', () => {
	test('refuses the asker confirming their own widening 403 ownWideningRequest, leaving the request open and the resource as it was', async () => {
		await withHarness(harnessOptions, async (harness) => {
			const { migration } = harness.clients;
			const asker = await personCaller(harness, CAST.owner, { mint: steppedUpSignIn() });
			const id = askedId(await askOpen(asker, RESOURCES.a1));

			const answer = await decideWideningRequest(asker, id, 'confirm');

			assertRefused(answer, PROBLEMS.ownWideningRequest, 'the asker confirming');
			assert.deepEqual(
				(await wideningRowsOf(migration)).map(({ outcome }) => outcome),
				[null],
			);
			assert.deepEqual(await eventsOf(migration, AUDIT_EVENT_TYPES.resourceDetailsUpdate), []);
		});
	});

	test('answers a stranger 404 wideningRequestNotFound, recording the refusal as no authority on the resource', async () => {
		await withHarness(harnessOptions, async (harness) => {
			const { migration } = harness.clients;
			const id = askedId(await askOpen(await personCaller(harness, CAST.owner), RESOURCES.a1));

			const answer = await decideWideningRequest(
				await personCaller(harness, CAST.outsider, { mint: steppedUpSignIn() }),
				id,
				'confirm',
			);

			assertRefused(answer, PROBLEMS.wideningRequestNotFound, 'a stranger confirming');
			assert.deepEqual(
				(await wideningRowsOf(migration)).map(({ outcome }) => outcome),
				[null],
			);
			assert.deepEqual(
				(await eventsOf(migration, AUDIT_EVENT_TYPES.resourceWideningDecision)).map(({ data, severity }) => [
					severity,
					data['reason'],
					data['result'],
				]),
				[['warning', 'noAuthorityOnResource', 'denied']],
			);
		});
	});

	test("answers an administrator who is not an owner 404 wideningRequestNotFound on an administrator's widening of a resource that has an owner", async () => {
		await withHarness({ applications: APPLICATIONS, fixture: OWNED_R1 }, async (harness) => {
			const { migration } = harness.clients;
			const id = askedId(await askOpen(await administratorCaller(harness), RESOURCES.r1));
			const otherAdministrator = await administratorCaller(harness, {
				mint: steppedUpSignIn(),
				person: CAST.secondAdministrator,
			});

			const answer = await decideWideningRequest(otherAdministrator, id, 'confirm');

			assertRefused(answer, PROBLEMS.wideningRequestNotFound, 'an administrator who is no owner confirming');
			assert.deepEqual(
				(await wideningRowsOf(migration)).map(({ outcome }) => outcome),
				[null],
			);
		});
	});

	test('refuses the asker declining their own widening 403 ownWideningRequest, leaving the request open', async () => {
		await withHarness(harnessOptions, async (harness) => {
			const { migration } = harness.clients;
			const asker = await personCaller(harness, CAST.owner);
			const id = askedId(await askOpen(asker, RESOURCES.a1));

			const answer = await decideWideningRequest(asker, id, 'decline');

			assertRefused(answer, PROBLEMS.ownWideningRequest, 'the asker declining');
			assert.deepEqual(
				(await wideningRowsOf(migration)).map(({ outcome }) => outcome),
				[null],
			);
		});
	});

	test('answers a stranger declining 404 wideningRequestNotFound, recording the refusal as no authority on the resource', async () => {
		await withHarness(harnessOptions, async (harness) => {
			const { migration } = harness.clients;
			const id = askedId(await askOpen(await personCaller(harness, CAST.owner), RESOURCES.a1));

			const answer = await decideWideningRequest(await personCaller(harness, CAST.outsider), id, 'decline');

			assertRefused(answer, PROBLEMS.wideningRequestNotFound, 'a stranger declining');
			assert.deepEqual(
				(await wideningRowsOf(migration)).map(({ outcome }) => outcome),
				[null],
			);
			assert.deepEqual(
				(await eventsOf(migration, AUDIT_EVENT_TYPES.resourceWideningDecision)).map(({ data, severity }) => [
					severity,
					data['reason'],
				]),
				[['warning', 'noAuthorityOnResource']],
			);
		});
	});
});

suite('judging a widening at the decision', () => {
	test("refuses another administrator confirming an administrator's widening once the resource has gained an owner, and lets that owner confirm it", async () => {
		await withHarness({ applications: APPLICATIONS, fixture: OWNED_R1 }, async (harness) => {
			const administrator = await administratorCaller(harness);
			await administratorCaller(harness, { person: CAST.secondAdministrator });
			const id = askedId(await updateResource(administrator, RESOURCES.o1, { curatorsReachStagedRecords: true }));
			const granted = await createGrant(administrator, {
				holder: { subject: CAST.owner.subject },
				resource: RESOURCES.o1,
				role: 'owner',
			});
			assertSucceeded(granted, 'granting the owner role on STUDY-O1');
			assertSucceeded(
				await answerGrant(await personCaller(harness, CAST.owner), granted.grantId ?? '', {
					capabilities: [...SHOWN.owner],
					decision: 'accept',
				}),
				'the owner accepting the grant',
			);

			const refused = await decideWideningRequest(
				await administratorCaller(harness, { mint: steppedUpSignIn(), person: CAST.secondAdministrator }),
				id,
				'confirm',
			);
			const confirmed = await decideWideningRequest(
				await personCaller(harness, CAST.owner, { mint: steppedUpSignIn() }),
				id,
				'confirm',
			);

			assertRefused(
				refused,
				PROBLEMS.wideningRequestNotFound,
				'an administrator confirming once an owner exists',
			);
			assertSucceeded(confirmed, 'the owner confirming');
			assert.equal(confirmed.status, 200);
		});
	});
});

suite('confirming without a recent step-up', () => {
	test('refuses a confirmation 401 stepUpRequired, with a challenge to sign in again, leaving the request open', async () => {
		await withHarness(harnessOptions, async (harness) => {
			const { migration } = harness.clients;
			const id = askedId(await askOpen(await personCaller(harness, CAST.owner), RESOURCES.a1));

			const answer = await decideWideningRequest(await personCaller(harness, CAST.otherOwner), id, 'confirm');

			assertRefused(answer, PROBLEMS.stepUpRequired, 'confirming without a step-up');
			assert.ok(answer.headers.get('www-authenticate'), 'the refusal carries a WWW-Authenticate challenge');
			assert.deepEqual(
				(await wideningRowsOf(migration)).map(({ outcome }) => outcome),
				[null],
			);
		});
	});

	test('lets a declining go without a step-up, closing the request declined', async () => {
		await withHarness({ applications: APPLICATIONS, fixture: OWNED_R1 }, async (harness) => {
			const { migration } = harness.clients;
			const id = askedId(await askOpen(await administratorCaller(harness), RESOURCES.r1));

			const answer = await decideWideningRequest(await personCaller(harness, CAST.owner), id, 'decline');

			assertSucceeded(answer, 'declining the widening without a step-up');
			assert.equal(answer.status, 200);
			assert.equal(bodyObjectOf(answer, 'the declined request')['state'], 'declined');
			assert.deepEqual(
				(await wideningRowsOf(migration)).map(({ outcome }) => outcome),
				['declined'],
			);
			assert.deepEqual(
				(await eventsOf(migration, AUDIT_EVENT_TYPES.resourceWideningDecision)).map(({ data, severity }) => [
					severity,
					data['decision'],
				]),
				[['info', 'declined']],
			);
		});
	});
});

suite('declining a widening', () => {
	test('closes the request declined, leaves the resource unchanged, and writes no notice', async () => {
		await withHarness({ applications: APPLICATIONS, fixture: OWNED_R1 }, async (harness) => {
			const { migration } = harness.clients;
			const owner = await personCaller(harness, CAST.owner);
			const id = askedId(await askOpen(await administratorCaller(harness), RESOURCES.r1));
			const before = await readResourceView(owner, RESOURCES.r1);
			const start = await highestPosition(migration);

			const answer = await decideWideningRequest(owner, id, 'decline');
			const after = await readResourceView(owner, RESOURCES.r1);

			assertSucceeded(answer, 'declining the widening');
			assert.deepEqual(after, before);
			assert.deepEqual(
				(await wideningRowsOf(migration)).map(({ outcome, closedBy }) => [outcome, closedBy]),
				[['declined', await userIdOf(migration, CAST.owner.subject)]],
			);
			assert.deepEqual(
				(await eventsOf(migration, AUDIT_EVENT_TYPES.resourceWideningDecision)).map(({ data, severity }) => [
					severity,
					data['decision'],
				]),
				[['info', 'declined']],
			);
			assert.deepEqual(await eventsOf(migration, AUDIT_EVENT_TYPES.resourceDetailsUpdate), []);
			assert.deepEqual(await noticeKindsAfter(migration, start), []);
		});
	});
});

suite('withdrawing a widening', () => {
	test('withdraws the request by its asker, then refuses a decision on it 409 wideningWithdrawn', async () => {
		await withHarness(harnessOptions, async (harness) => {
			const { migration } = harness.clients;
			const asker = await personCaller(harness, CAST.owner);
			const id = askedId(await askOpen(asker, RESOURCES.a1));

			const withdrawal = await withdrawWideningRequest(asker, id);
			const decision = await decideWideningRequest(
				await personCaller(harness, CAST.otherOwner, { mint: steppedUpSignIn() }),
				id,
				'confirm',
			);

			assertSucceeded(withdrawal, 'withdrawing the widening');
			assert.equal(withdrawal.status, 200);
			assert.equal(bodyObjectOf(withdrawal, 'the withdrawn request')['state'], 'withdrawn');
			assertRefused(decision, PROBLEMS.wideningWithdrawn, 'confirming a withdrawn widening');
			assert.deepEqual(
				(await wideningRowsOf(migration)).map(({ outcome, closedBy }) => [outcome, closedBy]),
				[['withdrawn', await userIdOf(migration, CAST.owner.subject)]],
			);
			assert.deepEqual(
				(await eventsOf(migration, AUDIT_EVENT_TYPES.resourceWideningWithdrawal)).map(({ data, severity }) => [
					severity,
					data['resourceId'],
					data['wideningRequestId'] === id,
					data['result'],
				]),
				[['info', RESOURCES.a1, true, 'succeeded']],
			);
		});
	});

	test('answers a withdrawal by anyone but the asker 404 wideningRequestNotFound, leaving the request open', async () => {
		await withHarness(harnessOptions, async (harness) => {
			const { migration } = harness.clients;
			const id = askedId(await askOpen(await personCaller(harness, CAST.owner), RESOURCES.a1));

			const byAdministrator = await withdrawWideningRequest(await administratorCaller(harness), id);
			const byFellowOwner = await withdrawWideningRequest(await personCaller(harness, CAST.otherOwner), id);

			assertRefused(byAdministrator, PROBLEMS.wideningRequestNotFound, 'an administrator withdrawing');
			assertRefused(byFellowOwner, PROBLEMS.wideningRequestNotFound, 'a fellow owner withdrawing');
			assert.deepEqual(
				(await wideningRowsOf(migration)).map(({ outcome }) => outcome),
				[null],
			);
		});
	});

	test('refuses a withdrawal after the lapse 409 wideningLapsed, leaving the request open', async () => {
		const clock = steppedClock();
		await withHarness({ ...harnessOptions, configuration: { clock: clock.clock } }, async (harness) => {
			const { migration } = harness.clients;
			const id = askedId(await askOpen(await personAt(harness, clock, CAST.owner), RESOURCES.a1));
			clock.advance(WIDENING_LAPSE_DAYS * DAY_MS);

			const answer = await withdrawWideningRequest(await personAt(harness, clock, CAST.owner), id);

			assertRefused(answer, PROBLEMS.wideningLapsed, 'withdrawing after the lapse');
			assert.deepEqual(
				(await wideningRowsOf(migration)).map(({ outcome }) => outcome),
				[null],
			);
		});
	});

	test('lets an asker who has lost standing withdraw their request, closing it withdrawn by them', async () => {
		await withHarness(harnessOptions, async (harness) => {
			const { migration } = harness.clients;
			const asker = await personCaller(harness, CAST.owner);
			const id = askedId(await askOpen(asker, RESOURCES.a1));
			assertSucceeded(
				await revokeGrant(
					await administratorCaller(harness),
					await ownerGrantIdOf(migration, CAST.owner.subject, RESOURCES.a1),
				),
				'revoking the asker owner grant',
			);

			const answer = await withdrawWideningRequest(asker, id);

			assertSucceeded(answer, 'withdrawing after losing standing');
			assert.equal(bodyObjectOf(answer, 'the withdrawn request')['state'], 'withdrawn');
			assert.deepEqual(
				(await wideningRowsOf(migration)).map(({ outcome, closedBy }) => [outcome, closedBy]),
				[['withdrawn', await userIdOf(migration, CAST.owner.subject)]],
			);
		});
	});
});

suite('deciding a request already closed or lapsed', () => {
	test('answers a decision after a decision 409 wideningDecided', async () => {
		await withHarness(harnessOptions, async (harness) => {
			const id = askedId(await askOpen(await personCaller(harness, CAST.owner), RESOURCES.a1));
			assertSucceeded(
				await decideWideningRequest(
					await personCaller(harness, CAST.otherOwner, { mint: steppedUpSignIn() }),
					id,
					'confirm',
				),
				'the first confirmation',
			);

			const again = await decideWideningRequest(await administratorCaller(harness), id, 'decline');

			assertRefused(again, PROBLEMS.wideningDecided, 'declining a confirmed widening');
		});
	});

	test('answers a decision at exactly the lapse 409 wideningLapsed, leaving the request open', async () => {
		const clock = steppedClock();
		await withHarness({ ...harnessOptions, configuration: { clock: clock.clock } }, async (harness) => {
			const { migration } = harness.clients;
			const id = askedId(await askOpen(await personAt(harness, clock, CAST.owner), RESOURCES.a1));
			clock.advance(WIDENING_LAPSE_DAYS * DAY_MS);

			const answer = await decideWideningRequest(
				await personAt(harness, clock, CAST.otherOwner, { stepped: true }),
				id,
				'confirm',
			);

			assertRefused(answer, PROBLEMS.wideningLapsed, 'confirming at the lapse');
			assert.deepEqual(
				(await wideningRowsOf(migration)).map(({ outcome }) => outcome),
				[null],
			);
		});
	});

	test('still confirms a widening one millisecond before its lapse', async () => {
		const clock = steppedClock();
		await withHarness({ ...harnessOptions, configuration: { clock: clock.clock } }, async (harness) => {
			const id = askedId(await askOpen(await personAt(harness, clock, CAST.owner), RESOURCES.a1));
			clock.advance(WIDENING_LAPSE_DAYS * DAY_MS - 1);

			const answer = await decideWideningRequest(
				await personAt(harness, clock, CAST.otherOwner, { stepped: true }),
				id,
				'confirm',
			);

			assertSucceeded(answer, 'confirming one millisecond before the lapse');
			assert.equal(answer.status, 200);
		});
	});

	test('answers a decision after the asker lost standing 409 wideningAskerLostStanding', async () => {
		await withHarness(harnessOptions, async (harness) => {
			const { migration } = harness.clients;
			const administrator = await administratorCaller(harness);
			const id = askedId(await askOpen(await personCaller(harness, CAST.owner), RESOURCES.a1));
			assertSucceeded(
				await revokeGrant(administrator, await ownerGrantIdOf(migration, CAST.owner.subject, RESOURCES.a1)),
				'revoking the asker owner grant',
			);

			const answer = await decideWideningRequest(
				await personCaller(harness, CAST.otherOwner, { mint: steppedUpSignIn() }),
				id,
				'confirm',
			);

			assertRefused(answer, PROBLEMS.wideningAskerLostStanding, 'confirming after the asker lost standing');
		});
	});

	test('answers a decision on a superseded request 409 wideningSuperseded', async () => {
		await withHarness({ applications: APPLICATIONS, fixture: OWNED_R1 }, async (harness) => {
			const administrator = await administratorCaller(harness);
			const id = askedId(await askOpen(await personCaller(harness, CAST.owner), RESOURCES.r1));
			assertSucceeded(
				await updateResource(administrator, RESOURCES.r1, { accessLevel: 'grant' }),
				'narrowing STUDY-R1 while the widening waits',
			);

			const answer = await decideWideningRequest(
				await administratorCaller(harness, { mint: steppedUpSignIn() }),
				id,
				'confirm',
			);

			assertRefused(answer, PROBLEMS.wideningSuperseded, 'confirming a superseded widening');
		});
	});
});

suite('a request on a retired resource', () => {
	test('answers every decision and withdrawal 404, and lists the request to nobody', async () => {
		await withHarness({ applications: APPLICATIONS, fixture: OWNED_R1 }, async (harness) => {
			const administrator = await administratorCaller(harness);
			const secondAdministrator = await administratorCaller(harness, { person: CAST.secondAdministrator });
			const id = askedId(await updateResource(administrator, RESOURCES.o1, { curatorsReachStagedRecords: true }));
			assertSucceeded(await retireResource(administrator, RESOURCES.o1), 'retiring STUDY-O1');

			const decided = await decideWideningRequest(
				await administratorCaller(harness, { mint: steppedUpSignIn(), person: CAST.secondAdministrator }),
				id,
				'confirm',
			);
			const withdrawn = await withdrawWideningRequest(administrator, id);

			assertRefused(decided, PROBLEMS.wideningRequestNotFound, 'confirming on a retired resource');
			assertRefused(withdrawn, PROBLEMS.wideningRequestNotFound, 'withdrawing on a retired resource');
			assert.deepEqual(listedOf(await listWideningRequests(administrator)), []);
			assert.deepEqual(listedOf(await listWideningRequests(secondAdministrator)), []);
		});
	});
});

suite('listing widening requests', () => {
	test('lists a confirmer the requests they may decide', async () => {
		await withHarness(harnessOptions, async (harness) => {
			const id = askedId(await askOpen(await personCaller(harness, CAST.owner), RESOURCES.a1));

			const listed = listedOf(await listWideningRequests(await personCaller(harness, CAST.otherOwner)));

			assert.deepEqual(listed, [{ id, state: 'pending' }]);
		});
	});

	test('lists the asker every request they made in each outcome the API reaches, as its state stands: declined, withdrawn, superseded, confirmed, pending, then lapsed', async () => {
		const clock = steppedClock();
		await withHarness(
			{ applications: APPLICATIONS, configuration: { clock: clock.clock }, fixture: OWNED_R1 },
			async (harness) => {
				const owner = await personAt(harness, clock, CAST.owner);
				const administrator = await administratorAt(harness, clock);
				const declined = askedId(await askOpen(owner, RESOURCES.r1));
				assertSucceeded(
					await decideWideningRequest(administrator, declined, 'decline'),
					'declining the first ask',
				);
				const withdrawn = askedId(await askOpen(owner, RESOURCES.r1));
				assertSucceeded(await withdrawWideningRequest(owner, withdrawn), 'withdrawing the second ask');
				const superseded = askedId(await askOpen(owner, RESOURCES.r1));
				assertSucceeded(
					await updateResource(administrator, RESOURCES.r1, { accessLevel: 'grant' }),
					'narrowing STUDY-R1 over the third ask',
				);
				const confirmed = askedId(await askOpen(owner, RESOURCES.r1));
				assertSucceeded(
					await decideWideningRequest(
						await administratorAt(harness, clock, { stepped: true }),
						confirmed,
						'confirm',
					),
					'confirming the fourth ask',
				);
				assertSucceeded(
					await updateResource(administrator, RESOURCES.r1, { accessLevel: 'registered' }),
					'narrowing STUDY-R1 back over the fifth',
				);
				const pending = askedId(await askOpen(owner, RESOURCES.r1));

				assert.deepEqual(
					listedOf(await listWideningRequests(owner)),
					[
						{ id: declined, state: 'declined' },
						{ id: withdrawn, state: 'withdrawn' },
						{ id: superseded, state: 'superseded' },
						{ id: confirmed, state: 'confirmed' },
						{ id: pending, state: 'pending' },
					].toSorted(byId),
				);

				clock.advance(WIDENING_LAPSE_DAYS * DAY_MS);

				assert.deepEqual(
					listedOf(await listWideningRequests(await personAt(harness, clock, CAST.owner))),
					[
						{ id: declined, state: 'declined' },
						{ id: withdrawn, state: 'withdrawn' },
						{ id: superseded, state: 'superseded' },
						{ id: confirmed, state: 'confirmed' },
						{ id: pending, state: 'lapsed' },
					].toSorted(byId),
				);
			},
		);
	});

	test('does not list a request to an administrator who may not confirm it', async () => {
		await withHarness({ applications: APPLICATIONS, fixture: OWNED_R1 }, async (harness) => {
			await askOpen(await administratorCaller(harness), RESOURCES.r1);

			const listed = listedOf(
				await listWideningRequests(await administratorCaller(harness, { person: CAST.secondAdministrator })),
			);

			assert.deepEqual(listed, []);
		});
	});

	test('lists a stranger nothing', async () => {
		await withHarness(harnessOptions, async (harness) => {
			await askOpen(await personCaller(harness, CAST.owner), RESOURCES.a1);

			const listed = listedOf(await listWideningRequests(await personCaller(harness, CAST.outsider)));

			assert.deepEqual(listed, []);
		});
	});

	test('does not list a lapsed request to a confirmer, though the asker still sees it lapsed', async () => {
		const clock = steppedClock();
		await withHarness({ ...harnessOptions, configuration: { clock: clock.clock } }, async (harness) => {
			const asker = await personAt(harness, clock, CAST.owner);
			const id = askedId(await askOpen(asker, RESOURCES.a1));
			clock.advance(WIDENING_LAPSE_DAYS * DAY_MS);

			const confirmer = await listedOf(
				await listWideningRequests(await personAt(harness, clock, CAST.otherOwner)),
			);
			const own = listedOf(await listWideningRequests(await personAt(harness, clock, CAST.owner)));

			assert.deepEqual(confirmer, []);
			assert.deepEqual(own, [{ id, state: 'lapsed' }]);
		});
	});

	test('does not list a request to a confirmer once its asker lost standing, though the asker still sees it', async () => {
		await withHarness(harnessOptions, async (harness) => {
			const { migration } = harness.clients;
			const asker = await personCaller(harness, CAST.owner);
			const id = askedId(await askOpen(asker, RESOURCES.a1));
			assertSucceeded(
				await revokeGrant(
					await administratorCaller(harness),
					await ownerGrantIdOf(migration, CAST.owner.subject, RESOURCES.a1),
				),
				'revoking the asker owner grant',
			);

			const confirmer = listedOf(await listWideningRequests(await personCaller(harness, CAST.otherOwner)));
			const own = listedOf(await listWideningRequests(asker));

			assert.deepEqual(confirmer, []);
			assert.deepEqual(own, [{ id, state: 'askerLostStanding' }]);
		});
	});
});

suite("paging and an administrator's asks in the listing", () => {
	test('pages the listing exactly, naming the next page from the last request on a page, and none after the last', async () => {
		await withHarness({ applications: APPLICATIONS, fixture: OWNED_R1 }, async (harness) => {
			const owner = await personCaller(harness, CAST.owner);
			const administrator = await administratorCaller(harness);
			const first = askedId(await askOpen(owner, RESOURCES.r1));
			assertSucceeded(await decideWideningRequest(administrator, first, 'decline'), 'declining the first');
			const second = askedId(await askOpen(owner, RESOURCES.r1));
			assertSucceeded(await withdrawWideningRequest(owner, second), 'withdrawing the second');
			const third = askedId(await askOpen(owner, RESOURCES.r1));
			assertSucceeded(await decideWideningRequest(administrator, third, 'decline'), 'declining the third');
			const states = new Map([
				[first, 'declined'],
				[second, 'withdrawn'],
				[third, 'declined'],
			]);
			const ordered = [first, second, third].toSorted();

			const firstPage = await listWideningRequests(owner, { query: { limit: '2' } });
			const next = bodyObjectOf(firstPage, 'the first page')['next'];
			const lastPage = await listWideningRequests(owner, { query: { cursor: String(next) } });

			assert.deepEqual(
				listedOf(firstPage),
				ordered.slice(0, 2).map((id) => ({ id, state: states.get(id) })),
			);
			assert.equal(next, cursorAfterId(ordered[1] ?? ''));
			assert.deepEqual(
				listedOf(lastPage),
				ordered.slice(2).map((id) => ({ id, state: states.get(id) })),
			);
			assert.equal(bodyObjectOf(lastPage, 'the last page')['next'], null);
		});
	});

	test("lists an administrator's ask to the owner of a resource that has one, and to another administrator where it has none", async () => {
		await withHarness({ applications: APPLICATIONS, fixture: OWNED_R1 }, async (harness) => {
			const administrator = await administratorCaller(harness);
			const secondAdministrator = await administratorCaller(harness, { person: CAST.secondAdministrator });
			const onOwned = askedId(await askOpen(administrator, RESOURCES.r1));
			const onOwnerless = askedId(
				await updateResource(administrator, RESOURCES.o1, { curatorsReachStagedRecords: true }),
			);

			assert.deepEqual(listedOf(await listWideningRequests(await personCaller(harness, CAST.owner))), [
				{ id: onOwned, state: 'pending' },
			]);
			assert.deepEqual(listedOf(await listWideningRequests(secondAdministrator)), [
				{ id: onOwnerless, state: 'pending' },
			]);
		});
	});
});

suite('a confirmation finding the resource changed under an open request', () => {
	test('answers 500 and writes nothing when the resource no longer holds the values its open request was asked from', async () => {
		await withHarness(harnessOptions, async (harness) => {
			const { migration } = harness.clients;
			const id = askedId(await askOpen(await personCaller(harness, CAST.owner), RESOURCES.a1));
			// Through the API a widened member closes its request, so the invariant can only be broken directly.
			await committedQuery(
				migration,
				`UPDATE ${qualified(resources)} SET ${resources.columns.baseTier} =
					CASE WHEN ${resources.columns.baseTier} = 'registered' THEN 'grant' ELSE 'registered' END
				 WHERE ${resources.columns.externalId} = $1`,
				[RESOURCES.a1],
			);
			const confirmer = await personCaller(harness, CAST.otherOwner, { mint: steppedUpSignIn() });
			const before = await readResourceView(confirmer, RESOURCES.a1);

			const answer = await decideWideningRequest(confirmer, id, 'confirm');
			const after = await readResourceView(confirmer, RESOURCES.a1);

			assert.equal(answer.status, 500, 'the broken invariant is a 500');
			assert.deepEqual(
				(await wideningRowsOf(migration)).map(({ outcome }) => outcome),
				[null],
			);
			assert.deepEqual(after, before);
		});
	});
});

suite('listing across a daylight-saving change', () => {
	test('lists a request still within its lapse, asked 14 days less a millisecond before, when a spring-forward change falls inside that fortnight in the session zone', async () => {
		await withHarness(harnessOptions, async (harness) => {
			const { migration } = harness.clients;
			const id = askedId(await askOpen(await personCaller(harness, CAST.owner), RESOURCES.a1));
			// Asked at 12:00 EST on 1 March 2027; Toronto moves its clocks forward at 2:00 EST on 14 March 2027, inside
			// the fortnight. A calendar-day lapse would end an hour early there.
			const asked = new Date(Date.UTC(2027, 2, 1, 17));
			await committedQuery(
				migration,
				`UPDATE ${qualified(POLICY_TABLES.wideningRequests)} SET requested_at = $2 WHERE id = $1::uuid`,
				[id, asked],
			);
			const client = await harness.database.connect('migration');
			await client.query("SET TIME ZONE 'America/Toronto'");

			const page = await readWideningRequestPage(client, harness.database.schema, {
				administrator: false,
				after: undefined,
				issuer: harness.configuration.identityProviderIssuer,
				limit: 10,
				now: new Date(asked.getTime() + WIDENING_LAPSE_DAYS * DAY_MS - 1),
				subject: CAST.otherOwner.subject,
			});

			assert.deepEqual(
				page.map((listed) => listed.id),
				[id],
			);
		});
	});
});

suite('two confirmers deciding at once', () => {
	test('lets one confirmation succeed and answers the other 409 wideningDecided', async () => {
		await withHarness(harnessOptions, async (harness) => {
			const { migration } = harness.clients;
			const id = askedId(await askOpen(await personCaller(harness, CAST.owner), RESOURCES.a1));

			const [first, second] = await Promise.all([
				decideWideningRequest(
					await personCaller(harness, CAST.otherOwner, { mint: steppedUpSignIn() }),
					id,
					'confirm',
				),
				decideWideningRequest(await administratorCaller(harness, { mint: steppedUpSignIn() }), id, 'confirm'),
			]);
			const answers = [first, second];

			assert.deepEqual(answers.map(({ status }) => status).toSorted(), [200, 409]);
			const refused = answers.find(({ status }) => status === 409);
			assert.ok(refused, 'one answer is a refusal');
			assertRefused(refused, PROBLEMS.wideningDecided, 'the second confirmation');
			assert.equal(
				(await eventsOf(migration, AUDIT_EVENT_TYPES.resourceWideningDecision)).filter(
					({ severity }) => severity === 'info',
				).length,
				1,
			);
		});
	});
});
