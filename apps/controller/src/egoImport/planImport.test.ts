import assert from 'node:assert/strict';
import { suite, test } from 'node:test';

import { importLookups } from './importLookups.js';
import { planImport } from './planImport.js';
import type {
	AddressAnswer,
	EgoAccessLevel,
	EgoExport,
	EgoGroup,
	EgoPolicy,
	EgoUser,
	ImportInput,
	ImportStore,
	ReportedMember,
	ReportedStudy,
	SubjectAnswer,
} from './types.js';

const ADMINISTRATOR = 'subject-administrator';

const CONFIGURATION = {
	accessLevel: 'grant',
	allStudyPolicies: ['WW-ALL'],
	policyPrefixes: ['WW-', 'WW-STUDY-'],
} as const;

// The platform's maximum length of an externalId, as a store holding no instance setting would judge it.
const PLATFORM_MAXIMUM = 128;

const EMPTY_STORE: ImportStore = {
	definedDetailNames: [],
	externalIdMaximumLength: PLATFORM_MAXIMUM,
	resources: [],
	submitterGrants: [],
};

// A Keycloak user approved in EGO, whose subject the directory holds under the same address.
const keycloakUser = (name: string, overrides: Partial<EgoUser> = {}): EgoUser => ({
	email: `${name}@example.org`,
	id: `ego-${name}`,
	providerSubjectId: `subject-${name}`,
	providerType: 'KEYCLOAK',
	status: 'APPROVED',
	...overrides,
});

const groupOf = (name: string, members: readonly string[]): EgoGroup => ({
	description: null,
	id: `group-${name}`,
	members: members.map((member) => `ego-${member}`),
	name,
});

const policyOf = (
	name: string,
	groups: readonly (readonly [string, EgoAccessLevel])[],
	users: readonly (readonly [string, EgoAccessLevel])[] = [],
): EgoPolicy => ({
	groupPermissions: groups.map(([group, accessLevel]) => ({ accessLevel, groupId: `group-${group}` })),
	id: `policy-${name}`,
	name,
	userPermissions: users.map(([user, accessLevel]) => ({ accessLevel, userId: `ego-${user}` })),
});

interface World {
	addresses?: Readonly<Record<string, AddressAnswer>>;
	groups?: readonly EgoGroup[];
	holdingData?: readonly string[];
	policies: readonly EgoPolicy[];
	store?: ImportStore;
	studyDetails?: EgoExport['studyDetails'];
	subjects?: Readonly<Record<string, SubjectAnswer>>;
	users?: readonly EgoUser[];
}

// The directory, unless told otherwise, holds each Keycloak user's subject under their EGO address,
// and resolves that address to the subject.
const inputOf = (world: World): ImportInput => {
	const users = world.users ?? [];
	const held = users.filter(({ providerType }) => providerType === 'KEYCLOAK');
	return {
		administratorSubject: ADMINISTRATOR,
		configuration: CONFIGURATION,
		directory: {
			addresses: new Map(
				Object.entries({
					...Object.fromEntries(
						held.flatMap(({ email, providerSubjectId }) =>
							email === null
								? []
								: [[email.toLowerCase(), { kind: 'resolved', subject: providerSubjectId }]],
						),
					),
					...world.addresses,
				}),
			),
			subjects: new Map(
				Object.entries({
					...Object.fromEntries(
						held.map(({ email, providerSubjectId }) => [providerSubjectId, { email, kind: 'held' }]),
					),
					...world.subjects,
				}),
			),
		},
		export: {
			formatVersion: 1,
			groups: world.groups ?? [],
			policies: world.policies,
			studiesHoldingData: world.holdingData ?? [],
			studyDetails: world.studyDetails ?? [],
			users,
		},
		store: world.store ?? EMPTY_STORE,
	};
};

const studyNamed = (world: World, studyId: string): ReportedStudy => {
	const study = planImport(inputOf(world)).report.studies.find((reported) => reported.studyId === studyId);
	assert.ok(study, `the report names ${studyId}`);
	return study;
};

