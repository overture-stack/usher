import assert from 'node:assert/strict';
import { suite, test } from 'node:test';

import fastCheck from 'fast-check';

import {
	DEFAULT_CHARACTERS,
	DEFAULT_FIRST_CHARACTERS,
	EXTERNAL_ID_MAXIMUM_LENGTH,
	EXTERNAL_ID_MINIMUM_LENGTH,
	externalIdRulesBroken,
	FILTER_MARKERS,
	PROTOTYPE_NAME,
} from './externalId.js';
import { descriptionRuleBroken, displayNameRuleBroken } from './resourceDetailRules.js';
import { DESCRIPTION_MAXIMUM_LENGTH, DISPLAY_NAME_MAXIMUM_LENGTH } from './resourceProblems.js';
import { resourceValueRules } from './resourceValueRules.js';
import type { CharacterRange, ResourceValueRules } from './types.js';

// The checker reads only the rules object it is given, never externalId.ts, so a value is judged by
// what the answer says. Each checker is a pure function of that object, which lets the teeth tests
// feed it an altered copy of the answer.

// The code points of a text once normalized to NFC, each counted once.
const lengthOnce = (text: string): number => [...text.normalize('NFC')].length;

// The code point a one-character text holds, `NaN` for none, so no bound compares equal to it.
const codePointOf = (text: string): number => text.codePointAt(0) ?? Number.NaN;

// Whether a character falls in one of the inclusive ranges.
const inRanges = (ranges: readonly CharacterRange[], character: string): boolean =>
	ranges.some(
		({ from, to }) => codePointOf(from) <= codePointOf(character) && codePointOf(character) <= codePointOf(to),
	);

// Whether the rules keep an externalId.
const acceptsExternalId = (rules: ResourceValueRules, externalId: string): boolean => {
	const { characters, firstCharacters, maximumLength, minimumLength, nfcRequired, refusedSubstrings, refusedValues } =
		rules.externalId;
	const codePoints = [...externalId];
	const [first] = codePoints;
	const length = lengthOnce(externalId);
	return (
		length >= minimumLength &&
		length <= maximumLength &&
		(!nfcRequired || externalId === externalId.normalize('NFC')) &&
		first !== undefined &&
		inRanges(firstCharacters, first) &&
		codePoints.every((character) => inRanges(characters, character)) &&
		!refusedSubstrings.some((substring) => externalId.includes(substring)) &&
		!refusedValues.includes(externalId)
	);
};

// Whether the rules keep a display name.
const acceptsDisplayName = (rules: ResourceValueRules, displayName: string): boolean =>
	!(rules.displayName.blankRefused && displayName.trim() === '') &&
	lengthOnce(displayName) <= rules.displayName.maximumLength;

// Whether the rules keep a description.
const acceptsDescription = (rules: ResourceValueRules, description: string): boolean =>
	lengthOnce(description) <= rules.description.maximumLength;

// The externalIds the rules and enforcement judge differently, enforcement at the cap given. Empty while they agree.
const externalIdDisagreements = (
	rules: ResourceValueRules,
	values: readonly string[],
	enforcedMaximumLength: number,
): readonly string[] =>
	values.filter(
		(value) =>
			acceptsExternalId(rules, value) !== (externalIdRulesBroken(value, enforcedMaximumLength).length === 0),
	);

// The display names the rules and enforcement judge differently. Empty while they agree.
const displayNameDisagreements = (rules: ResourceValueRules, values: readonly string[]): readonly string[] =>
	values.filter((value) => acceptsDisplayName(rules, value) !== (displayNameRuleBroken(value) === undefined));

// The descriptions the rules and enforcement judge differently. Empty while they agree.
const descriptionDisagreements = (rules: ResourceValueRules, values: readonly string[]): readonly string[] =>
	values.filter((value) => acceptsDescription(rules, value) !== (descriptionRuleBroken(value) === undefined));

// A code point's text: a lone surrogate by its code unit, every other by its code point.
const textOf = (code: number): string =>
	code >= 0xd800 && code <= 0xdfff ? String.fromCharCode(code) : String.fromCodePoint(code);

