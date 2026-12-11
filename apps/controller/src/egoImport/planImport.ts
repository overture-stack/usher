import {
	descriptionRuleBroken,
	type DescriptionRule,
	displayNameRuleBroken,
	type DisplayNameRule,
} from '../resources/index.js';
import { holdingsOf, indexOf, type Member, membersOf, reasonBeforeSeeking } from './members.js';
import { readPolicies, sortedText } from './readPolicies.js';
import { resolveMember } from './resolveMember.js';
import { ALLOWED_SET_RULES, type ReadStudy, readStudies } from './studies.js';
import type {
	AllStudyHolding,
	EgoStudyDetails,
	ImportInput,
	ImportPlan,
	ReportedMember,
	ReportedStudy,
	ResourceToRegister,
	StudyReason,
} from './types.js';

// The store's reasons a study is not imported, judged after its id's, and its outcome otherwise.
const storeJudgement = (
	study: ReadStudy,
	resources: ImportInput['store']['resources'],
): { outcome: 'existing' | 'registered'; reasons: readonly StudyReason[] } => {
	const exact = resources.find(({ externalId }) => externalId === study.studyId);
	if (exact !== undefined) {
		return exact.retired
			? { outcome: 'registered', reasons: ['retiredResource'] }
			: { outcome: 'existing', reasons: [] };
	}
	const lower = study.studyId.toLowerCase();
	return resources.some(({ externalId }) => externalId.toLowerCase() === lower)
		? { outcome: 'registered', reasons: ['caseVariantOfResource'] }
		: { outcome: 'registered', reasons: [] };
};

// The import's reason for each rule a display name breaks.
const DISPLAY_NAME_REASONS: Readonly<Record<DisplayNameRule, StudyReason>> = Object.freeze({
	blank: 'displayNameBlank',
	tooLong: 'displayNameTooLong',
});

// The import's reason for each rule a description breaks.
const DESCRIPTION_REASONS: Readonly<Record<DescriptionRule, StudyReason>> = Object.freeze({
	tooLong: 'descriptionTooLong',
});

// The reasons a study's details break registration's rules with: the name's, then the description's.
const detailReasonsOf = (details: EgoStudyDetails | undefined): readonly StudyReason[] => {
	const nameRule = details?.displayName === undefined ? undefined : displayNameRuleBroken(details.displayName);
	const descriptionRule = details?.description === undefined ? undefined : descriptionRuleBroken(details.description);
	return [
		...(nameRule === undefined ? [] : [DISPLAY_NAME_REASONS[nameRule]]),
		...(descriptionRule === undefined ? [] : [DESCRIPTION_REASONS[descriptionRule]]),
	];
};

const policyNamesOf = (member: Member): readonly string[] =>
	sortedText(new Set(member.holdings.map(({ policy }) => policy.name)));

const unwritten = (member: Member, reason: ReportedMember['reason']): ReportedMember => ({
	address: member.user.email,
	addressDiffers: false,
	egoId: member.user.id,
	policies: policyNamesOf(member),
	reason,
	resolution: null,
	subject: null,
});

/**
 * Plans a run of the EGO import from an export, the import's configuration, the store's resources and
 * submitter grants, and the directory's answers, writing nothing. The same input always gives the
 * same plan, so a dry run reports exactly what a real run on the same data writes.
 *
 * A study is registered, existing, reported or skipped. A study whose id breaks only the allowed
 * set's rules is reported when it holds data and skipped when it holds none; one breaking any other
 * rule, the import's own (a filter marker, `__proto__` or an empty id) included, or whose id differs
 * only in letter case from another study's or a resource's, or whose resource is retired, is always
 * reported. A study whose display name or description breaks registration's rules is reported too,
 * unless its resource exists already or it is skipped: details never change an existing resource. The
 * cap judges a study whose resource does not exist yet, so an existing one over the cap is not `tooLong`.
 *
 * Each member of an imported study gets one submitter grant only when:
 * - EGO holds them as approved;
 * - no holding denies them;
 * - a group gives them WRITE;
 * - their account is found;
 * - they are not the administrator who started the run; and
 * - they hold no grant on the resource, live, declined or revoked.
 *
 * Holders of a policy granting every study are listed and get no grant.
 *
 * @param input everything the run is planned from.
 */
