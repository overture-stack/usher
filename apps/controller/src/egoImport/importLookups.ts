import { holdingsOf, indexOf, membersOf, reasonBeforeSeeking } from './members.js';
import { readPolicies, sortedText } from './readPolicies.js';
import { addressKey, isAddressShaped } from './resolveMember.js';
import { readStudies } from './studies.js';
import type { EgoExport, EgoImportConfiguration, EgoUser } from './types.js';

/** What the directory is asked before a run is planned: subjects, and addresses in lower case. */
export interface ImportLookups {
	addresses: readonly string[];
	subjects: readonly string[];
}

// What seeking one user asks: a Keycloak subject and its address, an address recorded in its place,
// or another provider's address.
const lookupsOf = (user: EgoUser): { addresses: readonly string[]; subjects: readonly string[] } => {
	const email = user.email === null ? [] : [addressKey(user.email)];
	if (user.providerType !== 'KEYCLOAK') {
		return { addresses: email, subjects: [] };
	}
	if (isAddressShaped(user.providerSubjectId)) {
		return { addresses: [addressKey(user.providerSubjectId)], subjects: [] };
	}
	return { addresses: email, subjects: [user.providerSubjectId] };
};

/**
 * Every lookup a run's plan may need, each once and sorted: for each approved member who is to be
 * sought, in a study whose id breaks no rule, and each approved holder of a policy granting every
 * study. It names a study's members before the store is consulted, so it may name some the plan
 * then does not seek, and never misses one.
 *
 * @param exported the export.
 * @param configuration the import's configuration.
 * @param maximumLength the instance's cap on an externalId's length, as the plan judges it.
 */
export const importLookups = (
	exported: EgoExport,
	configuration: EgoImportConfiguration,
	maximumLength: number,
): ImportLookups => {
	const index = indexOf(exported);
	const sought = [
		...readStudies(exported, configuration, maximumLength)
			.filter(({ reasons }) => reasons.length === 0)
			.flatMap(({ policies }) => membersOf(holdingsOf(policies, index)))
			.filter((member) => reasonBeforeSeeking(member) === null)
			.map(({ user }) => user),
		...holdingsOf(readPolicies(exported, configuration).allStudy, index)
			.map(({ user }) => user)
			.filter(({ status }) => status === 'APPROVED'),
	].map(lookupsOf);
	return {
		addresses: sortedText(new Set(sought.flatMap(({ addresses }) => addresses))),
		subjects: sortedText(new Set(sought.flatMap(({ subjects }) => subjects))),
	};
};
