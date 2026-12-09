import assert from 'node:assert/strict';
import { suite, test, type TestContext } from 'node:test';

import type pg from 'pg';

import {
	type AdminCaller,
	administratorCaller,
	answerGrant,
	assertNotFound,
	assertRefused,
	assertSucceeded,
	changeGrantExpiry,
	changeGrantRole,
	createGrant,
	createSelfGrant,
	decideGrantRequest,
	GRANT_STATES,
	type GrantView,
	importFromEgo,
	INCLUDING_REVOKED,
	listedGrants,
	listOwnGrants,
	listPersonGrants,
	listResourceGrants,
	personCaller,
	PROBLEMS,
	readResource,
	readResourceView,
	revokeGrant,
	STEP_UP_LEVEL,
} from '../../testing/harness/admin.js';
import { AUDIT_EVENT_TYPES, auditRows, dataOf, emittedType } from '../../testing/harness/auditEvents.js';
import type { Person } from '../../testing/harness/exchange.js';
import {
	ANYONE,
	CAST,
	CONTROLLED,
	createdId,
	grantFor,
	grantsFixture,
	OPEN_STUDY,
	rowCounts,
	selfGrantUntil,
	SHOWN,
	storedDecisions,
	STUDY_A1,
	uncategorizedGrantFor,
} from '../../testing/fixtures/grants.js';
import { selectRows } from '../../testing/fixtures/database.js';
import { type Harness, withHarness } from '../../testing/harness/harness.js';
import { startDirectory } from '../../testing/peripherals/directory.js';
import { POLICY_TABLES, qualified } from '../../testing/harness/policy.js';
import { cleanupFor } from '../../testing/harness/waiting.js';
import { PENDING_GRANT_LAPSE_DAYS } from '../resourceStanding/index.js';

const DAY_MS = 86_400_000;

const LAPSE_MS = PENDING_GRANT_LAPSE_DAYS * DAY_MS;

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

// A management token minted on the stepped clock, issued at its instant and expiring within the lifetime the Controller
// accepts; a sign-in at the step-up level at that instant too, when `stepped` is true.
const claimsAt = (clock: SteppedClock, stepped: boolean): { claims: Record<string, unknown> } => {
	const issuedAt = Math.floor(clock.clock.now() / 1000);
	return {
		claims: {
			exp: issuedAt + 300,
			iat: issuedAt,
			...(stepped ? { acr: STEP_UP_LEVEL, auth_time: issuedAt - 1 } : {}),
		},
	};
};

const personAt = (
	harness: Harness,
	clock: SteppedClock,
	person: Person,
	{ stepped = false }: { stepped?: boolean } = {},
): Promise<AdminCaller> => personCaller(harness, person, { mint: claimsAt(clock, stepped) });

const administratorAt = (
	harness: Harness,
	clock: SteppedClock,
	{ person }: { person?: Person } = {},
): Promise<AdminCaller> =>
	administratorCaller(harness, { mint: claimsAt(clock, false), ...(person === undefined ? {} : { person }) });

const viewerAnswer = (decision: 'accept' | 'decline') => ({ capabilities: [...SHOWN.viewer], decision });

const stateOf = (grants: readonly GrantView[], grantId: string): unknown =>
	grants.find(({ id }) => id === grantId)?.state;

// The recipient's own listing, read at the stepped clock's instant.
const ownStateOf = async (harness: Harness, clock: SteppedClock, grantId: string): Promise<unknown> => {
	const listing = await listOwnGrants(await personAt(harness, clock, CAST.recipient));
	assertSucceeded(listing, "the recipient's own listing");
	return stateOf(listedGrants(listing), grantId);
};

const endedAtOf = async (client: pg.ClientBase, grantId: string): Promise<number | undefined> => {
	const { grants } = POLICY_TABLES;
	const [row] = await selectRows<{ endedAt: Date | null }>(
		client,
		`SELECT ${grants.columns.endedAt} AS "endedAt" FROM ${qualified(grants)} WHERE ${grants.columns.id} = $1`,
		[grantId],
	);
	return row?.endedAt?.getTime();
};

// The `grant.creation` events that name a grant as the one written.
const creationEventsFor = async (
	harness: Harness,
	grantId: string,
): Promise<readonly Readonly<Record<string, unknown>>[]> =>
	(await auditRows(harness.clients.migration))
		.filter((row) => row.type === emittedType(AUDIT_EVENT_TYPES.grantCreation))
		.map(dataOf)
		.filter((data) => data['grantId'] === grantId);

