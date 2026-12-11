import type { ResourceDetailNameRule } from './types.js';

/**
 * The longest a resource detail's name may be, in characters, a character outside the Basic Multilingual Plane
 * counting once: the limit an externalId holds, the other identifier-like name a resource carries.
 */
export const RESOURCE_DETAIL_NAME_MAXIMUM_LENGTH = 128;

// A name's form: a letter, then letters, digits or underscores, each from ASCII.
const NAME_FORM = /^[A-Za-z][A-Za-z0-9_]*$/u;

/**
 * The first rule of its form a resource detail's name breaks, judged in this order: it holds from 1 to
 * {@link RESOURCE_DETAIL_NAME_MAXIMUM_LENGTH} characters; and it starts with a letter and holds letters, digits
 * and underscores alone, each from ASCII, so it is never `__proto__`, which would be a key of the `details` object
 * every consumer reads, and never a path or a name needing quotes.
 *
 * @param name the name sent.
 * @returns the rule broken, or `undefined` for a name keeping every rule.
 */
export const resourceDetailNameRuleBroken = (name: string): ResourceDetailNameRule | undefined => {
	const length = [...name].length;
	if (length === 0 || length > RESOURCE_DETAIL_NAME_MAXIMUM_LENGTH) {
		return 'length';
	}
	return NAME_FORM.test(name) ? undefined : 'characters';
};
