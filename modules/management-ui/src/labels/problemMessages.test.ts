import { describe, expect, it } from 'vitest';

import { LABELLED_PROBLEM_CODES, type LabelledProblemCode } from './problemCodes.js';
import { DEFAULT_PROBLEM_MESSAGES } from './problemMessages.js';
import { DEFAULT_VOCABULARY, messageText, type Noun, type Vocabulary } from './vocabulary.js';

const MAXIMUM_MESSAGE_LENGTH = 220;

// Made-up words, so a result that still holds Usher's own nouns or a wrong article is caught.
const SAMPLE_VOCABULARY: Vocabulary = {
	category: { indefinite: 'a glimmet', plural: 'glimmets', singular: 'glimmet' },
	grant: { indefinite: 'a snork', plural: 'snorks', singular: 'snork' },
	holder: { indefinite: 'a tomp', plural: 'tomps', singular: 'tomp' },
	owner: { indefinite: 'an ulk', plural: 'ulks', singular: 'ulk' },
	platformAdministrator: { indefinite: 'a zorbitor', plural: 'zorbitors', singular: 'zorbitor' },
	resource: { indefinite: 'a zibber', plural: 'zibbers', singular: 'zibber' },
	role: { indefinite: 'a plunk', plural: 'plunks', singular: 'plunk' },
};

// Characters a message may not hold: template syntax, a placeholder, a dash, an exclamation mark or a curly quote.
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

// The default nouns, and Usher's bare "holder", which no rendered message may hold under the sample vocabulary.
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

const renderAll = (vocabulary: Vocabulary): [LabelledProblemCode, string][] =>
	(Object.keys(DEFAULT_PROBLEM_MESSAGES) as LabelledProblemCode[]).map((code) => [
		code,
		messageText(DEFAULT_PROBLEM_MESSAGES[code], vocabulary),
	]);

const wholeWordPattern = (word: string): RegExp => new RegExp(`\\b${word}\\b`, 'i');

const articleProblems = (text: string, vocabulary: Vocabulary): string[] =>
	(Object.values(vocabulary) as Noun[]).flatMap((noun) => {
		const expectedArticle = noun.indefinite.startsWith('an ') ? 'an' : 'a';
		const doubled = new RegExp(`\\b(a|an)\\s+(a|an)\\s+${noun.singular}\\b`, 'i').test(text)
			? [`a doubled article before ${noun.singular}`]
			: [];
		const wrong = [...text.matchAll(new RegExp(`\\b(a|an)\\s+${noun.singular}\\b`, 'gi'))]
			.filter((match) => match[1]?.toLowerCase() !== expectedArticle)
			.map(() => `a wrong article before ${noun.singular}`);
		const beforePlural = new RegExp(`\\b(a|an)\\s+${noun.plural}\\b`, 'i').test(text)
			? [`an article before the plural ${noun.plural}`]
			: [];
		return [...doubled, ...wrong, ...beforePlural];
	});

describe('the default problem messages', () => {
	it('has a message for every labelled problem code', () => {
		for (const code of LABELLED_PROBLEM_CODES) {
			expect(DEFAULT_PROBLEM_MESSAGES[code], code).toBeDefined();
		}
	});

	it('has no message for a code that is not labelled', () => {
		expect(Object.keys(DEFAULT_PROBLEM_MESSAGES).sort()).toEqual([...LABELLED_PROBLEM_CODES].sort());
	});

	it('renders every message as non-empty text of at most 220 characters under both vocabularies', () => {
		for (const vocabulary of [DEFAULT_VOCABULARY, SAMPLE_VOCABULARY]) {
			for (const [code, text] of renderAll(vocabulary)) {
				expect(text.trim(), code).not.toBe('');
				expect(text.length, code).toBeLessThanOrEqual(MAXIMUM_MESSAGE_LENGTH);
			}
		}
	});

	it('ends every rendered message with a full stop under both vocabularies', () => {
		for (const vocabulary of [DEFAULT_VOCABULARY, SAMPLE_VOCABULARY]) {
			for (const [code, text] of renderAll(vocabulary)) {
				expect(text.endsWith('.'), code).toBe(true);
			}
		}
	});

	it('keeps placeholders, dashes, exclamation marks and curly quotes out of every rendered message', () => {
		for (const vocabulary of [DEFAULT_VOCABULARY, SAMPLE_VOCABULARY]) {
			for (const [code, text] of renderAll(vocabulary)) {
				const found = FORBIDDEN_CHARACTERS.filter((character) => text.includes(character));
				expect(found, code).toEqual([]);
			}
		}
	});

	it('names none of the default nouns under the sample vocabulary', () => {
		for (const [code, text] of renderAll(SAMPLE_VOCABULARY)) {
			const found = DEFAULT_NOUN_WORDS.filter((word) => wholeWordPattern(word).test(text));
			expect(found, code).toEqual([]);
		}
	});

	it('never puts a wrong article before a substituted word under the sample vocabulary', () => {
		for (const [code, text] of renderAll(SAMPLE_VOCABULARY)) {
			expect(articleProblems(text, SAMPLE_VOCABULARY), code).toEqual([]);
		}
	});
});
