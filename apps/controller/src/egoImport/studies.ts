import { externalIdRulesBroken } from '../resources/index.js';
import type { ExternalIdRuleDetail } from '../resources/index.js';
import { readPolicies, sortedText } from './readPolicies.js';
import type { EgoExport, EgoImportConfiguration, EgoPolicy, StudyReason } from './types.js';

/** One study read from EGO's policies, before the store is consulted. */
export interface ReadStudy {
	otherReadings: readonly string[];
	policies: readonly EgoPolicy[];

	/** Every rule broken by its id, then `caseVariant` where another study's id differs only in letter case. */
	reasons: readonly StudyReason[];

	studyId: string;
}

// The import's name for each rule an externalId breaks.
const ID_REASONS: Readonly<Record<ExternalIdRuleDetail, StudyReason>> = Object.freeze({
	characters: 'outsideCharacterSet',
	empty: 'emptyId',
	filterMarker: 'filterMarker',
	firstCharacter: 'badFirstCharacter',
	length: 'tooLong',
	normalization: 'notNfc',
	prototypeName: 'prototypeName',
});

/**
 * The rules a study's id may break, in the fixed order its `reasons` lists them: the allowed set's
 * rules, then the import's own.
 */
export const STUDY_ID_RULES: readonly StudyReason[] = Object.freeze([
	'outsideCharacterSet',
	'badFirstCharacter',
	'tooLong',
	'notNfc',
	'filterMarker',
	'prototypeName',
	'emptyId',
]);

/** The rules of the allowed set: a study breaking these alone, and holding no data, is skipped. */
export const ALLOWED_SET_RULES: ReadonlySet<StudyReason> = new Set([
	'badFirstCharacter',
	'notNfc',
	'outsideCharacterSet',
	'tooLong',
]);

const inRuleOrder = (reasons: readonly StudyReason[]): readonly StudyReason[] =>
	reasons.toSorted((first, second) => STUDY_ID_RULES.indexOf(first) - STUDY_ID_RULES.indexOf(second));

/**
 * The studies EGO's policies name, ordered by id: each with every policy reading its id, the ids
 * shorter prefixes read from them, every rule its id breaks in {@link STUDY_ID_RULES}' order, and
 * `caseVariant` where another study's id differs from it only in letter case.
 *
 * @param exported the export.
 * @param configuration the import's configuration.
 * @param maximumLength the instance's cap on an externalId's length, in characters.
 */
export const readStudies = (
	exported: EgoExport,
	configuration: EgoImportConfiguration,
	maximumLength: number,
): readonly ReadStudy[] => {
	const { studies } = readPolicies(exported, configuration);
	const ids = sortedText(new Set(studies.map(({ studyId }) => studyId)));
	const lowerCounts = ids.reduce<ReadonlyMap<string, number>>(
		(counts, id) => new Map([...counts, [id.toLowerCase(), (counts.get(id.toLowerCase()) ?? 0) + 1]]),
		new Map(),
	);
	return ids.map((studyId) => {
		const own = studies.filter((study) => study.studyId === studyId);
		return {
			otherReadings: sortedText(new Set(own.flatMap(({ otherReadings }) => otherReadings))),
			policies: own.map(({ policy }) => policy).toSorted((first, second) => (first.name < second.name ? -1 : 1)),
			reasons: [
				...inRuleOrder(externalIdRulesBroken(studyId, maximumLength).map((rule) => ID_REASONS[rule])),
				...((lowerCounts.get(studyId.toLowerCase()) ?? 0) > 1 ? (['caseVariant'] as const) : []),
			],
			studyId,
		};
	});
};
