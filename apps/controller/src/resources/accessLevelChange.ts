import type { Problem } from '../http/index.js';
import { RESOURCE_PROBLEMS } from './resourceProblems.js';
import type { AccessLevel } from './types.js';

/** How a change moves a resource's access level: not at all, to a narrower level, or to a wider one. */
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
 * The refusal of an access level change this operation may not make: a widening, which needs someone
 * else to confirm it. A change narrowing the level or keeping it earns none.
 *
 * @param change how the change moves the access level.
 */
export const accessLevelChangeRefusal = (change: AccessLevelChange): Problem | undefined =>
	change === 'widened' ? RESOURCE_PROBLEMS.wideningNeedsConfirmation : undefined;
