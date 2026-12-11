import {
	DEFAULT_CHARACTERS,
	DEFAULT_FIRST_CHARACTERS,
	EXTERNAL_ID_MINIMUM_LENGTH,
	FILTER_MARKERS,
	PROTOTYPE_NAME,
} from './externalId.js';
import { DESCRIPTION_MAXIMUM_LENGTH, DISPLAY_NAME_MAXIMUM_LENGTH } from './resourceProblems.js';
import type { ResourceValueRules } from './types.js';

/**
 * The rules a resource's externalId, display name and description keep, as the Management API answers
 * them to a form checking a value before sending it. Each member is the constant registration and
 * update enforce, so the answer cannot drift from them: no limit or character is written out here,
 * except that the externalId's maximum length is the instance's `externalIdMaximumLength` setting,
 * passed in as `maximumLength`, which the answer reports as it stands when asked. Every length counts
 * Unicode code points once the text is normalized to NFC, and the ranges are inclusive, each bound one
 * code point. Frozen, nested lists included, so no reader can alter what another reads.
 *
 * @param maximumLength the instance's `externalIdMaximumLength` setting: the longest externalId kept.
 */
export const resourceValueRules = (maximumLength: number): ResourceValueRules =>
	Object.freeze({
		description: Object.freeze({ maximumLength: DESCRIPTION_MAXIMUM_LENGTH }),
		displayName: Object.freeze({ blankRefused: true, maximumLength: DISPLAY_NAME_MAXIMUM_LENGTH }),
		externalId: Object.freeze({
			characters: DEFAULT_CHARACTERS,
			firstCharacters: DEFAULT_FIRST_CHARACTERS,
			maximumLength,
			minimumLength: EXTERNAL_ID_MINIMUM_LENGTH,
			nfcRequired: true,
			refusedSubstrings: FILTER_MARKERS,
			refusedValues: Object.freeze([PROTOTYPE_NAME]),
			uniqueIgnoringLetterCase: true,
		}),
	});
