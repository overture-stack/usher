import assert from 'node:assert/strict';
import { suite, test } from 'node:test';

import { MANAGEMENT_OPERATIONS } from '@overture-stack/usher-types';

import { committedContract } from '../../testing/harness/contract.js';

const HTTP_METHODS: readonly string[] = ['delete', 'get', 'head', 'options', 'patch', 'post', 'put', 'trace'];

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

// Each Management API path of a contract with its methods, uppercase and sorted, by path.
const contractOperations = (contract: unknown): readonly { methods: readonly string[]; path: string }[] => {
	const paths = isRecord(contract) ? contract['paths'] : undefined;
	return Object.entries(isRecord(paths) ? paths : {})
		.filter(([path]) => path.startsWith('/admin/') || path === '/admin')
		.map(([path, item]) => ({
			methods: Object.keys(isRecord(item) ? item : {})
				.filter((method) => HTTP_METHODS.includes(method))
				.map((method) => method.toUpperCase())
				.toSorted(),
			path,
		}))
		.toSorted((first, second) => first.path.localeCompare(second.path));
};

suite("the Management API's operations for host allowlists", () => {
	test("list exactly the contract's Management API paths, each with exactly its methods", async () => {
		const listed = MANAGEMENT_OPERATIONS.map(({ methods, path }) => ({ methods: [...methods], path })).toSorted(
			(first, second) => first.path.localeCompare(second.path),
		);

		assert.deepEqual(listed, contractOperations(await committedContract()));
	});

	test('are frozen, so no importer can widen an allowlist built on them', () => {
		assert.ok(Object.isFrozen(MANAGEMENT_OPERATIONS));
		assert.ok(
			MANAGEMENT_OPERATIONS.every(
				(operation) => Object.isFrozen(operation) && Object.isFrozen(operation.methods),
			),
		);
	});
});
