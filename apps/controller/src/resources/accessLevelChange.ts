import type { Problem } from '../http/index.js';
import { RESOURCE_PROBLEMS } from './resourceProblems.js';
import type { AccessLevel } from './types.js';

/**
 * How a change moves who can reach a resource, by its access level or by whether its curators reach
 * its staged records: not at all, to fewer, or to more.
 */
export type AccessLevelChange = 'kept' | 'narrowed' | 'widened';

// How narrowly each access level opens a resource: `open` to everyone, the anonymous visitor
// included, `registered` to every signed-in principal, and `grant` to the holders of a grant alone.
const NARROWNESS: Readonly<Record<AccessLevel, number>> = Object.freeze({
	grant: 2,
	open: 0,
	registered: 1,
});

/**
 * How moving a resource from one access level to another changes who can reach it. Narrowing runs
 * `open`, `registered`, `grant`, either one step or both; the reverse is widening. The one place this
 * rule is written.
 *
 * @param current the access level it holds.
 * @param next the access level the change names.
 */
export const accessLevelChange = (current: AccessLevel, next: AccessLevel): AccessLevelChange => {
	if (NARROWNESS[next] === NARROWNESS[current]) {
		return 'kept';
	}
	return NARROWNESS[next] > NARROWNESS[current] ? 'narrowed' : 'widened';
};

/**
 * How moving whether a resource's curators reach its staged records changes who can reach them:
 * turning it on widens, turning it off narrows, and sending the value held keeps it.
 *
 * @param current whether they reach them now.
 * @param next whether the change names them reaching them.
 */
export const curatorsReachChange = (current: boolean, next: boolean): AccessLevelChange => {
	if (current === next) {
		return 'kept';
	}
	return next ? 'widened' : 'narrowed';
};

/**
 * The refusal of a change this operation may not make: a widening, of the access level or of the
 * curators' reach, which needs someone else to confirm it. A change narrowing or keeping either earns
 * none.
 *
 * @param change how the change moves the access level, or the curators' reach.
 */
export const accessLevelChangeRefusal = (change: AccessLevelChange): Problem | undefined =>
	change === 'widened' ? RESOURCE_PROBLEMS.wideningNeedsConfirmation : undefined;
