// @vitest-environment node

import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { MANAGEMENT_UI_OPERATIONS as EXPORTED_OPERATIONS } from '../index.js';
import { LABELLED_PROBLEM_CODES } from '../labels/problemCodes.js';
import { DEFAULT_PROBLEM_MESSAGES } from '../labels/problemMessages.js';
import { MANAGEMENT_UI_OPERATIONS, OPERATIONS, type OperationKey } from './operations.js';

type Json = Readonly<Record<string, unknown>>;

const isRecord = (value: unknown): value is Json =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

const memberOf = (value: unknown, name: string): unknown => (isRecord(value) ? value[name] : undefined);

const contract: unknown = JSON.parse(
	readFileSync(new URL('../../../../apps/controller/openapi.json', import.meta.url), 'utf8'),
);

const KEYS = Object.keys(OPERATIONS) as OperationKey[];

// The contract's operation at a method and a path, as an object, or undefined where it has none.
const contractOperation = (method: string, path: string): unknown =>
	memberOf(memberOf(memberOf(contract, 'paths'), path), method.toLowerCase());

// A response with a `$ref` to a component followed to the component.
const resolved = (response: unknown): unknown => {
	const reference = memberOf(response, '$ref');
	const prefix = '#/components/responses/';
	return typeof reference === 'string' && reference.startsWith(prefix)
		? memberOf(memberOf(memberOf(contract, 'components'), 'responses'), reference.slice(prefix.length))
		: response;
};

// Each response of an operation by status, with any reference followed.
const responsesOf = (key: OperationKey): readonly { description: string; response: unknown; status: string }[] => {
	const { method, template } = OPERATIONS[key];
	const responses = memberOf(contractOperation(method, template), 'responses');
	return Object.entries(isRecord(responses) ? responses : {}).map(([status, reference]) => {
		const response = resolved(reference);
		const description = memberOf(response, 'description');
		return { description: typeof description === 'string' ? description : '', response, status };
	});
};

const stringsOf = (value: unknown): readonly string[] =>
	Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];

// The codes a response's problem schema lists, from each `code` enum among the schema and its `allOf`.
const codesOf = (response: unknown): readonly string[] => {
	const schema = memberOf(memberOf(memberOf(response, 'content'), 'application/problem+json'), 'schema');
	const parts = isRecord(schema) && Array.isArray(schema['allOf']) ? [schema, ...schema['allOf']] : [schema];
	return parts.flatMap((part) => stringsOf(memberOf(memberOf(memberOf(part, 'properties'), 'code'), 'enum')));
};

// Every `code` enum anywhere in a value, however deeply it is nested.
const enumeratedCodesIn = (value: unknown): readonly string[] => {
	if (Array.isArray(value)) {
		return value.flatMap(enumeratedCodesIn);
	}
	if (!isRecord(value)) {
		return [];
	}
	const own = stringsOf(memberOf(memberOf(value['properties'], 'code'), 'enum'));
	return [...own, ...Object.values(value).flatMap(enumeratedCodesIn)];
};

const KNOWN_CODES: ReadonlySet<string> = new Set([...enumeratedCodesIn(contract), ...LABELLED_PROBLEM_CODES]);

// What a description puts between backticks, which names a code only where it is a known one.
const backtickedIn = (description: string): readonly string[] =>
	[...description.matchAll(/`([^`]+)`/gu)].flatMap((match) => match[1] ?? []);

const SOURCE_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const sourceTexts = (): readonly string[] =>
	readdirSync(SOURCE_ROOT, { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isFile() && /\.tsx?$/u.test(entry.name) && !/\.test\.tsx?$/u.test(entry.name))
		.map((entry) => readFileSync(join(entry.parentPath, entry.name), 'utf8'));

// Source with its comments removed, so an operation named only in a comment is not counted.
const commentsRemoved = (text: string): string =>
	text.replaceAll(/\/\*[\s\S]*?\*\//gu, '').replaceAll(/^\s*\/\/.*$/gmu, '');

// The record's operations grouped by path, written out again here rather than shared with the source.
const groupedByPath = (): readonly { methods: readonly string[]; path: string }[] => {
	const methodsByPath = KEYS.reduce<Readonly<Record<string, readonly string[]>>>(
		(grouped, key) => ({
			...grouped,
			[OPERATIONS[key].template]: [...(grouped[OPERATIONS[key].template] ?? []), OPERATIONS[key].method],
		}),
		{},
	);
	return Object.entries(methodsByPath)
		.map(([path, methods]) => ({ methods: methods.toSorted(), path }))
		.toSorted((first, second) => (first.path < second.path ? -1 : 1));
};

describe("the package's Management API operations", () => {
	it.each(KEYS)('name %s as the contract does, at the method and path they hold', (key) => {
		const { method, template } = OPERATIONS[key];

		expect(memberOf(contractOperation(method, template), 'operationId')).toBe(key);
	});

	it('are all frozen', () => {
		expect(Object.isFrozen(OPERATIONS)).toBe(true);
		expect(KEYS.filter((key) => !Object.isFrozen(OPERATIONS[key]))).toEqual([]);
	});

	it.each(KEYS)('are each named, as %s is, as an operation by some source file outside the tests', (key) => {
		const sent = new RegExp(`\\boperation:\\s*'${key}'`, 'u');

		expect(sourceTexts().some((text) => sent.test(commentsRemoved(text)))).toBe(true);
	});

	it.each(KEYS)('give %s a message and a label for every problem code its responses list', (key) => {
		const codes = responsesOf(key).flatMap(({ response }) => codesOf(response));
		const labelled: readonly string[] = LABELLED_PROBLEM_CODES;
		const withMessage = Object.keys(DEFAULT_PROBLEM_MESSAGES);

		expect(codes.filter((code) => !withMessage.includes(code))).toEqual([]);
		expect(codes.filter((code) => !labelled.includes(code))).toEqual([]);
	});

	it.each(KEYS)('list in the schema of each 4xx response of %s every code its description names', (key) => {
		const unlisted = responsesOf(key)
			.filter(({ status }) => status.startsWith('4'))
			.flatMap(({ description, response, status }) => {
				const listed = codesOf(response);
				return backtickedIn(description)
					.filter((word) => KNOWN_CODES.has(word) && !listed.includes(word))
					.map((word) => `${status} ${word}`);
			});

		expect(unlisted).toEqual([]);
	});
});

describe('MANAGEMENT_UI_OPERATIONS', () => {
	it('is frozen at every level', () => {
		expect(Object.isFrozen(MANAGEMENT_UI_OPERATIONS)).toBe(true);
		expect(MANAGEMENT_UI_OPERATIONS.filter((operation) => !Object.isFrozen(operation))).toEqual([]);
		expect(MANAGEMENT_UI_OPERATIONS.filter(({ methods }) => !Object.isFrozen(methods))).toEqual([]);
	});

	it('equals the operations grouped by path, their methods and then the paths sorted', () => {
		expect(MANAGEMENT_UI_OPERATIONS).toEqual(groupedByPath());
	});

	it("names each path as the contract's template with its parameters in braces", () => {
		expect(MANAGEMENT_UI_OPERATIONS.map(({ path }) => path)).toContain('/admin/resources/{externalId}/grants');
	});

	it('is exported from the package root', () => {
		expect(EXPORTED_OPERATIONS).toBe(MANAGEMENT_UI_OPERATIONS);
	});
});
