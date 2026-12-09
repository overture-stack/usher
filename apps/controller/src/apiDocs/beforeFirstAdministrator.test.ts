import assert from 'node:assert/strict';
import { suite, test } from 'node:test';

import { committedContract } from '../../testing/harness/contract.js';

const HTTP_METHODS: readonly string[] = ['delete', 'get', 'patch', 'post', 'put'];

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

// The codes a response's problem schema lists, from each `code` enum among the schema and its `allOf`.
const codesOf = (response: unknown): readonly string[] => {
	const content = isRecord(response) ? response['content'] : undefined;
	const problem = isRecord(content) ? content['application/problem+json'] : undefined;
	const schema = isRecord(problem) ? problem['schema'] : undefined;
	const parts = isRecord(schema) && Array.isArray(schema['allOf']) ? [schema, ...schema['allOf']] : [schema];
	return parts.flatMap((part) => {
		const properties = isRecord(part) ? part['properties'] : undefined;
		const code = isRecord(properties) ? properties['code'] : undefined;
		const listed = isRecord(code) ? code['enum'] : undefined;
		return Array.isArray(listed) ? listed.filter((entry): entry is string => typeof entry === 'string') : [];
	});
};

// Each Management API operation of a contract, as `METHOD path`, with the codes its 403 lists.
const operationsOf = (contract: unknown): readonly { codes: readonly string[]; operation: string }[] => {
	const paths = isRecord(contract) ? contract['paths'] : undefined;
	return Object.entries(isRecord(paths) ? paths : {})
		.filter(([path]) => path.startsWith('/admin/'))
		.flatMap(([path, item]) =>
			Object.entries(isRecord(item) ? item : {})
				.filter(([method]) => HTTP_METHODS.includes(method))
				.map(([method, operation]) => {
					const responses = isRecord(operation) ? operation['responses'] : undefined;
					return {
						codes: codesOf(isRecord(responses) ? responses['403'] : undefined),
						operation: `${method.toUpperCase()} ${path}`,
					};
				}),
		)
		.toSorted((first, second) => first.operation.localeCompare(second.operation));
};

// Nominating, deciding and listing nominations are answered before Usher's first administrator has
// accepted, since accepting a nomination is how the first one comes to be.
const isNominationOperation = (operation: string): boolean =>
	/^[A-Z]+ \/admin\/(?:me\/)?nominations(?:\/|$)/u.test(operation);

suite("the contract's answers before Usher's first administrator", () => {
	test('names noAdministratorYet among the 403 codes of every Management API operation but the nominations', async () => {
		const missing = operationsOf(await committedContract())
			.filter(({ operation }) => !isNominationOperation(operation))
			.filter(({ codes }) => !codes.includes('noAdministratorYet'))
			.map(({ operation }) => operation);

		assert.deepEqual(missing, []);
	});

	test('names noAdministratorYet for no nomination operation, since each is answered before the first administrator', async () => {
		const naming = operationsOf(await committedContract())
			.filter(({ operation }) => isNominationOperation(operation))
			.filter(({ codes }) => codes.includes('noAdministratorYet'))
			.map(({ operation }) => operation);

		assert.deepEqual(naming, []);
	});
});
