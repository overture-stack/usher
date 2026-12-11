import assert from 'node:assert/strict';
import { suite, test, type TestContext } from 'node:test';

import {
	assertRefused,
	assertSucceeded,
	comparableAnswer,
	comparableSuccess,
	createGrant,
	PROBLEMS,
} from '../../testing/harness/admin.js';
import { AUDIT_EVENT_TYPES, auditRows, auditRowTexts, dataOf, emittedType } from '../../testing/harness/auditEvents.js';
import { selectRows } from '../../testing/fixtures/database.js';
import {
	ANYONE,
	CAST,
	CONTROLLED,
	grantsFixture,
	HOUR_MS,
	racedAtTheGrantsTable,
	rowCounts,
	STUDY_A1,
	storedGrants,
	UNMARKED,
} from '../../testing/fixtures/grants.js';
import {
	administratorAt,
	callerAt,
	changeRecordTexts,
	DAY_MS,
	steppedClock,
	storedInvitations,
} from '../../testing/fixtures/invitations.js';
import { withHarness } from '../../testing/harness/harness.js';
import { GRANT_OPERATIONS, qualified } from '../../testing/harness/policy.js';
import { cleanupFor } from '../../testing/harness/waiting.js';
import { type DirectoryAccount, startDirectory } from '../../testing/peripherals/directory.js';
import { INVITATION_LAPSE_DAYS } from '../resourceStanding/index.js';

const INVITED = 'Fen@Example.ORG';

const LAPSE_MS = INVITATION_LAPSE_DAYS * DAY_MS;

const CREATION = emittedType(AUDIT_EVENT_TYPES.invitationCreation);

// The invitation.creation events the trail holds, each by its data and its severity.
const creationEvents = async (
	client: Parameters<typeof auditRows>[0],
): Promise<readonly Readonly<Record<string, unknown>>[]> =>
	(await auditRows(client))
		.filter(({ type }) => type === CREATION)
		.map((row) => ({ ...dataOf(row), severity: row.severity }));

// How many writes of a subject the grant rate has counted.
const countedFor = async (harness: Parameters<typeof storedInvitations>[0], subject: string): Promise<number> =>
	(
		await selectRows<{ counted: number }>(
			harness.clients.migration,
			`SELECT count(*)::int AS counted FROM ${qualified(GRANT_OPERATIONS)} WHERE ${GRANT_OPERATIONS.columns.idpSubjectId} = $1`,
			[subject],
		)
	)[0]?.counted ?? 0;

const withDirectory = async (
	context: TestContext,
	accounts: readonly DirectoryAccount[],
	work: (setup: {
		clock: ReturnType<typeof steppedClock>;
		directory: Awaited<ReturnType<typeof startDirectory>>;
	}) => Promise<void>,
): Promise<void> => {
	const directory = await startDirectory({ accounts });
	cleanupFor(context).defer(() => directory.stop());
	await work({ clock: steppedClock(), directory });
};

const RECIPIENT: DirectoryAccount = { email: CAST.recipient.email, id: CAST.recipient.subject };