const memberOf = (study: ReportedStudy, name: string): ReportedMember => {
	const member = study.members.find(({ egoId }) => egoId === `ego-${name}`);
	assert.ok(member, `the study lists ${name}`);
	return member;
};

// One study, STUDY-A1, whose one policy gives one group, holding the users given, the access given.
const oneStudy = (users: readonly EgoUser[], accessLevel: EgoAccessLevel = 'WRITE'): World => ({
	groups: [
		groupOf(
			'a1-submitters',
			users.map(({ id }) => id.replace(/^ego-/u, '')),
		),
	],
	policies: [policyOf('WW-STUDY-A1', [['a1-submitters', accessLevel]])],
	users,
});

suite('planning an EGO import: studies', () => {
	test("reads a study's id by the longest configured prefix, naming what each shorter one reads", () => {
		const study = studyNamed(oneStudy([]), 'A1');

		assert.equal(study.outcome, 'registered');
		assert.deepEqual(study.otherReadings, ['STUDY-A1']);
		assert.deepEqual(study.policies, ['WW-STUDY-A1']);
	});

	test('takes every policy naming one study as one resource, and leaves alone a policy matching only ignoring case, one matching no prefix, and an all-study one', () => {
		const plan = planImport(
			inputOf({
				policies: [
					policyOf('WW-STUDY-A1', []),
					policyOf('WW-A1', []),
					policyOf('ww-study-b2', []),
					policyOf('SONG-A1', []),
					policyOf('WW-ALL', []),
				],
			}),
		);

		assert.deepEqual(
			plan.report.studies.map(({ policies, studyId }) => ({ policies, studyId })),
			[{ policies: ['WW-A1', 'WW-STUDY-A1'], studyId: 'A1' }],
		);
		assert.deepEqual(plan.report.caseOnlyMatches, ['ww-study-b2']);
		assert.deepEqual(plan.report.unmatchedPolicies, ['SONG-A1']);
		assert.equal(
			plan.report.studies.some(({ studyId }) => studyId === 'ALL'),
			false,
		);
	});

	test("reports a study breaking only the allowed set's rules when it holds data, and skips it when it holds none", () => {
		const plan = planImport(
			inputOf({
				holdingData: ['-A1'],
				policies: [policyOf('WW-STUDY--A1', []), policyOf('WW-STUDY-a b', []), policyOf('WW-STUDY-É', [])],
			}),
		);
		const byId = new Map(plan.report.studies.map((study) => [study.studyId, study]));

		assert.deepEqual(
			{ outcome: byId.get('-A1')?.outcome, reasons: byId.get('-A1')?.reasons },
			{ outcome: 'reported', reasons: ['badFirstCharacter'] },
		);
		assert.deepEqual(
			{ outcome: byId.get('a b')?.outcome, reasons: byId.get('a b')?.reasons },
			{ outcome: 'skipped', reasons: ['outsideCharacterSet'] },
		);
		assert.deepEqual(
			{ outcome: byId.get('É')?.outcome, reasons: byId.get('É')?.reasons },
			{ outcome: 'skipped', reasons: ['outsideCharacterSet', 'badFirstCharacter'] },
		);
		assert.deepEqual(plan.writes.resources, []);
	});

	test("reports a study breaking any of the import's own rules whether or not it holds data, listing every rule broken in the ruled order", () => {
		const plan = planImport(
			inputOf({
				policies: [
					policyOf('WW-STUDY-__proto__', []),
					policyOf('WW-STUDY-a b*', []),
					policyOf('WW-STUDY-', []),
					policyOf('WW-STUDY-e\u0301x', []),
				],
			}),
		);
		const byId = new Map(plan.report.studies.map((study) => [study.studyId, study]));

		assert.deepEqual(
			{ outcome: byId.get('__proto__')?.outcome, reasons: byId.get('__proto__')?.reasons },
			{ outcome: 'reported', reasons: ['badFirstCharacter', 'prototypeName'] },
		);
		assert.deepEqual(
			{ outcome: byId.get('a b*')?.outcome, reasons: byId.get('a b*')?.reasons },
			{ outcome: 'reported', reasons: ['outsideCharacterSet', 'filterMarker'] },
		);
		assert.deepEqual(
			{ outcome: byId.get('')?.outcome, reasons: byId.get('')?.reasons },
			{ outcome: 'reported', reasons: ['emptyId'] },
		);
		assert.deepEqual(byId.get('e\u0301x')?.reasons, ['outsideCharacterSet', 'notNfc']);
		assert.deepEqual(plan.writes.resources, []);
	});

	test('reports both studies whose ids differ only in letter case, holding data or not', () => {
		const plan = planImport(inputOf({ policies: [policyOf('WW-STUDY-A1', []), policyOf('WW-STUDY-a1', [])] }));

		assert.deepEqual(
			plan.report.studies.map(({ outcome, reasons, studyId }) => ({ outcome, reasons, studyId })),
			[
				{ outcome: 'reported', reasons: ['caseVariant'], studyId: 'A1' },
				{ outcome: 'reported', reasons: ['caseVariant'], studyId: 'a1' },
			],
		);
		assert.deepEqual(plan.writes.resources, []);
	});

	test('reports a study matching a resource only ignoring case, and one whose resource is retired, and takes a live exact match as existing', () => {
		const plan = planImport(
			inputOf({
				policies: [policyOf('WW-STUDY-A1', []), policyOf('WW-STUDY-B2', []), policyOf('WW-STUDY-C3', [])],
				store: {
					...EMPTY_STORE,
					resources: [
						{ externalId: 'a1', retired: false },
						{ externalId: 'B2', retired: true },
						{ externalId: 'C3', retired: false },
					],
				},
			}),
		);

		assert.deepEqual(
			plan.report.studies.map(({ outcome, reasons, studyId }) => ({ outcome, reasons, studyId })),
			[
				{ outcome: 'reported', reasons: ['caseVariantOfResource'], studyId: 'A1' },
				{ outcome: 'reported', reasons: ['retiredResource'], studyId: 'B2' },
				{ outcome: 'existing', reasons: [], studyId: 'C3' },
			],
		);
		assert.deepEqual(plan.writes.resources, []);
		assert.deepEqual(plan.report.resourcesWithoutOwner, []);
	});

	test("registers a new study with the configured access level, its details' name and description, reporting every detail value the instance does not define", () => {
		const plan = planImport(
			inputOf({
				policies: [policyOf('WW-STUDY-A1', []), policyOf('WW-STUDY-B2', [])],
				studyDetails: [
					{
						description: 'Cardiac outcomes',
						displayName: 'Cardiac',
						details: { organ: 'heart' },
						studyId: 'A1',
					},
				],
			}),
		);

		assert.deepEqual(plan.writes.resources, [
			{
				accessLevel: 'grant',
				description: 'Cardiac outcomes',
				externalId: 'A1',
				detailValues: {},
				name: 'Cardiac',
			},
			{ accessLevel: 'grant', description: null, externalId: 'B2', detailValues: {}, name: 'B2' },
		]);
		assert.deepEqual(plan.report.studies[0]?.undefinedDetails, [{ name: 'organ', value: 'heart' }]);
		assert.deepEqual(plan.report.resourcesWithoutOwner, ['A1', 'B2']);
	});

	test('reports a study whose display name is blank, or whose display name or description is too long once normalized to NFC, registering none of them', () => {
		const ana = keycloakUser('ana');
		const world: World = {
			groups: [groupOf('b1-submitters', ['ana'])],
			policies: [
				policyOf('WW-STUDY-B1', [['b1-submitters', 'WRITE']]),
				policyOf('WW-STUDY-B1x', []),
				policyOf('WW-STUDY-C1', []),
				policyOf('WW-STUDY-D1', []),
				policyOf('WW-STUDY-F1', []),
			],
			studyDetails: [
				{ displayName: '', studyId: 'B1' },
				{ displayName: '   ', studyId: 'B1x' },
				{ displayName: 'a'.repeat(257), studyId: 'C1' },
				{ description: 'a'.repeat(4097), studyId: 'D1' },
				{ description: 'a'.repeat(4097), displayName: 'a'.repeat(257), studyId: 'F1' },
			],
			users: [ana],
		};
		const plan = planImport(inputOf(world));

		assert.deepEqual(
			plan.report.studies.map(({ outcome, reasons, studyId }) => ({ outcome, reasons, studyId })),
			[
				{ outcome: 'reported', reasons: ['displayNameBlank'], studyId: 'B1' },
				{ outcome: 'reported', reasons: ['displayNameBlank'], studyId: 'B1x' },
				{ outcome: 'reported', reasons: ['displayNameTooLong'], studyId: 'C1' },
				{ outcome: 'reported', reasons: ['descriptionTooLong'], studyId: 'D1' },
				{ outcome: 'reported', reasons: ['displayNameTooLong', 'descriptionTooLong'], studyId: 'F1' },
			],
		);
		assert.deepEqual(plan.writes.resources, []);
		assert.deepEqual(memberOf(studyNamed(world, 'B1'), 'ana'), {
			address: 'ana@example.org',
			addressDiffers: false,
			egoId: 'ego-ana',
			policies: ['WW-STUDY-B1'],
			reason: 'studyNotImported',
			resolution: null,
			subject: null,
		});
		assert.deepEqual(plan.writes.grants, []);
	});

	test('registers a study whose display name and description sit exactly at their limits once normalized to NFC', () => {
		const displayName = `e\u0301${'a'.repeat(255)}`;
		const description = 'a'.repeat(4096);
		const plan = planImport(
			inputOf({
				policies: [policyOf('WW-STUDY-E1', [])],
				studyDetails: [{ description, displayName, studyId: 'E1' }],
			}),
		);

		assert.deepEqual(
			plan.report.studies.map(({ outcome, reasons, studyId }) => ({ outcome, reasons, studyId })),
			[{ outcome: 'registered', reasons: [], studyId: 'E1' }],
		);
		assert.equal(plan.writes.resources[0]?.name, displayName);
		assert.equal(plan.writes.resources[0]?.description, description);
	});

	test('judges the details of no existing resource and no skipped study, adding them to a study reported for any other reason', () => {
		const plan = planImport(
			inputOf({
				holdingData: ['-A1', '-D4'],
				policies: [
					policyOf('WW-STUDY-B2', []),
					policyOf('WW-STUDY-C3', []),
					policyOf('WW-STUDY--A1', []),
					policyOf('WW-STUDY--D4', []),
					policyOf('WW-STUDY-a b', []),
				],
				store: {
					...EMPTY_STORE,
					resources: [
						{ externalId: 'B2', retired: true },
						{ externalId: 'C3', retired: false },
						{ externalId: '-D4', retired: false },
					],
				},
				studyDetails: [
					{ displayName: '', studyId: 'B2' },
					{ displayName: '', studyId: 'C3' },
					{ displayName: '', studyId: '-A1' },
					{ displayName: '', studyId: '-D4' },
					{ displayName: '', studyId: 'a b' },
				],
			}),
		);

		assert.deepEqual(
			plan.report.studies.map(({ outcome, reasons, studyId }) => ({ outcome, reasons, studyId })),
			[
				{ outcome: 'reported', reasons: ['badFirstCharacter', 'displayNameBlank'], studyId: '-A1' },
				{ outcome: 'reported', reasons: ['badFirstCharacter'], studyId: '-D4' },
				{ outcome: 'reported', reasons: ['retiredResource', 'displayNameBlank'], studyId: 'B2' },
				{ outcome: 'existing', reasons: [], studyId: 'C3' },
				{ outcome: 'skipped', reasons: ['outsideCharacterSet'], studyId: 'a b' },
			],
		);
		assert.deepEqual(plan.writes.resources, []);
	});

	test('writes the values of the details the instance defines, and never changes an existing resource', () => {
		const details = [{ displayName: 'Renamed', details: { organ: 'heart', site: 'Toronto' }, studyId: 'A1' }];
		const fresh = planImport(
			inputOf({
				policies: [policyOf('WW-STUDY-A1', [])],
				store: { ...EMPTY_STORE, definedDetailNames: ['site'] },
				studyDetails: details,
			}),
		);
		const existing = planImport(
			inputOf({
				policies: [policyOf('WW-STUDY-A1', [])],
				store: {
					...EMPTY_STORE,
					definedDetailNames: ['site'],
					resources: [{ externalId: 'A1', retired: false }],
				},
				studyDetails: details,
			}),
		);

		assert.deepEqual(fresh.writes.resources[0]?.detailValues, { site: 'Toronto' });
		assert.deepEqual(fresh.report.studies[0]?.undefinedDetails, [{ name: 'organ', value: 'heart' }]);
		assert.deepEqual(existing.writes.resources, []);
	});

	test('leaves out of dataWithoutPolicy a study whose id a prefix reads only ignoring letter case', () => {
		const plan = planImport(inputOf({ holdingData: ['B2', 'Z9'], policies: [policyOf('ww-study-B2', [])] }));

		assert.deepEqual(plan.report.caseOnlyMatches, ['ww-study-B2']);
		assert.deepEqual(plan.report.dataWithoutPolicy, ['Z9']);
	});

	test('lists the studies holding data whose id no prefix reads from any policy', () => {
		const plan = planImport(inputOf({ holdingData: ['A1', 'Z9', 'Z9'], policies: [policyOf('WW-STUDY-A1', [])] }));

		assert.deepEqual(plan.report.dataWithoutPolicy, ['Z9']);
	});
});

