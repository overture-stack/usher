import assert from 'node:assert/strict';
import { suite, test } from 'node:test';

import { WIDENING_LAPSE_DAYS } from './wideningRequest.js';
import { wideningRequestView } from './wideningRequestView.js';
import type { ViewedWideningRequest } from './types.js';

const NOW = Date.UTC(2026, 10, 12, 12, 0, 0);

const DAY_MS = 86_400_000;

const REQUESTED_AT = new Date(NOW - 60_000);

const PENDING: ViewedWideningRequest = {
	accessLevel: { after: 'open', before: 'registered' },
	closedAt: null,
	id: '0c2d4e6f-1a3b-4c5d-8e9f-0a1b2c3d4e5f',
	outcome: null,
	requestedAt: REQUESTED_AT,
	requestedBySubject: 'subject-owner',
	resource: 'STUDY-R1',
	widensCuratorsReachStagedRecords: false,
};

const LAPSES_AT = '2026-11-26T11:59:00.000Z';

const view = (
	request: ViewedWideningRequest,
	{ askerLostStanding = false, now = NOW }: { askerLostStanding?: boolean; now?: number } = {},
): unknown => wideningRequestView(request, { askerLostStanding, now });

const stateOf = (value: unknown): unknown =>
	typeof value === 'object' && value !== null ? Reflect.get(value, 'state') : undefined;

suite('a widening request as an answer shows it', () => {
	test('shows every member of a pending widening, its pairs of values, its asker by subject, and each instant in UTC with Z', () => {
		assert.deepEqual(view(PENDING), {
			accessLevel: { after: 'open', before: 'registered' },
			closedAt: null,
			curatorsReachStagedRecords: null,
			id: '0c2d4e6f-1a3b-4c5d-8e9f-0a1b2c3d4e5f',
			kind: 'wideningRequest',
			lapsesAt: LAPSES_AT,
			requestedAt: '2026-11-12T11:59:00.000Z',
			requestedBy: { subject: 'subject-owner' },
			resource: 'STUDY-R1',
			state: 'pending',
		});
	});

	test('shows a widening of whether the curators reach the staged records as the pair off and on', () => {
		const curators = view({ ...PENDING, accessLevel: null, widensCuratorsReachStagedRecords: true });

		assert.deepEqual(
			['accessLevel', 'curatorsReachStagedRecords'].map((name) =>
				typeof curators === 'object' && curators !== null ? Reflect.get(curators, name) : undefined,
			),
			[null, { after: true, before: false }],
		);
	});

	test('shows both pairs together when one request widens the access level and the curators reach', () => {
		const both = view({ ...PENDING, widensCuratorsReachStagedRecords: true });

		assert.deepEqual(
			['accessLevel', 'curatorsReachStagedRecords'].map((name) =>
				typeof both === 'object' && both !== null ? Reflect.get(both, name) : undefined,
			),
			[
				{ after: 'open', before: 'registered' },
				{ after: true, before: false },
			],
		);
	});

	test('is pending before its lapse, however long it has waited', () => {
		assert.equal(
			stateOf(view(PENDING, { now: REQUESTED_AT.getTime() + WIDENING_LAPSE_DAYS * DAY_MS - 1 })),
			'pending',
		);
	});

	test('is lapsed from its lapse on, exactly at the days it waits, and stays lapsed after', () => {
		const lapse = REQUESTED_AT.getTime() + WIDENING_LAPSE_DAYS * DAY_MS;

		assert.deepEqual(
			[lapse - 1, lapse, lapse + DAY_MS].map((now) => stateOf(view(PENDING, { now }))),
			['pending', 'lapsed', 'lapsed'],
		);
	});

	test('is askerLostStanding before its lapse when the caller says the asker lost standing, and lapsed rather once lapsed', () => {
		const lapse = REQUESTED_AT.getTime() + WIDENING_LAPSE_DAYS * DAY_MS;

		assert.deepEqual(
			[view(PENDING, { askerLostStanding: true }), view(PENDING, { askerLostStanding: true, now: lapse })].map(
				stateOf,
			),
			['askerLostStanding', 'lapsed'],
		);
	});

	test('is the outcome it closed with, whatever the instant, and shows when it closed', () => {
		const closed: ViewedWideningRequest = {
			...PENDING,
			closedAt: new Date(NOW - 1000),
			outcome: 'superseded',
		};

		assert.deepEqual(
			[view(closed), view(closed, { askerLostStanding: true, now: NOW + 100 * DAY_MS })].map((answer) =>
				typeof answer === 'object' && answer !== null
					? [Reflect.get(answer, 'state'), Reflect.get(answer, 'closedAt')]
					: undefined,
			),
			[
				['superseded', '2026-11-12T11:59:59.000Z'],
				['superseded', '2026-11-12T11:59:59.000Z'],
			],
		);
	});
});
