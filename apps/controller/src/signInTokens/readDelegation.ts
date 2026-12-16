import { REFUSED_SUBJECT_MAXIMUM_LENGTH } from '../eventLog/index.js';
import type { TokenClaims } from '../identityProvider/index.js';
import { isStorableText } from '../store/index.js';

/**
 * The most levels a sign-in token's `act` chain (RFC 8693's actor claim) may have for the audit trail
 * to record it. A longer chain is left out whole, never cut short, since a shortened chain would name
 * fewer parties than the token does.
 */
export const DELEGATION_CHAIN_MAXIMUM_LENGTH = 10;

/**
 * Who a sign-in token names as having asked for it, as far as the audit trail records them. Recorded
 * only: nothing reads it to decide anything.
 */
export interface Delegation {
	/** The token's `azp`, the client it was issued to, where that is a bounded non-empty string. */
	clientId?: string;

	/**
	 * The `sub` of each party named in the token's `act` claim, outermost first, where every level is
	 * well formed and the chain is within {@link DELEGATION_CHAIN_MAXIMUM_LENGTH} levels.
	 */
	delegationChain?: readonly string[];
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

// The same bound as a refused token's `refusedSubject`: a longer value is left out, never cut short.
// The text must also be text the store can hold, as `readNames` requires of a `sub`, since the audit
// write of a value it cannot hold fails and would break an exchange that should succeed.
const isBoundedName = (value: unknown): value is string =>
	typeof value === 'string' &&
	value.length > 0 &&
	value.length <= REFUSED_SUBJECT_MAXIMUM_LENGTH &&
	isStorableText(value);

// The `sub` of this level of an `act` chain and of every level nested in it, appended to the levels
// already collected, or undefined where any level is malformed or the chain passes its bound. A level
// absent ends the chain; a level that is present but not a plain object is malformed.
const partiesOf = (level: unknown, collected: readonly string[]): readonly string[] | undefined => {
	if (level === undefined) {
		return collected;
	}
	if (!isRecord(level) || !isBoundedName(level.sub) || collected.length >= DELEGATION_CHAIN_MAXIMUM_LENGTH) {
		return undefined;
	}
	return partiesOf(level.act, [...collected, level.sub]);
};

const chainOf = (claims: TokenClaims): readonly string[] | undefined =>
	claims.act === undefined ? undefined : partiesOf(claims.act, []);

/**
 * Reads who a sign-in token names as having asked for it. `clientId` is its `azp` where that is a
 * non-empty string of at most {@link REFUSED_SUBJECT_MAXIMUM_LENGTH} characters, the same bound a
 * refused token's subject has, and text the store can hold (`isStorableText`: no NUL, no lone
 * surrogate). `delegationChain` is the `sub` of each party named in its `act` claim, outermost first, where
 * `act` and every `act` nested in it (RFC 8693 § 4.1) is a plain object whose `sub` is a non-empty,
 * storable string within that bound, and the chain has at most {@link DELEGATION_CHAIN_MAXIMUM_LENGTH}
 * levels. A member whose value is missing, malformed, unstorable or past a bound is absent whole,
 * never cut short.
 *
 * The values are recorded in the audit trail alone. Access never changes with them.
 *
 * @param claims the claims of a token whose signature verified.
 */
export const delegationOf = (claims: TokenClaims): Delegation => {
	const { azp } = claims;
	const delegationChain = chainOf(claims);
	return {
		...(isBoundedName(azp) ? { clientId: azp } : {}),
		...(delegationChain === undefined ? {} : { delegationChain }),
	};
};