// Every code point from U+0000 through U+007F, alone, after an `a` and before one.
const ASCII_TEXTS = Array.from({ length: 0x80 }, (_, code) => textOf(code));
const ASCII_WITNESSES = ASCII_TEXTS.flatMap((character) => [character, `a${character}`, `${character}a`]);

const COMPOSED_E_ACUTE = '\u00e9';
const DECOMPOSED_E_ACUTE = 'e\u0301';
const NO_BREAK_SPACE = '\u00a0';
const IDEOGRAPHIC_SPACE = '\u3000';
const ZERO_WIDTH_SPACE = '\u200b';
const EMOJI = '\u{1f600}';

// The externalIds the teeth and the agreement tests judge: the empty one, the ASCII set alone, each
// length around the limit, every filter marker in and about a text, `__proto__`, and a text outside NFC
// with its NFC form.
const EXTERNAL_ID_WITNESSES = [
	'',
	...ASCII_WITNESSES,
	...[127, 128, 129].flatMap((length) => ['A'.repeat(length), 'a'.repeat(length)]),
	...FILTER_MARKERS.flatMap((marker) => [marker, `a${marker}b`, `${marker}a`, `a${marker}`]),
	PROTOTYPE_NAME,
	`a${PROTOTYPE_NAME}b`,
	`${DECOMPOSED_E_ACUTE}x`,
	`${COMPOSED_E_ACUTE}x`,
];

// The display names the tests judge: the empty and whitespace-only ones, each length around the limit,
// and a decomposed e-acute counting once.
const DISPLAY_NAME_WITNESSES = [
	'',
	' ',
	'\t \n',
	NO_BREAK_SPACE,
	IDEOGRAPHIC_SPACE,
	ZERO_WIDTH_SPACE,
	' a ',
	...[256, 257].flatMap((length) => [
		'a'.repeat(length),
		COMPOSED_E_ACUTE.repeat(length),
		DECOMPOSED_E_ACUTE.repeat(length),
		EMOJI.repeat(length),
	]),
];

// The descriptions the tests judge: each length around the limit, and a decomposed e-acute counting once.
const DESCRIPTION_WITNESSES = [
	'',
	...[4096, 4097].flatMap((length) => ['a'.repeat(length), DECOMPOSED_E_ACUTE.repeat(length), EMOJI.repeat(length)]),
];

// Texts near every rule's edge, drawn from allowed characters, refused ones, markers, `__proto__` and
// decomposed sequences.
const FRAGMENTS = [
	'a',
	'Z',
	'0',
	'9',
	'.',
	'-',
	'_',
	' ',
	'*',
	':',
	'__missing__',
	'set_id:',
	'__proto__',
	COMPOSED_E_ACUTE,
	DECOMPOSED_E_ACUTE,
	EMOJI,
	'\u0000',
	'\u03a9',
	'\u{10ffff}',
];
const NEAR_LIMIT = fastCheck.oneof(
	fastCheck.array(fastCheck.constantFrom(...FRAGMENTS), { maxLength: 20 }).map((pieces) => pieces.join('')),
	fastCheck
		.tuple(
			fastCheck.integer({ max: 135, min: 120 }),
			fastCheck.array(fastCheck.constantFrom(...FRAGMENTS), { maxLength: 3 }),
		)
		.map(([length, extra]) => 'a'.repeat(length) + extra.join('')),
	fastCheck
		.tuple(
			fastCheck.integer({ max: 262, min: 250 }),
			fastCheck.constantFrom('a', COMPOSED_E_ACUTE, DECOMPOSED_E_ACUTE, EMOJI),
		)
		.map(([count, character]) => character.repeat(count)),
	fastCheck
		.tuple(
			fastCheck.integer({ max: 4100, min: 4090 }),
			fastCheck.constantFrom('a', COMPOSED_E_ACUTE, DECOMPOSED_E_ACUTE),
		)
		.map(([count, character]) => character.repeat(count)),
);

// The answer with one member of its externalId changed.
const withExternalId = (
	rules: ResourceValueRules,
	changes: Partial<ResourceValueRules['externalId']>,
): ResourceValueRules => ({ ...rules, externalId: { ...rules.externalId, ...changes } });

