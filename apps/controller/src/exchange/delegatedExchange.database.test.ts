import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { suite, test } from 'node:test';

import type { PermissionsPayload } from '@overture-stack/usher-types';

import { AUDIT_EVENT_TYPES, auditRows, emittedType } from '../../testing/harness/auditEvents.js';
import { PEOPLE, type Person, signInClaims } from '../../testing/harness/exchange.js';
import {
	acceptance,
	actionsHeld,
	ARRANGER,
	CATEGORY,
	exchangeAs,
	grantTo,
	heldEntries,
	issuanceFixture,
	payloadFor,
	READ,
} from '../../testing/fixtures/issuance.js';
import { type Harness, suiteHarness } from '../../testing/harness/harness.js';
import { revokePrincipalInStore, userIdOf } from '../../testing/harness/policy.js';
import { REFUSED_SUBJECT_MAXIMUM_LENGTH } from '../eventLog/index.js';

// A client gains nothing by acting for a person: a sign-in token's `azp` must not change the grants issued for it.
suite('the grants issued by a signed-in exchange', () => {
	const shared = suiteHarness({
		fixture: issuanceFixture({
			decisions: [acceptance('viewer')],
			grants: {
				viewer: grantTo('ana', 'STUDY-A1', 'controlled'),
			},
		}),
	});

	// A payload without its times, which differ between exchanges, with its action lists sorted.
	const timeless = (payload: PermissionsPayload) => {
		const { exp, generatedAt, iat, ...rest } = payload;
		return { ...rest, permissions: heldEntries(payload) };
	};

	test("are the same whichever client is named in the sign-in token's azp", async () => {
		const harness = await shared();

		// Given two sign-in tokens for Ana in one session, naming different clients.
		const sid = randomUUID();

		// When each token is exchanged.
		const portal = await payloadFor(harness, {
			mint: { claims: { azp: 'portal-test', sid } },
			person: PEOPLE.ana,
		});
		const mcp = await payloadFor(harness, {
			mint: { claims: { azp: 'mcp-server-test', sid } },
			person: PEOPLE.ana,
		});

		// Then both Usher tokens carry Ana's grant, and the same grants.
		assert.deepEqual(actionsHeld(portal, 'STUDY-A1', CATEGORY.controlled), READ);
		assert.deepEqual(timeless(portal), timeless(mcp));
	});
});

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

// Someone the store has never met, so each test meets its own people and opens its own refusal window.
const freshPerson = (subject: string = randomUUID()): Person => ({
	email: 'delegated@example.org',
	subject,
});

// The data of the `token.exchange` events recorded after the given number of audit rows, oldest first.
const exchangeEventsAfter = async (
	harness: Harness,
	before: number,
): Promise<readonly Readonly<Record<string, unknown>>[]> =>
	(await auditRows(harness.clients.migration))
		.slice(before)
		.flatMap(({ data, type }) =>
			type === emittedType(AUDIT_EVENT_TYPES.tokenExchange) && isRecord(data) ? [data] : [],
		);

// The members of an event's data naming a client and its delegation chain, as recorded, left out where absent.
const delegationRecordedIn = (data: Readonly<Record<string, unknown>> | undefined) => ({
	clientId: data?.['clientId'],
	delegationChain: data?.['delegationChain'],
	hasClientId: data !== undefined && Object.hasOwn(data, 'clientId'),
	hasDelegationChain: data !== undefined && Object.hasOwn(data, 'delegationChain'),
});

// An `act` claim naming two parties, the outermost first.
const actingFor = (first: string, second: string) => ({ act: { act: { sub: second }, sub: first } });

