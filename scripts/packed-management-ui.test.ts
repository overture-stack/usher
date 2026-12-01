import assert from 'node:assert/strict';
import { suite, test } from 'node:test';

import { compilerErrorsOf, HOST_CASES, type HostCase, hostFindingOf } from './packed-management-ui.ts';

const CASE: HostCase = {
	description: 'a host compiles the page',
	moduleResolution: 'node',
	rule: 'host-sample',
};

suite('compilerErrorsOf', () => {
	test('gives the first three error lines, trimmed, and nothing else the compiler printed', () => {
		const output = [
			'  page.tsx(6,8): error TS2307: Cannot find module.',
			'    The file is in the program because:',
			'page.tsx(14,3): error TS2786: A cannot be used as a JSX component.',
			'page.tsx(15,4): error TS2786: B cannot be used as a JSX component.',
			'page.tsx(16,4): error TS2786: C cannot be used as a JSX component.',
			'Found 4 errors.',
		].join('\n');

		assert.deepEqual(compilerErrorsOf(output), [
			'page.tsx(6,8): error TS2307: Cannot find module.',
			'page.tsx(14,3): error TS2786: A cannot be used as a JSX component.',
			'page.tsx(15,4): error TS2786: B cannot be used as a JSX component.',
		]);
	});

	test('gives no lines for output holding no error', () => {
		assert.deepEqual(compilerErrorsOf('Found 0 errors.\n'), []);
	});
});

suite('hostFindingOf', () => {
	test("passes a case that compiled, with the case's description", () => {
		assert.deepEqual(hostFindingOf(CASE, true, ''), {
			level: 'pass',
			message: 'a host compiles the page',
			rule: 'host-sample',
		});
	});

	test("fails a case that did not compile, quoting the compiler's errors", () => {
		assert.deepEqual(hostFindingOf(CASE, false, 'page.tsx(1,1): error TS2307: Cannot find module.\n'), {
			level: 'fail',
			message: 'a host compiles the page fails: page.tsx(1,1): error TS2307: Cannot find module.',
			rule: 'host-sample',
		});
	});

	test('fails a case that did not compile even when the compiler printed no error line', () => {
		assert.equal(hostFindingOf(CASE, false, '').level, 'fail');
	});
});

suite('HOST_CASES', () => {
	test("resolves once under node, which ignores exports, and once through the package's exports", () => {
		assert.deepEqual(
			HOST_CASES.map(({ moduleResolution }) => moduleResolution),
			['node', 'bundler'],
		);
	});
});
