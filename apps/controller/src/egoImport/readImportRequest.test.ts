import assert from 'node:assert/strict';
import { suite, test } from 'node:test';

import { readImportRequest } from './readImportRequest.js';

const CONFIGURATION = { accessLevel: 'grant', allStudyPolicies: [], policyPrefixes: ['WW-'] };

const EXPORT = {
	formatVersion: 1,
	groups: [{ description: null, id: 'group-a1', members: ['ego-ana'], name: 'a1' }],
	policies: [
		{
			groupPermissions: [{ accessLevel: 'WRITE', groupId: 'group-a1' }],
			id: 'policy-a1',
			name: 'WW-A1',
			userPermissions: [{ accessLevel: 'READ', userId: 'ego-ana' }],
		},
	],
	studiesHoldingData: ['A1'],
	studyDetails: [{ details: { site: 'Toronto' }, displayName: 'Cardiac', studyId: 'A1' }],
	users: [
		{
			email: 'ana@example.org',
			id: 'ego-ana',
			providerSubjectId: 'subject-ana',
			providerType: 'KEYCLOAK',
			status: 'APPROVED',
		},
	],
};

const BODY = { audiences: ['arranger'], configuration: CONFIGURATION, export: EXPORT };

const detailOf = (body: unknown): string => {
	const reading = readImportRequest(body as Readonly<Record<string, unknown>>);
	assert.equal(reading.kind, 'refused', JSON.stringify(body));
	return reading.kind === 'refused' ? (reading.problem.detail ?? '') : '';
};

const withExport = (changes: Readonly<Record<string, unknown>>) => ({ ...BODY, export: { ...EXPORT, ...changes } });

suite("reading an EGO import's request", () => {
	test('reads a dry run unless apply is true, with its audiences, configuration and export', () => {
		assert.deepEqual(readImportRequest(BODY), {
			input: { apply: false, audiences: ['arranger'], configuration: CONFIGURATION, export: EXPORT },
			kind: 'read',
		});
		assert.equal(
			readImportRequest({ ...BODY, apply: true }).kind === 'read' &&
				(readImportRequest({ ...BODY, apply: true }) as { input: { apply: boolean } }).input.apply,
			true,
		);
	});

	test('reads an export with no study details as having none', () => {
		const { studyDetails: _none, ...exported } = EXPORT;
		const reading = readImportRequest({ ...BODY, export: exported });

		assert.equal(reading.kind, 'read');
		assert.deepEqual(reading.kind === 'read' ? reading.input.export.studyDetails : undefined, []);
	});

	test('refuses an apply that is not a boolean, audiences that are not a list of strings, and a member it does not take', () => {
		assert.match(detailOf({ ...BODY, apply: 'yes' }), /apply, which is neither true nor false/u);
		assert.match(detailOf({ ...BODY, audiences: 'arranger' }), /does not hold audiences as a list of strings/u);
		assert.match(
			detailOf({ configuration: CONFIGURATION, export: EXPORT }),
			/does not hold audiences as a list of strings/u,
		);
		assert.match(
			detailOf({ ...BODY, dryRun: true }),
			/a member other than apply, audiences, configuration and export/u,
		);
	});

	test("refuses a configuration breaking a rule, naming configuration's member and the rule", () => {
		assert.match(
			detailOf({ ...BODY, configuration: { ...CONFIGURATION, policyPrefixes: ['WW-', 'ww-'] } }),
			/holds configuration, which has a policyPrefixes holding a prefix that repeats another, ignoring letter case/u,
		);
		assert.match(detailOf({ ...BODY, configuration: undefined }), /holds configuration, which is not an object/u);
		assert.match(
			detailOf({ ...BODY, configuration: { ...CONFIGURATION, policyPrefixes: [] } }),
			/policyPrefixes that is not a list of at least one string/u,
		);
		assert.match(
			detailOf({ ...BODY, configuration: { ...CONFIGURATION, accessLevel: undefined } }),
			/holds configuration, which has an accessLevel that is not open, registered or grant/u,
		);
	});

	test('refuses an export of another format version, or one whose lists are not of their shape', () => {
		assert.match(detailOf(withExport({ formatVersion: 2 })), /formatVersion is not 1/u);
		assert.match(detailOf({ ...BODY, export: [] }), /holds export, which is not an object/u);
		assert.match(
			detailOf(withExport({ studiesHoldingData: [1] })),
			/export.studiesHoldingData, which is not a list of strings/u,
		);
		assert.match(detailOf(withExport({ users: {} })), /export.users, which is not a list/u);
		assert.match(
			detailOf(withExport({ users: [{ ...EXPORT.users[0], status: 'ACTIVE' }] })),
			/export.users, which holds a user that is not an object/u,
		);
		assert.match(
			detailOf(
				withExport({
					policies: [
						{ ...EXPORT.policies[0], groupPermissions: [{ accessLevel: 'ADMIN', groupId: 'group-a1' }] },
					],
				}),
			),
			/export.policies, which holds a policy whose groupPermissions holds a permission/u,
		);
		assert.match(
			detailOf(withExport({ groups: [{ ...EXPORT.groups[0], members: [7] }] })),
			/export.groups, which holds a group that is not an object/u,
		);
		assert.match(
			detailOf(withExport({ studyDetails: [{ details: { site: 3 }, studyId: 'A1' }] })),
			/export.studyDetails, which holds details/u,
		);
	});

	test('refuses an export naming an id twice, or a group or user it does not hold', () => {
		const ana = EXPORT.users[0];
		assert.match(detailOf(withExport({ users: [ana, ana] })), /a user whose id repeats another/u);
		assert.match(
			detailOf(withExport({ groups: [EXPORT.groups[0], EXPORT.groups[0]] })),
			/a group whose id repeats another/u,
		);
		assert.match(
			detailOf(withExport({ policies: [EXPORT.policies[0], EXPORT.policies[0]] })),
			/a policy whose id repeats another/u,
		);
		assert.match(
			detailOf(withExport({ studyDetails: [{ studyId: 'A1' }, { studyId: 'A1' }] })),
			/names a study twice/u,
		);
		assert.match(
			detailOf(withExport({ groups: [{ ...EXPORT.groups[0], members: ['ego-nobody'] }] })),
			/a member that export.users does not hold/u,
		);
		assert.match(
			detailOf(
				withExport({
					policies: [
						{ ...EXPORT.policies[0], groupPermissions: [{ accessLevel: 'WRITE', groupId: 'group-none' }] },
					],
				}),
			),
			/names a group that export.groups does not hold/u,
		);
		assert.match(
			detailOf(
				withExport({
					policies: [
						{ ...EXPORT.policies[0], userPermissions: [{ accessLevel: 'WRITE', userId: 'ego-none' }] },
					],
				}),
			),
			/names a user that export.users does not hold/u,
		);
	});

	test('names no value it refuses', () => {
		const marker = 'VALUE-THAT-MUST-NOT-ECHO';
		[
			withExport({
				users: [
					{ ...EXPORT.users[0], id: marker },
					{ ...EXPORT.users[0], id: marker },
				],
			}),
			withExport({ groups: [{ ...EXPORT.groups[0], members: [marker] }] }),
			{ ...BODY, configuration: { ...CONFIGURATION, policyPrefixes: [marker, marker.toLowerCase()] } },
		].forEach((body) => {
			assert.equal(detailOf(body).toLowerCase().includes(marker.toLowerCase()), false);
		});
	});
});
