import type { Problem } from '../http/index.js';
import { type InputReading, unreadableBody } from '../managementApi/index.js';
import { accessLevelNamed, descriptionProblem, displayNameProblem } from './resourceDetailRules.js';
import { RESOURCE_PROBLEMS } from './resourceProblems.js';
import type { ResourceUpdate } from './types.js';

// What each member an update takes must hold, by its shape alone.
const MEMBER_SHAPES = {
	accessLevel: 'a string or null',
	curatorsReachStagedRecords: 'true or false',
	description: 'a string or null',
	details: 'an object of strings or null',
	displayName: 'a string or null',
} as const;

type Member = keyof typeof MEMBER_SHAPES;

const isTaken = (name: string): name is Member => Object.hasOwn(MEMBER_SHAPES, name);

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

const isStringOrNull = (value: unknown): value is string | null => value === null || typeof value === 'string';

const holdsShape = (member: Member, value: unknown): boolean => {
	if (member === 'curatorsReachStagedRecords') {
		return typeof value === 'boolean';
	}
	return member === 'details' ? isRecord(value) && Object.values(value).every(isStringOrNull) : isStringOrNull(value);
};

const refused = (problem: Problem): InputReading<never> => ({ kind: 'refused', problem });

// The refusal of the first member taken holding a value of the wrong type, in the order sent.
const shapeProblem = (body: Readonly<Record<string, unknown>>): Problem | undefined => {
	const mistyped = Object.keys(body)
		.filter(isTaken)
		.find((name) => !holdsShape(name, body[name]));
	return mistyped === undefined
		? undefined
		: unreadableBody(`holds ${mistyped} as something other than ${MEMBER_SHAPES[mistyped]}`);
};

// A member the shape check has passed: a string, `null`, or `undefined` when it was not sent.
const textOf = (
	body: Readonly<Record<string, unknown>>,
	name: Exclude<Member, 'curatorsReachStagedRecords' | 'details'>,
): string | null | undefined => {
	const value = body[name];
	return isStringOrNull(value) ? value : undefined;
};

// Whether the curators reach the staged records, as sent, which the shape check has passed: `true`, `false`,
// or `undefined` when it was not sent.
const curatorsReachOf = (body: Readonly<Record<string, unknown>>): boolean | undefined => {
	const value = body['curatorsReachStagedRecords'];
	return typeof value === 'boolean' ? value : undefined;
};

// The details sent, which the shape check has passed: an object of strings and `null`s, or `undefined`.
const detailsOf = (body: Readonly<Record<string, unknown>>): ResourceUpdate['details'] => {
	const value = body['details'];
	return isRecord(value)
		? Object.fromEntries(
				Object.entries(value).filter((entry): entry is [string, string | null] => isStringOrNull(entry[1])),
			)
		: undefined;
};

/**
 * Reads an update of a resource's details from its JSON Merge Patch, a member left out left as it is.
 * The body is first read by its shape alone, refused 400: `accessLevel`, `description` or
 * `displayName` as anything but a string or `null`, `curatorsReachStagedRecords` as anything but
 * `true` or `false`, `null` included, or `details` as anything but an object whose values are each a
 * string or `null`. A member other than these five, `externalId` included, is then
 * refused 422 `memberNotSettable`. The rules registration applies are judged last, each refused 422,
 * in registration's order: a display name `null`, blank once trimmed, or longer than 256 characters
 * once normalized to NFC; a description longer than 4096 characters once normalized to NFC; and an
 * access level `null`, or other than `open`, `registered` and `grant`. Each text is read exactly as
 * sent, and `null` for a description or a detail's value clears it.
 *
 * @param body the body's object, or none for a request sending none.
 */
export const readResourceUpdate = (
	body: Readonly<Record<string, unknown>> | undefined,
): InputReading<ResourceUpdate> => {
	const sent = body ?? {};
	const shape = shapeProblem(sent);
	if (shape !== undefined) {
		return refused(shape);
	}
	if (!Object.keys(sent).every(isTaken)) {
		return refused(RESOURCE_PROBLEMS.memberNotSettable);
	}
	const accessLevel = textOf(sent, 'accessLevel');
	const curatorsReachStagedRecords = curatorsReachOf(sent);
	const description = textOf(sent, 'description');
	const displayName = textOf(sent, 'displayName');
	const details = detailsOf(sent);
	const broken =
		(displayName === undefined ? undefined : displayNameProblem(displayName)) ??
		(typeof description === 'string' ? descriptionProblem(description) : undefined);
	if (broken !== undefined) {
		return refused(broken);
	}
	const level = accessLevel === undefined ? undefined : accessLevelNamed(accessLevel);
	if (accessLevel !== undefined && level === undefined) {
		return refused(RESOURCE_PROBLEMS.unknownAccessLevel);
	}
	return {
		input: {
			...(level === undefined ? {} : { accessLevel: level }),
			...(curatorsReachStagedRecords === undefined ? {} : { curatorsReachStagedRecords }),
			...(description === undefined ? {} : { description }),
			...(displayName === undefined || displayName === null ? {} : { displayName }),
			...(details === undefined ? {} : { details }),
		},
		kind: 'read',
	};
};
