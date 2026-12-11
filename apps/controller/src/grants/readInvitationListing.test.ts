import assert from 'node:assert/strict';
import { suite, test } from 'node:test';

import type { Principal, QueryParameters } from '../managementApi/index.js';
import { cursorAfterInvitation } from './invitationCursor.js';
import { GRANT_PAGE_DEFAULT, GRANT_PAGE_MAXIMUM } from './readGrantListing.js';
import { readInvitationListing } from './readInvitationListing.js';

const PERSON: Principal = Object.freeze({
	administrator: false,
	firstUser: false,
	subject: 'subject-ana',
	tokenLifetimeSeconds: 3600,
	type: 'human',
});

const PLACE = { id: '6b1f3c2e-8a4d-4f7b-9c1e-2d3a4b5c6d7e', invitedAt: '2026-12-11T15:04:05.123456Z' };

const read = (query: QueryParameters) => readInvitationListing({ principal: PERSON, query });

const outcomeOf = (reading: ReturnType<typeof read>): unknown =>
	reading.kind === 'refused' ? [reading.problem.status, reading.problem.code] : reading.input;

suite("reading an invitation listing's query", () => {
	test("reads no query as the first page of a grant listing's default size, and a cursor and a size as sent, a larger size answered with the largest a page holds", () => {
		assert.deepEqual(
			[
				read([]),
				read([
					['cursor', cursorAfterInvitation(PLACE)],
					['limit', String(GRANT_PAGE_MAXIMUM + 1)],
				]),
			].map(outcomeOf),
			[
				{ after: undefined, limit: GRANT_PAGE_DEFAULT },
				{ after: PLACE, limit: GRANT_PAGE_MAXIMUM },
			],
		);
	});

	test('refuses a parameter not taken, including the one withholding revoked grants, a cursor no invitation listing wrote, a size that is no whole number, and a size below 1', () => {
		assert.deepEqual(
			[
				read([['includeRevoked', 'true']]),
				read([['cursor', 'not-a-cursor']]),
				read([['limit', '1.5']]),
				read([['limit', '0']]),
			].map(outcomeOf),
			[
				[400, 'unreadableQuery'],
				[400, 'unreadableQuery'],
				[400, 'unreadableQuery'],
				[422, 'pageSizeTooSmall'],
			],
		);
	});
});