suite('planning an EGO import: members', () => {
	test('writes a submitter grant to an approved member holding WRITE through a group, found by subject', () => {
		const ana = keycloakUser('ana');
		const plan = planImport(inputOf(oneStudy([ana])));

		assert.deepEqual(memberOf(studyNamed(oneStudy([ana]), 'A1'), 'ana'), {
			address: 'ana@example.org',
			addressDiffers: false,
			egoId: 'ego-ana',
			policies: ['WW-STUDY-A1'],
			reason: null,
			resolution: 'subject',
			subject: 'subject-ana',
		});
		assert.deepEqual(plan.writes.grants, [{ externalId: 'A1', subject: 'subject-ana' }]);
	});

	test("denies a member whom any of the study's policies denies, though another gives them WRITE", () => {
		const ana = keycloakUser('ana');
		const world: World = {
			groups: [groupOf('submitters', ['ana']), groupOf('blocked', ['ana'])],
			policies: [policyOf('WW-STUDY-A1', [['submitters', 'WRITE']]), policyOf('WW-A1', [['blocked', 'DENY']])],
			users: [ana],
		};

		assert.equal(memberOf(studyNamed(world, 'A1'), 'ana').reason, 'denied');
		assert.deepEqual(planImport(inputOf(world)).writes.grants, []);
	});

	test('writes nothing for WRITE held directly, or READ alone, naming each', () => {
		const ana = keycloakUser('ana');
		const bo = keycloakUser('bo');
		const world: World = {
			groups: [groupOf('readers', ['bo'])],
			policies: [policyOf('WW-STUDY-A1', [['readers', 'READ']], [['ana', 'WRITE']])],
			users: [ana, bo],
		};
		const study = studyNamed(world, 'A1');

		assert.equal(memberOf(study, 'ana').reason, 'userPermission');
		assert.equal(memberOf(study, 'bo').reason, 'readPermission');
		assert.deepEqual(planImport(inputOf(world)).writes.grants, []);
	});

	test('writes nothing for a member EGO does not hold as approved, seeking no account for them', () => {
		const users = [
			keycloakUser('ana', { status: 'DISABLED' }),
			keycloakUser('bo', { status: 'PENDING' }),
			keycloakUser('cy', { status: 'REJECTED' }),
		];
		const study = studyNamed(oneStudy(users), 'A1');

		assert.deepEqual(
			study.members.map(({ reason, resolution, subject }) => ({ reason, resolution, subject })),
			[
				{ reason: 'disabledInEgo', resolution: null, subject: null },
				{ reason: 'pendingInEgo', resolution: null, subject: null },
				{ reason: 'rejectedInEgo', resolution: null, subject: null },
			],
		);
	});

	test('names the members missing from some of the groups given WRITE across the study, granting them all the same', () => {
		const ana = keycloakUser('ana');
		const bo = keycloakUser('bo');
		const world: World = {
			groups: [groupOf('song', ['ana', 'bo']), groupOf('score', ['ana'])],
			policies: [policyOf('WW-STUDY-A1', [['song', 'WRITE']]), policyOf('WW-A1', [['score', 'WRITE']])],
			users: [ana, bo],
		};
		const study = studyNamed(world, 'A1');

		assert.deepEqual(study.missingFromSomeGroups, [{ address: 'bo@example.org', egoId: 'ego-bo' }]);
		assert.deepEqual(
			planImport(inputOf(world)).writes.grants.map(({ subject }) => subject),
			['subject-ana', 'subject-bo'],
		);
	});

	test('seeks by address a Keycloak member whose subject the directory does not hold, writing nothing for an address held by no account or by several, or for a member with no address in EGO', () => {
		const users = [
			keycloakUser('ana', { providerSubjectId: 'subject-gone-ana' }),
			keycloakUser('bo', { providerSubjectId: 'subject-gone-bo' }),
			keycloakUser('cy', { providerSubjectId: 'subject-gone-cy' }),
			keycloakUser('dee', { email: null, providerSubjectId: 'subject-gone-dee' }),
		];
		const world: World = {
			...oneStudy(users),
			addresses: {
				'ana@example.org': { kind: 'resolved', subject: 'subject-ana' },
				'bo@example.org': { kind: 'none' },
				'cy@example.org': { kind: 'several' },
			},
			subjects: Object.fromEntries(users.map(({ providerSubjectId }) => [providerSubjectId, { kind: 'absent' }])),
		};
		const study = studyNamed(world, 'A1');

		assert.deepEqual(
			study.members.map(({ reason, resolution, subject }) => ({ reason, resolution, subject })),
			[
				{ reason: null, resolution: 'addressAfterUnknownSubject', subject: 'subject-ana' },
				{ reason: 'noAccount', resolution: 'addressAfterUnknownSubject', subject: null },
				{ reason: 'twoAccounts', resolution: 'addressAfterUnknownSubject', subject: null },
				{ reason: 'noAddressInEgo', resolution: null, subject: null },
			],
		);
		assert.deepEqual(planImport(inputOf(world)).writes.grants, [{ externalId: 'A1', subject: 'subject-ana' }]);
	});

	test('reads an address recorded in place of a Keycloak subject as the address, and seeks any other provider by address', () => {
		const ana = keycloakUser('ana', { email: null, providerSubjectId: 'Ana@Example.org' });
		const bo = keycloakUser('bo', { providerSubjectId: 'google-bo', providerType: 'GOOGLE' });
		const world: World = {
			...oneStudy([ana, bo]),
			addresses: {
				'ana@example.org': { kind: 'resolved', subject: 'subject-ana' },
				'bo@example.org': { kind: 'resolved', subject: 'subject-bo' },
			},
		};
		const study = studyNamed(world, 'A1');

		assert.deepEqual(
			[memberOf(study, 'ana'), memberOf(study, 'bo')].map(({ resolution, subject }) => ({ resolution, subject })),
			[
				{ resolution: 'legacySubjectAsAddress', subject: 'subject-ana' },
				{ resolution: 'address', subject: 'subject-bo' },
			],
		);
	});

	test('writes nothing for a member whose subject and address name different accounts, and marks one found by subject whose account holds another address', () => {
		const ana = keycloakUser('ana');
		const bo = keycloakUser('bo');
		const world: World = {
			...oneStudy([ana, bo]),
			addresses: {
				'ana@example.org': { kind: 'resolved', subject: 'subject-someone-else' },
				'bo@example.org': { kind: 'none' },
			},
			subjects: { 'subject-bo': { email: 'bo.new@example.org', kind: 'held' } },
		};
		const study = studyNamed(world, 'A1');

		assert.deepEqual(
			[memberOf(study, 'ana'), memberOf(study, 'bo')].map(({ addressDiffers, reason, resolution, subject }) => ({
				addressDiffers,
				reason,
				resolution,
				subject,
			})),
			[
				{
					addressDiffers: false,
					reason: 'subjectAddressDisagreement',
					resolution: 'subjectAddressDisagreement',
					subject: null,
				},
				{ addressDiffers: true, reason: null, resolution: 'subject', subject: 'subject-bo' },
			],
		);
		assert.deepEqual(planImport(inputOf(world)).writes.grants, [{ externalId: 'A1', subject: 'subject-bo' }]);
	});

	test('never writes a grant naming the administrator running the run', () => {
		const root = keycloakUser('root', { providerSubjectId: ADMINISTRATOR });
		const world = oneStudy([root]);

		assert.equal(memberOf(studyNamed(world, 'A1'), 'root').reason, 'selfNamed');
		assert.deepEqual(planImport(inputOf(world)).writes.grants, []);
	});

	test('never writes again a grant its holder holds live, declined or had revoked, and writes one subject once', () => {
		const users = ['ana', 'bo', 'cy', 'dee'].map((name) => keycloakUser(name));
		const twin = keycloakUser('dee-twin', { email: 'dee@example.org', providerSubjectId: 'subject-dee' });
		const world: World = {
			...oneStudy([...users, twin]),
			store: {
				...EMPTY_STORE,
				resources: [{ externalId: 'A1', retired: false }],
				submitterGrants: [
					{ externalId: 'A1', state: 'live', subject: 'subject-ana' },
					{ externalId: 'A1', state: 'declined', subject: 'subject-bo' },
					{ externalId: 'A1', state: 'revoked', subject: 'subject-cy' },
				],
			},
		};
		const study = studyNamed(world, 'A1');

		assert.deepEqual(
			study.members.map(({ egoId, reason }) => ({ egoId, reason })),
			[
				{ egoId: 'ego-ana', reason: 'alreadyInStudy' },
				{ egoId: 'ego-bo', reason: 'declined' },
				{ egoId: 'ego-cy', reason: 'revoked' },
				{ egoId: 'ego-dee', reason: null },
				{ egoId: 'ego-dee-twin', reason: 'alreadyInStudy' },
			],
		);
		assert.deepEqual(planImport(inputOf(world)).writes.grants, [{ externalId: 'A1', subject: 'subject-dee' }]);
	});

	test("lists a reported or skipped study's members as not imported, so an administrator can check where they belong", () => {
		const ana = keycloakUser('ana', { status: 'DISABLED' });
		const world: World = {
			groups: [groupOf('a1-submitters', ['ana'])],
			policies: [policyOf('WW-STUDY-a b', [['a1-submitters', 'DENY']])],
			users: [ana],
		};
		const study = studyNamed(world, 'a b');

		assert.equal(study.outcome, 'skipped');
		assert.deepEqual(study.members, [
			{
				address: 'ana@example.org',
				addressDiffers: false,
				egoId: 'ego-ana',
				policies: ['WW-STUDY-a b'],
				reason: 'studyNotImported',
				resolution: null,
				subject: null,
			},
		]);
	});
});

