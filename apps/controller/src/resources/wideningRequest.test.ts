import assert from 'node:assert/strict';
import { suite, test } from 'node:test';

import {
	askerStandingOf,
	mayConfirm,
	someoneElseCouldConfirm,
	WIDENING_LAPSE_DAYS,
	wideningLapsed,
} from './wideningRequest.js';

const DAY_MS = 86_400_000;

const ASKED_AT = new Date('2026-12-01T09:00:00.000Z');

const at = (offsetMs: number): Date => new Date(ASKED_AT.getTime() + offsetMs);

suite('lapsing of a pending widening request', () => {
	test('waits 14 days for a decision', () => {
		assert.equal(WIDENING_LAPSE_DAYS, 14);
	});

	test('has not lapsed at the instant it was asked', () => {
		assert.equal(wideningLapsed(ASKED_AT, at(0), 14), false);
	});

	test('lapses at 14 days exactly, not one millisecond before, and after it', () => {
		assert.deepEqual(
			[at(14 * DAY_MS - 1), at(14 * DAY_MS), at(15 * DAY_MS)].map((now) => wideningLapsed(ASKED_AT, now, 14)),
			[false, true, true],
		);
	});

	test('lapses at 1 day exactly, not one millisecond before, and after it', () => {
		assert.deepEqual(
			[at(DAY_MS - 1), at(DAY_MS), at(2 * DAY_MS)].map((now) => wideningLapsed(ASKED_AT, now, 1)),
			[false, true, true],
		);
	});
});

suite("the standing of a widening's asker", () => {
	test('gives a counted owner owner standing, whether or not also a platform administrator', () => {
		assert.deepEqual(
			[
				{ administrator: true, countedOwner: true },
				{ administrator: false, countedOwner: true },
			].map(askerStandingOf),
			['owner', 'owner'],
		);
	});

	test('gives a platform administrator who is not a counted owner administrator standing', () => {
		assert.equal(askerStandingOf({ administrator: true, countedOwner: false }), 'administrator');
	});

	test('gives neither role none standing, the asker having lost it', () => {
		assert.equal(askerStandingOf({ administrator: false, countedOwner: false }), 'none');
	});
});

suite('whether someone else could confirm a widening when it is asked for', () => {
	test('finds no one else when there is no other counted owner and no other administrator', () => {
		assert.equal(someoneElseCouldConfirm({ otherAdministrators: 0, otherCountedOwners: 0 }), false);
	});

	test('finds someone else when there is another counted owner, or another administrator, or both', () => {
		assert.deepEqual(
			[
				{ otherAdministrators: 0, otherCountedOwners: 1 },
				{ otherAdministrators: 1, otherCountedOwners: 0 },
				{ otherAdministrators: 2, otherCountedOwners: 3 },
			].map(someoneElseCouldConfirm),
			[true, true, true],
		);
	});
});

suite('whether a confirmer may confirm a widening at its decision', () => {
	const OWNER = { administrator: false, countedOwner: true };
	const ADMINISTRATOR = { administrator: true, countedOwner: false };
	const OWNER_AND_ADMINISTRATOR = { administrator: true, countedOwner: true };
	const NEITHER = { administrator: false, countedOwner: false };

	test('lets an owner asker be confirmed by a counted owner or a platform administrator, and refuses anyone else', () => {
		assert.deepEqual(
			[OWNER, ADMINISTRATOR, OWNER_AND_ADMINISTRATOR, NEITHER].map((confirmer) =>
				mayConfirm({ asker: 'owner', confirmer, resourceHasCountedOwner: true }),
			),
			[true, true, true, false],
		);
	});

	test('lets an administrator asker be confirmed by a counted owner where the resource has one, and refuses an administrator who is not an owner', () => {
		assert.deepEqual(
			[OWNER, ADMINISTRATOR, OWNER_AND_ADMINISTRATOR, NEITHER].map((confirmer) =>
				mayConfirm({ asker: 'administrator', confirmer, resourceHasCountedOwner: true }),
			),
			[true, false, true, false],
		);
	});

	test('lets an administrator asker be confirmed by a platform administrator where the resource has no counted owner, and refuses anyone else', () => {
		assert.deepEqual(
			[OWNER, ADMINISTRATOR, OWNER_AND_ADMINISTRATOR, NEITHER].map((confirmer) =>
				mayConfirm({ asker: 'administrator', confirmer, resourceHasCountedOwner: false }),
			),
			[false, true, true, false],
		);
	});
});
