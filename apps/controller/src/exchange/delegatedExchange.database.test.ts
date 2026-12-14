import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { suite, test } from 'node:test';

import type { PermissionsPayload } from '@overture-stack/usher-types';

import { PEOPLE } from '../../testing/harness/exchange.js';
import {
	acceptance,
	actionsHeld,
	CATEGORY,
	grantTo,
	heldEntries,
	issuanceFixture,
	payloadFor,
	READ,
} from '../../testing/fixtures/issuance.js';
import { suiteHarness } from '../../testing/harness/harness.js';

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
