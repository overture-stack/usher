import assert from 'node:assert/strict';
import { suite, test } from 'node:test';

import { accessLevelChange, curatorsReachChange } from './accessLevelChange.js';
import type { AccessLevel } from './types.js';

const LEVELS: readonly AccessLevel[] = ['open', 'registered', 'grant'];

suite("judging a change of a resource's access level", () => {
	test('judges each of the nine pairs of current and next level', () => {
		const judged = LEVELS.flatMap((current) =>
			LEVELS.map((next) => [current, next, accessLevelChange(current, next)] as const),
		);

		assert.deepEqual(judged, [
			['open', 'open', 'kept'],
			['open', 'registered', 'narrowed'],
			['open', 'grant', 'narrowed'],
			['registered', 'open', 'widened'],
			['registered', 'registered', 'kept'],
			['registered', 'grant', 'narrowed'],
			['grant', 'open', 'widened'],
			['grant', 'registered', 'widened'],
			['grant', 'grant', 'kept'],
		]);
	});

	test("judges each of the four pairs of whether the curators reach the staged records now and the change's", () => {
		assert.deepEqual(
			[
				[false, false],
				[false, true],
				[true, false],
				[true, true],
			].map(([current = false, next = false]) => curatorsReachChange(current, next)),
			['kept', 'widened', 'narrowed', 'kept'],
		);
	});
});
