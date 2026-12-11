/** The shortest a serving report's code may be, in characters. */
export const SERVING_REPORT_CODE_MINIMUM_LENGTH = 1;

/** The longest a serving report's code may be, in characters. */
export const SERVING_REPORT_CODE_MAXIMUM_LENGTH = 64;

/** The longest a serving report's detail may be, in code points. */
export const SERVING_REPORT_DETAIL_MAXIMUM_LENGTH = 256;

// A camelCase identifier: a lowercase ASCII letter, then ASCII letters and digits.
const CODE_FORM = /^[a-z][A-Za-z0-9]*$/u;

// Unicode category Cc: the C0 controls, DEL and the C1 controls.
const CONTROL_CHARACTER = /\p{Cc}/u;

/** The rule a serving report's code breaks: its length, or its characters. */
export type ServingReportCodeRule = 'characters' | 'length';

/** The rule a serving report's detail breaks: its length, its normalization form, or its characters. */
export type ServingReportDetailRule = 'characters' | 'length' | 'normalization';

/**
 * The rule a code breaks: a code is a camelCase identifier of 1 to 64 characters, a lowercase letter
 * first and letters and digits after it.
 *
 * @param code the code as sent.
 * @returns the rule broken, or `undefined` when it keeps them all.
 */
export const codeRuleBroken = (code: string): ServingReportCodeRule | undefined => {
	if (code.length < SERVING_REPORT_CODE_MINIMUM_LENGTH || code.length > SERVING_REPORT_CODE_MAXIMUM_LENGTH) {
		return 'length';
	}
	return CODE_FORM.test(code) ? undefined : 'characters';
};

/**
 * The rule a detail breaks: a detail is plain text of at most 256 code points, an astral character
 * counting once, in Unicode normalization form C as sent rather than normalized, holding no control
 * character (Unicode category Cc) and no unpaired surrogate.
 *
 * @param detail the detail as sent.
 * @returns the rule broken, or `undefined` when it keeps them all.
 */
export const detailRuleBroken = (detail: string): ServingReportDetailRule | undefined => {
	if (!detail.isWellFormed() || CONTROL_CHARACTER.test(detail)) {
		return 'characters';
	}
	if (detail.normalize('NFC') !== detail) {
		return 'normalization';
	}
	return [...detail].length > SERVING_REPORT_DETAIL_MAXIMUM_LENGTH ? 'length' : undefined;
};
