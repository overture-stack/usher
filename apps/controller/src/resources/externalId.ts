import { EXTERNAL_ID_MAXIMUM_LENGTH } from '../externalIdMaximumLength.js';
import type { CharacterRange, ExternalIdRule, ExternalIdRuleDetail } from './types.js';

export { EXTERNAL_ID_MAXIMUM_LENGTH } from '../externalIdMaximumLength.js';

/** The shortest an externalId may be, in characters: one, so an empty externalId is refused. */
export const EXTERNAL_ID_MINIMUM_LENGTH = 1;

/**
 * The text a search application reads as an instruction in a filter value rather than as itself: a
 * wildcard, a missing-field marker and a saved-set reference, as usher-types lists them, so a
 * payload naming a resource by its externalId never filters by anything else.
 */
export const FILTER_MARKERS: readonly string[] = Object.freeze(['*', '__missing__', 'set_id:']);

/**
 * The name an externalId may not be: a key every object inherits from its prototype, so no resource
 * may be named by it.
 */
export const PROTOTYPE_NAME = '__proto__';

// An inclusive range of one code point through another, frozen.
const range = (from: string, to: string): CharacterRange => Object.freeze({ from, to });

/**
 * The characters the default set lets an externalId hold, anywhere in it: a hyphen, a dot, an ASCII
 * digit, an ASCII letter and an underscore, each range inclusive and listed in code-point order.
 */
export const DEFAULT_CHARACTERS: readonly CharacterRange[] = Object.freeze([
	range('-', '-'),
	range('.', '.'),
	range('0', '9'),
	range('A', 'Z'),
	range('_', '_'),
	range('a', 'z'),
]);

/**
 * The characters the default set lets an externalId start with: an ASCII digit or letter, each range
 * inclusive and listed in code-point order.
 */
export const DEFAULT_FIRST_CHARACTERS: readonly CharacterRange[] = Object.freeze([
	range('0', '9'),
	range('A', 'Z'),
	range('a', 'z'),
]);

// The code point a one-character text holds, `NaN` for none, so no bound compares equal to it.
const codePointOf = (text: string): number => text.codePointAt(0) ?? Number.NaN;

// Whether a character, one code point, falls in one of the inclusive ranges.
const inRanges = (ranges: readonly CharacterRange[], character: string): boolean => {
	const code = codePointOf(character);
	return ranges.some(({ from, to }) => codePointOf(from) <= code && code <= codePointOf(to));
};

/**
 * Every form rule broken by an externalId, in this order: empty; not in Unicode normalization
 * form C; longer than the instance's maximum length in characters; a first character other than an
 * ASCII letter or digit; a character outside ASCII letters, digits, dots, underscores and hyphens;
 * `__proto__`; and holding a {@link FILTER_MARKERS filter marker}.
 *
 * @param externalId the externalId sent.
 * @param maximumLength the instance's `externalIdMaximumLength` setting, at most
 *   {@link EXTERNAL_ID_MAXIMUM_LENGTH} characters.
 * @returns the rules broken, none for an externalId keeping every rule.
 */
export const externalIdRulesBroken = (externalId: string, maximumLength: number): readonly ExternalIdRuleDetail[] => {
	const characters = [...externalId];
	const [first] = characters;
	const broken: readonly (ExternalIdRuleDetail | false)[] = [
		characters.length < EXTERNAL_ID_MINIMUM_LENGTH && 'empty',
		externalId.normalize('NFC') !== externalId && 'normalization',
		characters.length > maximumLength && 'length',
		first !== undefined && !inRanges(DEFAULT_FIRST_CHARACTERS, first) && 'firstCharacter',
		characters.some((character) => !inRanges(DEFAULT_CHARACTERS, character)) && 'characters',
		externalId === PROTOTYPE_NAME && 'prototypeName',
		FILTER_MARKERS.some((marker) => externalId.includes(marker)) && 'filterMarker',
	];
	return broken.filter((rule): rule is ExternalIdRuleDetail => rule !== false);
};

// The coarse rule registration refuses with, for each finer rule.
const COARSE_RULE: Readonly<Record<ExternalIdRuleDetail, ExternalIdRule>> = Object.freeze({
	characters: 'characters',
	empty: 'length',
	filterMarker: 'filterMarker',
	firstCharacter: 'characters',
	length: 'length',
	normalization: 'normalization',
	prototypeName: 'characters',
});

/**
 * The first rule of its form an externalId breaks, judged in this order: it is in Unicode
 * normalization form C; it holds from 1 to the instance's maximum length in characters; it starts
 * with a letter or a digit and holds letters, digits, dots, underscores and hyphens alone, each from
 * ASCII, so it is never `__proto__`; and it holds no {@link FILTER_MARKERS filter marker}.
 *
 * @param externalId the externalId sent.
 * @param maximumLength the instance's `externalIdMaximumLength` setting, at most
 *   {@link EXTERNAL_ID_MAXIMUM_LENGTH} characters.
 * @returns the rule broken, or `undefined` for an externalId keeping every rule.
 */
export const externalIdRuleBroken = (externalId: string, maximumLength: number): ExternalIdRule | undefined => {
	const [first] = externalIdRulesBroken(externalId, maximumLength);
	return first === undefined ? undefined : COARSE_RULE[first];
};