// A grant on STUDY-A1 given to Cy by its owner at the stepped clock's instant, `viewer` unless a role is named.
const givenToCy = async (
	harness: Harness,
	clock: SteppedClock,
	expiresAt?: string,
	role?: 'curator',
): Promise<string> =>
	createdId(
		await createGrant(
			await personAt(harness, clock, CAST.ownerOfA1),
			grantFor(CAST.recipient, {
				...(expiresAt === undefined ? {} : { expiresAt }),
				...(role === undefined ? {} : { role }),
			}),
		),
		'the grant',
	);

const withSteppedClock = async (
	configuration: Record<string, unknown>,
	work: (harness: Harness, clock: SteppedClock) => Promise<void>,
	context?: TestContext,
): Promise<void> => {
	const clock = steppedClock();
	await withHarness(
		{ configuration: { ...configuration, clock: clock.clock }, fixture: grantsFixture() },
		(harness) => work(harness, clock),
		context,
	);
};

suite('answering a grant its holder has not answered', () => {
	test('accepts it a millisecond before its lapse, lists it accepted, and shows it in its resource summary', async () => {
		await withSteppedClock({}, async (harness, clock) => {
			const grantId = await givenToCy(harness, clock);
			clock.advance(LAPSE_MS - 1);

			const answer = await answerGrant(
				await personAt(harness, clock, CAST.recipient),
				grantId,
				viewerAnswer('accept'),
			);

			assertSucceeded(answer, 'the acceptance a millisecond before the lapse');
			assert.equal(await ownStateOf(harness, clock, grantId), GRANT_STATES.accepted);
			assert.deepEqual(
				(await readResourceView(await personAt(harness, clock, CAST.ownerOfA1), STUDY_A1)).grantSummary,
				{
					curator: 1,
					owner: 1,
					viewer: 1,
				},
			);
		});
	});

	test('refuses accepting it at its lapse 409 grantLapsed, writing no answer and no row', async () => {
		await withSteppedClock({}, async (harness, clock) => {
			const grantId = await givenToCy(harness, clock);
			clock.advance(LAPSE_MS);
			const before = await rowCounts(harness);

			const answer = await answerGrant(
				await personAt(harness, clock, CAST.recipient),
				grantId,
				viewerAnswer('accept'),
			);

			assertRefused(answer, PROBLEMS.grantLapsed, 'the acceptance at the lapse');
			assert.deepEqual(await rowCounts(harness), before);
			assert.deepEqual(await storedDecisions(harness, grantId), []);
			assert.equal(await ownStateOf(harness, clock, grantId), GRANT_STATES.lapsed);
		});
	});

	test('refuses declining it at its lapse and after it 409 grantLapsed, and says why', async () => {
		await withSteppedClock({}, async (harness, clock) => {
			const grantId = await givenToCy(harness, clock);
			clock.advance(LAPSE_MS);
			const atLapse = await answerGrant(
				await personAt(harness, clock, CAST.recipient),
				grantId,
				viewerAnswer('decline'),
			);
			clock.advance(40 * DAY_MS);

			const later = await answerGrant(
				await personAt(harness, clock, CAST.recipient),
				grantId,
				viewerAnswer('decline'),
			);

			assertRefused(atLapse, PROBLEMS.grantLapsed, 'the decline at the lapse');
			assertRefused(later, PROBLEMS.grantLapsed, 'the decline long after the lapse');
			assert.match(
				atLapse.problem?.detail ?? '',
				/went unanswered for 14 days, so it can no longer be answered or changed/u,
			);
			assert.deepEqual(await storedDecisions(harness, grantId), []);
		});
	});

	test('keeps an accepted grant accepted, and conferring, long after fourteen days', async () => {
		await withSteppedClock({}, async (harness, clock) => {
			const grantId = await givenToCy(harness, clock);
			assertSucceeded(
				await answerGrant(await personAt(harness, clock, CAST.recipient), grantId, viewerAnswer('accept')),
				'the acceptance',
			);
			clock.advance(400 * DAY_MS);

			const state = await ownStateOf(harness, clock, grantId);
			const summary = (await readResourceView(await personAt(harness, clock, CAST.ownerOfA1), STUDY_A1))
				.grantSummary;

			assert.equal(state, GRANT_STATES.accepted);
			assert.deepEqual(summary, { curator: 1, owner: 1, viewer: 1 });
		});
	});
});

