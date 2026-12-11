import assert from 'node:assert/strict';
import { suite, test } from 'node:test';

import { EXTERNAL_ID_MAXIMUM_LENGTH, externalIdRuleBroken, externalIdRulesBroken } from './externalId.js';

// The platform's maximum, which the instance's maximum never passes.
const PLATFORM_MAXIMUM = 128;

suite("an externalId's form", () => {
	test('keeps every rule with ASCII letters, digits, dots, underscores and hyphens, starting with a letter or a digit', () => {
		const kept = ['STUDY-A1', 'study.c_4', '7up', 'a', 'A'.repeat(128)];

		assert.deepEqual(
			kept.map((externalId) => externalIdRuleBroken(externalId, PLATFORM_MAXIMUM)),
			kept.map(() => undefined),
		);
	});

	test('breaks the normalization rule when not in Unicode normalization form C, before any other', () => {
		assert.equal(externalIdRuleBroken('ÉTUDE', PLATFORM_MAXIMUM), 'normalization');
		assert.equal(externalIdRuleBroken(`é${'x'.repeat(200)}`, PLATFORM_MAXIMUM), 'normalization');
	});

	test('breaks the length rule when empty or longer than 128 characters, counting a character beyond the Basic Multilingual Plane once', () => {
		assert.equal(EXTERNAL_ID_MAXIMUM_LENGTH, 128);
		assert.equal(externalIdRuleBroken('', PLATFORM_MAXIMUM), 'length');
		assert.equal(externalIdRuleBroken('A'.repeat(129), PLATFORM_MAXIMUM), 'length');
		assert.equal(externalIdRuleBroken('\u{1F600}'.repeat(128), PLATFORM_MAXIMUM), 'characters');
		assert.equal(externalIdRuleBroken('\u{1F600}'.repeat(129), PLATFORM_MAXIMUM), 'length');
	});

	test('judges the length rule against the maximum given: 36 keeps 36 characters and breaks from 37', () => {
		assert.equal(externalIdRuleBroken('A'.repeat(36), 36), undefined);
		assert.equal(externalIdRuleBroken('A'.repeat(37), 36), 'length');
		assert.equal(externalIdRuleBroken('A'.repeat(128), 36), 'length');
		assert.equal(externalIdRuleBroken('\u{1F600}'.repeat(36), 36), 'characters');
		assert.equal(externalIdRuleBroken('\u{1F600}'.repeat(37), 36), 'length');
		assert.deepEqual(externalIdRulesBroken(`-${'a'.repeat(36)}`, 36), ['length', 'firstCharacter']);
	});

	test('breaks the character rule for a first character other than a letter or a digit, or any character beyond the default set', () => {
		const broken = [
			'-STUDY',
			'.STUDY',
			'_STUDY',
			'__proto__',
			'STUDY A1',
			'STUDY:A1',
			'STUDY*',
			'set_id:1',
			'ÉTUDE-1',
			'STUDY-ı',
			'STUDY/A1',
		];

		assert.deepEqual(
			broken.map((externalId) => externalIdRuleBroken(externalId, PLATFORM_MAXIMUM)),
			broken.map(() => 'characters'),
		);
	});

	test('breaks the filter marker rule for a missing-field marker held inside', () => {
		assert.equal(externalIdRuleBroken('A__missing__B', PLATFORM_MAXIMUM), 'filterMarker');
		assert.equal(externalIdRuleBroken('A__missing_B', PLATFORM_MAXIMUM), undefined);
	});

	test('lists every rule broken, in order: empty, normalization, length, first character, characters, prototype name, filter marker', () => {
		assert.deepEqual(externalIdRulesBroken('STUDY-A1', PLATFORM_MAXIMUM), []);
		assert.deepEqual(externalIdRulesBroken('', PLATFORM_MAXIMUM), ['empty']);
		assert.deepEqual(externalIdRulesBroken('e\u0301tude', PLATFORM_MAXIMUM), ['normalization', 'characters']);
		assert.deepEqual(externalIdRulesBroken(`-${'a'.repeat(128)}`, PLATFORM_MAXIMUM), ['length', 'firstCharacter']);
		assert.deepEqual(externalIdRulesBroken('__proto__', PLATFORM_MAXIMUM), ['firstCharacter', 'prototypeName']);
		assert.deepEqual(externalIdRulesBroken('__missing__', PLATFORM_MAXIMUM), ['firstCharacter', 'filterMarker']);
		assert.deepEqual(externalIdRulesBroken('STUDY*', PLATFORM_MAXIMUM), ['characters', 'filterMarker']);
		assert.deepEqual(externalIdRulesBroken('ÉTUDE A', PLATFORM_MAXIMUM), ['firstCharacter', 'characters']);
	});
});
