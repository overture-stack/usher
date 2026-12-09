import assert from 'node:assert/strict';
import { suite, test } from 'node:test';

import type { GrantRuleAction, GrantRuleCategory, GrantRules } from '../settings/index.js';
import { anonymousCalculation } from './anonymousCalculation.js';
import { signedInCalculation } from './signedInCalculation.js';
import type { AudiencePolicy, PrincipalPolicy, ReachingGrant, ServedResource } from './types.js';

const VIEW: readonly GrantRuleAction[] = ['view'];

// The grant rules the baseline and the signed-in rule stand for: the baseline's actions for everyone on
// open resources' anyone records, and the signed-in rule's for signed-in principals on both the anyone and
// the signed-in records of open and registered resources.
const rulesOf = (baseline: readonly GrantRuleAction[], signedInRule: readonly GrantRuleAction[]): GrantRules => {
	const bothLevels: readonly GrantRuleCategory[] = [
		{ actions: signedInRule, name: 'global.anyone' },
		{ actions: signedInRule, name: 'global.signed_in' },
	];
	return [
		{
			resources: [{ accessLevel: 'open', categories: [{ actions: baseline, name: 'global.anyone' }] }],
			to: 'everyone',
		},
		{
			resources: [
				{ accessLevel: 'open', categories: bothLevels },
				{ accessLevel: 'registered', categories: bothLevels },
			],
			to: 'signedIn',
		},
	];
};

const ISSUED_AT = 1_767_225_600;

const resource = (
	externalId: string,
	departures: Partial<Omit<ServedResource, 'externalId'>> = {},
): ServedResource => ({
	baseTier: 'open',
	curatorsReachStagedRecords: false,
	externalId,
	ownCategories: [],
	retired: false,
	suppressed: false,
	...departures,
});

// The configuration of token-calculation.md's "The signed-in rule, against its own configuration":
// one resource at each tier, and an open one offering a restricting category.
const RULE_POLICY: AudiencePolicy = {
	globalCategories: ['anyone', 'controlled', 'signed_in', 'unmarked'],
	served: [
		resource('OPEN_ATLAS'),
		resource('MEMBERS_ARCHIVE', { baseTier: 'registered' }),
		resource('SEALED_ARCHIVE', { baseTier: 'grant' }),
		resource('HEART_STUDY'),
	],
};

const ANYONE_VIEW = { 'global.anyone': { record: ['view'] } };

const BOTH_VIEW = { 'global.anyone': { record: ['view'] }, 'global.signed_in': { record: ['view'] } };

const VIEWER = ['record.count', 'record.export', 'record.view'];

const EDITOR = [...VIEWER, 'record.create', 'record.update'];

const CURATOR = [...EDITOR, 'record.delete'];

// A grant on HEART_STUDY's controlled records at viewer, accepted as viewer, never expiring: a test
// names what departs from it.
const grant = (departures: Partial<ReachingGrant> = {}): ReachingGrant => ({
	expiresAt: null,
	externalId: 'HEART_STUDY',
	fieldCategory: null,
	heldDirectly: true,
	latestDecision: { capabilities: VIEWER, decision: 'accepted' },
	plane: 'data',
	recordCategory: { name: 'controlled', scope: 'global' },
	roleCapabilities: VIEWER,
	roleName: 'viewer',
	...departures,
});

// The capabilities of the control plane's owner role a test reads, every one a control-plane action.
const OWNER = ['grant.create', 'resource.update', 'resource.view'];

// A person's owner grant on HEART_STUDY, accepted, held by the person and never expiring: a test names
// what departs from it.
const ownerGrant = (departures: Partial<ReachingGrant> = {}): ReachingGrant =>
	grant({
		latestDecision: { capabilities: OWNER, decision: 'accepted' },
		plane: 'control',
		recordCategory: null,
		roleCapabilities: OWNER,
		roleName: 'owner',
		...departures,
	});