suite('a grant on the terms of one that lapsed or expired', () => {
	test('refuses it 409 alreadyHolds a millisecond before the earlier grant lapses', async () => {
		await withSteppedClock({}, async (harness, clock) => {
			await givenToCy(harness, clock);
			clock.advance(LAPSE_MS - 1);
			const before = await rowCounts(harness);

			const again = await createGrant(await personAt(harness, clock, CAST.ownerOfA1), grantFor(CAST.recipient));

			assertRefused(again, PROBLEMS.alreadyHolds, 'the creation before the lapse');
			assert.deepEqual(await rowCounts(harness), before);
		});
	});

	test('ends the lapsed grant at the new one, lists it expired beside the new one pending, and names it as replacedGrantId', async () => {
		await withSteppedClock({}, async (harness, clock) => {
			const lapsedId = await givenToCy(harness, clock);
			clock.advance(LAPSE_MS);
			const owner = await personAt(harness, clock, CAST.ownerOfA1);

			const newId = createdId(await createGrant(owner, grantFor(CAST.recipient)), 'the grant again');

			const listing = await listResourceGrants(owner, STUDY_A1);
			assertSucceeded(listing, 'the resource listing');
			const listed = listedGrants(listing);
			assert.deepEqual(
				[stateOf(listed, lapsedId), stateOf(listed, newId)],
				[GRANT_STATES.expired, GRANT_STATES.pending],
			);
			assert.equal(await endedAtOf(harness.clients.migration, lapsedId), clock.clock.now());
			assert.deepEqual(
				(await creationEventsFor(harness, newId)).map((data) => data['replacedGrantId']),
				[lapsedId],
			);
			assert.deepEqual(
				(await creationEventsFor(harness, lapsedId)).map((data) => Object.hasOwn(data, 'replacedGrantId')),
				[false],
			);
		});
	});

	test('ends an expired grant at the new one and names it as replacedGrantId too', async () => {
		await withSteppedClock({}, async (harness, clock) => {
			const expiresAt = new Date(Math.floor(clock.clock.now() / 1000) * 1000 + 3_600_000).toISOString();
			const expiredId = await givenToCy(harness, clock, expiresAt);
			assertSucceeded(
				await answerGrant(await personAt(harness, clock, CAST.recipient), expiredId, viewerAnswer('accept')),
				'the acceptance',
			);
			clock.advance(2 * 3_600_000);

			const newId = createdId(
				await createGrant(await personAt(harness, clock, CAST.ownerOfA1), grantFor(CAST.recipient)),
				'the grant again',
			);

			assert.equal(await ownStateOf(harness, clock, expiredId), GRANT_STATES.expired);
			assert.deepEqual(
				(await creationEventsFor(harness, newId)).map((data) => data['replacedGrantId']),
				[expiredId],
			);
		});
	});
});

