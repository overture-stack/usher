import { describe, expect, it } from 'vitest';

import { DEFAULT_SCREEN_TEXT, SCREEN_LABEL_KEYS, type ScreenTextKey } from './screenText.js';
import { DEFAULT_VOCABULARY, messageText, type Vocabulary } from './vocabulary.js';

const MAXIMUM_SENTENCES_LENGTH = 220;
const MAXIMUM_LABEL_LENGTH = 40;

// Made-up words, so a result that still holds Usher's own nouns is caught.
const SAMPLE_VOCABULARY: Vocabulary = {
	category: { indefinite: 'a glimmet', plural: 'glimmets', singular: 'glimmet' },
	grant: { indefinite: 'a snork', plural: 'snorks', singular: 'snork' },
	holder: { indefinite: 'a tomp', plural: 'tomps', singular: 'tomp' },
	owner: { indefinite: 'an ulk', plural: 'ulks', singular: 'ulk' },
	platformAdministrator: { indefinite: 'a zorbitor', plural: 'zorbitors', singular: 'zorbitor' },
	resource: { indefinite: 'a zibber', plural: 'zibbers', singular: 'zibber' },
	role: { indefinite: 'a plunk', plural: 'plunks', singular: 'plunk' },
};

// Characters no text may hold: template syntax, a placeholder, a dash, an exclamation mark or a curly quote.
const FORBIDDEN_CHARACTERS = [
	'{',
	'}',
	'$',
	String.fromCharCode(0x2014),
	String.fromCharCode(0x2013),
	'!',
	String.fromCharCode(0x2018),
	String.fromCharCode(0x2019),
	String.fromCharCode(0x201c),
	String.fromCharCode(0x201d),
];

// The default nouns, and Usher's bare "holder", which no text may hold under the sample vocabulary.
const DEFAULT_NOUN_WORDS = [
	'administrator',
	'administrators',
	'categories',
	'category',
	'grant',
	'grants',
	'holder',
	'holders',
	'owner',
	'owners',
	'people',
	'person',
	'resource',
	'resources',
	'role',
	'roles',
];

const KEYS = Object.keys(DEFAULT_SCREEN_TEXT) as ScreenTextKey[];
const LABEL_KEYS: ReadonlySet<ScreenTextKey> = new Set(SCREEN_LABEL_KEYS);

const renderAll = (vocabulary: Vocabulary): [ScreenTextKey, string][] =>
	KEYS.map((key) => [key, messageText(DEFAULT_SCREEN_TEXT[key], vocabulary)]);

describe('the default screen text', () => {
	it('names only keys it has text for as labels', () => {
		expect(SCREEN_LABEL_KEYS.filter((key) => !KEYS.includes(key))).toEqual([]);
	});

	it('renders every label as a short phrase with no full stop, under both vocabularies', () => {
		for (const vocabulary of [DEFAULT_VOCABULARY, SAMPLE_VOCABULARY]) {
			for (const [key, text] of renderAll(vocabulary).filter(([key]) => LABEL_KEYS.has(key))) {
				expect(text.trim(), key).not.toBe('');
				expect(text.length, key).toBeLessThanOrEqual(MAXIMUM_LABEL_LENGTH);
				expect(text.endsWith('.'), key).toBe(false);
			}
		}
	});

	it('renders every other text as sentences of at most 220 characters ending in a full stop, under both vocabularies', () => {
		for (const vocabulary of [DEFAULT_VOCABULARY, SAMPLE_VOCABULARY]) {
			for (const [key, text] of renderAll(vocabulary).filter(([key]) => !LABEL_KEYS.has(key))) {
				expect(text.length, key).toBeLessThanOrEqual(MAXIMUM_SENTENCES_LENGTH);
				expect(text.endsWith('.'), key).toBe(true);
			}
		}
	});

	it('keeps placeholders, dashes, exclamation marks and curly quotes out of every text', () => {
		for (const vocabulary of [DEFAULT_VOCABULARY, SAMPLE_VOCABULARY]) {
			for (const [key, text] of renderAll(vocabulary)) {
				expect(
					FORBIDDEN_CHARACTERS.filter((character) => text.includes(character)),
					key,
				).toEqual([]);
			}
		}
	});

	it('names none of the default nouns under the sample vocabulary', () => {
		for (const [key, text] of renderAll(SAMPLE_VOCABULARY)) {
			const found = DEFAULT_NOUN_WORDS.filter((word) => new RegExp(`\\b${word}\\b`, 'i').test(text));
			expect(found, key).toEqual([]);
		}
	});

	it('restores a draft with the note the host interface promises, claiming nothing about the sign-in', () => {
		expect(messageText(DEFAULT_SCREEN_TEXT.draftRestored, DEFAULT_VOCABULARY)).toBe(
			'Your earlier entry has been restored. Review it and send it again.',
		);
	});
});