// Two open resources, one of them offering a category of its own, one registered, one suppressed and
// one retired, all served, under global categories beside unmarked, the two level categories among them.
const GRANT_SERVED: readonly ServedResource[] = [
	resource('HEART_STUDY'),
	resource('REEF_ARCHIVE', { ownCategories: ['local-panel'] }),
	resource('MEMBERS_ARCHIVE', { baseTier: 'registered' }),
	resource('QUIET_STUDY', { suppressed: true }),
	resource('OLD_STUDY', { retired: true }),
];

const GRANT_GLOBALS = ['anyone', 'community-governed', 'controlled', 'signed_in', 'unmarked'];

// The calculation for a principal holding the grants given, at ISSUED_AT, with both rules empty
// unless a test names them.
const holding = (
	grants: readonly ReachingGrant[],
	{
		baseline = [],
		served = GRANT_SERVED,
		signedInRule = [],
	}: {
		baseline?: readonly GrantRuleAction[];
		served?: readonly ServedResource[];
		signedInRule?: readonly GrantRuleAction[];
	} = {},
): ReturnType<typeof signedInCalculation> =>
	signedInCalculation(
		{ globalCategories: GRANT_GLOBALS, grants, served },
		{ grantRules: rulesOf(baseline, signedInRule), issuedAt: ISSUED_AT },
	);

// The same policy holding no grant, as the rule tests read it.
const ruleOnly = (policy: AudiencePolicy): PrincipalPolicy => ({
	...policy,
	grants: [],
});

const signedInUnder = (
	policy: AudiencePolicy,
	baseline: readonly GrantRuleAction[],
	signedInRule: readonly GrantRuleAction[],
): ReturnType<typeof signedInCalculation> =>
	signedInCalculation(ruleOnly(policy), {
		grantRules: rulesOf(baseline, signedInRule),
		issuedAt: ISSUED_AT,
	});

