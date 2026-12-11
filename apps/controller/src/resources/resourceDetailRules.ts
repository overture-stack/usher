import type { Problem } from '../http/index.js';
import { DESCRIPTION_MAXIMUM_LENGTH, DISPLAY_NAME_MAXIMUM_LENGTH, RESOURCE_PROBLEMS } from './resourceProblems.js';
import type { AccessLevel, DescriptionRule, DisplayNameRule } from './types.js';

/** The access levels a resource takes, by the names the API gives them. */
export const ACCESS_LEVELS: readonly AccessLevel[] = Object.freeze(['grant', 'open', 'registered']);

/**
 * The access level a string names, or `undefined` for any string other than `open`, `registered`
 * and `grant`, and for `null`. Registering a resource and updating one apply it alike.
 *
 * @param value the access level as sent.
 */
export const accessLevelNamed = (value: string | null): AccessLevel | undefined =>
	ACCESS_LEVELS.find((level) => level === value);

// Characters once normalized to NFC, a character outside the Basic Multilingual Plane counting once.
const charactersOnceNormalized = (text: string): number => [...text.normalize('NFC')].length;

// The refusal each rule of a display name answers.
const DISPLAY_NAME_PROBLEMS: Readonly<Record<DisplayNameRule, Problem>> = Object.freeze({
	blank: RESOURCE_PROBLEMS.displayNameBlank,
	tooLong: RESOURCE_PROBLEMS.displayNameTooLong,
});

// The refusal each rule of a description answers.
const DESCRIPTION_PROBLEMS: Readonly<Record<DescriptionRule, Problem>> = Object.freeze({
	tooLong: RESOURCE_PROBLEMS.descriptionTooLong,
});

/**
 * The rule of a resource's display name that a name breaks, or `undefined` for one that breaks none.
 * A name is blank when it holds nothing once trimmed, and `null` is blank. Registering a resource,
 * updating one and the EGO import apply it alike.
 *
 * @param displayName the display name, `null` for one cleared.
 */
export const displayNameRuleBroken = (displayName: string | null): DisplayNameRule | undefined => {
	if (displayName === null || displayName.trim() === '') {
		return 'blank';
	}
	return charactersOnceNormalized(displayName) > DISPLAY_NAME_MAXIMUM_LENGTH ? 'tooLong' : undefined;
};

/**
 * The rule of a resource's description that a description breaks, or `undefined` for one that
 * breaks none. Registering a resource, updating one and the EGO import apply it alike.
 *
 * @param description the description.
 */
export const descriptionRuleBroken = (description: string): DescriptionRule | undefined =>
	charactersOnceNormalized(description) > DESCRIPTION_MAXIMUM_LENGTH ? 'tooLong' : undefined;

/**
 * The refusal of a display name breaking a rule of a resource's details, or `undefined` for one that
 * breaks none. Registering a resource and updating one apply it alike.
 *
 * @param displayName the display name, `null` for one cleared.
 */
export const displayNameProblem = (displayName: string | null): Problem | undefined => {
	const rule = displayNameRuleBroken(displayName);
	return rule === undefined ? undefined : DISPLAY_NAME_PROBLEMS[rule];
};

/**
 * The refusal of a description breaking a rule of a resource's details, or `undefined` for one that
 * breaks none. Registering a resource and updating one apply it alike.
 *
 * @param description the description.
 */
export const descriptionProblem = (description: string): Problem | undefined => {
	const rule = descriptionRuleBroken(description);
	return rule === undefined ? undefined : DESCRIPTION_PROBLEMS[rule];
};
