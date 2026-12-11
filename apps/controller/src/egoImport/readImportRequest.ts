import { type InputReading, unreadableBody } from '../managementApi/index.js';
import { readImportConfiguration } from './readImportConfiguration.js';
import type {
	EgoAccessLevel,
	EgoExport,
	EgoGroup,
	EgoImportConfiguration,
	EgoPolicy,
	EgoStudyDetails,
	EgoUser,
} from './types.js';

/** A run of the import as its request asks for it. */
export interface ImportRequest {
	/** Whether the run writes: a dry run otherwise. */
	apply: boolean;

	/** The applications serving each resource the run registers, by id, as sent. */
	audiences: readonly string[];

	configuration: EgoImportConfiguration;
	export: EgoExport;
}

type Reading<Value> = { kind: 'read'; value: Value } | { kind: 'refused'; rule: string };

const read = <Value>(value: Value): Reading<Value> => ({ kind: 'read', value });

const refuse = <Value>(rule: string): Reading<Value> => ({ kind: 'refused', rule });

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

const isText = (value: unknown): value is string => typeof value === 'string';

const isTextList = (value: unknown): value is readonly string[] => Array.isArray(value) && value.every(isText);

const ACCESS_LEVELS: ReadonlySet<unknown> = new Set(['DENY', 'READ', 'WRITE']);

const PROVIDER_TYPES: ReadonlySet<unknown> = new Set(['FACEBOOK', 'GITHUB', 'GOOGLE', 'KEYCLOAK', 'LINKEDIN', 'ORCID']);

const STATUSES: ReadonlySet<unknown> = new Set(['APPROVED', 'DISABLED', 'PENDING', 'REJECTED']);

const isAccessLevel = (value: unknown): value is EgoAccessLevel => ACCESS_LEVELS.has(value);

const repeats = (entries: readonly string[]): boolean => new Set(entries).size !== entries.length;

// Reads each entry of a list in turn, stopping at the first refused.
const readEach = <Value>(
	entries: readonly unknown[],
	readOne: (entry: unknown) => Reading<Value>,
): Reading<readonly Value[]> =>
	entries.reduce<Reading<readonly Value[]>>((reading, entry) => {
		if (reading.kind === 'refused') {
			return reading;
		}
		const one = readOne(entry);
		return one.kind === 'read' ? read([...reading.value, one.value]) : one;
	}, read([]));

const readPermissions = <Key extends 'groupId' | 'userId'>(
	value: unknown,
	key: Key,
): Reading<readonly ({ accessLevel: EgoAccessLevel } & Record<Key, string>)[]> =>
	Array.isArray(value)
		? readEach(value, (entry) =>
				isRecord(entry) && isAccessLevel(entry['accessLevel']) && isText(entry[key])
					? read({ accessLevel: entry['accessLevel'], [key]: entry[key] } as {
							accessLevel: EgoAccessLevel;
						} & Record<Key, string>)
					: refuse(
							`holds a permission that is not an access level of DENY, READ or WRITE with a string ${key}`,
						),
			)
		: refuse('is not a list');

const readPolicy = (entry: unknown): Reading<EgoPolicy> => {
	if (!isRecord(entry) || !isText(entry['id']) || !isText(entry['name'])) {
		return refuse('holds a policy that is not an object with a string id and name');
	}
	const groupPermissions = readPermissions(entry['groupPermissions'], 'groupId');
	if (groupPermissions.kind === 'refused') {
		return refuse(`holds a policy whose groupPermissions ${groupPermissions.rule}`);
	}
	const userPermissions = readPermissions(entry['userPermissions'], 'userId');
	if (userPermissions.kind === 'refused') {
		return refuse(`holds a policy whose userPermissions ${userPermissions.rule}`);
	}
	return read({
		groupPermissions: groupPermissions.value,
		id: entry['id'],
		name: entry['name'],
		userPermissions: userPermissions.value,
	});
};

const readGroup = (entry: unknown): Reading<EgoGroup> =>
	isRecord(entry) &&
	isText(entry['id']) &&
	isText(entry['name']) &&
	(entry['description'] === null || isText(entry['description'])) &&
	isTextList(entry['members'])
		? read({
				description: entry['description'],
				id: entry['id'],
				members: entry['members'],
				name: entry['name'],
			})
		: refuse(
				'holds a group that is not an object with a string id and name, a description that is a string or null, and a list of string members',
			);

const readUser = (entry: unknown): Reading<EgoUser> =>
	isRecord(entry) &&
	isText(entry['id']) &&
	(entry['email'] === null || isText(entry['email'])) &&
	isText(entry['providerSubjectId']) &&
	PROVIDER_TYPES.has(entry['providerType']) &&
	STATUSES.has(entry['status'])
		? read({
				email: entry['email'],
				id: entry['id'],
				providerSubjectId: entry['providerSubjectId'],
				providerType: entry['providerType'] as EgoUser['providerType'],
				status: entry['status'] as EgoUser['status'],
			})
		: refuse(
				'holds a user that is not an object with a string id and providerSubjectId, an email that is a string or null, a known providerType and a known status',
			);

const isDetailValues = (value: unknown): value is Readonly<Record<string, string>> =>
	isRecord(value) && Object.values(value).every(isText);