suite('the signed-in calculation', () => {
	suite('the signed-in rule, against its own configuration', () => {
		test('case 28: gives an anonymous visitor under the everyone rule the open resources alone, neither the registered nor the granted one', () => {
			const { permissions } = anonymousCalculation(RULE_POLICY, rulesOf(VIEW, []));

			assert.deepEqual(permissions, {
				HEART_STUDY: ANYONE_VIEW,
				OPEN_ATLAS: ANYONE_VIEW,
			});
		});

		test('case 29: gives an anonymous visitor nothing with the everyone rule empty', () => {
			const { permissions } = anonymousCalculation(RULE_POLICY, rulesOf([], []));

			assert.deepEqual(permissions, {});
		});

		test('case 30: gives a signed-in principal holding no grant both level categories of every open and registered resource under the signed-in rule', () => {
			const { permissions } = signedInUnder(RULE_POLICY, VIEW, VIEW);

			assert.deepEqual(permissions, {
				HEART_STUDY: BOTH_VIEW,
				MEMBERS_ARCHIVE: BOTH_VIEW,
				OPEN_ATLAS: BOTH_VIEW,
			});
		});

		test('case 31: gives a signed-in principal holding no grant what case 30 gives with the everyone rule empty, since the baseline reaches anonymous principals alone', () => {
			const { permissions } = signedInUnder(RULE_POLICY, [], VIEW);

			assert.deepEqual(permissions, {
				HEART_STUDY: BOTH_VIEW,
				MEMBERS_ARCHIVE: BOTH_VIEW,
				OPEN_ATLAS: BOTH_VIEW,
			});
		});

		test("case 32: accumulates the rules' entries and an accepted viewer grant on HEART_STUDY's controlled records, neither replacing the other", () => {
			const { permissions } = signedInCalculation(
				{ ...RULE_POLICY, grants: [grant()] },
				{ grantRules: rulesOf(VIEW, VIEW), issuedAt: ISSUED_AT },
			);

			assert.deepEqual(permissions, {
				HEART_STUDY: {
					...BOTH_VIEW,
					'global.controlled': { record: ['count', 'view', 'export'] },
				},
				MEMBERS_ARCHIVE: BOTH_VIEW,
				OPEN_ATLAS: BOTH_VIEW,
			});
		});

		test("case 35: reaches a by-grant resource's anyone records through an accepted grant naming that category", () => {
			const { permissions } = signedInCalculation(
				{
					...RULE_POLICY,
					grants: [
						grant({
							externalId: 'SEALED_ARCHIVE',
							recordCategory: { name: 'anyone', scope: 'global' },
						}),
					],
				},
				{ grantRules: rulesOf(VIEW, VIEW), issuedAt: ISSUED_AT },
			);

			assert.deepEqual(permissions['SEALED_ARCHIVE'], {
				'global.anyone': { record: ['count', 'view', 'export'] },
			});
		});
	});

	test("confers each rule's own actions, in its order: everyone's on open resources' anyone records, and the signed-in rule's on both level categories of open and registered ones", () => {
		const { permissions } = signedInUnder(RULE_POLICY, ['count', 'view', 'export'], ['view', 'count']);
		const openEntries = {
			'global.anyone': { record: ['count', 'view', 'export'] },
			'global.signed_in': { record: ['view', 'count'] },
		};

		assert.deepEqual(permissions, {
			HEART_STUDY: openEntries,
			MEMBERS_ARCHIVE: {
				'global.anyone': { record: ['view', 'count'] },
				'global.signed_in': { record: ['view', 'count'] },
			},
			OPEN_ATLAS: openEntries,
		});
	});

	test('gives a resource by grant nothing through the rules, and counts no recorded grant', () => {
		const { grantCount, permissions } = signedInUnder(RULE_POLICY, VIEW, VIEW);

		assert.equal(Object.hasOwn(permissions, 'SEALED_ARCHIVE'), false);
		assert.equal(grantCount, 0);
	});

	test('names both recipients, everyone first, when each confers on a resource', () => {
		const { rules } = signedInUnder(RULE_POLICY, VIEW, VIEW);

		assert.deepEqual(rules, ['everyone', 'signedIn']);
	});

	test('names the signed-in rule alone under an empty everyone rule', () => {
		const { rules } = signedInUnder(RULE_POLICY, [], VIEW);

		assert.deepEqual(rules, ['signedIn']);
	});

	test('confers nothing under an empty signed-in rule and names no signed-in rule, the everyone rule conferring as for anyone', () => {
		const calculation = signedInUnder(RULE_POLICY, VIEW, []);

		assert.deepEqual(calculation.permissions, {
			HEART_STUDY: ANYONE_VIEW,
			OPEN_ATLAS: ANYONE_VIEW,
		});
		assert.deepEqual(calculation.rules, ['everyone']);
	});

	test('names no rule where neither rule reaches a resource the audience serves', () => {
		const calculation = signedInUnder(
			{
				globalCategories: ['anyone', 'signed_in'],
				served: [resource('SEALED_ARCHIVE', { baseTier: 'grant' })],
			},
			VIEW,
			VIEW,
		);

		assert.deepEqual(calculation.permissions, {});
		assert.deepEqual(calculation.rules, []);
	});

	test('leaves a suppressed resource out of permissions and resourceCategories at either tier, and keeps it in servedResources', () => {
		const calculation = signedInUnder(
			{
				globalCategories: ['anyone', 'signed_in'],
				served: [
					resource('MEMBERS_ARCHIVE', {
						baseTier: 'registered',
						suppressed: true,
					}),
					resource('OPEN_ATLAS', { suppressed: true }),
					resource('HEART_STUDY'),
				],
			},
			VIEW,
			VIEW,
		);

		assert.deepEqual(Object.keys(calculation.permissions), ['HEART_STUDY']);
		assert.deepEqual(Object.keys(calculation.resourceCategories), ['HEART_STUDY']);
		assert.deepEqual(calculation.servedResources, ['MEMBERS_ARCHIVE', 'OPEN_ATLAS', 'HEART_STUDY']);
		assert.deepEqual(calculation.rules, ['everyone', 'signedIn']);
	});

	test('names a retired resource in neither permissions, resourceCategories nor servedResources, at either tier', () => {
		const calculation = signedInUnder(
			{
				globalCategories: ['anyone', 'signed_in'],
				served: [
					resource('MEMBERS_ARCHIVE', {
						baseTier: 'registered',
						retired: true,
					}),
					resource('OPEN_ATLAS', { retired: true }),
					resource('HEART_STUDY'),
				],
			},
			VIEW,
			VIEW,
		);

		assert.deepEqual(Object.keys(calculation.permissions), ['HEART_STUDY']);
		assert.deepEqual(Object.keys(calculation.resourceCategories), ['HEART_STUDY']);
		assert.deepEqual(calculation.servedResources, ['HEART_STUDY']);
		assert.deepEqual(calculation.rules, ['everyone', 'signedIn']);
	});

	test("offers what the anonymous calculation offers: every concrete global category, every held resource's own categories, and every resource served", () => {
		const calculation = signedInUnder(
			{
				globalCategories: ['anyone', 'community-governed', 'controlled', 'signed_in', 'unmarked'],
				served: [
					resource('OPEN_ATLAS', { ownCategories: ['local-panel'] }),
					resource('MEMBERS_ARCHIVE', {
						baseTier: 'registered',
						ownCategories: ['vault'],
					}),
					resource('SEALED_ARCHIVE', {
						baseTier: 'grant',
						ownCategories: ['sealed'],
					}),
				],
			},
			VIEW,
			VIEW,
		);

		assert.deepEqual(calculation.globalCategories, [
			'global.anyone',
			'global.community-governed',
			'global.controlled',
			'global.signed_in',
		]);
		assert.deepEqual(calculation.resourceCategories, {
			MEMBERS_ARCHIVE: ['resource.vault'],
			OPEN_ATLAS: ['resource.local-panel'],
		});
		assert.deepEqual(calculation.servedResources, ['OPEN_ATLAS', 'MEMBERS_ARCHIVE', 'SEALED_ARCHIVE']);
	});

	test('confers nothing with both rules empty and no grant, still listing every offering', () => {
		const calculation = signedInUnder(RULE_POLICY, [], []);

		assert.deepEqual(calculation, {
			globalCategories: ['global.anyone', 'global.controlled', 'global.signed_in'],
			grantCount: 0,
			permissions: {},
			resourceCategories: {},
			rules: [],
			servedResources: ['OPEN_ATLAS', 'MEMBERS_ARCHIVE', 'SEALED_ARCHIVE', 'HEART_STUDY'],
		});
	});

	test('unions the actions of the everyone and signedIn entries reaching one open resource, each action named once, the first named first', () => {
		const { permissions, rules } = signedInCalculation(ruleOnly(RULE_POLICY), {
			grantRules: [
				{
					resources: [
						{
							accessLevel: 'open',
							categories: [{ actions: ['view'], name: 'global.anyone' }],
						},
					],
					to: 'everyone',
				},
				{
					resources: [
						{
							accessLevel: 'open',
							categories: [{ actions: ['count', 'view'], name: 'global.anyone' }],
						},
					],
					to: 'signedIn',
				},
			],
			issuedAt: ISSUED_AT,
		});

		assert.deepEqual(permissions['OPEN_ATLAS'], {
			'global.anyone': { record: ['view', 'count'] },
		});
		assert.deepEqual(rules, ['everyone', 'signedIn']);
	});

	suite('the recorded grants reaching a signed-in principal', () => {
		test("keeps a grant whose holder's latest decision accepts it, and leaves out one whose latest decision rejects it and one never decided on", () => {
			const calculation = holding([
				grant(),
				grant({
					externalId: 'REEF_ARCHIVE',
					latestDecision: { capabilities: VIEWER, decision: 'declined' },
				}),
				grant({ externalId: 'MEMBERS_ARCHIVE', latestDecision: null }),
			]);

			assert.deepEqual(calculation.permissions, {
				HEART_STUDY: {
					'global.controlled': { record: ['count', 'view', 'export'] },
				},
			});
			assert.equal(calculation.grantCount, 1);
		});

		test('keeps a grant only while it expires after the second the token is issued in, never expiring included', () => {
			const lapsing = (expiresAt: number, externalId: string): ReachingGrant => grant({ expiresAt, externalId });

			const calculation = holding([
				lapsing(ISSUED_AT * 1000 - 1, 'HEART_STUDY'),
				lapsing(ISSUED_AT * 1000 + 999, 'REEF_ARCHIVE'),
				lapsing((ISSUED_AT + 1) * 1000, 'MEMBERS_ARCHIVE'),
				grant({
					externalId: 'REEF_ARCHIVE',
					recordCategory: { name: 'community-governed', scope: 'global' },
				}),
			]);

			assert.deepEqual(calculation.permissions, {
				MEMBERS_ARCHIVE: {
					'global.controlled': { record: ['count', 'view', 'export'] },
				},
				REEF_ARCHIVE: {
					'global.community-governed': {
						record: ['count', 'view', 'export'],
					},
				},
			});
			assert.equal(calculation.grantCount, 2);
		});

		test("confers its role's capabilities as the role stands now, intersected with what its holder accepted, so a narrowed role confers less and a widened one nothing unaccepted", () => {
			const calculation = holding([
				grant({
					latestDecision: { capabilities: CURATOR, decision: 'accepted' },
					roleCapabilities: VIEWER,
				}),
				grant({
					externalId: 'REEF_ARCHIVE',
					latestDecision: { capabilities: VIEWER, decision: 'accepted' },
					roleCapabilities: CURATOR,
				}),
			]);

			assert.deepEqual(calculation.permissions, {
				HEART_STUDY: {
					'global.controlled': { record: ['count', 'view', 'export'] },
				},
				REEF_ARCHIVE: {
					'global.controlled': { record: ['count', 'view', 'export'] },
				},
			});
		});

		test('confers nothing outside its role whatever its decision records', () => {
			const calculation = holding([
				grant({
					latestDecision: {
						capabilities: [...VIEWER, 'artifact.create', 'record.delete'],
						decision: 'accepted',
					},
				}),
			]);

			assert.deepEqual(calculation.permissions['HEART_STUDY'], {
				'global.controlled': { record: ['count', 'view', 'export'] },
			});
		});

		test('confers nothing through a control-plane role, whatever capabilities it carries, and counts no such grant', () => {
			const owner = ['grant.create', 'grant.revoke', 'resource.update', 'record.view'];

			const calculation = holding([
				grant({
					latestDecision: { capabilities: owner, decision: 'accepted' },
					plane: 'control',
					recordCategory: null,
					roleCapabilities: owner,
				}),
				grant({
					externalId: 'REEF_ARCHIVE',
					latestDecision: { capabilities: owner, decision: 'accepted' },
					plane: 'control',
					roleCapabilities: owner,
				}),
			]);

			assert.deepEqual(calculation.permissions, {});
			assert.equal(calculation.grantCount, 0);
		});

		test('carries only the actions payload version 1 lists, artifact actions under artifact, record actions under record and revision actions under revision, in the order it declares them', () => {
			const carried = [
				'record.annotate',
				'revision.export',
				'grant.create',
				'artifact.create',
				'field.view',
				'record.view',
				'artifact.view',
			];

			const calculation = holding([
				grant({
					latestDecision: { capabilities: carried, decision: 'accepted' },
					roleCapabilities: carried,
				}),
			]);

			assert.deepEqual(calculation.permissions['HEART_STUDY'], {
				'global.controlled': {
					artifact: ['view', 'create'],
					record: ['view'],
					revision: ['export'],
				},
			});
		});

		test('confers every action payload version 1 lists for artifacts, records and revisions, given a role carrying each', () => {
			const every = [
				...['count', 'view', 'export', 'create', 'update', 'delete'].flatMap((action) => [
					`artifact.${action}`,
					`record.${action}`,
				]),
				'revision.view',
				'revision.export',
			];

			const calculation = holding([
				grant({
					latestDecision: { capabilities: every, decision: 'accepted' },
					roleCapabilities: every,
				}),
			]);

			assert.deepEqual(calculation.permissions['HEART_STUDY'], {
				'global.controlled': {
					artifact: ['count', 'view', 'export', 'create', 'update', 'delete'],
					record: ['count', 'view', 'export', 'create', 'update', 'delete'],
					revision: ['view', 'export'],
				},
			});
		});

		test('leaves out a category and a resource a kept grant confers no action on, counting no such grant and keeping the resource served', () => {
			const calculation = holding([
				grant({
					latestDecision: {
						capabilities: ['record.view'],
						decision: 'accepted',
					},
					roleCapabilities: [],
				}),
				grant({
					externalId: 'REEF_ARCHIVE',
					latestDecision: { capabilities: [], decision: 'accepted' },
				}),
			]);

			assert.deepEqual(calculation.permissions, {});
			assert.deepEqual(calculation.resourceCategories, {});
			assert.equal(calculation.grantCount, 0);
			assert.deepEqual(calculation.servedResources, [
				'HEART_STUDY',
				'REEF_ARCHIVE',
				'MEMBERS_ARCHIVE',
				'QUIET_STUDY',
			]);
		});

		test('unions the actions of grants on one category into one entry, each action named once, the first conferred first', () => {
			const calculation = holding([
				grant(),
				grant({
					latestDecision: { capabilities: EDITOR, decision: 'accepted' },
					roleCapabilities: EDITOR,
				}),
			]);

			assert.deepEqual(calculation.permissions['HEART_STUDY'], {
				'global.controlled': {
					record: ['count', 'view', 'export', 'create', 'update'],
				},
			});
			assert.equal(calculation.grantCount, 2);
		});

		test("unions a grant on a category with the rule's entry there, the rule's actions first", () => {
			const calculation = holding(
				[
					grant({
						latestDecision: { capabilities: EDITOR, decision: 'accepted' },
						recordCategory: { name: 'anyone', scope: 'global' },
						roleCapabilities: EDITOR,
					}),
				],
				{ baseline: ['view', 'count'] },
			);

			assert.deepEqual(calculation.permissions['HEART_STUDY'], {
				'global.anyone': {
					record: ['view', 'count', 'export', 'create', 'update'],
				},
			});
			assert.deepEqual(calculation.rules, ['everyone']);
			assert.equal(calculation.grantCount, 1);
		});

		test('keeps each grant on one resource under its own category, at its own role', () => {
			const calculation = holding([
				grant({
					latestDecision: { capabilities: CURATOR, decision: 'accepted' },
					roleCapabilities: CURATOR,
				}),
				grant({ recordCategory: { name: 'anyone', scope: 'global' } }),
			]);

			assert.deepEqual(calculation.permissions, {
				HEART_STUDY: {
					'global.anyone': { record: ['count', 'view', 'export'] },
					'global.controlled': {
						record: ['count', 'view', 'export', 'create', 'update', 'delete'],
					},
				},
			});
		});

		test('confers nothing through a grant on a resource the audience does not serve or has retired, and nothing through one on a suppressed resource, which stays served', () => {
			const calculation = holding([
				grant({ externalId: 'UNSERVED_STUDY' }),
				grant({ externalId: 'OLD_STUDY' }),
				grant({ externalId: 'QUIET_STUDY' }),
			]);

			assert.deepEqual(calculation.permissions, {});
			assert.equal(calculation.grantCount, 0);
			assert.equal(calculation.servedResources.includes('QUIET_STUDY'), true);
			assert.equal(calculation.servedResources.includes('OLD_STUDY'), false);
			assert.equal(calculation.servedResources.includes('UNSERVED_STUDY'), false);
		});

		test("keeps a grant on a global category wherever its resource is served, whatever the resource offers, and names a grant on a resource's own category in that resource's scope", () => {
			const calculation = holding([
				grant({
					externalId: 'REEF_ARCHIVE',
					recordCategory: { name: 'community-governed', scope: 'global' },
				}),
				grant({
					externalId: 'REEF_ARCHIVE',
					recordCategory: { name: 'local-panel', scope: 'resource' },
				}),
			]);

			assert.deepEqual(calculation.permissions, {
				REEF_ARCHIVE: {
					'global.community-governed': {
						record: ['count', 'view', 'export'],
					},
					'resource.local-panel': { record: ['count', 'view', 'export'] },
				},
			});
			assert.deepEqual(calculation.resourceCategories, {
				REEF_ARCHIVE: ['resource.local-panel'],
			});
		});

		test('confers nothing through a grant naming no record category, the control plane wildcard', () => {
			const calculation = holding([grant({ recordCategory: null })]);

			assert.deepEqual(calculation.permissions, {});
			assert.equal(calculation.grantCount, 0);
		});

		test('leaves out a grant naming a field category entirely: it confers nothing, is not counted, and bounds no expiry', () => {
			const calculation = holding([
				grant({
					expiresAt: (ISSUED_AT + 60) * 1000,
					fieldCategory: { name: 'clinician', scope: 'global' },
				}),
			]);

			assert.deepEqual(calculation.permissions, {});
			assert.equal(calculation.grantCount, 0);
			assert.equal(Object.hasOwn(calculation, 'earliestGrantExpiry'), false);
		});

		test('gives the earliest expiry among the grants it drew on, rounded down to the whole second, and none of a grant it did not draw on', () => {
			const calculation = holding([
				grant({ expiresAt: (ISSUED_AT + 200) * 1000 }),
				grant({
					expiresAt: (ISSUED_AT + 100) * 1000 + 700,
					externalId: 'REEF_ARCHIVE',
				}),
				grant({
					expiresAt: (ISSUED_AT + 10) * 1000,
					externalId: 'MEMBERS_ARCHIVE',
					latestDecision: { capabilities: VIEWER, decision: 'declined' },
				}),
				grant({
					expiresAt: (ISSUED_AT + 20) * 1000,
					externalId: 'UNSERVED_STUDY',
				}),
				grant({
					expiresAt: (ISSUED_AT + 30) * 1000,
					roleCapabilities: [],
				}),
			]);

			assert.equal(calculation.earliestGrantExpiry, ISSUED_AT + 100);
		});

		test('gives no expiry where no grant it drew on expires', () => {
			const calculation = holding([
				grant(),
				grant({
					expiresAt: (ISSUED_AT + 10) * 1000,
					latestDecision: null,
				}),
			]);

			assert.equal(Object.hasOwn(calculation, 'earliestGrantExpiry'), false);
		});

		test('counts every recorded grant it drew on, two on one category apart, and never a rule', () => {
			const calculation = holding([grant(), grant()], { baseline: VIEW });

			assert.equal(calculation.grantCount, 2);
			assert.deepEqual(calculation.rules, ['everyone']);
		});

		test("lists a resource held through a grant alone under resourceCategories with its own categories, and names no rule for a grant's entry", () => {
			const calculation = holding([
				grant({
					externalId: 'REEF_ARCHIVE',
					recordCategory: { name: 'anyone', scope: 'global' },
				}),
			]);

			assert.deepEqual(calculation.resourceCategories, {
				REEF_ARCHIVE: ['resource.local-panel'],
			});
			assert.deepEqual(calculation.rules, []);
		});
	});
	suite('the staged records of a resource its principal owns', () => {
		test("gives a person's accepted owner grant count, view and export on global.unmarked of its resource, counted as a grant drawn on", () => {
			const calculation = holding([ownerGrant()]);

			assert.deepEqual(calculation.permissions, {
				HEART_STUDY: { 'global.unmarked': { record: ['count', 'view', 'export'] } },
			});
			assert.equal(calculation.grantCount, 1);
		});

		test("unions an owner's staged records with what the rules give on the resource", () => {
			const calculation = holding([ownerGrant()], { baseline: VIEW });

			assert.deepEqual(calculation.permissions['HEART_STUDY'], {
				'global.anyone': { record: ['view'] },
				'global.unmarked': { record: ['count', 'view', 'export'] },
			});
			assert.deepEqual(calculation.permissions['REEF_ARCHIVE'], { 'global.anyone': { record: ['view'] } });
		});

		test("gives a group's owner grant nothing, since a group's grant makes nobody an owner", () => {
			const calculation = holding([ownerGrant({ heldDirectly: false })]);

			assert.deepEqual(calculation.permissions, {});
			assert.equal(calculation.grantCount, 0);
		});

		test('gives an owner grant she has not accepted nothing, undecided or declined', () => {
			const calculation = holding([
				ownerGrant({ latestDecision: null }),
				ownerGrant({ latestDecision: { capabilities: OWNER, decision: 'declined' } }),
			]);

			assert.deepEqual(calculation.permissions, {});
			assert.equal(calculation.grantCount, 0);
		});

		test('gives an owner grant on a suppressed or retired resource nothing', () => {
			const calculation = holding([
				ownerGrant({ externalId: 'QUIET_STUDY' }),
				ownerGrant({ externalId: 'OLD_STUDY' }),
			]);

			assert.deepEqual(calculation.permissions, {});
			assert.equal(calculation.grantCount, 0);
		});

		test("gives another control-plane role's grant nothing, an administrator's included", () => {
			const calculation = holding([ownerGrant({ roleName: 'admin' }), ownerGrant({ roleName: 'custodian' })]);

			assert.deepEqual(calculation.permissions, {});
			assert.equal(calculation.grantCount, 0);
		});
	});

	suite('the staged records of a resource its curators reach', () => {
		// A grant on HEART_STUDY's staged records, global.unmarked, held in a role and accepted as it is: a
		// test names what departs from it.
		const stagedGrant = (role: string, capabilities: readonly string[]): ReachingGrant =>
			grant({
				latestDecision: { capabilities, decision: 'accepted' },
				recordCategory: { name: 'unmarked', scope: 'global' },
				roleCapabilities: capabilities,
				roleName: role,
			});

		const ALLOWING: readonly ServedResource[] = [
			resource('HEART_STUDY', { curatorsReachStagedRecords: true }),
			resource('REEF_ARCHIVE'),
		];

		test("gives a curator's grant naming global.unmarked what the decision accepted, on a resource allowing it, counted as a grant drawn on", () => {
			const calculation = holding([stagedGrant('curator', CURATOR)], { served: ALLOWING });

			assert.deepEqual(calculation.permissions, {
				HEART_STUDY: {
					'global.unmarked': { record: ['count', 'view', 'export', 'create', 'update', 'delete'] },
				},
			});
			assert.equal(calculation.grantCount, 1);
		});

		test("gives a curator's grant naming global.unmarked nothing on a resource not allowing it, and counts it nowhere", () => {
			const calculation = holding([stagedGrant('curator', CURATOR)]);

			assert.deepEqual(calculation.permissions, {});
			assert.equal(calculation.grantCount, 0);
			assert.equal(calculation.earliestGrantExpiry, undefined);
		});

		test("gives a viewer's, an editor's and a submitter's grant naming global.unmarked nothing, even on a resource allowing it", () => {
			const calculation = holding(
				[
					stagedGrant('viewer', VIEWER),
					stagedGrant('editor', EDITOR),
					stagedGrant('submitter', ['record.create', 'record.update']),
				],
				{ served: ALLOWING },
			);

			assert.deepEqual(calculation.permissions, {});
			assert.equal(calculation.grantCount, 0);
		});

		test("gives a curator's grant naming global.unmarked on one resource nothing on another that does not allow it, and keeps a grant naming another category", () => {
			const calculation = holding(
				[
					stagedGrant('curator', CURATOR),
					{ ...stagedGrant('curator', CURATOR), externalId: 'REEF_ARCHIVE' },
					grant({ externalId: 'REEF_ARCHIVE' }),
				],
				{ served: ALLOWING },
			);

			assert.deepEqual(Object.keys(calculation.permissions).toSorted(), ['HEART_STUDY', 'REEF_ARCHIVE']);
			assert.deepEqual(calculation.permissions['REEF_ARCHIVE'], {
				'global.controlled': { record: ['count', 'view', 'export'] },
			});
			assert.equal(calculation.grantCount, 2);
		});

		test("counts a curator's expiring grant naming global.unmarked in the earliest expiry only where it is drawn on", () => {
			const expiring = { ...stagedGrant('curator', CURATOR), expiresAt: (ISSUED_AT + 100) * 1000 };

			assert.equal(holding([expiring], { served: ALLOWING }).earliestGrantExpiry, ISSUED_AT + 100);
			assert.equal(holding([expiring]).earliestGrantExpiry, undefined);
		});

		test("leaves an owner's staged records to the owner grant, whatever the resource allows", () => {
			const calculation = holding([ownerGrant()], { served: ALLOWING });

			assert.deepEqual(calculation.permissions, {
				HEART_STUDY: { 'global.unmarked': { record: ['count', 'view', 'export'] } },
			});
		});
	});
});
