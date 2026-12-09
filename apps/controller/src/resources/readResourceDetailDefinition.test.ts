import assert from 'node:assert/strict';
import { suite, test } from 'node:test';

import { readResourceDetailDefinition } from './readResourceDetailDefinition.js';

const read = (body: Readonly<Record<string, unknown>> | undefined): ReturnType<typeof readResourceDetailDefinition> =>
	readResourceDetailDefinition(body);

const codeOf = (reading: ReturnType<typeof readResourceDetailDefinition>): string =>
	reading.kind === 'refused' ? reading.problem.code : 'read';

const statusOf = (reading: ReturnType<typeof readResourceDetailDefinition>): number =>
	reading.kind === 'refused' ? reading.problem.status : 200;

suite("reading a resource detail's definition", () => {
	test('reads a name and a description exactly as sent, and a description left out as none', () => {
		assert.deepEqual(read({ description: 'Who runs the study', name: 'organization' }), {
			input: { description: 'Who runs the study', name: 'organization' },
			kind: 'read',
		});
		assert.deepEqual(read({ name: 'Funder_2' }), {
			input: { description: null, name: 'Funder_2' },
			kind: 'read',
		});
		assert.deepEqual(read({ description: '', name: 'funder' }), {
			input: { description: '', name: 'funder' },
			kind: 'read',
		});
	});

	test('refuses a body by its shape 400 unreadableBody: none, a member not taken, no name, or a name or description of another type, null included', () => {
		const bodies = [
			undefined,
			{},
			{ description: 'Who funds it' },
			{ name: 'funder', values: [] },
			{ name: null },
			{ name: 7 },
			{ name: ['funder'] },
			{ name: 'funder', description: null },
			{ name: 'funder', description: 7 },
			{ name: 'funder', description: { text: 'Who funds it' } },
		];

		const readings = bodies.map(read);

		assert.deepEqual(
			readings.map((reading) => [statusOf(reading), codeOf(reading)]),
			bodies.map(() => [400, 'unreadableBody']),
		);
	});

	test('names in a refusal of its shape the rule broken, never a value sent', () => {
		const readings = [
			read({ name: 'funder', sentByTheCaller: 'x' }),
			read({ description: 'Who funds it' }),
			read({ name: 7 }),
			read({ description: null, name: 'funder' }),
		];

		assert.deepEqual(
			readings.map((reading) => (reading.kind === 'refused' ? reading.problem.detail : undefined)),
			[
				'The body holds a member this operation does not take: it takes name and description alone.',
				'The body lacks the member name.',
				'The body holds name as something other than a string.',
				'The body holds description as something other than a string.',
			],
		);
	});

	test('refuses a name by the first rule of its form it breaks, 422, naming that rule: its length, then its characters', () => {
		const names = [
			'',
			'a'.repeat(129),
			'__proto__',
			'2fast',
			'org-name',
			'org.name',
			'org name',
			'Étude',
			'org\u0000',
		];

		const readings = names.map((name) => read({ name }));

		assert.deepEqual(
			readings.map((reading) => [statusOf(reading), codeOf(reading)]),
			[
				[422, 'resourceDetailNameLength'],
				[422, 'resourceDetailNameLength'],
				[422, 'resourceDetailNameCharacters'],
				[422, 'resourceDetailNameCharacters'],
				[422, 'resourceDetailNameCharacters'],
				[422, 'resourceDetailNameCharacters'],
				[422, 'resourceDetailNameCharacters'],
				[422, 'resourceDetailNameCharacters'],
				[422, 'resourceDetailNameCharacters'],
			],
		);
	});

	test("says in a name's refusal the rule broken, and the form a name takes, never the name sent", () => {
		const readings = [read({ name: '' }), read({ name: '__proto__' })];

		assert.deepEqual(
			readings.map((reading) => (reading.kind === 'refused' ? reading.problem.detail : undefined)),
			[
				'name holds from 1 to 128 characters.',
				'name starts with an ASCII letter and holds ASCII letters, digits and underscores alone.',
			],
		);
	});

	test('refuses a description over 4096 characters once normalized to NFC 422 descriptionTooLong, after the name is judged, and keeps one of 4096', () => {
		const long = 'a'.repeat(4097);

		assert.equal(codeOf(read({ description: long, name: 'funder' })), 'descriptionTooLong');
		assert.equal(statusOf(read({ description: long, name: 'funder' })), 422);
		assert.equal(codeOf(read({ description: long, name: '2fast' })), 'resourceDetailNameCharacters');
		assert.equal(codeOf(read({ description: 'a'.repeat(4096), name: 'funder' })), 'read');
	});

	test('reads a name in no other letter case than sent', () => {
		const reading = read({ name: 'FunderName' });

		assert.deepEqual(reading.kind === 'read' ? reading.input.name : reading, 'FunderName');
	});
});