// The answer with one member of its display name changed.
const withDisplayName = (
	rules: ResourceValueRules,
	changes: Partial<ResourceValueRules['displayName']>,
): ResourceValueRules => ({ ...rules, displayName: { ...rules.displayName, ...changes } });

// The answer with one member of its description changed.
const withDescription = (
	rules: ResourceValueRules,
	changes: Partial<ResourceValueRules['description']>,
): ResourceValueRules => ({ ...rules, description: { ...rules.description, ...changes } });

// The answer as published, pinned by value: the teeth are judged against this literal, so a change to the
// constants cannot move the base they alter. A change to the answer that this does not match fails the pin.
const PUBLISHED: ResourceValueRules = {
	description: { maximumLength: 4096 },
	displayName: { blankRefused: true, maximumLength: 256 },
	externalId: {
		characters: [
			{ from: '-', to: '-' },
			{ from: '.', to: '.' },
			{ from: '0', to: '9' },
			{ from: 'A', to: 'Z' },
			{ from: '_', to: '_' },
			{ from: 'a', to: 'z' },
		],
		firstCharacters: [
			{ from: '0', to: '9' },
			{ from: 'A', to: 'Z' },
			{ from: 'a', to: 'z' },
		],
		maximumLength: 128,
		minimumLength: 1,
		nfcRequired: true,
		refusedSubstrings: ['*', '__missing__', 'set_id:'],
		refusedValues: ['__proto__'],
		uniqueIgnoringLetterCase: true,
	},
};

// The caps the agreement suite runs at: the least, a cap an instance might set, and the platform's maximum.
const CAPS = [1, 36, EXTERNAL_ID_MAXIMUM_LENGTH];

CAPS.forEach((cap) =>
	suite(`the checker of the answer at a cap of ${cap}, against enforcement at that cap`, () => {
		const RULES = resourceValueRules(cap);

		test('agrees with enforcement over the externalId witnesses, the empty one included', () => {
			assert.deepEqual(externalIdDisagreements(RULES, EXTERNAL_ID_WITNESSES, cap), []);
		});

		test('agrees with enforcement for every code point from U+0000 to U+10FFFF, lone surrogates included, alone and beside an a', () => {
			const disagreements = Array.from({ length: 0x110000 }, (_, code) => textOf(code)).flatMap((character) =>
				externalIdDisagreements(RULES, [character, `a${character}`, `${character}a`], cap),
			);

			assert.deepEqual(disagreements, []);
		});

		test('agrees with enforcement for display names and descriptions of every witness', () => {
			assert.deepEqual(displayNameDisagreements(RULES, DISPLAY_NAME_WITNESSES), []);
			assert.deepEqual(descriptionDisagreements(RULES, DESCRIPTION_WITNESSES), []);
		});

		test('agrees with enforcement for generated texts near every limit, built from allowed, refused, marker and decomposed fragments', () => {
			fastCheck.assert(
				fastCheck.property(NEAR_LIMIT, (value) => {
					assert.equal(
						acceptsExternalId(RULES, value),
						externalIdRulesBroken(value, cap).length === 0,
						`externalId ${JSON.stringify(value)}`,
					);
					assert.equal(
						acceptsDisplayName(RULES, value),
						displayNameRuleBroken(value) === undefined,
						`displayName ${JSON.stringify(value)}`,
					);
					assert.equal(
						acceptsDescription(RULES, value),
						descriptionRuleBroken(value) === undefined,
						`description ${JSON.stringify(value)}`,
					);
				}),
				{ numRuns: 3000 },
			);
		});
	}),
);

