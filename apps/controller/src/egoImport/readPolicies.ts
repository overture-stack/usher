import type { EgoExport, EgoImportConfiguration, EgoPolicy } from './types.js';

/** A policy read as one study's, with the ids read by each shorter matching prefix. */
export interface StudyPolicy {
	otherReadings: readonly string[];
	policy: EgoPolicy;
	studyId: string;
}

/** EGO's policies classified by what each is: a study's, granting every study, or neither. */
export interface ReadPolicies {
	allStudy: readonly EgoPolicy[];
	caseOnlyMatches: readonly string[];

	/** The ids a prefix reads from the case-only matches, by the longest prefix matching ignoring case. */
	caseOnlyReadings: readonly string[];
	studies: readonly StudyPolicy[];
	unmatched: readonly string[];
}

const byCodeUnits = (first: string, second: string): number => (first < second ? -1 : first > second ? 1 : 0);

/** Sorts text by code unit, the same on every machine. */
export const sortedText = (texts: Iterable<string>): readonly string[] => [...texts].toSorted(byCodeUnits);

/**
 * Classifies each of EGO's policies. One named exactly as an all-study policy grants every study.
 * Any other starting with a configured prefix, compared exactly, is a study's, its id read by the
 * longest such prefix, the ids read by each shorter one kept beside it. One starting with a prefix
 * only when letter case is ignored is a case-only match, the id the longest such prefix reads kept,
 * and the rest match nothing.
 *
 * @param exported the export.
 * @param configuration the import's configuration.
 */
export const readPolicies = (exported: EgoExport, configuration: EgoImportConfiguration): ReadPolicies => {
	const allStudyNames: ReadonlySet<string> = new Set(configuration.allStudyPolicies);
	const prefixes = [...configuration.policyPrefixes].toSorted((first, second) => second.length - first.length);
	const read = exported.policies.map((policy) => {
		if (allStudyNames.has(policy.name)) {
			return { kind: 'allStudy' as const, policy };
		}
		const matching = prefixes.filter((prefix) => policy.name.startsWith(prefix));
		const [longest, ...shorter] = matching;
		if (longest !== undefined) {
			return {
				kind: 'study' as const,
				otherReadings: sortedText(shorter.map((prefix) => policy.name.slice(prefix.length))),
				policy,
				studyId: policy.name.slice(longest.length),
			};
		}
		const lowerName = policy.name.toLowerCase();
		const ignoringCase = prefixes.find((prefix) => lowerName.startsWith(prefix.toLowerCase()));
		return ignoringCase === undefined
			? { kind: 'unmatched' as const, policy }
			: { kind: 'caseOnly' as const, policy, reading: policy.name.slice(ignoringCase.length) };
	});
	return {
		allStudy: read.flatMap((entry) => (entry.kind === 'allStudy' ? [entry.policy] : [])),
		caseOnlyMatches: sortedText(read.flatMap((entry) => (entry.kind === 'caseOnly' ? [entry.policy.name] : []))),
		caseOnlyReadings: sortedText(read.flatMap((entry) => (entry.kind === 'caseOnly' ? [entry.reading] : []))),
		studies: read.flatMap((entry) =>
			entry.kind === 'study'
				? [{ otherReadings: entry.otherReadings, policy: entry.policy, studyId: entry.studyId }]
				: [],
		),
		unmatched: sortedText(read.flatMap((entry) => (entry.kind === 'unmatched' ? [entry.policy.name] : []))),
	};
};
