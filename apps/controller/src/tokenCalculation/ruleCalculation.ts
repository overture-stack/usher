import type { CategoryName, RecordAction } from '@overture-stack/usher-types';

import type { GrantRuleRecipient, GrantRules } from '../settings/index.js';
import { calculationOf, type HeldEntry, nonEmpty, reachableOf } from './heldEntries.js';
import type { AudiencePolicy, BaseTier, Calculation, ConferringRule } from './types.js';

/** A grant rule conferring record actions on one global category of every resource at one base tier. */
export interface Conferral {
	/** The record actions it confers, in its order; none confers nothing. */
	actions: readonly RecordAction[];

	/** The global category it confers them on, as a payload names it. */
	category: CategoryName;

	/** The recipient the grant rule confers on. */
	rule: ConferringRule;

	/** The base tier of the resources it reaches. */
	tier: BaseTier;
}

/**
 * The conferrals the grant rules give the recipients named: each category of each resource of each entry
 * for one of them, under the entry's recipient and the resource's access level, in the order the rules
 * are stored.
 *
 * @param rules the grant rules, as the store holds them.
 * @param recipients the recipients whose entries are taken.
 */
export const grantRuleConferrals = (
	rules: GrantRules,
	recipients: readonly GrantRuleRecipient[],
): readonly Conferral[] =>
	rules
		.filter(({ to }) => recipients.includes(to))
		.flatMap(({ resources, to }) =>
			resources.flatMap(({ accessLevel, categories }) =>
				categories.map(({ actions, name }) => ({
					actions,
					category: name,
					rule: to,
					tier: accessLevel,
				})),
			),
		);

/** What the rules confer: their entries, and the rules conferring at least one. */
export interface RuleEntries {
	entries: readonly HeldEntry[];

	/** Each rule conferring an entry, once, in the order given. */
	rules: readonly ConferringRule[];
}

/**
 * The entries the rules given confer: each rule's record actions on the global category it names, of
 * every resource the audience serves at the rule's base tier, neither retired nor suppressed. A rule
 * naming a category the store does not hold confers nothing, as one conferring no actions or reaching
 * no resource does, and none of them is named. Each rule conferring an entry is named once, in the
 * order given.
 *
 * @param policy the audience's served resources, retired ones included, and the global categories, as
 *   one read gave them.
 * @param conferrals the rules, each with its actions, its category and the base tier it reaches, in the
 *   order they are named.
 */
export const ruleEntries = (
	{ globalCategories, served }: AudiencePolicy,
	conferrals: readonly Conferral[],
): RuleEntries => {
	const held = new Set(globalCategories.map((name): CategoryName => `global.${name}`));
	const conferring = conferrals.flatMap(({ actions, category, rule, tier }) => {
		const conferred = nonEmpty(actions);
		return conferred === undefined || !held.has(category) ? [] : [{ actions: conferred, category, rule, tier }];
	});
	const reached = reachableOf(served).flatMap((resource) =>
		conferring.filter(({ tier }) => tier === resource.baseTier).map((conferral) => ({ conferral, resource })),
	);
	return {
		entries: reached.map(({ conferral, resource }) => ({
			category: conferral.category,
			externalId: resource.externalId,
			permissions: { record: [...conferral.actions] },
		})),
		rules: conferring
			.map(({ rule }) => rule)
			.filter(
				(rule, index, named) =>
					named.indexOf(rule) === index && reached.some(({ conferral }) => conferral.rule === rule),
			),
	};
};

/**
 * Calculates what a principal holds for one audience through the rules given, from one read of the
 * store: each rule's record actions on the global category it names, of every resource the audience
 * serves at the rule's base tier, and nothing else; a rule naming a category the store does not hold
 * confers nothing. A suppressed resource is held by nobody and stays served; a
 * retired one is neither held nor served. Beside what is held, the offerings: every concrete global
 * category, every held resource's own categories, and every resource the audience serves. Each rule
 * conferring an entry on at least one resource is named once, in the order given; a rule conferring
 * no actions, or reaching no resource, confers nothing and is not named. No recorded grant is read,
 * so none is counted.
 *
 * @param policy the audience's served resources and the global categories, as one read gave them.
 * @param conferrals the rules, each with its actions, its category and the base tier it reaches, in the
 *   order they are named.
 */
export const ruleCalculation = (policy: AudiencePolicy, conferrals: readonly Conferral[]): Calculation => {
	const { entries, rules } = ruleEntries(policy, conferrals);
	return calculationOf(policy, entries, { grantCount: 0, rules });
};