suite('a lapsed grant, once no one can answer it', () => {
	test('counts neither the unanswered grant nor, once it lapses, the lapsed one in its resource summary, beside an accepted grant of the same age that it counts', async () => {
		await withSteppedClock({}, async (harness, clock) => {
			const owner = await personAt(harness, clock, CAST.ownerOfA1);
			const lapsing = createdId(await createGrant(owner, grantFor(CAST.recipient)), 'the unanswered grant');
			const accepted = createdId(
				await createGrant(owner, grantFor(CAST.recipient, { role: 'curator' })),
				'the accepted grant',
			);
			assertSucceeded(
				await answerGrant(await personAt(harness, clock, CAST.recipient), accepted, {
					capabilities: [...SHOWN.curator],
					decision: 'accept',
				}),
				'the acceptance',
			);
			const summaryAt = async (): Promise<unknown> =>
				(await readResourceView(await personAt(harness, clock, CAST.ownerOfA1), STUDY_A1)).grantSummary;

			clock.advance(LAPSE_MS - 1);
			const before = await summaryAt();
			clock.advance(1);
			const after = await summaryAt();

			assert.deepEqual(before, { curator: 2, owner: 1 });
			assert.deepEqual(after, { curator: 2, owner: 1 });
			assert.equal(await ownStateOf(harness, clock, lapsing), GRANT_STATES.lapsed);
			assert.equal(await ownStateOf(harness, clock, accepted), GRANT_STATES.accepted);
		});
	});

	test('lets its holder see its grant-level resource a millisecond before the lapse and not at it, while their own listing shows it lapsed as it shows an expired grant', async () => {
		await withSteppedClock({}, async (harness, clock) => {
			const lapsingId = await givenToCy(harness, clock);
			const expiringId = await givenToCy(
				harness,
				clock,
				new Date(Math.floor(clock.clock.now() / 1000) * 1000 + 3_600_000).toISOString(),
				'curator',
			);
			assertSucceeded(
				await answerGrant(await personAt(harness, clock, CAST.recipient), expiringId, {
					capabilities: [...SHOWN.curator],
					decision: 'accept',
				}),
				'the acceptance of the expiring grant',
			);

			clock.advance(LAPSE_MS - 1);
			const before = await readResource(await personAt(harness, clock, CAST.recipient), STUDY_A1);
			clock.advance(1);
			const atLapse = await readResource(await personAt(harness, clock, CAST.recipient), STUDY_A1);
			const own = await listOwnGrants(await personAt(harness, clock, CAST.recipient));

			assertSucceeded(before, 'the view a millisecond before the lapse');
			assertNotFound(atLapse, 'the view at the lapse', 'resourceNotFound');
			assertSucceeded(own, "the holder's own listing");
			assert.deepEqual(
				[stateOf(listedGrants(own), lapsingId), stateOf(listedGrants(own), expiringId)],
				[GRANT_STATES.lapsed, GRANT_STATES.expired],
			);
		});
	});

	test('is refused any change of its end or its role 409 grantLapsed, and is revoked all the same', async () => {
		await withSteppedClock({}, async (harness, clock) => {
			const grantId = await givenToCy(harness, clock);
			clock.advance(LAPSE_MS);
			const owner = await personAt(harness, clock, CAST.ownerOfA1);
			const expiresAt = new Date(Math.floor(clock.clock.now() / 1000) * 1000 + DAY_MS).toISOString();

			const [extended, widened] = [
				await changeGrantExpiry(owner, grantId, expiresAt),
				await changeGrantRole(owner, grantId, 'curator'),
			];
			const revoked = await revokeGrant(owner, grantId);

			assertRefused(extended, PROBLEMS.grantLapsed, 'the change of its expiry');
			assertRefused(widened, PROBLEMS.grantLapsed, 'the change of its role');
			const listing = await listResourceGrants(
				await administratorAt(harness, clock),
				STUDY_A1,
				INCLUDING_REVOKED,
			);
			assertSucceeded(revoked, 'the revocation of a lapsed grant');
			assertSucceeded(listing, 'the listing with revoked grants');
			assert.equal(stateOf(listedGrants(listing), grantId), GRANT_STATES.revoked);
		});
	});

	test('shows as lapsed in the holder own listing, the resource listing and the person listing', async (context) => {
		const directory = await startDirectory({
			accounts: [CAST.recipient, CAST.ownerOfA1].map(({ email, subject }) => ({ email, id: subject })),
		});
		cleanupFor(context).defer(() => directory.stop());
		await withSteppedClock(
			{ ...directory.configuration },
			async (harness, clock) => {
				const grantId = await givenToCy(harness, clock);
				clock.advance(LAPSE_MS);

				const own = await listOwnGrants(await personAt(harness, clock, CAST.recipient));
				const onResource = await listResourceGrants(await personAt(harness, clock, CAST.ownerOfA1), STUDY_A1);
				const ofPerson = await listPersonGrants(await administratorAt(harness, clock), CAST.recipient.email);

				assert.deepEqual(
					[own, onResource, ofPerson].map((listing) => {
						assertSucceeded(listing, 'a listing');
						return stateOf(listedGrants(listing), grantId);
					}),
					[GRANT_STATES.lapsed, GRANT_STATES.lapsed, GRANT_STATES.lapsed],
				);
			},
			context,
		);
	});
});

