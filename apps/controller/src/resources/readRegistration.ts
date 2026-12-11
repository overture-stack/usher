import { GRANT_PROBLEMS, type HolderReading, type NamedHolder, readHolder } from '../grants/index.js';
import type { Problem } from '../http/index.js';
import { type InputReading, unreadableBody } from '../managementApi/index.js';
import { externalIdRuleBroken } from './externalId.js';
import { accessLevelNamed, descriptionProblem, displayNameProblem } from './resourceDetailRules.js';
import { externalIdProblem, RESOURCE_PROBLEMS } from './resourceProblems.js';
import type { Registration } from './types.js';

export { ACCESS_LEVELS } from './resourceDetailRules.js';

// What each member a registration takes must hold, by its shape alone.
const MEMBER_SHAPES = {
	accessLevel: 'a string',
	applications: 'a list of strings',
	curatorsReachStagedRecords: 'true or false',
	description: 'a string',
	details: 'an object of strings',
	displayName: 'a string',
	externalId: 'a string',
	owners: 'a list of objects',
} as const;

type Member = keyof typeof MEMBER_SHAPES;

const MEMBERS = Object.keys(MEMBER_SHAPES).toSorted();

const REQUIRED: readonly Member[] = Object.freeze(['displayName', 'externalId']);

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

const isTaken = (name: string): name is Member => Object.hasOwn(MEMBER_SHAPES, name);

const holdsShape = (member: Member, value: unknown): boolean => {
	const shape = MEMBER_SHAPES[member];
	if (shape === 'true or false') {
		return typeof value === 'boolean';
	}
	if (shape === 'a string') {
		return typeof value === 'string';
	}
	if (shape === 'a list of strings') {
		return Array.isArray(value) && value.every((item) => typeof item === 'string');
	}
	if (shape === 'a list of objects') {
		return Array.isArray(value) && value.every(isRecord);
	}
	return isRecord(value) && Object.values(value).every((item) => typeof item === 'string');
};

const refused = (problem: Problem): InputReading<never> => ({
	kind: 'refused',
	problem,
});

// The refusal a body earns by its shape: a member not taken, a required one missing, or one holding
// a value of the wrong type, each named by the rule alone.
const shapeProblem = (body: Readonly<Record<string, unknown>>): Problem | undefined => {
	if (!Object.keys(body).every(isTaken)) {
		return unreadableBody(
			`holds a member this operation does not take: it takes ${MEMBERS.slice(0, -1).join(', ')} and ${MEMBERS.at(-1) ?? ''} alone`,
		);
	}
	const missing = REQUIRED.find((name) => !Object.hasOwn(body, name));
	if (missing !== undefined) {
		return unreadableBody(`lacks the member ${missing}`);
	}
	const mistyped = Object.keys(body)
		.filter(isTaken)
		.find((name) => !holdsShape(name, body[name]));
	return mistyped === undefined
		? undefined
		: unreadableBody(`holds ${mistyped} as something other than ${MEMBER_SHAPES[mistyped]}`);
};

// The values given for resource details, which the shape check has passed: an object of strings,
// `{}` when none was sent. Built entry by entry, so a detail named `__proto__` is a detail of its own
// and sets no prototype.
const detailsOf = (body: Readonly<Record<string, unknown>>): Readonly<Record<string, string>> => {
	const value = body['details'];
	return isRecord(value)
		? Object.fromEntries(
				Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
			)
		: {};
};

// One person as owners name them: a subject exactly, and an address in any letter case.
const personKey = (holder: NamedHolder): string =>
	holder.kind === 'subject' ? `subject:${holder.subject}` : `address:${holder.email.toLowerCase()}`;

// The owners a registration names, each read as a grant's holder is.
const ownerReadings = (owners: unknown): readonly HolderReading[] =>
	Array.isArray(owners) ? owners.map((owner) => readHolder(owner, 'an owner')) : [];

// The refusal of an owner by its shape, the first one's, or none.
const ownerShapeProblem = (owners: unknown): Problem | undefined =>
	ownerReadings(owners).flatMap((reading) =>
		reading.kind === 'refused' && reading.problem.status === 400 ? [reading.problem] : [],
	)[0];

