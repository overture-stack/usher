import assert from 'node:assert/strict';
import { hkdfSync, randomBytes, randomUUID } from 'node:crypto';
import { suite, test } from 'node:test';

import { CompactSign } from 'jose';

import { applicationSubkeys, type LiveApplicationKey, SUBKEY_LABELS } from '../applicationKeyRing/index.js';
import {
	CHANNEL_ASSERTION_AUDIENCE,
	CHANNEL_ASSERTION_TYPE,
	createChannelAssertionVerifier,
} from './createChannelAssertionVerifier.js';
import { createServingReportVerifier, SERVING_REPORT_ASSERTION_TYPE } from './createServingReportVerifier.js';
import type { ChannelAssertionCheck } from './types.js';

const NOW_SECONDS = 1_762_300_000;

const APPLICATION_ID = randomUUID();

const KEY_BYTES = randomBytes(32);

const LIVE_KEY: LiveApplicationKey = {
	applicationId: APPLICATION_ID,
	keyId: randomUUID(),
	...applicationSubkeys(KEY_BYTES),
};

const keyRing = {
	liveKeysOf: (applicationId: string): readonly LiveApplicationKey[] | undefined =>
		applicationId === APPLICATION_ID ? [LIVE_KEY] : undefined,
};

const clock = { now: () => NOW_SECONDS * 1000 };

const reportVerifier = createServingReportVerifier<LiveApplicationKey>({ clock, keyRing });

const channelVerifier = createChannelAssertionVerifier<LiveApplicationKey>({ clock, keyRing });

// An assertion signed as a process would sign one under a subkey of the key, with the `typ` given.
const signed = (label: string, typ: string): Promise<string> =>
	new CompactSign(
		new TextEncoder().encode(
			JSON.stringify({
				aud: CHANNEL_ASSERTION_AUDIENCE,
				exp: NOW_SECONDS + 60,
				iat: NOW_SECONDS,
				iss: APPLICATION_ID,
				jti: randomUUID(),
			}),
		),
	)
		.setProtectedHeader({ alg: 'HS256', typ })
		.sign(new Uint8Array(hkdfSync('sha256', KEY_BYTES, Buffer.alloc(0), label, 32)));

const bearer = (assertion: string): readonly string[] => ['Authorization', `Bearer ${assertion}`];

const reasonOf = (check: ChannelAssertionCheck<LiveApplicationKey>): string =>
	check.kind === 'verified' ? 'verified' : check.reason;

suite('the serving report assertion verifier', () => {
	test('accepts an assertion typed usher-report+jwt signed under the serving-report subkey, for the channel assertion audience', async () => {
		const assertion = await signed(SUBKEY_LABELS.servingReport, SERVING_REPORT_ASSERTION_TYPE);

		const check = await reportVerifier.verify(bearer(assertion));

		assert.equal(check.kind, 'verified');
		assert.equal(check.kind === 'verified' ? check.assertion.key.applicationId : undefined, APPLICATION_ID);
		assert.equal(SERVING_REPORT_ASSERTION_TYPE, 'usher-report+jwt');
	});

	test('refuses a channel assertion, and a report-typed assertion signed under the channel-assertion subkey', async () => {
		const channel = await signed(SUBKEY_LABELS.channelAssertion, CHANNEL_ASSERTION_TYPE);
		const forged = await signed(SUBKEY_LABELS.channelAssertion, SERVING_REPORT_ASSERTION_TYPE);

		const checks = await Promise.all(
			[channel, forged].map((assertion) => reportVerifier.verify(bearer(assertion))),
		);

		assert.deepEqual(checks.map(reasonOf), ['unreadableAssertion', 'invalidSignature']);
	});

	test('refuses under no other subkey and no other key: the application key itself, or another subkey', async () => {
		const others = await Promise.all(
			[SUBKEY_LABELS.notice, SUBKEY_LABELS.pollAnswer, SUBKEY_LABELS.subjectTag, SUBKEY_LABELS.token].map(
				(label) => signed(label, SERVING_REPORT_ASSERTION_TYPE),
			),
		);

		const checks = await Promise.all(others.map((assertion) => reportVerifier.verify(bearer(assertion))));

		assert.deepEqual(checks.map(reasonOf), [
			'invalidSignature',
			'invalidSignature',
			'invalidSignature',
			'invalidSignature',
		]);
	});

	test("is refused by the channel assertion's verifier, which reads a report assertion as no channel assertion", async () => {
		const report = await signed(SUBKEY_LABELS.servingReport, SERVING_REPORT_ASSERTION_TYPE);
		const mintedAsChannel = await signed(SUBKEY_LABELS.servingReport, CHANNEL_ASSERTION_TYPE);

		const checks = await Promise.all(
			[report, mintedAsChannel].map((assertion) => channelVerifier.verify(bearer(assertion))),
		);

		assert.deepEqual(checks.map(reasonOf), ['unreadableAssertion', 'invalidSignature']);
	});

	test('judges the claims as it judges a channel assertion: the audience, the lifetime and the clock tolerance', async () => {
		const sign = (claims: Readonly<Record<string, unknown>>): Promise<string> =>
			new CompactSign(
				new TextEncoder().encode(
					JSON.stringify({
						aud: CHANNEL_ASSERTION_AUDIENCE,
						exp: NOW_SECONDS + 60,
						iat: NOW_SECONDS,
						iss: APPLICATION_ID,
						jti: randomUUID(),
						...claims,
					}),
				),
			)
				.setProtectedHeader({ alg: 'HS256', typ: SERVING_REPORT_ASSERTION_TYPE })
				.sign(new Uint8Array(hkdfSync('sha256', KEY_BYTES, Buffer.alloc(0), SUBKEY_LABELS.servingReport, 32)));
		const assertions = await Promise.all([
			sign({ aud: 'usher:other' }),
			sign({ exp: NOW_SECONDS + 61 }),
			sign({ exp: NOW_SECONDS - 30, iat: NOW_SECONDS - 90 }),
			sign({ exp: NOW_SECONDS + 130, iat: NOW_SECONDS + 70 }),
		]);

		const checks = await Promise.all(assertions.map((assertion) => reportVerifier.verify(bearer(assertion))));

		assert.deepEqual(checks.map(reasonOf), [
			'otherAudience',
			'excessiveLifetime',
			'expiredAssertion',
			'notYetValid',
		]);
	});

	test('answers an unknown application, and a request carrying no assertion, as the channel assertion verifier does', async () => {
		const unknown = new CompactSign(
			new TextEncoder().encode(
				JSON.stringify({
					aud: CHANNEL_ASSERTION_AUDIENCE,
					exp: NOW_SECONDS + 60,
					iat: NOW_SECONDS,
					iss: randomUUID(),
					jti: randomUUID(),
				}),
			),
		)
			.setProtectedHeader({ alg: 'HS256', typ: SERVING_REPORT_ASSERTION_TYPE })
			.sign(new Uint8Array(randomBytes(32)));

		const checks = await Promise.all([reportVerifier.verify(bearer(await unknown)), reportVerifier.verify([])]);

		assert.deepEqual(checks.map(reasonOf), ['unknownApplication', 'missingAssertion']);
	});
});