suite('a grant its holder answered with its creation, or at once', () => {
	test('never lapses when the instance accepts a grant at its creation', async () => {
		await withSteppedClock({ autoAccept: true }, async (harness, clock) => {
			const grantId = await givenToCy(harness, clock);
			clock.advance(LAPSE_MS + DAY_MS);

			assert.equal(await ownStateOf(harness, clock, grantId), GRANT_STATES.accepted);
		});
	});

	test("never lapses as an owner's self-grant", async () => {
		await withSteppedClock({ selfGrantMaximumLifetimeSeconds: 90 * 86_400 }, async (harness, clock) => {
			const expiresAt = new Date(Math.floor(clock.clock.now() / 1000) * 1000 + 60 * DAY_MS).toISOString();
			const owner = await personAt(harness, clock, CAST.ownerOfA1, { stepped: true });
			const answer = await createSelfGrant(owner, {
				categories: [CONTROLLED],
				expiresAt,
				resource: STUDY_A1,
				role: 'viewer',
			});
			const grantId = createdId(answer, 'the self-grant');
			clock.advance(LAPSE_MS + DAY_MS);

			const listing = await listOwnGrants(await personAt(harness, clock, CAST.ownerOfA1));

			assertSucceeded(listing, "the owner's listing");
			assert.equal(stateOf(listedGrants(listing), grantId), GRANT_STATES.accepted);
		});
	});

	test('never lapses when the EGO import wrote it', async (context) => {
		const submitter = { email: 'ana@example.org', subject: 'subject-ana-import' };
		const directory = await startDirectory({ accounts: [{ email: submitter.email, id: submitter.subject }] });
		cleanupFor(context).defer(() => directory.stop());
		await withSteppedClock(
			{ ...directory.configuration, submitterCategory: 'global.anyone' },
			async (harness, clock) => {
				const imported = await importFromEgo(
					await administratorAt(harness, clock),
					{
						formatVersion: 1,
						groups: [{ description: null, id: 'group-a1', members: ['ego-ana'], name: 'a1-submitters' }],
						policies: [
							{
								groupPermissions: [{ accessLevel: 'WRITE', groupId: 'group-a1' }],
								id: 'policy-a1',
								name: 'WW-STUDY-A1',
								userPermissions: [],
							},
						],
						studiesHoldingData: [],
						users: [
							{
								email: submitter.email,
								id: 'ego-ana',
								providerSubjectId: submitter.subject,
								providerType: 'KEYCLOAK',
								status: 'APPROVED',
							},
						],
					},
					{
						apply: true,
						audiences: [harness.applications[0]?.id ?? ''],
						configuration: { accessLevel: 'grant', allStudyPolicies: [], policyPrefixes: ['WW-STUDY-'] },
					},
				);
				assertSucceeded(imported, 'the import');
				clock.advance(LAPSE_MS + DAY_MS);

				const listing = await listResourceGrants(await administratorAt(harness, clock), 'A1');

				assertSucceeded(listing, 'the listing of the imported study');
				assert.deepEqual(
					listedGrants(listing)
						.filter(({ role }) => role === 'submitter')
						.map(({ state }) => state),
					[GRANT_STATES.accepted],
				);
			},
			context,
		);
	});
});

suite("a grant written from an orphaned resource's request", () => {
	test('starts pending and lapses fourteen days after its own instant, not its request', async () => {
		await withSteppedClock({ selfGrantMaximumLifetimeSeconds: 90 * 86_400 }, async (harness, clock) => {
			const expiresAt = new Date(Math.floor(clock.clock.now() / 1000) * 1000 + 60 * DAY_MS).toISOString();
			const asked = await createGrant(
				await administratorAt(harness, clock),
				grantFor(CAST.recipient, { category: CONTROLLED, expiresAt, resource: OPEN_STUDY }),
			);
			assert.equal(asked.status, 202, 'a grant on a resource without an owner is asked for');
			clock.advance(DAY_MS);
			const grantId = createdId(
				await decideGrantRequest(
					await administratorAt(harness, clock, { person: CAST.secondAdministrator }),
					createdId(asked, 'the request'),
					'grant',
				),
				'the grant',
			);
			const stateAt = async (): Promise<unknown> => {
				const listing = await listResourceGrants(await administratorAt(harness, clock), OPEN_STUDY);
				assertSucceeded(listing, 'the listing');
				return stateOf(listedGrants(listing), grantId);
			};

			const written = await stateAt();
			clock.advance(LAPSE_MS - 1);
			const justBefore = await stateAt();
			clock.advance(1);
			const atLapse = await stateAt();

			assert.deepEqual(
				[written, justBefore, atLapse],
				[GRANT_STATES.pending, GRANT_STATES.pending, GRANT_STATES.lapsed],
			);
		});
	});
});