const readDetails = (entry: unknown): Reading<EgoStudyDetails> => {
	if (
		!isRecord(entry) ||
		!isText(entry['studyId']) ||
		(entry['displayName'] !== undefined && !isText(entry['displayName'])) ||
		(entry['description'] !== undefined && !isText(entry['description'])) ||
		(entry['details'] !== undefined && !isDetailValues(entry['details']))
	) {
		return refuse(
			'holds details that are not an object with a string studyId, and, where given, a string displayName and description, and details mapping names to strings',
		);
	}
	const { description, details, displayName, studyId } = entry;
	return read({
		...(description === undefined ? {} : { description }),
		...(details === undefined ? {} : { details }),
		...(displayName === undefined ? {} : { displayName }),
		studyId,
	});
};

const listOf = <Value>(
	exported: Readonly<Record<string, unknown>>,
	member: string,
	readOne: (entry: unknown) => Reading<Value>,
): Reading<readonly Value[]> => {
	const value = exported[member];
	if (!Array.isArray(value)) {
		return refuse(`holds export.${member}, which is not a list`);
	}
	const reading = readEach(value, readOne);
	return reading.kind === 'refused' ? refuse(`holds export.${member}, which ${reading.rule}`) : reading;
};

// The rules across the export's lists: each id once, and every group and user a permission or a group
// names held by the export.
const referenceRule = ({ groups, policies, studyDetails = [], users }: EgoExport): string | undefined => {
	if (repeats(policies.map(({ id }) => id))) {
		return 'holds export.policies, which holds a policy whose id repeats another';
	}
	if (repeats(groups.map(({ id }) => id))) {
		return 'holds export.groups, which holds a group whose id repeats another';
	}
	if (repeats(users.map(({ id }) => id))) {
		return 'holds export.users, which holds a user whose id repeats another';
	}
	if (repeats(studyDetails.map(({ studyId }) => studyId))) {
		return 'holds export.studyDetails, which names a study twice';
	}
	const groupIds: ReadonlySet<string> = new Set(groups.map(({ id }) => id));
	const userIds: ReadonlySet<string> = new Set(users.map(({ id }) => id));
	if (groups.some(({ members }) => members.some((member) => !userIds.has(member)))) {
		return 'holds export.groups, which holds a member that export.users does not hold';
	}
	if (policies.some(({ groupPermissions }) => groupPermissions.some(({ groupId }) => !groupIds.has(groupId)))) {
		return 'holds export.policies, which names a group that export.groups does not hold';
	}
	return policies.some(({ userPermissions }) => userPermissions.some(({ userId }) => !userIds.has(userId)))
		? 'holds export.policies, which names a user that export.users does not hold'
		: undefined;
};

const readExport = (value: unknown): Reading<EgoExport> => {
	if (!isRecord(value)) {
		return refuse('holds export, which is not an object');
	}
	if (value['formatVersion'] !== 1) {
		return refuse('holds export, whose formatVersion is not 1');
	}
	if (!isTextList(value['studiesHoldingData'])) {
		return refuse('holds export.studiesHoldingData, which is not a list of strings');
	}
	const policies = listOf(value, 'policies', readPolicy);
	const groups = listOf(value, 'groups', readGroup);
	const users = listOf(value, 'users', readUser);
	const details = value['studyDetails'] === undefined ? read([]) : listOf(value, 'studyDetails', readDetails);
	const refused = [policies, groups, users, details].find((reading) => reading.kind === 'refused');
	if (refused?.kind === 'refused') {
		return refused;
	}
	if (
		policies.kind === 'refused' ||
		groups.kind === 'refused' ||
		users.kind === 'refused' ||
		details.kind === 'refused'
	) {
		return refuse('could not be read');
	}
	const exported: EgoExport = {
		formatVersion: 1,
		groups: groups.value,
		policies: policies.value,
		studiesHoldingData: value['studiesHoldingData'],
		studyDetails: details.value,
		users: users.value,
	};
	const rule = referenceRule(exported);
	return rule === undefined ? read(exported) : refuse(rule);
};

const MEMBERS: ReadonlySet<string> = new Set(['apply', 'audiences', 'configuration', 'export']);

/**
 * Reads a run of the EGO import from its request's body: `apply`, `true` for a real run and absent or
 * `false` for a dry one; `audiences`, a list of strings; `configuration`, read by
 * {@link readImportConfiguration}'s rules; and `export`, whose format version is 1, whose every list
 * holds entries of their shape, each id once, and whose permissions and groups name only groups and
 * users it holds. Each refusal names the member and the rule broken, and none quotes a value.
 *
 * @param body the body's object, or none for a request sending none.
 */
export const readImportRequest = (body: Readonly<Record<string, unknown>> | undefined): InputReading<ImportRequest> => {
	const refused = (rule: string): InputReading<ImportRequest> => ({ kind: 'refused', problem: unreadableBody(rule) });
	const sent = body ?? {};
	if (Object.keys(sent).some((member) => !MEMBERS.has(member))) {
		return refused('holds a member other than apply, audiences, configuration and export');
	}
	const { apply = false, audiences } = sent;
	if (typeof apply !== 'boolean') {
		return refused('holds apply, which is neither true nor false');
	}
	if (!isTextList(audiences)) {
		return refused('does not hold audiences as a list of strings');
	}
	const configuration = readImportConfiguration(sent['configuration']);
	if (configuration.kind === 'refused') {
		return refused(`holds configuration, which ${configuration.rule}`);
	}
	const exported = readExport(sent['export']);
	if (exported.kind === 'refused') {
		return refused(exported.rule);
	}
	return {
		input: { apply, audiences, configuration: configuration.value, export: exported.value },
		kind: 'read',
	};
};
