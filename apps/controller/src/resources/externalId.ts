import type { ExternalIdRule, ExternalIdRuleDetail } from './types.js';

/** The longest an externalId may be, in characters, a character outside the Basic Multilingual Plane counting once. */
export const EXTERNAL_ID_MAXIMUM_LENGTH = 128;

/**
 * The text a search application reads as an instruction in a filter value rather than as itself: a
 * wildcard, a missing-field marker and a saved-set reference, as usher-types lists them, so a
 * payload naming a resource by its externalId never filters by anything else.
 */
export const FILTER_MARKERS: readonly string[] = Object.freeze(['*', '__missing__', 'set_id:']);

// The default set's characters, any of them anywhere but first.
const DEFAULT_CHARACTER = /^[A-Za-z0-9._-]$/u;

// The default set's first character: a letter or a digit.
const DEFAULT_FIRST_CHARACTER = /^[A-Za-z0-9]$/u;

/**
 * Every form rule broken by an externalId, in this order: empty; not in Unicode normalization
 * form C; longer than {@link EXTERNAL_ID_MAXIMUM_LENGTH} characters; a first character other than an
 * ASCII letter or digit; a character outside ASCII letters, digits, dots, underscores and hyphens;
 * `__proto__`; and holding a {@link FILTER_MARKERS filter marker}.
 *
 * @param externalId the externalId sent.
 * @returns the rules broken, none for an externalId keeping every rule.
 */
export const externalIdRulesBroken = (externalId: string): readonly ExternalIdRuleDetail[] => {
	const characters = [...externalId];
	const [first] = characters;
	const broken: readonly (ExternalIdRuleDetail | false)[] = [
		characters.length === 0 && 'empty',
		externalId.normalize('NFC') !== externalId && 'normalization',
		characters.length > EXTERNAL_ID_MAXIMUM_LENGTH && 'length',
		first !== undefined && !DEFAULT_FIRST_CHARACTER.test(first) && 'firstCharacter',
		characters.some((character) => !DEFAULT_CHARACTER.test(character)) && 'characters',
		externalId === '__proto__' && 'prototypeName',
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
 * normalization form C; it holds from 1 to {@link EXTERNAL_ID_MAXIMUM_LENGTH} characters; it starts
 * with a letter or a digit and holds letters, digits, dots, underscores and hyphens alone, each from
 * ASCII, so it is never `__proto__`; and it holds no {@link FILTER_MARKERS filter marker}.
 *
 * @param externalId the externalId sent.
 * @returns the rule broken, or `undefined` for an externalId keeping every rule.
 */
export const externalIdRuleBroken = (externalId: string): ExternalIdRule | undefined => {
	const [first] = externalIdRulesBroken(externalId);
	return first === undefined ? undefined : COARSE_RULE[first];
};