suite('planning an EGO import: access to every study', () => {
	test('lists each holding of an all-study policy, through a group or directly, writing no grant for it', () => {
		const ana = keycloakUser('ana');
		const bo = keycloakUser('bo');
		const plan = planImport(
			inputOf({
				groups: [groupOf('everything', ['ana'])],
				policies: [policyOf('WW-ALL', [['everything', 'WRITE']], [['bo', 'READ']])],
				users: [ana, bo],
			}),
		);

		assert.deepEqual(plan.report.allStudyAccess, [
			{
				accessLevel: 'WRITE',
				address: 'ana@example.org',
				egoId: 'ego-ana',
				group: 'everything',
				policy: 'WW-ALL',
				resolution: 'subject',
				subject: 'subject-ana',
			},
			{
				accessLevel: 'READ',
				address: 'bo@example.org',
				egoId: 'ego-bo',
				group: null,
				policy: 'WW-ALL',
				resolution: 'subject',
				subject: 'subject-bo',
			},
		]);
		assert.deepEqual(plan.writes, { grants: [], resources: [] });
	});
});

suite('the lookups an EGO import needs', () => {
	test('names every Keycloak subject and address of the members to seek, and of all-study holders, and none of a member it never seeks', () => {
		const users = [
			keycloakUser('ana'),
			keycloakUser('bo', { status: 'DISABLED' }),
			keycloakUser('cy', { email: null, providerSubjectId: 'Cy@Example.org' }),
			keycloakUser('dee', { providerSubjectId: 'google-dee', providerType: 'GOOGLE' }),
			keycloakUser('eve'),
		];
		const { configuration, export: exported } = inputOf({
			groups: [groupOf('a1', ['ana', 'bo', 'cy', 'dee']), groupOf('all', ['eve'])],
			policies: [policyOf('WW-STUDY-A1', [['a1', 'WRITE']]), policyOf('WW-ALL', [['all', 'READ']])],
			users,
		});

		assert.deepEqual(importLookups(exported, configuration, PLATFORM_MAXIMUM), {
			addresses: ['ana@example.org', 'cy@example.org', 'dee@example.org', 'eve@example.org'],
			subjects: ['subject-ana', 'subject-eve'],
		});
	});
});

