import assert from 'node:assert/strict';
import { suite, test } from 'node:test';

import { readResourceUpdate } from './readResourceUpdate.js';

const read = (body: Readonly<Record<string, unknown>> | undefined): ReturnType<typeof readResourceUpdate> =>
	readResourceUpdate(body);

const codeOf = (reading: ReturnType<typeof readResourceUpdate>): string =>
	reading.kind === 'refused' ? reading.problem.code : 'read';

const statusOf = (reading: ReturnType<typeof readResourceUpdate>): number =>
	reading.kind === 'refused' ? reading.problem.status : 200;

// A name in NFD form: each é is two code units, one character once normalized to NFC.
const decomposed = (characters: number): string => 'é'.repeat(characters);

suite("reading an update of a resource's details", () => {
	test('reads each member sent exactly as sent, and leaves out each one not sent', () => {
		assert.deepEqual(
			read({
				accessLevel: 'registered',
				description: 'Échantillons "bruts", Montréal',
				displayName: 'Étude des eaux usées',
				details: { organization: 'Lakeshore Example Institute' },
			}),
			{
				input: {
					accessLevel: 'registered',
					description: 'Échantillons "bruts", Montréal',
					displayName: 'Étude des eaux usées',
					details: { organization: 'Lakeshore Example Institute' },
				},
				kind: 'read',
			},
		);
		assert.deepEqual(read({ description: 'Only this' }), { input: { description: 'Only this' }, kind: 'read' });
		assert.deepEqual(read({}), { input: {}, kind: 'read' });
		assert.deepEqual(read(undefined), { input: {}, kind: 'read' });
	});

	test('reads whether the curators reach the staged records as true and as false, and leaves it out when not sent', () => {
		assert.deepEqual(read({ curatorsReachStagedRecords: true }), {
			input: { curatorsReachStagedRecords: true },
			kind: 'read',
		});
		assert.deepEqual(read({ curatorsReachStagedRecords: false, description: 'Only this' }), {
			input: { curatorsReachStagedRecords: false, description: 'Only this' },
			kind: 'read',
		});
		assert.deepEqual(read({ description: 'Only this' }), { input: { description: 'Only this' }, kind: 'read' });
	});

	test('refuses whether the curators reach the staged records as null or anything but true or false 400 unreadableBody, naming the rule', () => {
		const bodies = [
			{ curatorsReachStagedRecords: null },
			{ curatorsReachStagedRecords: 'true' },
			{ curatorsReachStagedRecords: 1 },
			{ curatorsReachStagedRecords: [] },
			{ curatorsReachStagedRecords: {} },
		];

		assert.deepEqual(
			bodies.map((body) => [statusOf(read(body)), codeOf(read(body))]),
			bodies.map(() => [400, 'unreadableBody']),
		);
		assert.match(
			(() => {
				const reading = read({ curatorsReachStagedRecords: null });
				return reading.kind === 'refused' ? (reading.problem.detail ?? '') : '';
			})(),
			/holds curatorsReachStagedRecords as something other than true or false/u,
		);
	});

	test('reads null as clearing a description or a detail value', () => {
		assert.deepEqual(read({ description: null, details: { funder: null, organization: 'Example' } }), {
			input: { description: null, details: { funder: null, organization: 'Example' } },
			kind: 'read',
		});
	});

	test('refuses a member of the wrong type 400 unreadableBody', () => {
		const bodies = [
			{ displayName: 7 },
			{ description: 7 },
			{ accessLevel: 7 },
			{ details: ['organization'] },
			{ details: 'organization' },
			{ details: null },
			{ details: { organization: 7 } },
		];

		assert.deepEqual(
			bodies.map((body) => [statusOf(read(body)), codeOf(read(body))]),
			bodies.map(() => [400, 'unreadableBody']),
		);
	});

	test('refuses a member of the wrong type 400 before any member not taken 422', () => {
		assert.deepEqual([statusOf(read({ externalId: 'STUDY-A2', details: [] }))], [400]);
	});

	test('refuses externalId, applications, owners and any unknown member 422 memberNotSettable', () => {
		const bodies = [
			{ externalId: 'STUDY-A2' },
			{ applications: [] },
			{ owners: [] },
			{ retired: true },
			{ description: 'Valid', owners: [{ subject: 'subject-ana' }] },
		];

		assert.deepEqual(
			bodies.map((body) => [statusOf(read(body)), codeOf(read(body))]),
			bodies.map(() => [422, 'memberNotSettable']),
		);
	});

	test('names the members the update takes, and that the externalId stays as registered, when it refuses a member not taken', () => {
		const reading = read({ externalId: 'STUDY-A2' });

		assert.match(
			reading.kind === 'refused' ? (reading.problem.detail ?? '') : '',
			/externalId it was registered under/u,
		);
		assert.match(
			reading.kind === 'refused' ? (reading.problem.detail ?? '') : '',
			/accessLevel, curatorsReachStagedRecords, description, details and displayName/u,
		);
	});

	test('refuses a display name null, empty or blank once trimmed 422 displayNameBlank', () => {
		assert.deepEqual(
			[read({ displayName: '' }), read({ displayName: '   ' }), read({ displayName: null })].map(codeOf),
			['displayNameBlank', 'displayNameBlank', 'displayNameBlank'],
		);
	});

	test('refuses a display name of 257 characters 422 displayNameTooLong, and accepts 256, a decomposed one included', () => {
		const accepted = decomposed(256);
		const readings = [
			read({ displayName: 'D'.repeat(257) }),
			read({ displayName: 'D'.repeat(256) }),
			read({ displayName: accepted }),
		];

		assert.equal(accepted.length, 512);
		assert.deepEqual(readings.map(codeOf), ['displayNameTooLong', 'read', 'read']);
		assert.deepEqual(readings.map(statusOf), [422, 200, 200]);
		assert.deepEqual(readings[2], { input: { displayName: accepted }, kind: 'read' });
	});

	test('refuses a description of 4097 characters 422 descriptionTooLong, and accepts 4096', () => {
		const readings = [read({ description: 'd'.repeat(4097) }), read({ description: 'd'.repeat(4096) })];

		assert.deepEqual(readings.map(codeOf), ['descriptionTooLong', 'read']);
		assert.equal(statusOf(readings[0] ?? read({})), 422);
	});

	test('refuses an access level that is null or not one of open, registered and grant 422 unknownAccessLevel', () => {
		const readings = [read({ accessLevel: 'public' }), read({ accessLevel: null }), read({ accessLevel: 'Open' })];

		assert.deepEqual(readings.map(codeOf), ['unknownAccessLevel', 'unknownAccessLevel', 'unknownAccessLevel']);
		assert.deepEqual(readings.map(statusOf), [422, 422, 422]);
	});

	test("judges registration's rules in registration's order: the display name, then the description, then the access level", () => {
		assert.equal(
			codeOf(read({ accessLevel: 'public', description: 'd'.repeat(4097), displayName: '' })),
			'displayNameBlank',
		);
		assert.equal(codeOf(read({ accessLevel: 'public', description: 'd'.repeat(4097) })), 'descriptionTooLong');
	});

	test('reads each access level of the three', () => {
		assert.deepEqual(
			['open', 'registered', 'grant'].map((accessLevel) => read({ accessLevel })),
			['open', 'registered', 'grant'].map((accessLevel) => ({ input: { accessLevel }, kind: 'read' })),
		);
	});
});
