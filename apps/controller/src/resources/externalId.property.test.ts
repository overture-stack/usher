import assert from 'node:assert/strict';
import { suite, test } from 'node:test';

import fastCheck from 'fast-check';

import { externalIdRuleBroken, externalIdRulesBroken, FILTER_MARKERS } from './externalId.js';
import type { ExternalIdRule } from './types.js';

// Registration's rule as it was before every rule broken could be listed, kept here verbatim so the
// coarse rule a registration is refused with stays exactly what it was.
const DEFAULT_FORM = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;
const ruleBrokenBefore = (externalId: string): ExternalIdRule | undefined => {
	if (externalId.normalize('NFC') !== externalId) {
		return 'normalization';
	}
	const length = [...externalId].length;
	if (length === 0 || length > 128) {
		return 'length';
	}
	if (!DEFAULT_FORM.test(externalId)) {
		return 'characters';
	}
	return FILTER_MARKERS.some((marker) => externalId.includes(marker)) ? 'filterMarker' : undefined;
};

// Ids near every rule's edge: drawn from the default set, from markers and their pieces, from text
// outside NFC and outside ASCII, and long enough to cross the length bound.
const EDGE_PIECES = [
	'a',
	'Z',
	'0',
	'9',
	'.',
	'_',
	'-',
	'*',
	':',
	' ',
	'é',
	'é',
	'\u{1F600}',
	'__proto__',
	...FILTER_MARKERS,
];
const EXTERNAL_ID = fastCheck.oneof(
	fastCheck.string({ maxLength: 140 }),
	fastCheck.array(fastCheck.constantFrom(...EDGE_PIECES), { maxLength: 12 }).map((pieces) => pieces.join('')),
	fastCheck.integer({ max: 135, min: 120 }).map((length) => 'A'.repeat(length)),
);

suite("an externalId's rules, every one listed", () => {
	test('gives registration the coarse rule matching each finer one', () => {
		fastCheck.assert(
			fastCheck.property(EXTERNAL_ID, (externalId) => {
				assert.equal(
					externalIdRuleBroken(externalId, 128),
					ruleBrokenBefore(externalId),
					JSON.stringify(externalId),
				);
			}),
			{ numRuns: 5000 },
		);
	});

	test('lists no rule exactly when registration finds none broken', () => {
		fastCheck.assert(
			fastCheck.property(EXTERNAL_ID, (externalId) => {
				assert.equal(
					externalIdRulesBroken(externalId, 128).length === 0,
					ruleBrokenBefore(externalId) === undefined,
				);
			}),
			{ numRuns: 5000 },
		);
	});
});
