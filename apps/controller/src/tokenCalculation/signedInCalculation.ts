import type { GrantRules } from '../settings/index.js';
import { grantEntries } from './grantEntries.js';
import { calculationOf } from './heldEntries.js';
import { grantRuleConferrals, ruleEntries } from './ruleCalculation.js';
import type { Calculation, PrincipalPolicy } from './types.js';

/**
 * Calculates what a signed-in principal holds for one audience at the instant their token is issued,
 * from one read of the store, through the rules and the recorded grants reaching them, unioned per
 * resource and category.
 *
 * Through the rules: the `everyone` and `signedIn` entries of the grant rules, each conferring its record
 * actions on each global category it names, of every resource the audience serves at the entry's access
 * level; a category the store does not hold is conferred on nobody. Where
 * several entries reach one resource, their actions are unioned. Each recipient conferring an entry is
 * named once, in the order the rules are stored; an entry conferring nothing is not named.
 *
 * Through the recorded grants: each grant kept, where the principal's latest decision on it accepts it
 * and it expires after the second the token is issued in, or never, confers under its record category
 * what its role carries as read that the decision accepted, of the actions payload version 1 lists for
 * artifacts, records and revisions, each under its entity. A control-plane role confers nothing, nor
 * does a grant naming no record category, but for a person's own owner grant, which confers count, view
 * and export on its resource's staged records, `global.unmarked`; a grant naming `global.unmarked` is
 * otherwise a curator's, drawn on only where its resource lets its curators reach the staged records, and
 * confers nothing, and is not counted, elsewhere or in any other role; a grant naming a field category is
 * left out entirely.
 * Every grant drawn on is counted in `grantCount`, a rule never, and the earliest of their expiries,
 * rounded down to the whole second, is `earliestGrantExpiry`.
 *
 * A suppressed resource is held by nobody and stays served; a retired one is neither held nor served,
 * and a resource the audience does not serve is reached through nothing. Beside what is held, the
 * offerings: every concrete global category, every held resource's own categories, and every resource
 * the audience serves that is not retired.
 *
 * @param policy the audience's served resources, the global categories and the grants reaching the
 *   principal, as one read gave them.
 * @param conferring the grant rules the store holds, and the instant the token is issued, in whole
 *   seconds since the Unix epoch.
 */
export const signedInCalculation = (
	policy: PrincipalPolicy,
	{ grantRules, issuedAt }: { grantRules: GrantRules; issuedAt: number },
): Calculation => {
	const ruled = ruleEntries(policy, grantRuleConferrals(grantRules, ['everyone', 'signedIn']));
	const granted = grantEntries(policy.served, policy.grants, issuedAt);
	return calculationOf(policy, [...ruled.entries, ...granted.entries], {
		...(granted.earliestExpiry === undefined ? {} : { earliestGrantExpiry: granted.earliestExpiry }),
		grantCount: granted.grantCount,
		rules: ruled.rules,
	});
};
