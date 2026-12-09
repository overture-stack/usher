import assert from 'node:assert/strict';
import { suite, test } from 'node:test';

import { RESOURCE_DETAIL_NAME_MAXIMUM_LENGTH, resourceDetailNameRuleBroken } from './resourceDetailName.js';

suite("a resource detail's name", () => {
	test('keeps its rules with a letter first, then ASCII letters, digits or underscores, up to 128 characters', () => {
		const kept = ['organization', 'funder', 'Program_2', 'a', 'a_', 'a'.repeat(128), 'Z9_z'];

		assert.deepEqual(
			kept.map(resourceDetailNameRuleBroken),
			kept.map(() => undefined),
		);
	});

	test('breaks the length rule when empty or longer than 128 characters, counting a character beyond the Basic Multilingual Plane once', () => {
		assert.equal(RESOURCE_DETAIL_NAME_MAXIMUM_LENGTH, 128);
		assert.equal(resourceDetailNameRuleBroken(''), 'length');
		assert.equal(resourceDetailNameRuleBroken('a'.repeat(129)), 'length');
		assert.equal(resourceDetailNameRuleBroken('\u{1F600}'.repeat(128)), 'characters');
		assert.equal(resourceDetailNameRuleBroken('\u{1F600}'.repeat(129)), 'length');
	});

	test('breaks the character rule for a first character other than a letter, or any character beyond letters, digits and underscores, so `__proto__` and a path are never a name', () => {
		const broken = [
			'__proto__',
			'_organization',
			'2nd_funder',
			'organization-name',
			'organization.name',
			'organization name',
			' organization',
			'organization\n',
			'organization\u0000',
			'organizationé',
			'étude',
			'ｏrganization',
			'a١',
			'constructor!',
		];

		assert.deepEqual(
			broken.map(resourceDetailNameRuleBroken),
			broken.map(() => 'characters'),
		);
	});

	test('keeps `constructor`, `prototype` and `toString` as plain names, since only `__proto__` could reach an object it keys and it breaks the first-character rule', () => {
		const names = ['constructor', 'prototype', 'toString', 'hasOwnProperty'];

		assert.deepEqual(
			names.map(resourceDetailNameRuleBroken),
			names.map(() => undefined),
		);
	});
});