export const planImport = (input: ImportInput): ImportPlan => {
	const { administratorSubject, configuration, directory, export: exported, store } = input;
	const index = indexOf(exported);
	const holdingData: ReadonlySet<string> = new Set(exported.studiesHoldingData);
	const definedDetails: ReadonlySet<string> = new Set(store.definedDetailNames);
	const detailsOf = (studyId: string) => exported.studyDetails?.find((details) => details.studyId === studyId);

	const planned = readStudies(exported, configuration, store.externalIdMaximumLength).map((study) => {
		const judged = storeJudgement(study, store.resources);
		const studyDetails = detailsOf(study.studyId);
		// The cap judges only a study the run would register: a resource held already keeps its id, so it is not
		// reported tooLong, and any other id rule it breaks still counts.
		const idReasons =
			judged.outcome === 'existing' ? study.reasons.filter((reason) => reason !== 'tooLong') : study.reasons;
		const baseReasons = [...idReasons, ...judged.reasons];
		const skipped =
			baseReasons.length > 0 &&
			!holdingData.has(study.studyId) &&
			baseReasons.every((reason) => ALLOWED_SET_RULES.has(reason));
		const detailReasons = judged.outcome === 'existing' || skipped ? [] : detailReasonsOf(studyDetails);
		const reasons = [...baseReasons, ...detailReasons];
		const imported = reasons.length === 0;
		const outcome: ReportedStudy['outcome'] = imported ? judged.outcome : skipped ? 'skipped' : 'reported';
		const members = membersOf(holdingsOf(study.policies, index));
		const held = (subject: string) =>
			store.submitterGrants.find((grant) => grant.externalId === study.studyId && grant.subject === subject);

		const reported = members.reduce<{ granted: ReadonlySet<string>; listed: readonly ReportedMember[] }>(
			({ granted, listed }, member) => {
				if (!imported) {
					return { granted, listed: [...listed, unwritten(member, 'studyNotImported')] };
				}
				const before = reasonBeforeSeeking(member);
				if (before !== null) {
					return { granted, listed: [...listed, unwritten(member, before)] };
				}
				const resolved = resolveMember(member.user, directory);
				const subject = resolved.subject;
				const existing = subject === null ? undefined : held(subject);
				const reason =
					resolved.reason ??
					(subject === administratorSubject
						? 'selfNamed'
						: existing?.state === 'declined'
							? 'declined'
							: existing?.state === 'revoked'
								? 'revoked'
								: existing !== undefined || (subject !== null && granted.has(subject))
									? 'alreadyInStudy'
									: null);
				const entry: ReportedMember = {
					address: member.user.email,
					addressDiffers: resolved.addressDiffers,
					egoId: member.user.id,
					policies: policyNamesOf(member),
					reason,
					resolution: resolved.resolution,
					subject,
				};
				return {
					granted: reason === null && subject !== null ? new Set([...granted, subject]) : granted,
					listed: [...listed, entry],
				};
			},
			{ granted: new Set(), listed: [] },
		);

		const writingPolicies = study.policies.filter(({ groupPermissions }) =>
			groupPermissions.some(({ accessLevel }) => accessLevel === 'WRITE'),
		);
		const missingFromSomeGroups = members
			.filter((member) => {
				const writing = new Set(
					member.holdings
						.filter(({ accessLevel, group }) => accessLevel === 'WRITE' && group !== undefined)
						.map(({ policy }) => policy.id),
				);
				return writing.size > 0 && writing.size < writingPolicies.length;
			})
			.map(({ user }) => ({ address: user.email, egoId: user.id }));

		const detailValues = Object.entries(studyDetails?.details ?? {}).toSorted(([first], [second]) =>
			first < second ? -1 : 1,
		);
		const report: ReportedStudy = {
			members: reported.listed,
			missingFromSomeGroups,
			otherReadings: study.otherReadings,
			outcome,
			policies: study.policies.map(({ name }) => name),
			reasons,
			studyId: study.studyId,
			undefinedDetails: detailValues
				.filter(([name]) => !definedDetails.has(name))
				.map(([name, value]) => ({ name, value })),
		};
		const resource: readonly ResourceToRegister[] =
			outcome === 'registered'
				? [
						{
							accessLevel: configuration.accessLevel,
							description: studyDetails?.description ?? null,
							detailValues: Object.fromEntries(detailValues.filter(([name]) => definedDetails.has(name))),
							externalId: study.studyId,
							name: studyDetails?.displayName ?? study.studyId,
						},
					]
				: [];
		return {
			grants: [...reported.granted].map((subject) => ({ externalId: study.studyId, subject })),
			report,
			resource,
		};
	});

	const policies = readPolicies(exported, configuration);
	const allStudyAccess: readonly AllStudyHolding[] = holdingsOf(policies.allStudy, index)
		.map((holding) => {
			const resolved = holding.user.status === 'APPROVED' ? resolveMember(holding.user, directory) : undefined;
			return {
				accessLevel: holding.accessLevel,
				address: holding.user.email,
				egoId: holding.user.id,
				group: holding.group?.name ?? null,
				policy: holding.policy.name,
				resolution: resolved?.resolution ?? null,
				subject: resolved?.subject ?? null,
			};
		})
		.toSorted((first, second) =>
			first.policy !== second.policy
				? first.policy < second.policy
					? -1
					: 1
				: first.egoId !== second.egoId
					? first.egoId < second.egoId
						? -1
						: 1
					: (first.group ?? '') < (second.group ?? '')
						? -1
						: 1,
		);

	const readIds: ReadonlySet<string> = new Set([
		...planned.map(({ report }) => report.studyId),
		...policies.caseOnlyReadings,
	]);
	const resources = planned.flatMap(({ resource }) => resource);
	return {
		report: {
			allStudyAccess,
			caseOnlyMatches: policies.caseOnlyMatches,
			dataWithoutPolicy: sortedText(new Set(exported.studiesHoldingData.filter((id) => !readIds.has(id)))),
			resourcesWithoutOwner: resources.map(({ externalId }) => externalId),
			studies: planned.map(({ report }) => report),
			unmatchedPolicies: policies.unmatched,
		},
		writes: { grants: planned.flatMap(({ grants }) => grants), resources },
	};
};
