import type { AccessLevel } from '../resourceStanding/index.js';
import type { EgoImportConfiguration } from './types.js';

/** What reading a run's configuration gave: the configuration, or the rule it broke, which never quotes the value. */
export type ConfigurationReading = { kind: 'read'; value: EgoImportConfiguration } | { kind: 'refused'; rule: string };

const MEMBERS = 'accessLevel,allStudyPolicies,policyPrefixes';

const ACCESS_LEVELS: ReadonlySet<unknown> = new Set(['grant', 'open', 'registered']);

const isAccessLevel = (value: unknown): value is AccessLevel => ACCESS_LEVELS.has(value);

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

const isTextList = (value: unknown): value is readonly string[] =>
	Array.isArray(value) && value.every((entry) => typeof entry === 'string');

const repeats = (entries: readonly string[]): boolean => new Set(entries).size !== entries.length;

const refuse = (rule: string): ConfigurationReading => ({ kind: 'refused', rule });

/**
 * Reads a run's configuration from its request: an object holding `accessLevel`, the base tier each
 * resource registered by the run takes; `allStudyPolicies`, the names of EGO's policies granting every
 * study, each named once; and `policyPrefixes`, at least one prefix reading a resource's externalId
 * from a policy's name, none empty and none repeating another ignoring letter case, and no other
 * member. Each rule it breaks is named, and none quotes the value.
 *
 * @param value the configuration as the request holds it.
 */
export const readImportConfiguration = (value: unknown): ConfigurationReading => {
	if (!isRecord(value) || Object.keys(value).toSorted().join() !== MEMBERS) {
		return refuse('is not an object holding accessLevel, allStudyPolicies and policyPrefixes alone');
	}
	const { accessLevel, allStudyPolicies, policyPrefixes } = value;
	if (!isAccessLevel(accessLevel)) {
		return refuse('has an accessLevel that is not open, registered or grant');
	}
	if (!isTextList(policyPrefixes) || policyPrefixes.length === 0) {
		return refuse('has a policyPrefixes that is not a list of at least one string');
	}
	if (policyPrefixes.includes('')) {
		return refuse('has a policyPrefixes holding an empty prefix');
	}
	// A prefix differing from another only in letter case would read one policy's study twice.
	if (repeats(policyPrefixes.map((prefix) => prefix.toLowerCase()))) {
		return refuse('has a policyPrefixes holding a prefix that repeats another, ignoring letter case');
	}
	if (!isTextList(allStudyPolicies)) {
		return refuse('has an allStudyPolicies that is not a list of strings');
	}
	if (allStudyPolicies.includes('')) {
		return refuse('has an allStudyPolicies holding an empty policy name');
	}
	if (repeats(allStudyPolicies)) {
		return refuse('has an allStudyPolicies holding a policy name that repeats another');
	}
	return {
		kind: 'read',
		value: { accessLevel, allStudyPolicies, policyPrefixes },
	};
};
