import assert from 'node:assert/strict';
import { suite, test } from 'node:test';

import { cursorAfterInvitation, placeOfCursor } from './invitationCursor.js';

const PLACE = { id: '6b1f3c2e-8a4d-4f7b-9c1e-2d3a4b5c6d7e', invitedAt: '2026-12-11T15:04:05.123456Z' };

suite("an invitation listing's cursor", () => {
	test('names the place it was written for, the instant to the microsecond and the id', () => {
		assert.deepEqual(placeOfCursor(cursorAfterInvitation(PLACE)), PLACE);
	});

	test('names no place for text no listing wrote', () => {
		const written = cursorAfterInvitation(PLACE);

		const names = [
			'',
			'not a cursor!',
			Buffer.from('2026-12-11T15:04:05Z|6b1f3c2e-8a4d-4f7b-9c1e-2d3a4b5c6d7e').toString('base64url'),
			Buffer.from('2026-12-11T15:04:05.123456Z|NOT-AN-ID').toString('base64url'),
			Buffer.from('2026-13-11T15:04:05.123456Z|6b1f3c2e-8a4d-4f7b-9c1e-2d3a4b5c6d7e').toString('base64url'),
			`${written}=`,
			Buffer.from(PLACE.id).toString('base64url'),
		].map(placeOfCursor);

		assert.deepEqual(names, [undefined, undefined, undefined, undefined, undefined, undefined, undefined]);
	});
});