suite('creating a grant by an address no single account holds', () => {
	test('writes an invitation for a counted owner and answers it as it answers an address an account holds, naming no one and holding no address in any record', async (context) => {
		await withDirectory(context, [RECIPIENT], async ({ clock, directory }) => {
			await withHarness(
				{ configuration: { ...directory.configuration, clock: clock.clock }, fixture: grantsFixture() },
				async (harness) => {
					const owner = await callerAt(harness, clock, CAST.ownerOfA1);
					const expiresAt = new Date(clock.clock.now() + 2 * HOUR_MS);
					const terms = {
						categories: [ANYONE, CONTROLLED],
						expiresAt: expiresAt.toISOString(),
						resource: STUDY_A1,
						role: 'viewer',
					};

					const held = await createGrant(owner, { ...terms, holder: { email: CAST.recipient.email } });
					const before = await rowCounts(harness);
					const invited = await createGrant(owner, { ...terms, holder: { email: INVITED } });
					const after = await rowCounts(harness);

					assertSucceeded(held, 'the creation for an address an account holds');
					assert.equal(invited.status, 202);
					assert.deepEqual(comparableSuccess(invited), comparableSuccess(held));
					assert.deepEqual(
						comparableAnswer(invited, [INVITED]),
						comparableAnswer(held, [CAST.recipient.email]),
					);
					assert.deepEqual(invited.body, {
						categories: [ANYONE, CONTROLLED],
						email: INVITED,
						kind: 'grantByAddress',
						resource: STUDY_A1,
						role: 'viewer',
					});
					assert.deepEqual(after, {
						...before,
						invitationCategories: before.invitationCategories + 2,
						invitations: before.invitations + 1,
					});
					const [invitation, ...others] = await storedInvitations(harness);
					assert.deepEqual(others, []);
					assert.deepEqual(
						{ ...invitation, id: undefined },
						{
							addressErasedAt: null,
							categories: [ANYONE, CONTROLLED],
							email: 'fen@example.org',
							expiresAt,
							id: undefined,
							invitedAt: new Date(clock.clock.now()),
							inviterSubject: CAST.ownerOfA1.subject,
							linkTokenHash: null,
							resource: STUDY_A1,
							role: 'viewer',
							withdrawnAt: null,
							withdrawnBySubject: null,
						},
					);
					assert.deepEqual(await storedGrants(harness, { holder: CAST.newcomer.subject }), []);
					assert.deepEqual(await creationEvents(harness.clients.migration), [
						{
							actorId: CAST.ownerOfA1.subject,
							actorType: 'human',
							categories: [ANYONE, CONTROLLED],
							expiresAt: expiresAt.toISOString(),
							instance: harness.configuration.instanceName,
							invitationId: invitation?.id,
							resourceId: STUDY_A1,
							result: 'succeeded',
							role: 'viewer',
							severity: 'info',
							sourceIp: '127.0.0.1',
						},
					]);
					const kept = [
						...(await auditRowTexts(harness.clients.migration)),
						...(await changeRecordTexts(harness)),
					];
					assert.equal(
						kept.some((text) => text.toLowerCase().includes('fen@example.org')),
						false,
					);
				},
			);
		});
	});

	test('counts an address an account holds unverified, and one several accounts hold, as held by none, and writes the grant as before for one held verified, with no invitation', async (context) => {
		await withDirectory(
			context,
			[
				RECIPIENT,
				{ email: CAST.newcomer.email, emailVerified: false, id: CAST.newcomer.subject },
				{ email: 'shared@example.org', id: 'shared-one' },
				{ email: 'shared@example.org', id: 'shared-two' },
			],
			async ({ clock, directory }) => {
				await withHarness(
					{ configuration: { ...directory.configuration, clock: clock.clock }, fixture: grantsFixture() },
					async (harness) => {
						const owner = await callerAt(harness, clock, CAST.ownerOfA1);
						const terms = { categories: [CONTROLLED], resource: STUDY_A1, role: 'viewer' };

						const verified = await createGrant(owner, {
							...terms,
							holder: { email: CAST.recipient.email },
						});
						const unverified = await createGrant(owner, {
							...terms,
							holder: { email: CAST.newcomer.email },
						});
						const several = await createGrant(owner, { ...terms, holder: { email: 'shared@example.org' } });

						[verified, unverified, several].forEach((answer) => {
							assert.equal(answer.status, 202);
						});
						assert.deepEqual((await storedInvitations(harness)).map(({ email }) => email).toSorted(), [
							CAST.newcomer.email,
							'shared@example.org',
						]);
						assert.equal((await storedGrants(harness, { holder: CAST.recipient.subject })).length, 1);
					},
				);
			},
		);
	});

	test('writes an invitation for a platform administrator too, answering 202 as it answers an owner', async (context) => {
		await withDirectory(context, [], async ({ clock, directory }) => {
			await withHarness(
				{ configuration: { ...directory.configuration, clock: clock.clock }, fixture: grantsFixture() },
				async (harness) => {
					const administrator = await administratorAt(harness, clock);

					const invited = await createGrant(administrator, {
						holder: { email: INVITED },
						resource: STUDY_A1,
						role: 'owner',
					});

					assert.equal(invited.status, 202);
					assert.deepEqual(invited.body, {
						email: INVITED,
						kind: 'grantByAddress',
						resource: STUDY_A1,
						role: 'owner',
					});
					const [invitation] = await storedInvitations(harness);
					assert.deepEqual(
						{
							categories: invitation?.categories,
							email: invitation?.email,
							inviter: invitation?.inviterSubject,
						},
						{ categories: [], email: 'fen@example.org', inviter: CAST.administrator.subject },
					);
				},
			);
		});
	});

	test('answers a repeat on the same terms while one is pending as the first, writing nothing, and writes another invitation on different terms or once the first has lapsed', async (context) => {
		await withDirectory(context, [], async ({ clock, directory }) => {
			await withHarness(
				{ configuration: { ...directory.configuration, clock: clock.clock }, fixture: grantsFixture() },
				async (harness) => {
					const owner = await callerAt(harness, clock, CAST.ownerOfA1);
					const expiresAt = new Date(clock.clock.now() + 30 * DAY_MS).toISOString();
					const terms = {
						categories: [ANYONE, CONTROLLED],
						expiresAt,
						holder: { email: INVITED },
						resource: STUDY_A1,
						role: 'viewer',
					};
					const countAfter = async (): Promise<number> => (await storedInvitations(harness)).length;

					const first = await createGrant(owner, terms);
					const repeated = await createGrant(owner, { ...terms, holder: { email: INVITED.toUpperCase() } });
					const reordered = await createGrant(owner, { ...terms, categories: [CONTROLLED, ANYONE] });
					const afterRepeats = await countAfter();
					await createGrant(owner, {
						...terms,
						expiresAt: new Date(Date.parse(expiresAt) + 1000).toISOString(),
					});
					await createGrant(owner, { ...terms, categories: [CONTROLLED] });
					await createGrant(owner, { ...terms, role: 'editor' });
					const afterDifferent = await countAfter();
					clock.advance(LAPSE_MS);
					const refreshed = await callerAt(harness, clock, CAST.ownerOfA1);
					await createGrant(refreshed, {
						...terms,
						expiresAt: new Date(clock.clock.now() + 30 * DAY_MS).toISOString(),
					});
					await createGrant(refreshed, {
						...terms,
						expiresAt: new Date(clock.clock.now() + 30 * DAY_MS).toISOString(),
					});

					assert.deepEqual(comparableSuccess(repeated), comparableSuccess(first));
					assert.deepEqual(comparableSuccess(reordered), comparableSuccess(first));
					assert.deepEqual([afterRepeats, afterDifferent], [1, 4]);
					assert.equal(await countAfter(), 5);
					assert.equal((await creationEvents(harness.clients.migration)).length, 5);
				},
			);
		});
	});

	test('writes no invitation for a creation any rule of it refuses, as it writes no grant, and refuses it as it refuses a grant', async (context) => {
		await withDirectory(
			context,
			[{ email: CAST.administrator.email, id: CAST.administrator.subject }],
			async ({ clock, directory }) => {
				await withHarness(
					{ configuration: { ...directory.configuration, clock: clock.clock }, fixture: grantsFixture() },
					async (harness) => {
						const owner = await callerAt(harness, clock, CAST.ownerOfA1);
						const administrator = await administratorAt(harness, clock);
						const outsider = await callerAt(harness, clock, CAST.outsider);
						const base = {
							categories: [CONTROLLED],
							holder: { email: INVITED },
							resource: STUDY_A1,
							role: 'viewer',
						};
						const { categories: _named, ...withoutCategories } = base;
						const before = await rowCounts(harness);

						const answers = [
							await createGrant(owner, { ...base, holder: { email: 'no body@example.org' } }),
							await createGrant(owner, { ...base, role: 'admin' }),
							await createGrant(owner, { ...base, role: 'invented' }),
							await createGrant(owner, withoutCategories),
							await createGrant(owner, { ...base, categories: ['global.unlisted'] }),
							await createGrant(owner, { ...base, categories: [UNMARKED] }),
							await createGrant(owner, {
								...base,
								expiresAt: new Date(clock.clock.now() - HOUR_MS).toISOString(),
							}),
							await createGrant(owner, {
								...withoutCategories,
								expiresAt: new Date(clock.clock.now() + HOUR_MS).toISOString(),
								role: 'owner',
							}),
							await createGrant(administrator, {
								holder: { email: CAST.administrator.email },
								resource: STUDY_A1,
								role: 'owner',
							}),
							await createGrant(administrator, base),
							await createGrant(outsider, base),
						];

						assert.deepEqual(
							answers.map(({ problem, status }) => [status, problem?.code]),
							[
								[422, 'addressForm'],
								[422, 'administratorRoleNotGranted'],
								[422, 'unknownRole'],
								[422, 'categoryRequired'],
								[422, 'categoryNotOffered'],
								[422, 'stagedRecordsCuratorOnly'],
								[422, 'expiryPassed'],
								[422, 'ownerGrantsDoNotExpire'],
								[403, 'administratorSelfOwnership'],
								[403, PROBLEMS.administratorGrantsNoConsumerAccess.code],
								[404, 'resourceNotFound'],
							],
						);
						assert.deepEqual(await rowCounts(harness), before);
						assert.deepEqual(await storedInvitations(harness), []);
					},
				);
			},
		);
	});

	test("counts an invitation against its inviter's grant rate once for each category, and once for a role on the whole resource, as the grants it promises would be counted, a repeat included, and still writes the one crossing the threshold", async (context) => {
		await withDirectory(context, [], async ({ clock, directory }) => {
			await withHarness(
				{
					configuration: {
						...directory.configuration,
						clock: clock.clock,
						grantRateThreshold: { operationCount: 3, windowSeconds: 3600 },
					},
					fixture: grantsFixture(),
				},
				async (harness) => {
					const owner = await callerAt(harness, clock, CAST.ownerOfA1);
					const administrator = await administratorAt(harness, clock);
					const terms = {
						categories: [ANYONE, CONTROLLED],
						holder: { email: INVITED },
						resource: STUDY_A1,
						role: 'viewer',
					};

					await createGrant(owner, terms);
					const afterFirst = await countedFor(harness, CAST.ownerOfA1.subject);
					await createGrant(owner, terms);
					const afterRepeat = await countedFor(harness, CAST.ownerOfA1.subject);
					await createGrant(administrator, { holder: { email: INVITED }, resource: STUDY_A1, role: 'owner' });
					const wholeResource = await countedFor(harness, CAST.administrator.subject);
					const crossings = (await auditRows(harness.clients.migration)).filter(
						({ type }) => type === emittedType(AUDIT_EVENT_TYPES.grantRateExceeded),
					);

					assert.deepEqual([afterFirst, afterRepeat, wholeResource], [2, 4, 1]);
					assert.deepEqual(
						crossings.map((row) => dataOf(row)['operationCount']),
						[4],
					);
					assert.equal((await storedInvitations(harness)).length, 2);
				},
			);
		});
	});

	test('leaves exactly one invitation when identical creations by address arrive together, each answered alike', async (context) => {
		await withDirectory(context, [], async ({ clock, directory }) => {
			await withHarness(
				{ configuration: { ...directory.configuration, clock: clock.clock }, fixture: grantsFixture() },
				async (harness) => {
					const owner = await callerAt(harness, clock, CAST.ownerOfA1);
					const terms = {
						categories: [ANYONE, CONTROLLED],
						holder: { email: INVITED },
						resource: STUDY_A1,
						role: 'viewer',
					};

					const answers = await racedAtTheGrantsTable(harness, 4, () => createGrant(owner, terms));

					answers.forEach((answer) => {
						assert.equal(answer.status, 202);
					});
					assert.equal(new Set(answers.map((answer) => JSON.stringify(comparableAnswer(answer)))).size, 1);
					const [invitation, ...others] = await storedInvitations(harness);
					assert.deepEqual(others, []);
					assert.deepEqual(invitation?.categories, [ANYONE, CONTROLLED]);
					assert.equal((await creationEvents(harness.clients.migration)).length, 1);
				},
			);
		});
	});

	test('refuses an address resolving to the caller as naming their own subject is refused, writing no invitation, and answers a directory that cannot answer 503, nothing written', async (context) => {
		await withDirectory(
			context,
			[{ email: CAST.ownerOfA1.email, id: CAST.ownerOfA1.subject }],
			async ({ clock, directory }) => {
				await withHarness(
					{ configuration: { ...directory.configuration, clock: clock.clock }, fixture: grantsFixture() },
					async (harness) => {
						const owner = await callerAt(harness, clock, CAST.ownerOfA1);
						const terms = { categories: [CONTROLLED], resource: STUDY_A1, role: 'viewer' };

						const self = await createGrant(owner, { ...terms, holder: { email: CAST.ownerOfA1.email } });
						directory.failLookupsFrom(1);
						const unavailable = await createGrant(owner, { ...terms, holder: { email: INVITED } });

						assertRefused(self, { code: 'selfNamed', status: 422 }, 'the creation naming the caller');
						assertRefused(
							unavailable,
							PROBLEMS.directoryUnavailable,
							'the creation while the directory cannot answer',
						);
						assert.deepEqual(await storedInvitations(harness), []);
					},
				);
			},
		);
	});

	test('answers an administrator granting a role on a resource without a counted owner 404 holderNotFound for an address no account holds, as it asks for such a grant as a request, writing no invitation', async (context) => {
		await withDirectory(context, [], async ({ clock, directory }) => {
			await withHarness(
				{ configuration: { ...directory.configuration, clock: clock.clock }, fixture: grantsFixture() },
				async (harness) => {
					const administrator = await administratorAt(harness, clock);

					const refused = await createGrant(administrator, {
						categories: [CONTROLLED],
						expiresAt: new Date(clock.clock.now() + HOUR_MS).toISOString(),
						holder: { email: INVITED },
						resource: 'STUDY-C3',
						role: 'viewer',
					});

					assertRefused(refused, PROBLEMS.holderNotFound, 'the grant asked for on a resource nobody owns');
					assert.deepEqual(await storedInvitations(harness), []);
				},
			);
		});
	});
});