// The client and the delegation chain named by a sign-in token are recorded on the trail, and never read to decide
// anything.
suite('the client and the delegation chain named by a sign-in token, on the exchange recording it', () => {
	const shared = suiteHarness({ applications: [ARRANGER] });

	test("records the token's azp and its act chain on an issued exchange", async () => {
		const harness = await shared();

		// Given a sign-in token naming a client in azp and two parties in act.
		const person = freshPerson();
		const [first, second] = [randomUUID(), randomUUID()];
		const before = (await auditRows(harness.clients.migration)).length;

		// When it is exchanged.
		const answer = await exchangeAs(harness, { mint: { claims: actingFor(first, second) }, person });

		// Then the exchange is issued, and its token.exchange records the stand-in's client and both parties,
		// outermost first.
		assert.equal(answer.status, 200);
		const [issued, ...others] = await exchangeEventsAfter(harness, before);
		assert.equal(others.length, 0);
		assert.equal(issued?.['result'], 'succeeded');
		assert.deepEqual(delegationRecordedIn(issued), {
			clientId: 'portal-test',
			delegationChain: [first, second],
			hasClientId: true,
			hasDelegationChain: true,
		});
	});

	test('records no delegation chain on an issued exchange whose token carries no act', async () => {
		const harness = await shared();

		// Given a sign-in token with an azp and no act.
		const before = (await auditRows(harness.clients.migration)).length;

		// When it is exchanged.
		const answer = await exchangeAs(harness, { person: freshPerson() });

		// Then the exchange records the client alone.
		assert.equal(answer.status, 200);
		const [issued, ...others] = await exchangeEventsAfter(harness, before);
		assert.equal(others.length, 0);
		assert.deepEqual(delegationRecordedIn(issued), {
			clientId: 'portal-test',
			delegationChain: undefined,
			hasClientId: true,
			hasDelegationChain: false,
		});
	});

	test('records neither on the anonymous exchange', async () => {
		const harness = await shared();

		// Given no sign-in token.
		const before = (await auditRows(harness.clients.migration)).length;

		// When the anonymous exchange is made.
		const answer = await exchangeAs(harness, { person: null });

		// Then its token.exchange records neither member.
		assert.equal(answer.status, 200);
		const [issued, ...others] = await exchangeEventsAfter(harness, before);
		assert.equal(others.length, 0);
		assert.equal(issued?.['result'], 'succeeded');
		assert.deepEqual(delegationRecordedIn(issued), {
			clientId: undefined,
			delegationChain: undefined,
			hasClientId: false,
			hasDelegationChain: false,
		});
	});

	test('records both beside the refused subject of an otherAudience refusal', async () => {
		const harness = await shared();

		// Given a verified sign-in token naming a client and two parties in its act, addressed to another audience.
		const person = freshPerson();
		const [first, second] = [randomUUID(), randomUUID()];
		const before = (await auditRows(harness.clients.migration)).length;

		// When it is exchanged.
		const answer = await exchangeAs(harness, {
			mint: { claims: { aud: ['another-application'], ...actingFor(first, second) } },
			person,
		});

		// Then it is refused, and its token.exchange records the subject, the client and the delegation chain.
		assert.equal(answer.status, 403);
		const [refused, ...others] = await exchangeEventsAfter(harness, before);
		assert.equal(others.length, 0);
		assert.equal(refused?.['reason'], 'otherAudience');
		assert.equal(refused?.['refusedSubject'], person.subject);
		assert.deepEqual(delegationRecordedIn(refused), {
			clientId: 'portal-test',
			delegationChain: [first, second],
			hasClientId: true,
			hasDelegationChain: true,
		});
	});

	test('records neither for a refusal whose subject has 256 characters, which names no subject', async () => {
		const harness = await shared();

		// Given an expired sign-in token whose subject is one character past the bound, naming a client and one
		// party in its act.
		const person = freshPerson('s'.repeat(REFUSED_SUBJECT_MAXIMUM_LENGTH + 1));
		const now = Math.floor(Date.now() / 1000);
		const before = (await auditRows(harness.clients.migration)).length;

		// When it is exchanged.
		const answer = await exchangeAs(harness, {
			mint: { claims: { act: { sub: randomUUID() }, exp: now - 3600, iat: now - 3900 } },
			person,
		});

		// Then it is refused, and its token.exchange names no subject, no client and no delegation chain.
		assert.equal(answer.status, 403);
		const [refused, ...others] = await exchangeEventsAfter(harness, before);
		assert.equal(others.length, 0);
		assert.equal(refused?.['reason'], 'expiredToken');
		assert.equal(Object.hasOwn(refused ?? {}, 'refusedSubject'), false);
		assert.deepEqual(delegationRecordedIn(refused), {
			clientId: undefined,
			delegationChain: undefined,
			hasClientId: false,
			hasDelegationChain: false,
		});
	});

	test("records both beside the refused subject of a service account's token", async () => {
		const harness = await shared();

		// Given a verified sign-in token carrying a service account's client_id mark, naming a client and two
		// parties in its act.
		const person = freshPerson();
		const [first, second] = [randomUUID(), randomUUID()];
		const before = (await auditRows(harness.clients.migration)).length;

		// When it is exchanged.
		const answer = await exchangeAs(harness, {
			mint: { claims: { client_id: 'service-client', ...actingFor(first, second) } },
			person,
		});

		// Then it is refused as serviceAccountNotPermitted, recording the subject, the client and the delegation chain.
		assert.equal(answer.status, 403);
		const [refused, ...others] = await exchangeEventsAfter(harness, before);
		assert.equal(others.length, 0);
		assert.equal(refused?.['reason'], 'serviceAccountNotPermitted');
		assert.equal(refused?.['refusedSubject'], person.subject);
		assert.deepEqual(delegationRecordedIn(refused), {
			clientId: 'portal-test',
			delegationChain: [first, second],
			hasClientId: true,
			hasDelegationChain: true,
		});
	});

	test("records both beside the refused subject of an accepted token expiring by its Usher token's issue second", async () => {
		const harness = await shared();

		// Given a verified sign-in token expired by 5 seconds, inside the judgement's clock tolerance, naming a client
		// and two parties in its act. The judgement accepts it, and it is refused only once its Usher token would be
		// issued.
		const person = freshPerson();
		const [first, second] = [randomUUID(), randomUUID()];
		const now = Math.floor(Date.now() / 1000);
		const before = (await auditRows(harness.clients.migration)).length;

		// When it is exchanged.
		const answer = await exchangeAs(harness, {
			mint: { claims: { exp: now - 5, iat: now - 305, ...actingFor(first, second) } },
			person,
		});

		// Then it is refused as expiredToken, recording the subject, the client and the delegation chain.
		assert.equal(answer.status, 403);
		const [refused, ...others] = await exchangeEventsAfter(harness, before);
		assert.equal(others.length, 0);
		assert.equal(refused?.['reason'], 'expiredToken');
		assert.equal(refused?.['refusedSubject'], person.subject);
		assert.deepEqual(delegationRecordedIn(refused), {
			clientId: 'portal-test',
			delegationChain: [first, second],
			hasClientId: true,
			hasDelegationChain: true,
		});
	});

	test("records both beside the refused subject of a revoked principal's token", async () => {
		const harness = await shared();
		const { migration } = harness.clients;

		// Given a person and a revoker, each met by an exchange, and the person's revocation committed.
		const [revoked, revoker] = [freshPerson(), freshPerson()];
		const met = await Promise.all([revoked, revoker].map((person) => exchangeAs(harness, { person })));
		await revokePrincipalInStore(migration, {
			revokedBy: await userIdOf(migration, revoker.subject),
			userId: await userIdOf(migration, revoked.subject),
		});
		const [first, second] = [randomUUID(), randomUUID()];
		const before = (await auditRows(migration)).length;

		// When a sign-in token for the revoked person, naming a client and two parties in its act, is exchanged.
		const answer = await exchangeAs(harness, { mint: { claims: actingFor(first, second) }, person: revoked });

		// Then it is refused as revokedPrincipal, recording the subject, the client and the delegation chain.
		assert.deepEqual(
			met.map(({ status }) => status),
			[200, 200],
		);
		assert.equal(answer.status, 403);
		const [refused, ...others] = await exchangeEventsAfter(harness, before);
		assert.equal(others.length, 0);
		assert.equal(refused?.['reason'], 'revokedPrincipal');
		assert.equal(refused?.['refusedSubject'], revoked.subject);
		assert.deepEqual(delegationRecordedIn(refused), {
			clientId: 'portal-test',
			delegationChain: [first, second],
			hasClientId: true,
			hasDelegationChain: true,
		});
	});

	test('records neither for a token from an issuer it does not trust, which names no subject', async () => {
		const harness = await shared();

		// Given a token from another realm of the stand-in, carrying the person's sub, the application as its audience,
		// a client in azp and two parties in its act.
		const person = freshPerson();
		const [first, second] = [randomUUID(), randomUUID()];
		const otherRealm = await harness.identityProvider.addRealm(`delegated-other-${randomUUID()}`);
		const credential = await otherRealm.mint({
			claims: {
				...signInClaims(person, harness.application(ARRANGER).id),
				...actingFor(first, second),
				azp: 'portal-test',
			},
		});
		const before = (await auditRows(harness.clients.migration)).length;

		// When it is exchanged.
		const answer = await exchangeAs(harness, { credential, person });

		// Then it is refused as otherIssuer, and its token.exchange names no subject, no client and no delegation chain.
		assert.equal(answer.status, 403);
		const [refused, ...others] = await exchangeEventsAfter(harness, before);
		assert.equal(others.length, 0);
		assert.equal(refused?.['reason'], 'otherIssuer');
		assert.equal(Object.hasOwn(refused ?? {}, 'refusedSubject'), false);
		assert.deepEqual(delegationRecordedIn(refused), {
			clientId: undefined,
			delegationChain: undefined,
			hasClientId: false,
			hasDelegationChain: false,
		});
	});
});