suite('the drift guard has teeth: an altered answer disagrees with enforcement', () => {
	// Each range of the default character set, dropped in turn, is caught by the ASCII witnesses.
	PUBLISHED.externalId.characters.forEach((dropped) => {
		test(`dropping ${dropped.from} to ${dropped.to} from characters disagrees with enforcement`, () => {
			const altered = withExternalId(PUBLISHED, {
				characters: PUBLISHED.externalId.characters.filter((range) => range !== dropped),
			});

			assert.notDeepEqual(
				externalIdDisagreements(altered, EXTERNAL_ID_WITNESSES, EXTERNAL_ID_MAXIMUM_LENGTH),
				[],
			);
		});
	});

	PUBLISHED.externalId.firstCharacters.forEach((dropped) => {
		test(`dropping ${dropped.from} to ${dropped.to} from firstCharacters disagrees with enforcement`, () => {
			const altered = withExternalId(PUBLISHED, {
				firstCharacters: PUBLISHED.externalId.firstCharacters.filter((range) => range !== dropped),
			});

			assert.notDeepEqual(
				externalIdDisagreements(altered, EXTERNAL_ID_WITNESSES, EXTERNAL_ID_MAXIMUM_LENGTH),
				[],
			);
		});
	});

	test('an externalId maximumLength of 127 disagrees with enforcement at 128 characters', () => {
		const altered = withExternalId(PUBLISHED, { maximumLength: EXTERNAL_ID_MAXIMUM_LENGTH - 1 });

		assert.notDeepEqual(externalIdDisagreements(altered, EXTERNAL_ID_WITNESSES, EXTERNAL_ID_MAXIMUM_LENGTH), []);
	});

	test('an externalId maximumLength of 129 disagrees with enforcement at 129 characters', () => {
		const altered = withExternalId(PUBLISHED, { maximumLength: EXTERNAL_ID_MAXIMUM_LENGTH + 1 });

		assert.notDeepEqual(externalIdDisagreements(altered, EXTERNAL_ID_WITNESSES, EXTERNAL_ID_MAXIMUM_LENGTH), []);
	});

	test('an externalId minimumLength of 2 disagrees with enforcement at one character', () => {
		const altered = withExternalId(PUBLISHED, { minimumLength: EXTERNAL_ID_MINIMUM_LENGTH + 1 });

		assert.notDeepEqual(externalIdDisagreements(altered, EXTERNAL_ID_WITNESSES, EXTERNAL_ID_MAXIMUM_LENGTH), []);
	});

	// Not a tooth: an empty externalId has no first character, so the firstCharacters rule already
	// refuses it, and no witness of any length is judged differently at a minimum of 0. The minimum
	// bites from 2 up, as the test above shows, and at 1 the answer says what enforcement does.
	test('an externalId minimumLength of 0 changes no judgement, since the first-character rule already refuses the empty one', () => {
		const altered = withExternalId(PUBLISHED, { minimumLength: 0 });

		assert.deepEqual(externalIdDisagreements(altered, EXTERNAL_ID_WITNESSES, EXTERNAL_ID_MAXIMUM_LENGTH), []);
	});

	test('a displayName maximumLength of 255 disagrees with enforcement at 256 characters', () => {
		const altered = withDisplayName(PUBLISHED, { maximumLength: DISPLAY_NAME_MAXIMUM_LENGTH - 1 });

		assert.notDeepEqual(displayNameDisagreements(altered, DISPLAY_NAME_WITNESSES), []);
	});

	test('a displayName maximumLength of 257 disagrees with enforcement at 257 characters', () => {
		const altered = withDisplayName(PUBLISHED, { maximumLength: DISPLAY_NAME_MAXIMUM_LENGTH + 1 });

		assert.notDeepEqual(displayNameDisagreements(altered, DISPLAY_NAME_WITNESSES), []);
	});

	test('a displayName blankRefused of false disagrees with enforcement on the empty name', () => {
		const altered = withDisplayName(PUBLISHED, { blankRefused: false });

		assert.notDeepEqual(displayNameDisagreements(altered, DISPLAY_NAME_WITNESSES), []);
	});

	test('a description maximumLength of 4095 disagrees with enforcement at 4096 characters', () => {
		const altered = withDescription(PUBLISHED, { maximumLength: DESCRIPTION_MAXIMUM_LENGTH - 1 });

		assert.notDeepEqual(descriptionDisagreements(altered, DESCRIPTION_WITNESSES), []);
	});

	test('a description maximumLength of 4097 disagrees with enforcement at 4097 characters', () => {
		const altered = withDescription(PUBLISHED, { maximumLength: DESCRIPTION_MAXIMUM_LENGTH + 1 });

		assert.notDeepEqual(descriptionDisagreements(altered, DESCRIPTION_WITNESSES), []);
	});

	test('dropping the __missing__ filter marker from refusedSubstrings disagrees with enforcement inside a text', () => {
		const altered = withExternalId(PUBLISHED, {
			refusedSubstrings: PUBLISHED.externalId.refusedSubstrings.filter(
				(substring) => substring !== '__missing__',
			),
		});

		assert.notDeepEqual(externalIdDisagreements(altered, ['a__missing__b'], EXTERNAL_ID_MAXIMUM_LENGTH), []);
	});

	// Not teeth: under the default character set `*` and `set_id:` hold a character outside the set, so
	// the characters rule refuses every text holding them whether or not they are listed. The checker's
	// refusal of each listed substring is checked here; the literal pin in the test below is what holds
	// the list until the character set widens, at which point these become teeth.
	test('the checker refuses each listed refused substring inside a text, as the answer lists them', () => {
		PUBLISHED.externalId.refusedSubstrings.forEach((substring) => {
			assert.equal(acceptsExternalId(PUBLISHED, `a${substring}b`), false, substring);
		});
	});

	// Not teeth: no externalId holding only allowed characters can be refused as a whole value by
	// `__proto__`, since its leading underscore is outside the first characters. The checker's refusal
	// is checked here; the literal pin holds the value until the character set widens.
	test('the checker refuses each listed refused value as a whole, as the answer lists them', () => {
		PUBLISHED.externalId.refusedValues.forEach((value) => {
			assert.equal(acceptsExternalId(PUBLISHED, value), false, value);
		});
	});

	// Not teeth: every text outside NFC holds a non-ASCII code point, which the default character set
	// refuses, so `nfcRequired` changes no judgement while the set is the default. The checker's refusal
	// of a text not in NFC is checked here; the literal pin holds the flag until the set widens.
	test('the checker refuses a text not in NFC, whose NFC form it keeps', () => {
		const decomposed = `${DECOMPOSED_E_ACUTE}x`;

		assert.equal(acceptsExternalId(PUBLISHED, decomposed), false);
		assert.equal(acceptsExternalId(PUBLISHED, decomposed.normalize('NFC')), false);
		assert.equal(decomposed.normalize('NFC'), `${COMPOSED_E_ACUTE}x`);
	});
});

