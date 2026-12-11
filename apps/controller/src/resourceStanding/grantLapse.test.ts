import assert from 'node:assert/strict';
import { suite, test } from 'node:test';

import { PENDING_GRANT_LAPSE_DAYS, pendingGrantLapseCutoff, pendingGrantLapsed } from './grantLapse.js';

const DAY_MS = 86_400_000;
const NOW = Date.UTC(2026, 11, 8, 12, 0, 0);

suite("a pending grant's lapse", () => {
	test('is fourteen days', () => {
		assert.equal(PENDING_GRANT_LAPSE_DAYS, 14);
	});

	test('has a cutoff that many exact days of milliseconds before the instant judged', () => {
		assert.equal(pendingGrantLapseCutoff(new Date(NOW), 14).getTime(), NOW - 14 * DAY_MS);
		assert.equal(pendingGrantLapseCutoff(new Date(NOW), 3).getTime(), NOW - 3 * DAY_MS);
	});

	test('counts the same exact days across a daylight-saving change', () => {
		const afterSpringForward = Date.UTC(2027, 2, 15, 12, 0, 0);

		assert.equal(
			pendingGrantLapseCutoff(new Date(afterSpringForward), 14).getTime(),
			afterSpringForward - 14 * DAY_MS,
		);
	});

	for (const lapseDays of [14, 3]) {
		test(`is not lapsed a millisecond before ${lapseDays} days, and lapsed at that instant and after`, () => {
			const grantedAt = new Date(NOW);
			const lapse = NOW + lapseDays * DAY_MS;

			assert.deepEqual(
				[lapse - 1, lapse, lapse + 1].map((now) => pendingGrantLapsed(grantedAt, new Date(now), lapseDays)),
				[false, true, true],
			);
		});
	}
});
