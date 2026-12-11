import assert from 'node:assert/strict';
import { suite, test } from 'node:test';

import {
	codeRuleBroken,
	detailRuleBroken,
	SERVING_REPORT_CODE_MAXIMUM_LENGTH,
	SERVING_REPORT_DETAIL_MAXIMUM_LENGTH,
} from './servingReportRules.js';

suite("a serving report's code", () => {
	test('is a camelCase identifier of 1 to 64 characters', () => {
		const kept = [
			'a',
			'resourceRefused',
			'submissionsClosed',
			'a1',
			`a${'B'.repeat(SERVING_REPORT_CODE_MAXIMUM_LENGTH - 1)}`,
		];

		assert.deepEqual(kept.map(codeRuleBroken), [undefined, undefined, undefined, undefined, undefined]);
	});

	test('breaks the length rule when empty or longer than 64 characters, and the characters rule otherwise', () => {
		assert.equal(codeRuleBroken(''), 'length');
		assert.equal(codeRuleBroken('a'.repeat(SERVING_REPORT_CODE_MAXIMUM_LENGTH + 1)), 'length');
		assert.deepEqual(
			['ResourceRefused', '1a', 'a-b', 'a_b', 'a b', 'é', 'a\n', 'a\u{1F600}'].map(codeRuleBroken),
			Array.from({ length: 8 }, () => 'characters'),
		);
	});
});

suite("a serving report's detail", () => {
	test('is plain text of at most 256 code points, an astral character counting once', () => {
		const kept = [
			'',
			'SONG refused the study',
			'café',
			'x'.repeat(256),
			'\u{1F600}'.repeat(SERVING_REPORT_DETAIL_MAXIMUM_LENGTH),
		];

		assert.deepEqual(kept.map(detailRuleBroken), [undefined, undefined, undefined, undefined, undefined]);
		assert.equal(detailRuleBroken('x'.repeat(257)), 'length');
		assert.equal(detailRuleBroken('\u{1F600}'.repeat(257)), 'length');
	});

	test('is refused, not normalized, when it is not in normalization form C', () => {
		assert.equal(detailRuleBroken('café'), 'normalization');
		assert.equal(detailRuleBroken('café'), undefined);
	});

	test('is refused for a control character of any category Cc, a line break among them, and an unpaired surrogate', () => {
		assert.deepEqual(
			['a\u0000b', 'a\u0007b', 'a\nb', 'a\tb', 'a\u007fb', 'a\u0085b', 'a\u009fb', 'a\ud800b'].map(
				detailRuleBroken,
			),
			Array.from({ length: 8 }, () => 'characters'),
		);
		assert.equal(detailRuleBroken('a b'), undefined, 'a no-break space is no control character');
	});
});