// The owners a registration names, in order: refused for the first owner breaking a rule, then for
// one person named twice, then for the caller named.
const ownersNamed = (owners: unknown, callerSubject: string): InputReading<readonly NamedHolder[]> => {
	const readings = ownerReadings(owners);
	const broken = readings.find((reading) => reading.kind === 'refused');
	if (broken?.kind === 'refused') {
		return broken;
	}
	const holders = readings.flatMap((reading) => (reading.kind === 'read' ? [reading.holder] : []));
	if (new Set(holders.map(personKey)).size < holders.length) {
		return refused(RESOURCE_PROBLEMS.ownerNamedTwice);
	}
	return holders.some((holder) => holder.kind === 'subject' && holder.subject === callerSubject)
		? refused(GRANT_PROBLEMS.administratorSelfOwnership)
		: { input: holders, kind: 'read' };
};

/**
 * Reads a resource's registration from its body. A body is first read by its shape alone, refused
 * 400: a member other than `accessLevel`, `applications`, `curatorsReachStagedRecords`,
 * `description`, `details`, `displayName`, `externalId` and `owners`; `externalId` or `displayName`
 * missing; a member holding a value of another type, `null` included, `curatorsReachStagedRecords`
 * holding anything but `true` or `false`, and `details` anything but an object whose values are each a
 * string, `null` among them refused as any other; or an owner naming its subject or its address as
 * anything but a string. Its rules are then judged in turn, each refused 422: the externalId's form, its
 * length judged against the instance's `externalIdMaximumLength`;
 * a display name blank, or longer than 256 characters once normalized to NFC; a description longer
 * than 4096 characters once normalized to NFC; an access level missing, or other than `open`,
 * `registered` and `grant`; an owner naming other than exactly one person, or an address out of an
 * address's form, as a grant's holder is read; and one person named twice, by one subject or by one
 * address in any letter case, `ownerNamedTwice`. A registration naming its caller an owner is then
 * refused 403 `administratorSelfOwnership`. A display name is blank when it holds nothing once
 * trimmed. The display name and the description are stored exactly as given, a description left out
 * as none, and the owners kept in the order named. Whether the curators reach the staged records is
 * `false` when left out. The values for resource details are read as sent, by detail name, `{}` when
 * none are given: the store judges which names the instance defines, as it does for an update, and
 * the registration refuses an undefined one 422 `unknownResourceDetail`.
 *
 * @param body the body's object, or none for a request sending none.
 * @param callerSubject the subject of the platform administrator registering.
 * @param maximumLength the instance's `externalIdMaximumLength` setting, the longest externalId accepted.
 */
export const readRegistration = (
	body: Readonly<Record<string, unknown>> | undefined,
	callerSubject: string,
	maximumLength: number,
): InputReading<Registration> => {
	const sent = body ?? {};
	const shape = shapeProblem(sent) ?? ownerShapeProblem(sent['owners']);
	if (shape !== undefined) {
		return refused(shape);
	}
	const text = (name: Member): string | undefined => {
		const value = sent[name];
		return typeof value === 'string' ? value : undefined;
	};
	const externalId = text('externalId') ?? '';
	const displayName = text('displayName') ?? '';
	const description = text('description');
	const accessLevel = text('accessLevel');
	const curatorsReachStagedRecords = sent['curatorsReachStagedRecords'] === true;
	const owners = sent['owners'];
	const applications = sent['applications'];
	const broken = externalIdRuleBroken(externalId, maximumLength);
	if (broken !== undefined) {
		return refused(externalIdProblem(broken, maximumLength));
	}
	const nameProblem = displayNameProblem(displayName);
	if (nameProblem !== undefined) {
		return refused(nameProblem);
	}
	const textProblem = description === undefined ? undefined : descriptionProblem(description);
	if (textProblem !== undefined) {
		return refused(textProblem);
	}
	if (accessLevel === undefined) {
		return refused(RESOURCE_PROBLEMS.accessLevelRequired);
	}
	const level = accessLevelNamed(accessLevel);
	if (level === undefined) {
		return refused(RESOURCE_PROBLEMS.unknownAccessLevel);
	}
	const named = ownersNamed(owners, callerSubject);
	if (named.kind === 'refused') {
		return named;
	}
	return {
		input: {
			accessLevel: level,
			applications: Array.isArray(applications) ? applications.filter((id) => typeof id === 'string') : [],
			curatorsReachStagedRecords,
			description: description ?? null,
			displayName,
			externalId,
			details: detailsOf(sent),
			owners: named.input,
		},
		kind: 'read',
	};
};
