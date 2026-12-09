import type { Problem } from '../http/index.js';
import { DESCRIPTION_MAXIMUM_LENGTH, DISPLAY_NAME_MAXIMUM_LENGTH, RESOURCE_PROBLEMS } from './resourceProblems.js';
import type { AccessLevel } from './types.js';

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

/**
 * The refusal of a display name breaking a rule of a resource's details, or `undefined` for one that
 * breaks none. A name is blank when it holds nothing once trimmed, and `null` is blank. Registering a
 * resource and updating one apply it alike.
 *
 * @param displayName the display name, `null` for one cleared.
 */
export const displayNameProblem = (displayName: string | null): Problem | undefined => {
	if (displayName === null || displayName.trim() === '') {
		return RESOURCE_PROBLEMS.displayNameBlank;
	}
	return charactersOnceNormalized(displayName) > DISPLAY_NAME_MAXIMUM_LENGTH
		? RESOURCE_PROBLEMS.displayNameTooLong
		: undefined;
};

/**
 * The refusal of a description breaking a rule of a resource's details, or `undefined` for one that
 * breaks none. Registering a resource and updating one apply it alike.
 *
 * @param description the description.
 */
export const descriptionProblem = (description: string): Problem | undefined =>
	charactersOnceNormalized(description) > DESCRIPTION_MAXIMUM_LENGTH
		? RESOURCE_PROBLEMS.descriptionTooLong
		: undefined;
