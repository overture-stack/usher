import assert from 'node:assert/strict';
import { after, before, suite, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { decodeJwt } from 'jose';

import { directoryClientOf } from '../../testing/fixtures/grants.js';
import {
	acceptance,
	actionsHeld,
	ARRANGER,
	CATEGORY,
	grantTo,
	issuanceFixture,
	payloadOf,
	READ,
} from '../../testing/fixtures/issuance.js';
import { AUDIT_EVENT_TYPES, auditRows, emittedType } from '../../testing/harness/auditEvents.js';
import { exchange, type WireResponse } from '../../testing/harness/exchange.js';
import { type Harness, realmRegistrar, startHarness, withRegisteredIds } from '../../testing/harness/harness.js';
import { seedPolicy } from '../../testing/harness/policy.js';
import { sharedKeycloak } from '../../testing/harness/sharedKeycloak.js';
import { CAST } from '../../testing/harness/sharedRealm.js';

const HOST_CLIENT = 'mcp-host-test';

const SERVER_CLIENT = 'mcp-server-test';

const STUDY = 'STUDY-A1';

type Shared = ReturnType<typeof sharedKeycloak>;

/** What the suite's tests share: the harness, the shared realm, and Ana's subject there. */
interface Session {
	anaSubject: string;
	harness: Harness;
	shared: Shared;
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

// The container's clock may trail the host's by a fraction of a second.
const CLOCK_MARGIN_MILLISECONDS = 250;

// Waits until a second boundary has passed after `issuedAt`, in seconds since the epoch, so the next
// token issued by Keycloak carries a later `iat`.
const pastSecondAfter = async (issuedAt: number | undefined): Promise<void> => {
	const remaining = ((issuedAt ?? 0) + 1) * 1000 + CLOCK_MARGIN_MILLISECONDS - Date.now();
	if (remaining > 0) {
		await delay(remaining);
	}
};

// Starts a Controller trusting the shared realm, with arranger-test registered as the realm's
// administrator and Ana's accepted viewer grant on STUDY-A1 seeded under the realm's issuer.
const startedSession = async (): Promise<Session> => {
	const registrar = realmRegistrar();
	const harness = await startHarness({
		administratorToken: registrar.administratorToken,
		applications: [ARRANGER],
		startsController: false,
	});
	try {
		const shared = sharedKeycloak();
		registrar.started(shared);
		await harness.restart({
			...shared.keycloak.directoryFor(directoryClientOf(shared.options)),
			identityProviderIssuer: shared.keycloak.issuer,
		});
		const anaSubject = await shared.keycloak.subject(CAST.ana);
		await seedPolicy(
			harness.clients.migration,
			withRegisteredIds(
				{
					issuer: shared.keycloak.issuer,
					...issuanceFixture({
						decisions: [acceptance('viewer')],
						grants: { viewer: grantTo('ana', STUDY, 'controlled') },
						users: { ana: { subject: anaSubject } },
					}),
				},
				harness.applications,
			),
		);
		return { anaSubject, harness, shared };
	} catch (error) {
		await harness.stop();
		throw error;
	}
};

suite('the exchange of delegated sign-in tokens from Keycloak', () => {
	const held: { session: Session | undefined } = { session: undefined };

	before(async () => {
		held.session = await startedSession();
	});

	after(async () => {
		await held.session?.harness.stop();
	});

	const session = (): Session => {
		if (held.session === undefined) {
			throw new Error('the suite started no session');
		}
		return held.session;
	};

	// Signs Ana in through the host client, whose tokens name the MCP server's client.
	const hostTokenOf = async ({ keycloak, options }: Shared): Promise<string> => {
		const ana = options.people.find(({ username }) => username === CAST.ana);
		assert.ok(ana, 'the realm holds Ana');
		return (await keycloak.signIn(HOST_CLIENT, ana)).accessToken;
	};

	const exchangeOf = (harness: Harness, credential: string): Promise<WireResponse> =>
		exchange(harness.url, { application: harness.application(ARRANGER), credential });

	// The `token.exchange` denials recorded for a subject, oldest first.
	const denialsOf = async (
		harness: Harness,
		subject: string,
	): Promise<readonly Readonly<Record<string, unknown>>[]> =>
		(await auditRows(harness.clients.migration)).flatMap(({ data, type }) =>
			type === emittedType(AUDIT_EVENT_TYPES.tokenExchange) &&
			isRecord(data) &&
			data['refusedSubject'] === subject &&
			data['result'] === 'denied'
				? [data]
				: [],
		);

	// What each denial says: its reason, its refused subject and its result.
	const refusalsOf = (
		denials: readonly Readonly<Record<string, unknown>>[],
	): readonly Readonly<Record<string, unknown>>[] =>
		denials.map((data) => ({
			reason: data['reason'],
			refusedSubject: data['refusedSubject'],
			result: data['result'],
		}));

	test("accepts an exchanged token naming the search server, with the person's grants", async () => {
		const { anaSubject, harness, shared } = session();
		const application = harness.application(ARRANGER);

		// Given Ana signed in through the host client, the search server's audience offered to the MCP
		// server's client as an optional scope, and a second boundary passed since her token was issued,
		// so a token issued a fresh lifetime would outlive hers.
		const hostToken = await hostTokenOf(shared);
		const hostClaims = decodeJwt(hostToken);
		const scope = await shared.keycloak.addOptionalAudienceScope(SERVER_CLIENT, application.id);
		await pastSecondAfter(hostClaims.iat);

		// When the MCP server's client exchanges her token for one addressed to the search server, and the
		// search server's Bridge presents it.
		const exchanged = await shared.keycloak.exchangeToken(SERVER_CLIENT, hostToken, scope);
		const answer = await exchangeOf(harness, exchanged);

		// Then it is accepted for Ana with her grants. The exchanged token names the search server and, in
		// `azp`, the MCP server's client; it carries her session, and expires no later than her token, though
		// issued after it.
		const payload = await payloadOf(harness, answer);
		const claims = decodeJwt(exchanged);
		assert.equal(payload.sub, anaSubject);
		assert.deepEqual(actionsHeld(payload, STUDY, CATEGORY.controlled), READ);
		assert.ok([claims.aud].flat().includes(application.id));
		assert.equal(claims['azp'], SERVER_CLIENT);
		assert.equal(claims['sid'], hostClaims['sid']);
		assert.ok(
			(claims.iat ?? 0) > (hostClaims.iat ?? Infinity),
			'the exchange falls in a later second than her sign-in',
		);
		assert.ok((claims.exp ?? Infinity) <= (hostClaims.exp ?? 0));
	});

	test("refuses the host client's token presented unexchanged, as otherAudience", async () => {
		const { anaSubject, harness, shared } = session();
		const earlier = await denialsOf(harness, anaSubject);

		// Given Ana's token as the host client holds it, naming the MCP server and not the search server.
		const hostToken = await hostTokenOf(shared);

		// When it is presented at the search server's exchange.
		const answer = await exchangeOf(harness, hostToken);

		// Then it is refused, and the trail records the refusal as otherAudience.
		assert.equal(answer.status, 403);
		assert.deepEqual(refusalsOf((await denialsOf(harness, anaSubject)).slice(earlier.length)), [
			{ reason: 'otherAudience', refusedSubject: anaSubject, result: 'denied' },
		]);
	});

	test("refuses a token exchanged without the search server's scope, as otherAudience", async () => {
		const { anaSubject, harness, shared } = session();
		const earlier = await denialsOf(harness, anaSubject);

		// Given Ana's host token, exchanged by the MCP server's client with no scope requested.
		const exchanged = await shared.keycloak.exchangeToken(SERVER_CLIENT, await hostTokenOf(shared));

		// When the exchanged token is presented at the search server's exchange.
		const answer = await exchangeOf(harness, exchanged);

		// Then it is refused, and the trail records the refusal as otherAudience.
		assert.equal(answer.status, 403);
		assert.deepEqual(refusalsOf((await denialsOf(harness, anaSubject)).slice(earlier.length)), [
			{ reason: 'otherAudience', refusedSubject: anaSubject, result: 'denied' },
		]);
	});
});
