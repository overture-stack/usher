import assert from 'node:assert/strict';
import { suite, test } from 'node:test';

import { readWideningDecision } from './readWideningDecision.js';

const outcomeOf = (body: Readonly<Record<string, unknown>>): unknown => {
	const reading = readWideningDecision(body);
	return reading.kind === 'refused' ? [reading.problem.status, reading.problem.code] : reading.input;
};

suite("reading a widening request's decision", () => {
	test('reads confirm and decline as confirmed and declined', () => {
		assert.deepEqual([{ decision: 'confirm' }, { decision: 'decline' }].map(outcomeOf), [
			{ decision: 'confirmed' },
			{ decision: 'declined' },
		]);
	});

	test('refuses a body by its shape 400: no decision, one that is no string, or a member not taken', () => {
		assert.deepEqual(
			[{}, { decision: null }, { decision: ['confirm'] }, { decision: 'confirm', reason: 'looks fine' }].map(
				outcomeOf,
			),
			[
				[400, 'unreadableBody'],
				[400, 'unreadableBody'],
				[400, 'unreadableBody'],
				[400, 'unreadableBody'],
			],
		);
	});

	test('refuses any decision but confirm and decline, exactly, 422 unknownDecision', () => {
		assert.deepEqual(
			['Confirm', 'confirmed', 'grant', 'confirm ', ''].map((decision) => outcomeOf({ decision })),
			[
				[422, 'unknownDecision'],
				[422, 'unknownDecision'],
				[422, 'unknownDecision'],
				[422, 'unknownDecision'],
				[422, 'unknownDecision'],
			],
		);
	});
});