suite("an instance's cap on an externalId's length, as the plan judges it", () => {
	const CAP = 36;
	const LONG_ID = 'A'.repeat(37);
	const FITTING_ID = 'A'.repeat(CAP);

	// One study named by `studyId`, holding one approved member, with data or without, under a cap of 36.
	const studyNamedBy = (studyId: string, holdingData: boolean): World => ({
		groups: [groupOf('submitters', ['ana'])],
		holdingData: holdingData ? [studyId] : [],
		policies: [policyOf(`WW-STUDY-${studyId}`, [['submitters', 'WRITE']])],
		store: { ...EMPTY_STORE, externalIdMaximumLength: CAP },
		users: [keycloakUser('ana')],
	});

	test('reports a study holding data whose id is longer than the cap as tooLong', () => {
		const study = studyNamed(studyNamedBy(LONG_ID, true), LONG_ID);

		assert.deepEqual(study.reasons, ['tooLong']);
		assert.equal(study.outcome, 'reported');
	});

	test('skips a study holding no data whose id is longer than the cap, as the allowed set does', () => {
		const study = studyNamed(studyNamedBy(LONG_ID, false), LONG_ID);

		assert.deepEqual(study.reasons, ['tooLong']);
		assert.equal(study.outcome, 'skipped');
	});

	test('seeks no member of a study whose id is longer than the cap, and seeks the same members at the platform maximum', () => {
		const LONG_STUDY = 'A'.repeat(37);
		const { configuration, export: exported } = inputOf(studyNamedBy(LONG_STUDY, true));

		assert.deepEqual(importLookups(exported, configuration, CAP), { addresses: [], subjects: [] });
		assert.deepEqual(importLookups(exported, configuration, PLATFORM_MAXIMUM), {
			addresses: ['ana@example.org'],
			subjects: ['subject-ana'],
		});
	});

	test('does not report a study whose resource exists already as tooLong, judging its members as for any existing study', () => {
		const LONG_RESOURCE = 'A'.repeat(40);
		const world: World = {
			...studyNamedBy(LONG_RESOURCE, true),
			store: {
				...EMPTY_STORE,
				externalIdMaximumLength: CAP,
				resources: [{ externalId: LONG_RESOURCE, retired: false }],
			},
		};
		const uncapped = studyNamed(
			{
				...world,
				store: {
					...EMPTY_STORE,
					externalIdMaximumLength: PLATFORM_MAXIMUM,
					resources: world.store?.resources ?? [],
				},
			},
			LONG_RESOURCE,
		);

		const study = studyNamed(world, LONG_RESOURCE);

		assert.equal(study.outcome, 'existing');
		assert.deepEqual(study.reasons, []);
		assert.deepEqual(study.members, uncapped.members);
	});

	test('registers a study whose id is exactly the cap long', () => {
		const study = studyNamed(studyNamedBy(FITTING_ID, true), FITTING_ID);

		assert.deepEqual(study.reasons, []);
		assert.equal(study.outcome, 'registered');
	});
});