suite('the published answer', () => {
	const RESOURCE_VALUE_RULES = resourceValueRules(EXTERNAL_ID_MAXIMUM_LENGTH);

	test('is the literal answer the Management API publishes, pinned by value', () => {
		assert.deepEqual(RESOURCE_VALUE_RULES, PUBLISHED);
	});

	test("answers the instance's cap as the externalId's maximumLength, whatever it is", () => {
		assert.equal(resourceValueRules(1).externalId.maximumLength, 1);
		assert.equal(resourceValueRules(36).externalId.maximumLength, 36);
		assert.equal(resourceValueRules(36).externalId.minimumLength, EXTERNAL_ID_MINIMUM_LENGTH);
	});

	test('is built from the constants enforcement reads', () => {
		assert.deepEqual(RESOURCE_VALUE_RULES, {
			description: { maximumLength: DESCRIPTION_MAXIMUM_LENGTH },
			displayName: { blankRefused: true, maximumLength: DISPLAY_NAME_MAXIMUM_LENGTH },
			externalId: {
				characters: DEFAULT_CHARACTERS,
				firstCharacters: DEFAULT_FIRST_CHARACTERS,
				maximumLength: EXTERNAL_ID_MAXIMUM_LENGTH,
				minimumLength: EXTERNAL_ID_MINIMUM_LENGTH,
				nfcRequired: true,
				refusedSubstrings: FILTER_MARKERS,
				refusedValues: [PROTOTYPE_NAME],
				uniqueIgnoringLetterCase: true,
			},
		});
	});

	test('holds no mutable state: every object and list it holds is frozen', () => {
		const { externalId } = RESOURCE_VALUE_RULES;
		const frozen = [
			RESOURCE_VALUE_RULES,
			RESOURCE_VALUE_RULES.description,
			RESOURCE_VALUE_RULES.displayName,
			externalId,
			externalId.characters,
			externalId.firstCharacters,
			externalId.refusedSubstrings,
			externalId.refusedValues,
			...externalId.characters,
			...externalId.firstCharacters,
		];

		assert.deepEqual(
			frozen.map((value) => Object.isFrozen(value)),
			frozen.map(() => true),
		);
	});
});