suite('asking for a grant, or importing one, on the terms of a grant its holder never answered', () => {
	test("refuses an administrator's self-grant request 409 alreadyHolds a millisecond before the grant they hold lapses, and asks for it at the lapse", async () => {
		await withSteppedClock({}, async (harness, clock) => {
			createdId(
				await createGrant(await personAt(harness, clock, CAST.ownerOfA1), grantFor(CAST.administrator)),
				"the administrator's grant",
			);
			const askedFor = async () =>
				createSelfGrant(
					await administratorAt(harness, clock),
					selfGrantUntil(new Date(Math.floor(clock.clock.now() / 1000) * 1000 + 2 * 3_600_000).toISOString()),
				);

			clock.advance(LAPSE_MS - 1);
			const before = await askedFor();
			clock.advance(1);
			const atLapse = await askedFor();

			assertRefused(before, PROBLEMS.alreadyHolds, 'the request before the lapse');
			assert.equal(atLapse.status, 202, 'the request at the lapse is asked for');
		});
	});

	test("refuses an orphaned resource's grant request 409 alreadyHolds a millisecond before the grant it wrote lapses, and asks for it at the lapse", async () => {
		await withSteppedClock({ selfGrantMaximumLifetimeSeconds: 90 * 86_400 }, async (harness, clock) => {
			const creation = grantFor(CAST.recipient, {
				category: CONTROLLED,
				expiresAt: new Date(Math.floor(clock.clock.now() / 1000) * 1000 + 60 * DAY_MS).toISOString(),
				resource: OPEN_STUDY,
			});
			const asked = await createGrant(await administratorAt(harness, clock), creation);
			createdId(
				await decideGrantRequest(
					await administratorAt(harness, clock, { person: CAST.secondAdministrator }),
					createdId(asked, 'the request'),
					'grant',
				),
				'the grant',
			);

			clock.advance(LAPSE_MS - 1);
			const before = await createGrant(await administratorAt(harness, clock), creation);
			clock.advance(1);
			const atLapse = await createGrant(await administratorAt(harness, clock), creation);

			assertRefused(before, PROBLEMS.alreadyHolds, 'the request before the lapse');
			assert.equal(atLapse.status, 202, 'the request at the lapse is asked for');
		});
	});

	test('reports a submitter alreadyInStudy a millisecond before their submitter grant lapses, and at the lapse writes them a new one replacing it', async (context) => {
		const directory = await startDirectory({
			accounts: [{ email: CAST.recipient.email, id: CAST.recipient.subject }],
		});
		cleanupFor(context).defer(() => directory.stop());
		await withSteppedClock(
			{ ...directory.configuration, submitterCategory: ANYONE },
			async (harness, clock) => {
				const lapsedId = createdId(
					await createGrant(
						await administratorAt(harness, clock),
						uncategorizedGrantFor(CAST.recipient, 'submitter'),
					),
					'the submitter grant',
				);
				const reasonsOfRun = async (): Promise<readonly unknown[]> => {
					const imported = await importFromEgo(
						await administratorAt(harness, clock),
						{
							formatVersion: 1,
							groups: [{ description: null, id: 'group-a1', members: ['ego-cy'], name: 'a1-submitters' }],
							policies: [
								{
									groupPermissions: [{ accessLevel: 'WRITE', groupId: 'group-a1' }],
									id: 'policy-a1',
									name: `WW-${STUDY_A1}`,
									userPermissions: [],
								},
							],
							studiesHoldingData: [],
							users: [
								{
									email: CAST.recipient.email,
									id: 'ego-cy',
									providerSubjectId: CAST.recipient.subject,
									providerType: 'KEYCLOAK',
									status: 'APPROVED',
								},
							],
						},
						{
							apply: true,
							audiences: [harness.applications[0]?.id ?? ''],
							configuration: { accessLevel: 'grant', allStudyPolicies: [], policyPrefixes: ['WW-'] },
						},
					);
					assertSucceeded(imported, 'the import');
					const { studies } = imported.body as {
						studies: readonly { members: readonly { reason: unknown }[]; studyId: string }[];
					};
					return studies.flatMap(({ members }) => members.map(({ reason }) => reason));
				};

				clock.advance(LAPSE_MS - 1);
				const before = await reasonsOfRun();
				clock.advance(1);
				const atLapse = await reasonsOfRun();

				const listing = await listResourceGrants(await administratorAt(harness, clock), STUDY_A1);
				assertSucceeded(listing, 'the resource listing');
				const submitterGrants = listedGrants(listing).filter(({ role }) => role === 'submitter');
				const written = submitterGrants.filter(({ id }) => id !== lapsedId);
				assert.deepEqual([before, atLapse], [['alreadyInStudy'], [null]]);
				assert.deepEqual(
					[stateOf(submitterGrants, lapsedId), ...written.map(({ state }) => state)],
					[GRANT_STATES.expired, GRANT_STATES.accepted],
				);
				assert.equal(await endedAtOf(harness.clients.migration, lapsedId), clock.clock.now());
				assert.deepEqual(
					(await creationEventsFor(harness, String(written[0]?.id))).map((data) => data['replacedGrantId']),
					[lapsedId],
				);
			},
			context,
		);
	});
});
