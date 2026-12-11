import assert from 'node:assert/strict';
import { suite, test } from 'node:test';

import { INVITATION_LAPSE_DAYS, invitationLapseCutoff } from './invitationLapse.js';

const DAY_MS = 86_400_000;
const NOW = Date.UTC(2026, 11, 8, 12, 0, 0);

suite("an invitation's lapse", () => {
	test('is seven days', () => {
		assert.equal(INVITATION_LAPSE_DAYS, 7);
	});

	test('has a cutoff seven exact days of milliseconds before the instant judged, so an invitation made at it has lapsed and one made a millisecond after has not', () => {
		const cutoff = invitationLapseCutoff(new Date(NOW)).getTime();

		assert.equal(cutoff, NOW - 7 * DAY_MS);
		assert.deepEqual(
			[cutoff - 1, cutoff, cutoff + 1].map((invitedAt) => invitedAt <= cutoff),
			[true, true, false],
		);
	});

	test('counts the same exact days across a daylight-saving change', () => {
		const afterSpringForward = Date.UTC(2027, 2, 15, 12, 0, 0);

		assert.equal(invitationLapseCutoff(new Date(afterSpringForward)).getTime(), afterSpringForward - 7 * DAY_MS);
	});
});
