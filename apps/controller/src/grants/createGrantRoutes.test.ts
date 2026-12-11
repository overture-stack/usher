import assert from 'node:assert/strict';
import { suite, test, type TestContext } from 'node:test';

import type { FastifyInstance } from 'fastify';
import pg from 'pg';

import type { AccountReading, AddressResolution } from '../directory/index.js';
import type { AuditEvent } from '../eventLog/index.js';
import { createServer } from '../http/index.js';
import type { ResourceStanding } from '../resourceStanding/index.js';
import type { GlobalCategoryName } from '../settings/index.js';
import { createGrantRoutes } from './createGrantRoutes.js';
import { cursorAfterId } from './idCursor.js';
import type {
	GrantStore,
	InvitationStore,
	NewDecision,
	NewGrant,
	NewGrantRequest,
	NewInvitation,
	StoredGrant,
	StoredGrantRequest,
	StoredInvitation,
	StoredRole,
} from './types.js';

const NOW = Date.UTC(2026, 10, 12, 12, 0, 0);

const SECONDS = Math.floor(NOW / 1000);

const ISSUER = 'https://auth.example.org/realms/usher';

const GRANT_ID = '6b1f3c2e-8a4d-4f7b-9c1e-2d3a4b5c6d7e';

const INVITATION_ID = '9d8c7b6a-5e4f-4a3b-8c2d-1e0f9a8b7c6d';

const UNKNOWN_GRANT_ID = '0c2d4e6f-1a3b-4c5d-8e9f-0a1b2c3d4e5f';

const REQUEST_ID = '3e5a7c9b-2d4f-4a6c-8b0d-1f3a5c7e9b2d';

const HOUR_MS = 3_600_000;

const VIEWER: StoredRole = {
	capabilities: ['record.count', 'record.export', 'record.view'],
	id: 'role-viewer',
	name: 'viewer',
	plane: 'data',
};

const ROLES: Readonly<Record<string, StoredRole>> = {
	curator: {
		capabilities: [
			'artifact.create',
			'record.count',
			'record.create',
			'record.delete',
			'record.export',
			'record.update',
			'record.view',
		],
		id: 'role-curator',
		name: 'curator',
		plane: 'data',
	},
	editor: {
		capabilities: [
			'artifact.create',
			'record.count',
			'record.create',
			'record.export',
			'record.update',
			'record.view',
		],
		id: 'role-editor',
		name: 'editor',
		plane: 'data',
	},
	owner: {
		capabilities: ['grant.create', 'grant.revoke', 'resource.view'],
		id: 'role-owner',
		name: 'owner',
		plane: 'control',
	},
	submitter: {
		capabilities: ['record.create', 'record.update'],
		id: 'role-submitter',
		name: 'submitter',
		plane: 'data',
	},
	viewer: VIEWER,
};

// What a recorded call shows in place of a creation id the route generated: a version 4 uuid, which a
// test cannot know before the call, so it is compared by its form.
const CREATION_ID = 'a generated creation id';

const VERSION_4_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

const withCreationIdMarked = (value: unknown): unknown => {
	if (typeof value !== 'object' || value === null || !Object.hasOwn(value, 'creationId')) {
		return value;
	}
	const creationId: unknown = Reflect.get(value, 'creationId');
	return typeof creationId === 'string' && VERSION_4_UUID.test(creationId)
		? { ...value, creationId: CREATION_ID }
		: value;
};

const STUDY_A1: ResourceStanding = {
	accessLevel: 'grant',
	countedOwner: false,
	externalId: 'STUDY-A1',
	holder: false,
	id: 'resource-a1',
	retired: false,
	suppressed: false,
};

// Cy's pending viewer grant on STUDY-A1 under `global.controlled`, granted by Ana.
const PENDING: StoredGrant = {
	category: 'global.controlled',
	decision: null,
	endedAt: null,
	expiresAt: null,
	grantedAt: new Date(NOW - 60_000),
	granterSubject: 'subject-ana',
	holderSubject: 'subject-cy',
	holderUserId: 'person-cy',
	id: GRANT_ID,
	resource: 'STUDY-A1',
	resourceId: 'resource-a1',
	resourceRetired: false,
	revokedAt: null,
	revokerSubject: null,
	role: 'viewer',
	selfGrant: false,
	selfGrantSince: null,
};

// The administrator's pending request for a viewer grant on STUDY-A1 under `global.controlled`,
// shown two of the role's capabilities when they asked.
const ASKED: StoredGrantRequest = {
	capabilities: ['record.count', 'record.view'],
	category: 'global.controlled',
	decidedAt: null,
	decision: null,
	expiresAt: new Date(NOW + 2 * HOUR_MS),
	grantId: null,
	holderSubject: 'subject-administrator',
	holderUserId: 'person-administrator',
	id: REQUEST_ID,
	kind: 'selfGrant',
	recordCategoryId: 'category-controlled',
	requestedAt: new Date(NOW - 60_000),
	requestedBy: 'person-administrator',
	requestedBySubject: 'subject-administrator',
	resource: 'STUDY-A1',
	resourceId: 'resource-a1',
	resourceRetired: false,
	role: 'viewer',
	roleId: 'role-viewer',
};

// The administrator's pending request for Cy's viewer grant on STUDY-A1 under `global.controlled`,
// asked for while STUDY-A1 had no counted owner, shown two of the role's capabilities.
const ORPHANED_ASKED: StoredGrantRequest = {
	...ASKED,
	holderSubject: 'subject-cy',
	holderUserId: 'person-cy',
	kind: 'orphanedResource',
};

/** What the fake store and the fake directory hold for one test. */
interface World {
	/** The subject of the one account holding each address verified, by the address in lower case. */
	accounts: Readonly<Record<string, string>>;

	/** The categories every resource offers, by scoped name, each with its id. */
	categories: Readonly<Record<string, string>>;

	/** What failure the transaction's COMMIT meets, where one does. */
	commitFailure?: unknown;

	/** Whether STUDY-A1 lets its curators reach its staged records, `global.unmarked`. */
	curatorsReachStagedRecords: boolean;

	/** How many counted owners a resource has besides a grant's holder. */
	countedOwnersBesides: number;

	/** Addresses held verified by more than one account, in lower case. */
	addressesOfSeveral?: readonly string[];

	/** Whether the directory answers, cannot answer, or is not configured. */
	directory: 'answering' | 'unavailable' | 'unconfigured';

	/** The people holding a counted owner grant on STUDY-A1. */
	countedOwners: readonly string[];

	/** How many live administrators the store holds. */
	liveAdministrators: number;

	/** The grant the store holds, by its id. */
	grant: StoredGrant | undefined;

	/** The grant request the store holds, by its id. */
	grantRequest: StoredGrantRequest | undefined;

	/** Whether a creation finds its terms held already. */
	held: boolean;

	/** The externalIds of the resources the store holds, whatever their standing. */
	registered: readonly string[];

	/** Whether a request finds its holder holding a live grant on its terms. */
	holdsLive: boolean;

	/** Whether an invitation is found pending already on the terms of one to write. */
	invitationPending: boolean;

	/** The invitation the store holds, claimable by the address given in lower case, or none. */
	invitation: { claimableBy: string; stored: StoredInvitation } | undefined;

	/** The account the directory holds for each subject: its address, and whether it is verified. */
	accountsBySubject: Readonly<Record<string, { email: string | null; emailVerified: boolean }>>;

	/** Whether a request finds one by the same person on its terms already, pending and unlapsed. */
	pendingRequest: boolean;

	/** The rows a listing of grant requests reads. */
	requestRows: readonly Readonly<Record<string, unknown>>[];

	/** Where each subject stands on STUDY-A1. */
	standings: Readonly<Record<string, Partial<ResourceStanding>>>;

	/** The category a submitter's grant naming none takes, or `null` while the instance sets none. */
	submitterCategory: GlobalCategoryName | null;

	/** The live submitter grants the store holds, each in a category of its own. */
	submitterGrants: readonly StoredGrant[];
}

interface Call {
	method: keyof GrantStore;
	values: readonly unknown[];
}

interface Read {
	text: string;
	values: readonly unknown[];
}

interface Stand {
	calls: Call[];

	/** Each call of the invitation store but writing one, as made. */
	invitationCalls: { method: keyof InvitationStore; values: readonly unknown[] }[];

	/** Each invitation to write the store was asked for, as asked. */
	invitations: NewInvitation[];

	/** The subject of each grant write counted against the grant rate, once it committed. */
	counted: string[];

	/** Each address the directory was asked to resolve, as asked. */
	lookups: string[];

	/** The statements read outside any transaction, as read. */
	reads: Read[];

	recorded: AuditEvent[];
	server: FastifyInstance;

	/** How many transactions the grant operations began, as they began. */
	transactions: { count: number };
}

const WORLD: World = {
	accounts: {
		'ana@example.org': 'subject-ana',
		'cy@example.org': 'subject-cy',
		'root@example.org': 'subject-administrator',
		'sub.bo@example.org': 'subject-bo',
	},
	categories: {
		'global.controlled': 'category-controlled',
		'global.unmarked': 'category-unmarked',
	},
	countedOwners: ['person-ana', 'person-dana'],
	curatorsReachStagedRecords: false,
	liveAdministrators: 2,
	countedOwnersBesides: 1,
	directory: 'answering',
	grant: PENDING,
	grantRequest: ASKED,
	held: false,
	registered: [STUDY_A1.externalId],
	holdsLive: false,
	invitation: undefined,
	invitationPending: false,
	accountsBySubject: {},
	pendingRequest: false,
	requestRows: [],
	standings: {
		'subject-administrator': {},
		'subject-ana': { countedOwner: true, holder: true },
		'subject-bo': { holder: true },
		'subject-cy': { holder: true },
	},
	submitterCategory: 'global.controlled',
	submitterGrants: [],
};

// A store answering from the world given, keeping each call made of it in order.
const fakeStore = (world: World, calls: Call[]): GrantStore => {
	const called = (method: keyof GrantStore, ...values: unknown[]): void => {
		calls.push({ method, values: values.map(withCreationIdMarked) });
	};
	return {
		appendDecision: async (decision: NewDecision) => {
			called('appendDecision', decision);
			return decision.now;
		},
		changeGrant: async (changed) => {
			called('changeGrant', changed);
		},
		countedOwnersBesides: async (question) => {
			called('countedOwnersBesides', question);
			return world.countedOwnersBesides;
		},
		countLiveAdministrators: async () => {
			called('countLiveAdministrators');
			return world.liveAdministrators;
		},
		curatorsReachStagedRecords: async (resourceId) => {
			called('curatorsReachStagedRecords', resourceId);
			return world.curatorsReachStagedRecords;
		},
		countedOwnersOf: async (question) => {
			called('countedOwnersOf', question);
			return world.countedOwners;
		},
		endReplaceableGrant: async (terms, now) => {
			called('endReplaceableGrant', terms, now);
			return undefined;
		},
		findOfferedCategory: async (scopedName, resourceId) => {
			called('findOfferedCategory', scopedName, resourceId);
			const registered = Object.entries(world.categories).find(
				([name]) => name.toLowerCase() === scopedName.toLowerCase(),
			);
			return registered === undefined ? undefined : { id: registered[1], scopedName: registered[0] };
		},
		findOrRecordPerson: async (subject, now) => {
			called('findOrRecordPerson', subject, now);
			return `person-${subject.replace('subject-', '')}`;
		},
		findPerson: async (subject) => {
			called('findPerson', subject);
			return `person-${subject.replace('subject-', '')}`;
		},
		findRole: async (name) => {
			called('findRole', name);
			return ROLES[name];
		},
		isLiveAdministrator: async (subject) => {
			called('isLiveAdministrator', subject);
			return ADMINISTRATOR_SUBJECTS.includes(subject);
		},
		holdsLiveGrant: async (terms, now) => {
			called('holdsLiveGrant', terms, now);
			return world.holdsLive;
		},
		holdsPendingRequest: async (question) => {
			called('holdsPendingRequest', question);
			return world.pendingRequest;
		},
		insertGrant: async (grant: NewGrant) => {
			called('insertGrant', grant);
			return world.held ? undefined : GRANT_ID;
		},
		insertGrantRequest: async (request: NewGrantRequest) => {
			called('insertGrantRequest', request);
			return REQUEST_ID;
		},
		locateGrant: async (grantId) => {
			called('locateGrant', grantId);
			return world.grant?.id === grantId
				? {
						externalId: world.grant.resource,
						resourceId: world.grant.resourceId,
					}
				: undefined;
		},
		locateGrantRequest: async (requestId) => {
			called('locateGrantRequest', requestId);
			return world.grantRequest?.id === requestId ? { resourceId: world.grantRequest.resourceId } : undefined;
		},
		lockResource: async (resourceId) => {
			called('lockResource', resourceId);
		},
		liveGrantIdsOf: async (question) => {
			called('liveGrantIdsOf', question);
			return world.submitterGrants
				.filter(
					({ holderUserId, resourceId }) =>
						holderUserId === question.holderUserId && resourceId === question.resourceId,
				)
				.map(({ id }) => id);
		},
		readGrant: async (grantId) => {
			called('readGrant', grantId);
			return [world.grant, ...world.submitterGrants].find((held) => held?.id === grantId);
		},
		readGrantRequest: async (requestId) => {
			called('readGrantRequest', requestId);
			return world.grantRequest?.id === requestId ? world.grantRequest : undefined;
		},
		readStanding: async (question) => {
			called('readStanding', question);
			const standing = world.standings[question.subject] ?? {};
			return question.externalId === STUDY_A1.externalId ? { ...STUDY_A1, ...standing } : undefined;
		},
		recordDecision: async (decision) => {
			called('recordDecision', decision);
		},
		revokeGrant: async (revocation) => {
			called('revokeGrant', revocation);
		},
		writeNotifications: async (notifications) => {
			called('writeNotifications', notifications);
		},
	};
};

// An invitation store answering from the world given, keeping each invitation it is asked to write and
// each call of the others.
const fakeInvitationStore = (world: World, stand: Pick<Stand, 'invitationCalls' | 'invitations'>): InvitationStore => {
	const called = (method: keyof InvitationStore, ...values: unknown[]): void => {
		stand.invitationCalls.push({ method, values });
	};
	return {
		deleteInvitation: async (invitationId) => {
			called('deleteInvitation', invitationId);
		},
		insertInvitation: async (invitation) => {
			stand.invitations.push(invitation);
			return world.invitationPending ? undefined : INVITATION_ID;
		},
		locateInvitation: async (invitationId) => {
			called('locateInvitation', invitationId);
			return world.invitation?.stored.id === invitationId
				? { externalId: world.invitation.stored.resource, resourceId: world.invitation.stored.resourceId }
				: undefined;
		},
		readClaimableInvitation: async ({ address, invitationId }) => {
			called('readClaimableInvitation', address, invitationId);
			return world.invitation?.stored.id === invitationId &&
				world.invitation.claimableBy === address.toLowerCase()
				? world.invitation.stored
				: undefined;
		},
		readPendingInvitation: async ({ invitationId }) => {
			called('readPendingInvitation', invitationId);
			return world.invitation?.stored.id === invitationId ? world.invitation.stored : undefined;
		},
		withdrawInvitation: async (withdrawal) => {
			called('withdrawInvitation', withdrawal);
		},
	};
};

// A directory answering from the world given, keeping each address it is asked to resolve, and
// holding no account by subject.
const fakeDirectory = (world: World, lookups: string[]) => ({
	accountOf: async (subject: string): Promise<AccountReading> => {
		if (world.directory !== 'answering') {
			return { kind: world.directory };
		}
		const account = world.accountsBySubject[subject];
		return account === undefined
			? { kind: 'absent' }
			: { account: { ...account, familyName: null, givenName: null }, kind: 'held' };
	},
	resolveAddress: async (address: string): Promise<AddressResolution> => {
		lookups.push(address);
		if (world.directory !== 'answering') {
			return { kind: world.directory };
		}
		if (world.addressesOfSeveral?.includes(address.toLowerCase())) {
			return { kind: 'several' };
		}
		const subject = world.accounts[address.toLowerCase()];
		return subject === undefined ? { kind: 'none' } : { kind: 'resolved', subject };
	},
});

const tokenOf = (subject: string, extra: Readonly<Record<string, unknown>> = {}) => ({
	claims: {
		aud: ['usher-management'],
		azp: 'usher-ui',
		exp: SECONDS + 300,
		iat: SECONDS - 10,
		iss: ISSUER,
		sub: subject,
		typ: 'Bearer',
		...extra,
	},
	header: { alg: 'RS256', typ: 'JWT' },
	kind: 'verified' as const,
});

// A sign-in at the step-up level a minute ago, which every person here carries but `anaSignedIn`,
// so a test judges the step-up only where it names that principal.
const STEPPED_UP = { acr: 'confirmation', auth_time: SECONDS - 60 };

// The bearer credential each caller sends, by the caller's name.
const TOKENS: Readonly<Record<string, ReturnType<typeof tokenOf>>> = {
	administrator: tokenOf('subject-administrator', STEPPED_UP),
	ana: tokenOf('subject-ana', STEPPED_UP),
	anaSignedIn: tokenOf('subject-ana', { acr: '1', auth_time: SECONDS - 60 }),
	bo: tokenOf('subject-bo', STEPPED_UP),
	cy: tokenOf('subject-cy', STEPPED_UP),
	eli: tokenOf('subject-eli', STEPPED_UP),
	secondAdministrator: tokenOf('subject-second-administrator', STEPPED_UP),
	serviceAccount: tokenOf('subject-service', { realm_access: { roles: ['usher-service-account'] } }),
};

// The platform administrators the store holds.
const ADMINISTRATOR_SUBJECTS: readonly string[] = ['subject-administrator', 'subject-second-administrator'];

const standUp = (context: TestContext, world: Partial<World> = {}, autoAccept = false): Stand => {
	const known: World = { ...WORLD, ...world };
	const stand = {
		calls: [] as Call[],
		counted: [] as string[],
		invitationCalls: [] as { method: keyof InvitationStore; values: readonly unknown[] }[],
		invitations: [] as NewInvitation[],
		lookups: [] as string[],
		reads: [] as Read[],
		recorded: [] as AuditEvent[],
		transactions: { count: 0 },
	};
	const server = createServer({
		isLive: () => true,
		isReady: async () => true,
		trustedProxies: [],
	});
	// The counts made in each transaction, by the transaction's own recorder, kept until it commits.
	const countsIn = new WeakMap<(event: AuditEvent) => Promise<string>, string[]>();
	// A transaction's recorder, whose counts are kept apart until the transaction commits.
	const counting = (
		recorded: AuditEvent[],
	): {
		counts: string[];
		record: (event: AuditEvent) => Promise<string>;
	} => {
		const counts: string[] = [];
		const record = async (event: AuditEvent): Promise<string> => {
			recorded.push(event);
			return 'event-id';
		};
		countsIn.set(record, counts);
		return { counts, record };
	};
	createGrantRoutes(
		{
			directory: fakeDirectory(known, stand.lookups),
			grantRate: {
				count: async ({ record }, { subject }) => {
					countsIn.get(record)?.push(subject);
				},
			},
			grantStoreOf: () => fakeStore(known, stand.calls),
			invitationStoreOf: () => fakeInvitationStore(known, stand),
			settings: {
				clock: { now: () => NOW },
				grantAutoAccept: autoAccept,
				databaseSchema: 'usher',
				identityProviderIssuer: ISSUER,
				selfGrantMaximumLifetimeSeconds: 86_400,
				stepUpLevel: 'confirmation',
				stepUpWindowSeconds: 300,
				submitterCategory: known.submitterCategory,
			},
			store: {
				// Whether the store holds the resource a refused request's body names by its externalId, for a question
				// reading the resources, or else the grant or the request its id names. A listing's page of grant requests
				// is the rows the test gives.
				query: async <Row extends pg.QueryResultRow>(
					text: string,
					values: readonly unknown[] = [],
				): Promise<pg.QueryResult<Row>> => {
					stand.reads.push({ text, values });
					const rows = text.includes('ORDER BY')
						? known.requestRows
						: [
								{
									exists: /\.resources\b/u.test(text)
										? known.registered.includes(String(values[0]))
										: values[0] === known.grant?.id || values[0] === known.grantRequest?.id,
								},
							];
					return { rows } as unknown as pg.QueryResult<Row>;
				},
			},
			trail: {
				inTransaction: async (_actor, work) => {
					stand.transactions.count += 1;
					const recorded: AuditEvent[] = [];
					const { counts, record } = counting(recorded);
					const result = await work({
						connection: Object.assign(new pg.Client(), {
							release: () => undefined,
						}),
						record,
					});
					if (known.commitFailure !== undefined) {
						throw known.commitFailure;
					}
					stand.recorded.push(...recorded);
					stand.counted.push(...counts);
					return result;
				},
			},
		},
		{
			administratorStatus: async ({ subject }) => ({
				administrator: ADMINISTRATOR_SUBJECTS.includes(subject),
				anyAdministrator: true,
			}),
			eventLog: { error: () => undefined },
			refusals: { refuse: async () => ({ kind: 'counted' }) },
			runAfterCommit: async () => undefined,
			settings: {
				clock: { now: () => NOW },
				firstUser: { realmRole: 'usher-first-user' },
				identityProviderIssuer: ISSUER,
				managementAudience: 'usher-management',
				managementClients: ['usher-ui'],
				serviceAccountRole: 'usher-service-account',
				signInTokenMaximumFor: () => 3600,
			},
			storedRefusal: async () => undefined,
			tokenVerifier: {
				verify: async (token) => TOKENS[token] ?? { kind: 'unverified', reason: 'invalidSignature' },
			},
			trail: {
				recordEvent: async (_actor, event, work) => {
					const { counts, record } = counting(stand.recorded);
					await record(event);
					await work?.({ connection: new pg.Client(), record });
					stand.counted.push(...counts);
					return 'event-id';
				},
			},
		},
	).forEach((route) => {
		server.route(route);
	});
	context.after(() => server.close());
	return { ...stand, server };
};

const send = (
	{ server }: Stand,
	caller: string,
	{
		body,
		method,
		url,
	}: {
		body?: unknown;
		method: 'DELETE' | 'GET' | 'PATCH' | 'POST';
		url: string;
	},
) =>
	server.inject({
		headers: {
			authorization: `Bearer ${caller}`,
			...(body === undefined
				? {}
				: {
						'content-type': method === 'PATCH' ? 'application/merge-patch+json' : 'application/json',
					}),
		},
		method,
		url,
		...(body === undefined ? {} : { payload: JSON.stringify(body) }),
	});

const VIEWER_CREATION = {
	categories: ['global.controlled'],
	holder: { subject: 'subject-cy' },
	resource: 'STUDY-A1',
	role: 'viewer',
};

const create = (stand: Stand, caller: string, body: unknown = VIEWER_CREATION) =>
	send(stand, caller, { body, method: 'POST', url: '/admin/grants' });

const answer = (stand: Stand, caller: string, body: unknown, grantId: string = GRANT_ID) =>
	send(stand, caller, {
		body,
		method: 'POST',
		url: `/admin/grants/${encodeURIComponent(grantId)}/decisions`,
	});

const revoke = (stand: Stand, caller: string, grantId: string = GRANT_ID, body?: unknown) =>
	send(stand, caller, {
		body,
		method: 'DELETE',
		url: `/admin/grants/${encodeURIComponent(grantId)}`,
	});

const parsed = (answered: { body: string }): Readonly<Record<string, unknown>> =>
	JSON.parse(answered.body) as Readonly<Record<string, unknown>>;

// The first grant or request a creation's answer holds.
const firstWritten = (answered: { body: string }): Readonly<Record<string, unknown>> => {
	const body = parsed(answered);
	const written = body['grants'] ?? body['requests'];
	return Array.isArray(written) ? (written[0] as Readonly<Record<string, unknown>>) : body;
};

const outcomeOf = (answered: { body: string; statusCode: number }): readonly unknown[] => [
	answered.statusCode,
	answered.statusCode < 300 ? undefined : parsed(answered)['code'],
];

const methodsCalled = ({ calls }: Stand): readonly string[] => calls.map(({ method }) => method);

const eventData = ({ recorded }: Stand): readonly Readonly<Record<string, unknown>>[] =>
	recorded.map(({ data, type }) => ({ type, ...data }));

const ACCEPTING = { capabilities: VIEWER.capabilities, decision: 'accept' };

suite('creating a grant', () => {
	test("records an unmet holder, ends an expired grant on the grant's terms before writing it, and answers 201 with the grant", async (context) => {
		const stand = standUp(context);

		const created = await create(stand, 'ana');

		assert.equal(created.statusCode, 201);
		assert.deepEqual(firstWritten(created), {
			category: 'global.controlled',
			decision: null,
			expiresAt: null,
			grantedAt: '2026-11-12T12:00:00.000Z',
			grantedBy: { subject: 'subject-ana' },
			holder: { hasAccount: true, subject: 'subject-cy' },
			id: GRANT_ID,
			kind: 'grant',
			resource: 'STUDY-A1',
			revokedAt: null,
			revokedBy: null,
			role: 'viewer',
			selfGrant: false,
			state: 'pending',
		});
		assert.deepEqual(methodsCalled(stand), [
			'findRole',
			'readStanding',
			'findOfferedCategory',
			'findOrRecordPerson',
			'findOrRecordPerson',
			'endReplaceableGrant',
			'insertGrant',
		]);
		const terms = {
			holderUserId: 'person-cy',
			recordCategoryId: 'category-controlled',
			resourceId: 'resource-a1',
			roleId: 'role-viewer',
		};
		assert.deepEqual(
			stand.calls.filter(({ method }) => ['endReplaceableGrant', 'insertGrant', 'readStanding'].includes(method)),
			[
				{
					method: 'readStanding',
					values: [
						{
							externalId: 'STUDY-A1',
							lock: 'share',
							now: new Date(NOW),
							subject: 'subject-ana',
						},
					],
				},
				{ method: 'endReplaceableGrant', values: [terms, new Date(NOW)] },
				{
					method: 'insertGrant',
					values: [
						{
							...terms,
							creationId: CREATION_ID,
							expiresAt: null,
							grantedAt: new Date(NOW),
							grantedBy: 'person-ana',
							origin: 'managementApi',
							requestedBy: null,
						},
					],
				},
			],
		);
		assert.deepEqual(eventData(stand), [
			{
				category: 'global.controlled',
				grantId: GRANT_ID,
				granteeSubject: 'subject-cy',
				resourceId: 'STUDY-A1',
				result: 'succeeded',
				role: 'viewer',
				sourceIp: '127.0.0.1',
				type: 'grant.creation',
			},
		]);
	});

	test("records the holder's acceptance, showing what the role confers now, with the grant when auto-accept is on", async (context) => {
		const stand = standUp(context, {}, true);

		const created = await create(stand, 'ana');

		assert.equal(created.statusCode, 201);
		assert.deepEqual(firstWritten(created)['decision'], {
			capabilities: VIEWER.capabilities,
			decidedAt: '2026-11-12T12:00:00.000Z',
			decision: 'accepted',
		});
		assert.equal(firstWritten(created)['state'], 'accepted');
		assert.deepEqual(stand.calls.find(({ method }) => method === 'appendDecision')?.values, [
			{
				capabilities: VIEWER.capabilities,
				decision: 'accepted',
				grantId: GRANT_ID,
				now: new Date(NOW),
				origin: 'managementApi',
				userId: 'person-cy',
			},
		]);
	});

	test("gives a submitter grant naming no category the instance's submitter category", async (context) => {
		const stand = standUp(context);

		const created = await create(stand, 'administrator', {
			holder: { subject: 'subject-cy' },
			resource: 'STUDY-A1',
			role: 'submitter',
		});

		assert.equal(created.statusCode, 201);
		assert.equal(firstWritten(created)['category'], 'global.controlled');
		assert.deepEqual(stand.calls.find(({ method }) => method === 'findOfferedCategory')?.values, [
			'global.controlled',
			'resource-a1',
		]);
	});

	test('answers terms held already 409 alreadyHolds, recording it denied, naming the resource and no grant', async (context) => {
		const stand = standUp(context, { held: true });

		const refused = await create(stand, 'ana');

		assert.deepEqual(outcomeOf(refused), [409, 'alreadyHolds']);
		assert.deepEqual(eventData(stand), [
			{
				reason: 'alreadyHolds',
				resourceId: 'STUDY-A1',
				result: 'denied',
				sourceIp: '127.0.0.1',
				type: 'grant.creation',
			},
		]);
	});

	test('answers a principal who may not see the resource as for an absent one, recording a refusal of authority naming the resource, and a resource that does not exist as not found naming none', async (context) => {
		const stand = standUp(context, {
			standings: { ...WORLD.standings, 'subject-bo': {} },
		});

		const hidden = await create(stand, 'bo');
		const absent = await create(stand, 'bo', {
			...VIEWER_CREATION,
			resource: 'STUDY-Z9',
		});

		assert.deepEqual(outcomeOf(hidden), [404, 'resourceNotFound']);
		assert.equal(hidden.body, absent.body);
		assert.deepEqual(eventData(stand), [
			{
				reason: 'noAuthorityOnResource',
				resourceId: 'STUDY-A1',
				result: 'denied',
				sourceIp: '127.0.0.1',
				type: 'grant.creation',
			},
			{
				reason: 'resourceNotFound',
				result: 'denied',
				sourceIp: '127.0.0.1',
				type: 'grant.creation',
			},
		]);
		assert.equal(methodsCalled(stand).includes('insertGrant'), false);
	});

	test("names in a refused creation's event the resource its body names when one is registered under that externalId, whatever the refusal and the resource's standing, and none for text naming no registered resource", async (context) => {
		const stand = standUp(context, {
			standings: { ...WORLD.standings, 'subject-bo': { retired: true } },
		});
		const unknownRole = { ...VIEWER_CREATION, role: 'Viewer' };

		const answers = [
			await create(stand, 'ana', unknownRole),
			await create(stand, 'bo'),
			await create(stand, 'ana', { ...unknownRole, resource: 'STUDY-Z9' }),
			await create(stand, 'administrator', {
				...VIEWER_CREATION,
				resource: 'STUDY-Z9',
			}),
		];

		assert.deepEqual(answers.map(outcomeOf), [
			[422, 'unknownRole'],
			[404, 'resourceNotFound'],
			[422, 'unknownRole'],
			[403, 'administratorGrantsNoConsumerAccess'],
		]);
		assert.deepEqual(
			eventData(stand).map((data) =>
				Object.hasOwn(data, 'resourceId') ? [data['reason'], data['resourceId']] : [data['reason']],
			),
			[
				['unknownRole', 'STUDY-A1'],
				['resourceNotFound', 'STUDY-A1'],
				['unknownRole'],
				['administratorGrantsNoConsumerAccess'],
			],
		);
	});

	test('refuses a holder of a grant on the resource who owns it not 403 noAuthorityOnResource, writing nothing', async (context) => {
		const stand = standUp(context);

		const refused = await create(stand, 'bo');

		assert.deepEqual(outcomeOf(refused), [403, 'noAuthorityOnResource']);
		assert.equal(methodsCalled(stand).includes('insertGrant'), false);
	});

	test("refuses an administrator's consumer grant 403 alike on an absent resource, and a self-named one 422 ahead of it", async (context) => {
		const stand = standUp(context);

		const onKnown = await create(stand, 'administrator');
		const onAbsent = await create(stand, 'administrator', {
			...VIEWER_CREATION,
			resource: 'STUDY-Z9',
		});
		const selfNamed = await create(stand, 'administrator', {
			...VIEWER_CREATION,
			holder: { subject: 'subject-administrator' },
		});
		const selfOwned = await create(stand, 'administrator', {
			holder: { subject: 'subject-administrator' },
			resource: 'STUDY-A1',
			role: 'owner',
		});

		assert.deepEqual(outcomeOf(onKnown), [403, 'administratorGrantsNoConsumerAccess']);
		assert.equal(onKnown.body, onAbsent.body);
		assert.deepEqual(outcomeOf(selfNamed), [422, 'selfNamed']);
		assert.match(String(parsed(selfNamed)['detail']), /\/admin\/grants\/self/u);
		assert.deepEqual(outcomeOf(selfOwned), [403, 'administratorSelfOwnership']);
	});

	test('refuses a role the instance does not define, and a data-plane role naming no category, 422 before any authority is judged', async (context) => {
		const stand = standUp(context);

		const answers = [
			await create(stand, 'bo', { ...VIEWER_CREATION, role: 'Viewer' }),
			await create(stand, 'bo', {
				holder: { subject: 'subject-cy' },
				resource: 'STUDY-A1',
				role: 'viewer',
			}),
		];

		assert.deepEqual(answers.map(outcomeOf), [
			[422, 'unknownRole'],
			[422, 'categoryRequired'],
		]);
		assert.equal(methodsCalled(stand).includes('readStanding'), false);
	});

	test('refuses a category the resource does not offer 422 once authority is judged', async (context) => {
		const stand = standUp(context);

		const refused = await create(stand, 'ana', {
			...VIEWER_CREATION,
			categories: ['resource.internal'],
		});

		assert.deepEqual(outcomeOf(refused), [422, 'categoryNotOffered']);
		assert.equal(methodsCalled(stand).includes('insertGrant'), false);
	});

	test('refuses a grant naming global.unmarked, the staged records, 422 stagedRecordsCuratorOnly naming its place in categories, for a viewer, an editor and a submitter, in any letter case, writing nothing', async (context) => {
		const stand = standUp(context, { curatorsReachStagedRecords: true });

		const refused = await ['viewer', 'editor', 'submitter'].reduce<Promise<readonly unknown[]>>(
			async (earlier, role) => [
				...(await earlier),
				await create(stand, 'ana', {
					...VIEWER_CREATION,
					categories: ['global.controlled', 'GLOBAL.Unmarked'],
					role,
				}).then((answered) => [...outcomeOf(answered), parsed(answered)['categoryIndex']]),
			],
			Promise.resolve([]),
		);

		assert.deepEqual(refused, [
			[422, 'stagedRecordsCuratorOnly', 1],
			[422, 'stagedRecordsCuratorOnly', 1],
			[422, 'stagedRecordsCuratorOnly', 1],
		]);
		assert.equal(methodsCalled(stand).includes('insertGrant'), false);
		assert.deepEqual(
			stand.recorded.map(({ data, type }) => [type, data['result']]),
			[
				['grant.creation', 'denied'],
				['grant.creation', 'denied'],
				['grant.creation', 'denied'],
			],
		);
	});

	test("refuses a curator's grant naming global.unmarked 422 stagedRecordsCuratorOnly on a resource not letting its curators reach the staged records, and writes it on one that does", async (context) => {
		const body = { ...VIEWER_CREATION, categories: ['global.unmarked'], role: 'curator' };
		const notAllowing = standUp(context);
		const allowing = standUp(context, { curatorsReachStagedRecords: true });

		const refused = await create(notAllowing, 'ana', body);
		const created = await create(allowing, 'ana', body);

		assert.deepEqual(
			[...outcomeOf(refused), parsed(refused)['categoryIndex']],
			[422, 'stagedRecordsCuratorOnly', 0],
		);
		assert.equal(methodsCalled(notAllowing).includes('insertGrant'), false);
		assert.equal(created.statusCode, 201);
		assert.deepEqual(
			[firstWritten(created)['category'], firstWritten(created)['role']],
			['global.unmarked', 'curator'],
		);
		assert.deepEqual(valuesOf(allowing, 'curatorsReachStagedRecords'), ['resource-a1']);
	});

	test('refuses a submitter grant naming no category 422 submitterCategoryUnset while the instance sets no submitter category, writing nothing', async (context) => {
		const stand = standUp(context, { submitterCategory: null });

		const refused = await create(stand, 'administrator', {
			holder: { subject: 'subject-cy' },
			resource: 'STUDY-A1',
			role: 'submitter',
		});
		const named = await create(stand, 'administrator', {
			categories: ['global.controlled'],
			holder: { subject: 'subject-cy' },
			resource: 'STUDY-A1',
			role: 'submitter',
		});

		assert.deepEqual(outcomeOf(refused), [422, 'submitterCategoryUnset']);
		assert.equal(named.statusCode, 201);
		assert.equal(stand.calls.filter(({ method }) => method === 'insertGrant').length, 1);
	});

	test('answers a retirement committed first 404 resourceNotFound, as for a retired resource', async (context) => {
		const stand = standUp(context, {
			commitFailure: Object.assign(new Error('a retired resource'), {
				code: '23514',
				constraint: 'resources_retired_without_live_grants',
			}),
		});

		const refused = await create(stand, 'ana');

		assert.deepEqual(outcomeOf(refused), [404, 'resourceNotFound']);
	});
});

// A submitter grant on STUDY-A1, its holder named by an address.
const submitterAt = (email: string, resource = 'STUDY-A1') => ({
	holder: { email },
	resource,
	role: 'submitter',
});

// The events recorded, each by its type, its data and its severity.
const eventsOf = ({ recorded }: Stand): readonly Readonly<Record<string, unknown>>[] =>
	recorded.map(({ data, severity, type }) => ({ severity, type, ...data }));

suite('creating a grant whose holder is named by address', () => {
	test('answers a platform administrator 201 with the grant, written under the subject of the account holding the address, once the directory resolves it as given', async (context) => {
		const stand = standUp(context);

		const created = await create(stand, 'administrator', submitterAt('Sub.Bo@Example.ORG'));

		assert.equal(created.statusCode, 201);
		assert.equal(firstWritten(created)['kind'], 'grant');
		assert.deepEqual(firstWritten(created)['holder'], {
			hasAccount: true,
			subject: 'subject-bo',
		});
		assert.deepEqual(stand.lookups, ['Sub.Bo@Example.ORG']);
		assert.deepEqual(
			stand.calls
				.filter(({ method }) => method === 'findOrRecordPerson')
				.map(({ values }) => String(values[0]))
				.toSorted(),
			['subject-administrator', 'subject-bo'],
		);
		assert.deepEqual(eventData(stand), [
			{
				category: 'global.controlled',
				grantId: GRANT_ID,
				granteeSubject: 'subject-bo',
				resourceId: 'STUDY-A1',
				result: 'succeeded',
				role: 'submitter',
				sourceIp: '127.0.0.1',
				type: 'grant.creation',
			},
		]);
		assert.equal(created.body.includes('Sub.Bo'), false);
	});

	test("asks the directory only once the role, the category, the administrator's limits, may-see and authority are judged", async (context) => {
		const stand = standUp(context, {
			standings: { ...WORLD.standings, 'subject-eli': {} },
		});
		const viewerAt = {
			...VIEWER_CREATION,
			holder: { email: 'cy@example.org' },
		};

		const answers = [
			await create(stand, 'ana', { ...viewerAt, role: 'Viewer' }),
			await create(stand, 'ana', { ...viewerAt, categories: undefined }),
			await create(stand, 'administrator', viewerAt),
			await create(stand, 'eli', viewerAt),
			await create(stand, 'cy', { ...viewerAt, resource: 'STUDY-Z9' }),
			await create(stand, 'bo', viewerAt),
			await create(stand, 'ana', {
				...viewerAt,
				categories: ['resource.internal'],
			}),
		];

		assert.deepEqual(answers.map(outcomeOf), [
			[422, 'unknownRole'],
			[422, 'categoryRequired'],
			[403, 'administratorGrantsNoConsumerAccess'],
			[404, 'resourceNotFound'],
			[404, 'resourceNotFound'],
			[403, 'noAuthorityOnResource'],
			[422, 'categoryNotOffered'],
		]);
		assert.deepEqual(stand.lookups, []);
		assert.equal(methodsCalled(stand).includes('findOrRecordPerson'), false);
	});

	test('answers a platform administrator 202 for an address held by no single account as it answers a counted owner, writing an invitation in place of a grant and recording it created', async (context) => {
		const stand = standUp(context);

		const invited = await create(stand, 'administrator', submitterAt('Nobody@Example.org'));

		assert.equal(invited.statusCode, 202);
		assert.deepEqual(parsed(invited), {
			categories: ['global.controlled'],
			email: 'Nobody@Example.org',
			kind: 'grantByAddress',
			resource: 'STUDY-A1',
			role: 'submitter',
		});
		assert.equal(methodsCalled(stand).includes('insertGrant'), false);
		assert.deepEqual(stand.invitations, [
			{
				categoryIds: ['category-controlled'],
				email: 'Nobody@Example.org',
				expiresAt: null,
				invitedAt: new Date(NOW),
				invitedBy: 'person-administrator',
				resourceId: 'resource-a1',
				roleId: 'role-submitter',
			},
		]);
		assert.deepEqual(eventsOf(stand), [
			{
				categories: ['global.controlled'],
				invitationId: INVITATION_ID,
				resourceId: 'STUDY-A1',
				result: 'succeeded',
				role: 'submitter',
				severity: 'info',
				sourceIp: '127.0.0.1',
				type: 'invitation.creation',
			},
		]);
		assert.equal(invited.body.includes('nobody@example.org'), false);
	});

	test('answers a counted owner the same way, records the same event, and writes an invitation, whether no account holds the address or several do', async (context) => {
		const stand = standUp(context, { addressesOfSeveral: ['shared@example.org'] });
		const viewerAt = (email: string) => ({
			...VIEWER_CREATION,
			holder: { email },
		});

		const none = await create(stand, 'ana', viewerAt('Nobody@Example.org'));
		const eventsAfterNone = eventsOf(stand);
		const several = await create(stand, 'ana', viewerAt('Shared@Example.org'));
		const eventsAfterSeveral = eventsOf(stand).slice(eventsAfterNone.length);

		assert.equal(none.statusCode, 202);
		assert.equal(several.statusCode, 202);
		assert.deepEqual(parsed(several), { ...(parsed(none) as object), email: 'Shared@Example.org' });
		assert.deepEqual(Object.keys(none.headers).toSorted(), Object.keys(several.headers).toSorted());
		assert.equal(stand.calls.filter(({ method }) => method === 'insertGrant').length, 0);
		assert.deepEqual(
			stand.invitations.map(({ email }) => email),
			['Nobody@Example.org', 'Shared@Example.org'],
		);
		assert.deepEqual(eventsAfterSeveral, eventsAfterNone);
		assert.deepEqual(
			eventsAfterNone.map(({ type }) => type),
			['invitation.creation'],
		);
	});

	test('answers a counted owner the identical 202 whether an account holding the address already holds the grant, holds it not, or no account holds the address, writing nothing for the first but its recorded refusal and its count', async (context) => {
		const viewerAt = (email: string) => ({ ...VIEWER_CREATION, holder: { email } });
		const holding = standUp(context, { held: true });
		const free = standUp(context);

		const alreadyHolds = await create(holding, 'ana', viewerAt('Cy@Example.org'));
		const notHolding = await create(free, 'ana', viewerAt('Cy@Example.org'));
		const noAccount = await create(free, 'ana', viewerAt('Nobody@Example.org'));

		assert.deepEqual(parsed(alreadyHolds), parsed(notHolding));
		assert.deepEqual(parsed(alreadyHolds), { ...parsed(noAccount), email: 'Cy@Example.org' });
		assert.deepEqual(
			[alreadyHolds, notHolding, noAccount].map(({ statusCode }) => statusCode),
			[202, 202, 202],
		);
		assert.deepEqual(eventsOf(holding), [
			{
				reason: 'alreadyHolds',
				resourceId: 'STUDY-A1',
				result: 'denied',
				severity: 'warning',
				sourceIp: '127.0.0.1',
				type: 'grant.creation',
			},
		]);
		assert.deepEqual(holding.counted, ['subject-ana']);
	});

	test('answers a platform administrator 409 alreadyHolds for an address whose account already holds the grant', async (context) => {
		const stand = standUp(context, { held: true });

		const refused = await create(stand, 'administrator', submitterAt('Cy@Example.org'));

		assert.deepEqual(outcomeOf(refused), [409, 'alreadyHolds']);
	});

	test('answers a repeat of an invitation pending on the same terms as the first, recording no second creation, and counts it as the first was counted', async (context) => {
		const stand = standUp(context, { invitationPending: true });
		const viewerAt = (email: string) => ({
			...VIEWER_CREATION,
			holder: { email },
		});

		const repeated = await create(stand, 'ana', viewerAt('Nobody@Example.org'));

		assert.equal(repeated.statusCode, 202);
		assert.deepEqual(eventsOf(stand), []);
		assert.deepEqual(stand.counted, ['subject-ana']);
	});

	test('counts an invitation against the grant rate once for each category it promises, and once for the whole resource, as the grants themselves would be counted', async (context) => {
		const stand = standUp(context, {
			categories: { 'global.controlled': 'category-controlled', 'global.restricted': 'category-restricted' },
		});

		await create(stand, 'ana', {
			...VIEWER_CREATION,
			categories: ['global.controlled', 'global.restricted'],
			holder: { email: 'nobody@example.org' },
		});
		const wholeResource = standUp(context);
		await create(wholeResource, 'administrator', {
			holder: { email: 'nobody@example.org' },
			resource: 'STUDY-A1',
			role: 'owner',
		});

		assert.deepEqual(stand.counted, ['subject-ana', 'subject-ana']);
		assert.deepEqual(wholeResource.counted, ['subject-administrator']);
		assert.deepEqual(wholeResource.invitations[0]?.categoryIds, []);
		assert.deepEqual(stand.invitations[0]?.categoryIds, ['category-controlled', 'category-restricted']);
	});

	test('refuses a creation breaking a rule of any other kind before it writes an invitation, as it refuses a grant for an account holding the address', async (context) => {
		const stand = standUp(context);

		const answers = [
			await create(stand, 'ana', { ...VIEWER_CREATION, holder: { email: 'nobody@example.org' }, role: 'admin' }),
			await create(stand, 'cy', { ...VIEWER_CREATION, holder: { email: 'nobody@example.org' } }),
			await create(stand, 'ana', {
				...VIEWER_CREATION,
				categories: ['global.unlisted'],
				holder: { email: 'nobody@example.org' },
			}),
			await create(stand, 'ana', {
				...VIEWER_CREATION,
				expiresAt: new Date(NOW - 1000).toISOString(),
				holder: { email: 'nobody@example.org' },
			}),
			await create(stand, 'ana', { ...VIEWER_CREATION, holder: { email: 'no body@example.org' } }),
		];

		assert.deepEqual(answers.map(outcomeOf), [
			[422, 'administratorRoleNotGranted'],
			[403, 'noAuthorityOnResource'],
			[422, 'categoryNotOffered'],
			[422, 'expiryPassed'],
			[422, 'addressForm'],
		]);
		assert.deepEqual(stand.invitations, []);
	});

	test('answers a platform administrator 404 holderNotFound for an address no single account holds when the grant would be a request, writing no invitation', async (context) => {
		const stand = standUp(context, UNOWNED);

		const refused = await create(stand, 'administrator', {
			...VIEWER_CREATION,
			expiresAt: new Date(NOW + 2 * HOUR_MS).toISOString(),
			holder: { email: 'nobody@example.org' },
		});

		assert.deepEqual(outcomeOf(refused), [404, 'holderNotFound']);
		assert.deepEqual(stand.invitations, []);
		assert.deepEqual(eventsOf(stand), [
			{
				reason: 'holderNotFound',
				resourceId: 'STUDY-A1',
				result: 'denied',
				severity: 'warning',
				sourceIp: '127.0.0.1',
				type: 'grant.creation',
			},
		]);
	});

	test('answers a counted owner 202 alike whether or not an account holds the address, naming the terms and the address as given and neither the grant nor the holder', async (context) => {
		const stand = standUp(context);
		const viewerAt = (email: string) => ({
			...VIEWER_CREATION,
			holder: { email },
		});

		const held = await create(stand, 'ana', viewerAt('Cy@Example.org'));
		const writtenForHeld = methodsCalled(stand).includes('insertGrant');
		const unheld = await create(stand, 'ana', viewerAt('Nobody@Example.org'));

		assert.equal(held.statusCode, 202);
		assert.equal(unheld.statusCode, 202);
		assert.deepEqual(parsed(held), {
			categories: ['global.controlled'],
			email: 'Cy@Example.org',
			kind: 'grantByAddress',
			resource: 'STUDY-A1',
			role: 'viewer',
		});
		assert.deepEqual(parsed(unheld), {
			categories: ['global.controlled'],
			email: 'Nobody@Example.org',
			kind: 'grantByAddress',
			resource: 'STUDY-A1',
			role: 'viewer',
		});
		assert.deepEqual(Object.keys(held.headers).toSorted(), Object.keys(unheld.headers).toSorted());
		assert.ok(writtenForHeld);
		assert.equal(stand.calls.filter(({ method }) => method === 'insertGrant').length, 1);
		[held, unheld].forEach(({ body }) => {
			assert.equal(body.includes(GRANT_ID), false);
			assert.equal(body.includes(INVITATION_ID), false);
			assert.equal(body.includes('subject-'), false);
		});
		assert.deepEqual(eventsOf(stand), [
			{
				category: 'global.controlled',
				grantId: GRANT_ID,
				granteeSubject: 'subject-cy',
				resourceId: 'STUDY-A1',
				result: 'succeeded',
				role: 'viewer',
				severity: 'info',
				sourceIp: '127.0.0.1',
				type: 'grant.creation',
			},
			{
				categories: ['global.controlled'],
				invitationId: INVITATION_ID,
				resourceId: 'STUDY-A1',
				result: 'succeeded',
				role: 'viewer',
				severity: 'info',
				sourceIp: '127.0.0.1',
				type: 'invitation.creation',
			},
		]);
	});

	test('refuses an address resolving to the caller as naming their own subject is refused', async (context) => {
		const stand = standUp(context);

		const selfOwned = await create(stand, 'administrator', {
			holder: { email: 'root@example.org' },
			resource: 'STUDY-A1',
			role: 'owner',
		});
		const selfSubmitting = await create(stand, 'administrator', submitterAt('root@example.org'));
		const ownerSelfNamed = await create(stand, 'ana', {
			...VIEWER_CREATION,
			holder: { email: 'ANA@example.org' },
		});

		assert.deepEqual(outcomeOf(selfOwned), [403, 'administratorSelfOwnership']);
		assert.deepEqual(outcomeOf(selfSubmitting), [422, 'selfNamed']);
		assert.deepEqual(outcomeOf(ownerSelfNamed), [422, 'selfNamed']);
		assert.equal(stand.lookups.length, 3);
		assert.equal(methodsCalled(stand).includes('insertGrant'), false);
	});

	test('answers a resolved holder holding the grant live 409 alreadyHolds, once the directory has answered', async (context) => {
		const stand = standUp(context, { held: true });

		const refused = await create(stand, 'administrator', submitterAt('sub.bo@example.org'));

		assert.deepEqual(outcomeOf(refused), [409, 'alreadyHolds']);
		assert.deepEqual(stand.lookups, ['sub.bo@example.org']);
	});

	test('answers 503 directoryNotConfigured with no directory configured and no Retry-After, telling the caller to name the holder by subject, recording it failed at warning', async (context) => {
		const stand = standUp(context, { directory: 'unconfigured' });

		const refused = await create(stand, 'administrator', submitterAt('sub.bo@example.org'));

		assert.deepEqual(outcomeOf(refused), [503, 'directoryNotConfigured']);
		assert.equal(
			parsed(refused)['detail'],
			'Addresses cannot be resolved without a configured directory, which the variables USHER_DIRECTORY_URL, USHER_DIRECTORY_REALM, USHER_DIRECTORY_CLIENT_ID, USHER_DIRECTORY_CLIENT_SECRET configure; name the holder by subject.',
		);
		assert.equal(refused.headers['retry-after'], undefined);
		assert.equal(methodsCalled(stand).includes('findOrRecordPerson'), false);
		assert.deepEqual(eventsOf(stand), [
			{
				reason: 'directoryNotConfigured',
				resourceId: 'STUDY-A1',
				result: 'failed',
				severity: 'warning',
				sourceIp: '127.0.0.1',
				type: 'grant.creation',
			},
		]);
	});

	test('answers 503 directoryUnavailable while the directory cannot answer, to an owner as to an administrator, recording it failed at error', async (context) => {
		const stand = standUp(context, { directory: 'unavailable' });

		const toAdministrator = await create(stand, 'administrator', submitterAt('sub.bo@example.org'));
		const toOwner = await create(stand, 'ana', {
			...VIEWER_CREATION,
			holder: { email: 'cy@example.org' },
		});

		[toAdministrator, toOwner].forEach((refused) => {
			assert.deepEqual(outcomeOf(refused), [503, 'directoryUnavailable']);
			assert.equal(
				parsed(refused)['detail'],
				"A holder named by address is found through the identity provider's directory, which cannot answer now. Name the holder by subject, or try again later.",
			);
		});
		assert.equal(methodsCalled(stand).includes('findOrRecordPerson'), false);
		assert.deepEqual(
			eventsOf(stand).map(({ reason, result, severity }) => ({
				reason,
				result,
				severity,
			})),
			[
				{ reason: 'directoryUnavailable', result: 'failed', severity: 'error' },
				{ reason: 'directoryUnavailable', result: 'failed', severity: 'error' },
			],
		);
	});
});

// The administrator's viewer grant for Cy on STUDY-A1 under `global.controlled`, ending in two
// hours.
const ORPHANED_VIEWER = {
	...VIEWER_CREATION,
	expiresAt: new Date(NOW + 2 * HOUR_MS).toISOString(),
};

// STUDY-A1 with no counted owner.
const UNOWNED: Partial<World> = { countedOwners: [] };

suite('creating a grant on a resource without a counted owner', () => {
	test("takes a platform administrator's grant of a role other than submitter and owner as a request of kind orphanedResource for the holder named, telling no one, and answers 202 with the request", async (context) => {
		const stand = standUp(context, UNOWNED);

		const asked = await create(stand, 'administrator', ORPHANED_VIEWER);

		assert.equal(asked.statusCode, 202);
		assert.deepEqual(firstWritten(asked), {
			category: 'global.controlled',
			decidedAt: null,
			expiresAt: '2026-11-12T14:00:00.000Z',
			grantId: null,
			holder: { hasAccount: true, subject: 'subject-cy' },
			id: REQUEST_ID,
			kind: 'grantRequest',
			requestKind: 'orphanedResource',
			requestedAt: '2026-11-12T12:00:00.000Z',
			requestedBy: { subject: 'subject-administrator' },
			resource: 'STUDY-A1',
			role: 'viewer',
			state: 'pending',
		});
		assert.deepEqual(methodsCalled(stand), [
			'findRole',
			'readStanding',
			'countedOwnersOf',
			'findOfferedCategory',
			'findOrRecordPerson',
			'findOrRecordPerson',
			'holdsLiveGrant',
			'holdsPendingRequest',
			'insertGrantRequest',
		]);
		const terms = {
			holderUserId: 'person-cy',
			recordCategoryId: 'category-controlled',
			resourceId: 'resource-a1',
			roleId: 'role-viewer',
		};
		assert.deepEqual(valuesOf(stand, 'countedOwnersOf'), [{ now: new Date(NOW), resourceId: 'resource-a1' }]);
		assert.deepEqual(valuesOf(stand, 'holdsLiveGrant'), [terms, new Date(NOW)]);
		assert.deepEqual(valuesOf(stand, 'holdsPendingRequest'), [
			{
				...terms,
				kind: 'orphanedResource',
				now: new Date(NOW),
				requestedBy: 'person-administrator',
			},
		]);
		assert.deepEqual(valuesOf(stand, 'insertGrantRequest'), [
			{
				...terms,
				capabilities: VIEWER.capabilities,
				creationId: CREATION_ID,
				expiresAt: new Date(NOW + 2 * HOUR_MS),
				kind: 'orphanedResource',
				requestedAt: new Date(NOW),
				requestedBy: 'person-administrator',
			},
		]);
		assert.deepEqual(eventData(stand), [
			{
				category: 'global.controlled',
				expiresAt: '2026-11-12T14:00:00.000Z',
				granteeSubject: 'subject-cy',
				kind: 'orphanedResource',
				requestId: REQUEST_ID,
				resourceId: 'STUDY-A1',
				result: 'succeeded',
				role: 'viewer',
				sourceIp: '127.0.0.1',
				type: 'grant.request',
			},
		]);
		assert.deepEqual(severities(stand), [['grant.request', 'warning']]);
		assert.deepEqual(stand.counted, ['subject-administrator']);
	});

	test('reads whether the resource has a counted owner for an administrator granting such a role alone', async (context) => {
		const stand = standUp(context, UNOWNED);

		await create(stand, 'ana', ORPHANED_VIEWER);
		await create(stand, 'administrator', {
			holder: { subject: 'subject-cy' },
			resource: 'STUDY-A1',
			role: 'submitter',
		});
		await create(stand, 'administrator', {
			holder: { subject: 'subject-cy' },
			resource: 'STUDY-A1',
			role: 'owner',
		});

		assert.equal(methodsCalled(stand).includes('countedOwnersOf'), false);
	});

	test('names the holder by address, resolved once every other rule is judged, and answers 202 with the request for the subject the address resolves to', async (context) => {
		const stand = standUp(context, UNOWNED);

		const asked = await create(stand, 'administrator', {
			...ORPHANED_VIEWER,
			holder: { email: 'Cy@Example.org' },
		});

		assert.equal(asked.statusCode, 202);
		assert.deepEqual(firstWritten(asked)['holder'], {
			hasAccount: true,
			subject: 'subject-cy',
		});
		assert.deepEqual(stand.lookups, ['Cy@Example.org']);
		assert.equal(
			(valuesOf(stand, 'insertGrantRequest') as readonly NewGrantRequest[])[0]?.holderUserId,
			'person-cy',
		);
		assert.equal(asked.body.includes('Cy@Example.org'), false);
	});

	test('answers an address held by no single account 404 holderNotFound, a directory that cannot answer 503, and an address resolving to the administrator 422 selfNamed, writing nothing', async (context) => {
		const unheld = standUp(context, UNOWNED);
		const unavailable = standUp(context, {
			...UNOWNED,
			directory: 'unavailable',
		});
		const addressed = (email: string) => ({
			...ORPHANED_VIEWER,
			holder: { email },
		});

		const answers = [
			await create(unheld, 'administrator', addressed('nobody@example.org')),
			await create(unavailable, 'administrator', addressed('cy@example.org')),
			await create(unheld, 'administrator', addressed('root@example.org')),
		];

		assert.deepEqual(answers.map(outcomeOf), [
			[404, 'holderNotFound'],
			[503, 'directoryUnavailable'],
			[422, 'selfNamed'],
		]);
		[unheld, unavailable].forEach((stand) => {
			assert.equal(methodsCalled(stand).includes('insertGrantRequest'), false);
		});
	});

	test('refuses one naming no expiry 422 orphanedResourceExpiryRequired, and one ending past the longest self-grant life of its request 422 orphanedResourceGrantTooLong, once its category is judged, recording each denied', async (context) => {
		const stand = standUp(context, UNOWNED);
		const longest = NOW + 86_400_000;

		const answers = [
			await create(stand, 'administrator', VIEWER_CREATION),
			await create(stand, 'administrator', {
				...ORPHANED_VIEWER,
				expiresAt: new Date(longest + 1).toISOString(),
			}),
			await create(stand, 'administrator', {
				...VIEWER_CREATION,
				categories: ['resource.internal'],
			}),
			await create(stand, 'administrator', {
				...ORPHANED_VIEWER,
				expiresAt: new Date(longest).toISOString(),
			}),
		];

		assert.deepEqual(answers.map(outcomeOf), [
			[422, 'orphanedResourceExpiryRequired'],
			[422, 'orphanedResourceGrantTooLong'],
			[422, 'categoryNotOffered'],
			[202, undefined],
		]);
		assert.deepEqual(
			eventData(stand)
				.slice(0, 3)
				.map(({ reason, result, type }) => [type, result, reason]),
			[
				['grant.creation', 'denied', 'orphanedResourceExpiryRequired'],
				['grant.creation', 'denied', 'orphanedResourceGrantTooLong'],
				['grant.creation', 'denied', 'categoryNotOffered'],
			],
		);
		assert.equal(stand.calls.filter(({ method }) => method === 'insertGrantRequest').length, 1);
	});

	test('refuses a holder holding the grant live 409 alreadyHolds, and a request of the administrator for the holder on its terms pending and unlapsed 409 alreadyRequested, writing nothing', async (context) => {
		const held = standUp(context, { ...UNOWNED, holdsLive: true });
		const pending = standUp(context, { ...UNOWNED, pendingRequest: true });

		const answers = [
			await create(held, 'administrator', ORPHANED_VIEWER),
			await create(pending, 'administrator', ORPHANED_VIEWER),
		];

		assert.deepEqual(answers.map(outcomeOf), [
			[409, 'alreadyHolds'],
			[409, 'alreadyRequested'],
		]);
		[held, pending].forEach((stand) => {
			assert.equal(methodsCalled(stand).includes('insertGrantRequest'), false);
		});
	});

	test('refuses such a grant 403 administratorGrantsNoConsumerAccess on a resource with a counted owner, alike on one that does not exist or is retired, its detail naming the request', async (context) => {
		const owned = standUp(context);
		const retired = standUp(context, {
			...UNOWNED,
			standings: {
				...WORLD.standings,
				'subject-administrator': { retired: true },
			},
		});

		const onOwned = await create(owned, 'administrator', ORPHANED_VIEWER);
		const onAbsent = await create(owned, 'administrator', {
			...ORPHANED_VIEWER,
			resource: 'STUDY-Z9',
		});
		const onRetired = await create(retired, 'administrator', ORPHANED_VIEWER);

		assert.deepEqual(outcomeOf(onOwned), [403, 'administratorGrantsNoConsumerAccess']);
		assert.equal(onAbsent.body, onOwned.body);
		assert.equal(onRetired.body, onOwned.body);
		assert.match(String(parsed(onOwned)['detail']), /without an owner/u);
		assert.match(String(parsed(onOwned)['detail']), /request/u);
		[owned, retired].forEach((stand) => {
			assert.equal(methodsCalled(stand).includes('insertGrantRequest'), false);
		});
	});
});

const FIRST_SUBMITTER_ID = '2a4c6e8f-1b3d-4f5a-9c7e-0d2f4a6c8e1b';

const SECOND_SUBMITTER_ID = '9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a';

// Bo's submitter grants on STUDY-A1, pending, one under `global.unmarked` and one under
// `global.controlled`, granted by Ana.
const BO_SUBMITS: readonly StoredGrant[] = [
	{
		...PENDING,
		category: 'global.unmarked',
		holderSubject: 'subject-bo',
		holderUserId: 'person-bo',
		id: FIRST_SUBMITTER_ID,
		role: 'submitter',
	},
	{
		...PENDING,
		holderSubject: 'subject-bo',
		holderUserId: 'person-bo',
		id: SECOND_SUBMITTER_ID,
		role: 'submitter',
	},
];

const removeAt = (stand: Stand, caller: string, email: string, resource = 'STUDY-A1') =>
	send(stand, caller, {
		body: { email },
		method: 'POST',
		url: `/admin/resources/${encodeURIComponent(resource)}/submitters/removal`,
	});

suite('removing a submitter by address', () => {
	test('revokes for a platform administrator each live submitter grant of the account holding the address, the caller their revoker, recording each as grant.revocation unspecified, and answers 204 with no body', async (context) => {
		const stand = standUp(context, { submitterGrants: BO_SUBMITS });

		const removed = await removeAt(stand, 'administrator', 'Sub.Bo@Example.ORG');

		assert.equal(removed.statusCode, 204);
		assert.equal(removed.body, '');
		assert.deepEqual(stand.lookups, ['Sub.Bo@Example.ORG']);
		assert.deepEqual(stand.calls.find(({ method }) => method === 'liveGrantIdsOf')?.values, [
			{
				holderUserId: 'person-bo',
				now: new Date(NOW),
				resourceId: 'resource-a1',
				roleId: 'role-submitter',
			},
		]);
		assert.deepEqual(
			stand.calls.filter(({ method }) => method === 'revokeGrant').map(({ values }) => values[0]),
			[FIRST_SUBMITTER_ID, SECOND_SUBMITTER_ID].map((grantId) => ({
				grantId,
				now: new Date(NOW),
				revokedBy: 'person-administrator',
			})),
		);
		assert.deepEqual(stand.calls.findLast(({ method }) => method === 'readStanding')?.values, [
			{
				externalId: 'STUDY-A1',
				lock: 'noKeyUpdate',
				now: new Date(NOW),
				subject: 'subject-administrator',
			},
		]);
		assert.deepEqual(
			eventData(stand),
			BO_SUBMITS.map(({ category, id }) => ({
				category,
				grantId: id,
				granteeSubject: 'subject-bo',
				reason: 'unspecified',
				resourceId: 'STUDY-A1',
				result: 'succeeded',
				role: 'submitter',
				sourceIp: '127.0.0.1',
				type: 'grant.revocation',
			})),
		);
	});

	test('revokes for a counted owner of the study, the owner their revoker', async (context) => {
		const stand = standUp(context, { submitterGrants: BO_SUBMITS });

		const removed = await removeAt(stand, 'ana', 'sub.bo@example.org');

		assert.equal(removed.statusCode, 204);
		assert.deepEqual(
			stand.calls
				.filter(({ method }) => method === 'revokeGrant')
				.map(({ values }) => Reflect.get(Object(values[0]), 'revokedBy')),
			['person-ana', 'person-ana'],
		);
	});

	test('answers a caller without authority on the study alike whatever the address, asking the directory nothing', async (context) => {
		const stand = standUp(context, {
			standings: { ...WORLD.standings, 'subject-eli': {} },
			submitterGrants: BO_SUBMITS,
		});

		const holderHeld = await removeAt(stand, 'bo', 'sub.bo@example.org');
		const holderUnheld = await removeAt(stand, 'bo', 'nobody@example.org');
		const hiddenHeld = await removeAt(stand, 'eli', 'sub.bo@example.org');
		const hiddenUnheld = await removeAt(stand, 'eli', 'nobody@example.org');
		const absent = await removeAt(stand, 'eli', 'sub.bo@example.org', 'STUDY-Z9');

		assert.deepEqual(outcomeOf(holderHeld), [403, 'noAuthorityOnResource']);
		assert.equal(holderHeld.body, holderUnheld.body);
		assert.deepEqual(outcomeOf(hiddenHeld), [404, 'resourceNotFound']);
		assert.equal(hiddenHeld.body, hiddenUnheld.body);
		assert.equal(hiddenHeld.body, absent.body);
		assert.deepEqual(stand.lookups, []);
		assert.deepEqual(
			eventData(stand).map(({ reason, resourceId, type }) => [type, resourceId, reason]),
			[
				['grant.revocation', 'STUDY-A1', 'noAuthorityOnResource'],
				['grant.revocation', 'STUDY-A1', 'noAuthorityOnResource'],
				['grant.revocation', 'STUDY-A1', 'noAuthorityOnResource'],
				['grant.revocation', 'STUDY-A1', 'noAuthorityOnResource'],
				['grant.revocation', undefined, 'resourceNotFound'],
			],
		);
	});

	test("refuses an address out of an address's form 422 addressForm, and a body it cannot read 400, before reading the store or the directory", async (context) => {
		const stand = standUp(context, { submitterGrants: BO_SUBMITS });
		const url = '/admin/resources/STUDY-A1/submitters/removal';

		const malformed = await removeAt(stand, 'administrator', ' sub.bo@example.org');
		const listed = await send(stand, 'administrator', {
			body: { email: ['a@example.org', 'b@example.org'] },
			method: 'POST',
			url,
		});
		const another = await send(stand, 'administrator', {
			body: { email: 'sub.bo@example.org', subject: 'subject-bo' },
			method: 'POST',
			url,
		});

		assert.deepEqual(outcomeOf(malformed), [422, 'addressForm']);
		assert.deepEqual(outcomeOf(listed), [400, 'unreadableBody']);
		assert.deepEqual(outcomeOf(another), [400, 'unreadableBody']);
		assert.deepEqual(stand.lookups, []);
		assert.equal(stand.transactions.count, 0);
	});

	test('answers a platform administrator 404 holderNotFound for an address no single account holds, and a counted owner 409 doesNotHold as for an account holding no submitter grant, recording holderNotFound for both', async (context) => {
		const stand = standUp(context, { submitterGrants: BO_SUBMITS });

		const toAdministrator = await removeAt(stand, 'administrator', 'nobody@example.org');
		const toOwner = await removeAt(stand, 'ana', 'nobody@example.org');
		const notSubmitting = await removeAt(stand, 'ana', 'cy@example.org');

		assert.deepEqual(outcomeOf(toAdministrator), [404, 'holderNotFound']);
		assert.deepEqual(outcomeOf(toOwner), [409, 'doesNotHold']);
		assert.equal(toOwner.body, notSubmitting.body);
		assert.equal(methodsCalled(stand).includes('revokeGrant'), false);
		assert.deepEqual(
			eventData(stand).map(({ reason, result }) => [reason, result]),
			[
				['holderNotFound', 'denied'],
				['holderNotFound', 'denied'],
				['doesNotHold', 'denied'],
			],
		);
	});

	test("answers 503 directoryNotConfigured with no directory configured, recorded failed at warning, and 503 directoryUnavailable while the directory cannot answer, recorded failed at error, each telling the caller to revoke the submitter's grant by its id", async (context) => {
		const unconfigured = standUp(context, { directory: 'unconfigured' });
		const unavailable = standUp(context, { directory: 'unavailable' });

		const answers = [
			await removeAt(unconfigured, 'administrator', 'sub.bo@example.org'),
			await removeAt(unavailable, 'ana', 'sub.bo@example.org'),
		];

		assert.deepEqual(answers.map(outcomeOf), [
			[503, 'directoryNotConfigured'],
			[503, 'directoryUnavailable'],
		]);
		assert.deepEqual(
			answers.map((answer) => parsed(answer)['detail']),
			[
				"Addresses cannot be resolved without a configured directory, which the variables USHER_DIRECTORY_URL, USHER_DIRECTORY_REALM, USHER_DIRECTORY_CLIENT_ID, USHER_DIRECTORY_CLIENT_SECRET configure; revoke the submitter's grant by its id, through DELETE /admin/grants/{grantId}.",
				"A submitter named by address is found through the identity provider's directory, which cannot answer now. Revoke the submitter's grant by its id, through DELETE /admin/grants/{grantId}, or try again later.",
			],
		);
		assert.deepEqual(
			[...eventsOf(unconfigured), ...eventsOf(unavailable)].map(({ reason, result, severity }) => [
				reason,
				result,
				severity,
			]),
			[
				['directoryNotConfigured', 'failed', 'warning'],
				['directoryUnavailable', 'failed', 'error'],
			],
		);
	});
});

suite('answering a grant', () => {
	test("appends the holder's answer, showing what the role confers now, locking the resource before the grant, and answers 204", async (context) => {
		const stand = standUp(context);

		const answered = await answer(stand, 'cy', {
			capabilities: [...VIEWER.capabilities].reverse(),
			decision: 'accept',
		});

		assert.deepEqual(outcomeOf(answered), [204, undefined]);
		assert.equal(answered.body, '');
		assert.deepEqual(methodsCalled(stand), [
			'locateGrant',
			'lockResource',
			'readGrant',
			'findPerson',
			'findRole',
			'appendDecision',
		]);
		assert.deepEqual(stand.calls.find(({ method }) => method === 'appendDecision')?.values, [
			{
				capabilities: VIEWER.capabilities,
				decision: 'accepted',
				grantId: GRANT_ID,
				now: new Date(NOW),
				origin: 'managementApi',
				userId: 'person-cy',
			},
		]);
		assert.deepEqual(eventData(stand), [
			{
				category: 'global.controlled',
				decision: 'accepted',
				grantId: GRANT_ID,
				resourceId: 'STUDY-A1',
				result: 'succeeded',
				role: 'viewer',
				sourceIp: '127.0.0.1',
				type: 'grant.decision',
			},
		]);
	});

	test('answers anyone but the holder, and an unknown or malformed id, 404 grantNotFound alike, recording the refusal of authority apart', async (context) => {
		const stand = standUp(context);

		const answers = [
			await answer(stand, 'bo', ACCEPTING),
			await answer(stand, 'administrator', ACCEPTING),
			await answer(stand, 'cy', ACCEPTING, UNKNOWN_GRANT_ID),
			await answer(stand, 'cy', ACCEPTING, 'not-a-uuid'),
		];

		answers.forEach((answered) => {
			assert.deepEqual(outcomeOf(answered), [404, 'grantNotFound']);
			assert.equal(answered.body, answers[0]?.body);
		});
		assert.deepEqual(
			eventData(stand).map(({ grantId, reason }) => [grantId, reason]),
			[
				[GRANT_ID, 'noAuthorityOnResource'],
				[GRANT_ID, 'noAuthorityOnResource'],
				[undefined, 'grantNotFound'],
				[undefined, 'grantNotFound'],
			],
		);
		assert.equal(stand.transactions.count, 3);
		assert.equal(methodsCalled(stand).includes('appendDecision'), false);
	});

	test('answers a grant revoked, expired, or replaced once expired 409 doesNotHold, as for any expired grant', async (context) => {
		const ended = [
			{ ...PENDING, revokedAt: new Date(NOW - 1000) },
			{ ...PENDING, expiresAt: new Date(NOW) },
			{
				...PENDING,
				endedAt: new Date(NOW - 1000),
				expiresAt: new Date(NOW - 2000),
			},
		];

		const answers = await Promise.all(ended.map((grant) => answer(standUp(context, { grant }), 'cy', ACCEPTING)));

		assert.deepEqual(
			answers.map(outcomeOf),
			ended.map(() => [409, 'doesNotHold']),
		);
	});

	test("refuses capabilities other than the role's current ones, as a set, 422 capabilitiesDiffer", async (context) => {
		const stand = standUp(context);

		const refused = [
			await answer(stand, 'cy', {
				capabilities: [...VIEWER.capabilities, 'record.delete'],
				decision: 'accept',
			}),
			await answer(stand, 'cy', {
				capabilities: ['record.view'],
				decision: 'accept',
			}),
		];

		assert.deepEqual(refused.map(outcomeOf), [
			[422, 'capabilitiesDiffer'],
			[422, 'capabilitiesDiffer'],
		]);
	});

	test("refuses declining a resource's last counted owner grant 409 resourceNeedsAnOwner, and answers a commit refused for it alike", async (context) => {
		const ownership: StoredGrant = {
			...PENDING,
			category: null,
			decision: {
				capabilities: ROLES['owner']?.capabilities ?? [],
				decidedAt: new Date(NOW - 30_000),
				decision: 'accepted',
			},
			role: 'owner',
		};
		const declining = {
			capabilities: ROLES['owner']?.capabilities ?? [],
			decision: 'decline',
		};
		const alone = standUp(context, {
			countedOwnersBesides: 0,
			grant: ownership,
		});
		const raced = standUp(context, {
			commitFailure: Object.assign(new Error('keep an owner'), {
				code: '23514',
				constraint: 'resources_keep_an_owner',
			}),
			grant: ownership,
		});

		const refused = await answer(alone, 'cy', declining);
		const lost = await answer(raced, 'cy', declining);

		assert.deepEqual(outcomeOf(refused), [409, 'resourceNeedsAnOwner']);
		assert.match(String(parsed(refused)['detail']), /add another owner/iu);
		assert.equal(methodsCalled(alone).includes('appendDecision'), false);
		assert.deepEqual(outcomeOf(lost), [409, 'resourceNeedsAnOwner']);
	});
});

suite('revoking a grant', () => {
	test('revokes a grant for a platform administrator, its resource locked first, recording the reason given, and answers with the revoked grant', async (context) => {
		const stand = standUp(context);

		const revoked = await revoke(stand, 'administrator', GRANT_ID, {
			reason: 'accessReview',
		});

		assert.equal(revoked.statusCode, 200);
		assert.deepEqual(
			[
				parsed(revoked)['revokedAt'],
				parsed(revoked)['revokedBy'],
				parsed(revoked)['holder'],
				parsed(revoked)['resource'],
				parsed(revoked)['state'],
			],
			[
				'2026-11-12T12:00:00.000Z',
				{ subject: 'subject-administrator' },
				{ hasAccount: true, subject: 'subject-cy' },
				'STUDY-A1',
				'revoked',
			],
		);
		assert.deepEqual(methodsCalled(stand), [
			'locateGrant',
			'readStanding',
			'readGrant',
			'findOrRecordPerson',
			'revokeGrant',
		]);
		assert.deepEqual(stand.calls.find(({ method }) => method === 'readStanding')?.values, [
			{
				externalId: 'STUDY-A1',
				lock: 'noKeyUpdate',
				now: new Date(NOW),
				subject: 'subject-administrator',
			},
		]);
		assert.deepEqual(eventData(stand), [
			{
				category: 'global.controlled',
				grantId: GRANT_ID,
				granteeSubject: 'subject-cy',
				reason: 'accessReview',
				resourceId: 'STUDY-A1',
				result: 'succeeded',
				role: 'viewer',
				sourceIp: '127.0.0.1',
				type: 'grant.revocation',
			},
		]);
	});

	test('revokes for a counted owner of its resource, recording unspecified for no reason given', async (context) => {
		const stand = standUp(context);

		const revoked = await revoke(stand, 'ana');

		assert.equal(revoked.statusCode, 200);
		assert.deepEqual(
			eventData(stand).map(({ reason }) => reason),
			['unspecified'],
		);
	});

	test('revokes a grant replaced once expired as any expired grant', async (context) => {
		const stand = standUp(context, {
			grant: {
				...PENDING,
				endedAt: new Date(NOW - 1000),
				expiresAt: new Date(NOW - 2000),
			},
		});

		const revoked = await revoke(stand, 'administrator');

		assert.equal(revoked.statusCode, 200);
		assert.equal(parsed(revoked)['state'], 'revoked');
		assert.equal(parsed(revoked)['expiresAt'], new Date(NOW - 2000).toISOString());
		assert.equal(Object.hasOwn(parsed(revoked), 'endedAt'), false);
		assert.equal(methodsCalled(stand).includes('revokeGrant'), true);
	});

	test('answers a principal without authority on its resource, and an unknown, malformed or empty id, 404 grantNotFound alike, recording the refusal of authority apart', async (context) => {
		const stand = standUp(context);

		const answers = [
			await revoke(stand, 'bo'),
			await revoke(stand, 'cy'),
			await revoke(stand, 'administrator', UNKNOWN_GRANT_ID),
			await revoke(stand, 'administrator', '../STUDY-A1'),
			await revoke(stand, 'administrator', ''),
		];

		answers.forEach((answered) => {
			assert.deepEqual(outcomeOf(answered), [404, 'grantNotFound']);
			assert.equal(answered.body, answers[0]?.body);
		});
		assert.deepEqual(
			eventData(stand).map(({ reason }) => reason),
			['noAuthorityOnResource', 'noAuthorityOnResource', 'grantNotFound', 'grantNotFound', 'grantNotFound'],
		);
		assert.equal(methodsCalled(stand).includes('revokeGrant'), false);
	});

	test('refuses a grant revoked already 409 doesNotHold, keeping its first revocation', async (context) => {
		const stand = standUp(context, {
			grant: {
				...PENDING,
				revokedAt: new Date(NOW - 1000),
				revokerSubject: 'subject-ana',
			},
		});

		const refused = await revoke(stand, 'administrator');

		assert.deepEqual(outcomeOf(refused), [409, 'doesNotHold']);
		assert.equal(methodsCalled(stand).includes('revokeGrant'), false);
	});

	test("refuses revoking a resource's last counted owner grant 409 resourceNeedsAnOwner", async (context) => {
		const stand = standUp(context, {
			countedOwnersBesides: 0,
			grant: {
				...PENDING,
				category: null,
				decision: {
					capabilities: ROLES['owner']?.capabilities ?? [],
					decidedAt: new Date(NOW - 30_000),
					decision: 'accepted',
				},
				role: 'owner',
			},
		});

		const refused = await revoke(stand, 'administrator');

		assert.deepEqual(outcomeOf(refused), [409, 'resourceNeedsAnOwner']);
		assert.equal(methodsCalled(stand).includes('revokeGrant'), false);
	});

	test('refuses a reason no caller may give 422 before reading the store', async (context) => {
		const stand = standUp(context);

		const refused = await revoke(stand, 'administrator', GRANT_ID, {
			reason: 'resourceRetired',
		});

		assert.deepEqual(outcomeOf(refused), [422, 'unknownRevocationReason']);
		assert.equal(stand.transactions.count, 0);
	});
});

const SELF_VIEWER = {
	categories: ['global.controlled'],
	expiresAt: new Date(NOW + 2 * HOUR_MS).toISOString(),
	resource: 'STUDY-A1',
	role: 'viewer',
};

const selfGrant = (stand: Stand, caller: string, body: unknown = SELF_VIEWER) =>
	send(stand, caller, { body, method: 'POST', url: '/admin/grants/self' });

const decide = (stand: Stand, caller: string, body: unknown, requestId: string = REQUEST_ID) =>
	send(stand, caller, {
		body,
		method: 'POST',
		url: `/admin/grant-requests/${encodeURIComponent(requestId)}/decisions`,
	});

const listRequests = (stand: Stand, caller: string, query = '') =>
	send(stand, caller, { method: 'GET', url: `/admin/grant-requests${query}` });

const severities = ({ recorded }: Stand): readonly unknown[] => recorded.map(({ severity, type }) => [type, severity]);

const valuesOf = (stand: Stand, method: keyof GrantStore): unknown =>
	stand.calls.find((call) => call.method === method)?.values;

suite('creating a self-grant', () => {
	test("issues a counted owner's self-grant at once with their acceptance, tells the resource's other owners, and answers 201 with the grant", async (context) => {
		const stand = standUp(context);

		const created = await selfGrant(stand, 'ana');

		assert.equal(created.statusCode, 201);
		assert.deepEqual(firstWritten(created), {
			category: 'global.controlled',
			decision: {
				capabilities: VIEWER.capabilities,
				decidedAt: '2026-11-12T12:00:00.000Z',
				decision: 'accepted',
			},
			expiresAt: '2026-11-12T14:00:00.000Z',
			grantedAt: '2026-11-12T12:00:00.000Z',
			grantedBy: { subject: 'subject-ana' },
			holder: { hasAccount: true, subject: 'subject-ana' },
			id: GRANT_ID,
			kind: 'grant',
			resource: 'STUDY-A1',
			revokedAt: null,
			revokedBy: null,
			role: 'viewer',
			selfGrant: true,
			state: 'accepted',
		});
		assert.deepEqual(methodsCalled(stand), [
			'findRole',
			'readStanding',
			'findOfferedCategory',
			'findOrRecordPerson',
			'endReplaceableGrant',
			'insertGrant',
			'appendDecision',
			'countedOwnersOf',
			'writeNotifications',
		]);
		assert.deepEqual(valuesOf(stand, 'insertGrant'), [
			{
				creationId: CREATION_ID,
				expiresAt: new Date(NOW + 2 * HOUR_MS),
				grantedAt: new Date(NOW),
				grantedBy: 'person-ana',
				holderUserId: 'person-ana',
				origin: 'managementApi',
				recordCategoryId: 'category-controlled',
				requestedBy: null,
				resourceId: 'resource-a1',
				roleId: 'role-viewer',
			},
		]);
		assert.equal((valuesOf(stand, 'readStanding') as readonly { lock: string }[])[0]?.lock, 'noKeyUpdate');
		assert.deepEqual(valuesOf(stand, 'writeNotifications'), [
			{
				createdAt: new Date(NOW),
				kind: 'selfGrant',
				recipients: ['person-dana'],
				reference: GRANT_ID,
			},
		]);
		assert.deepEqual(eventData(stand), [
			{
				category: 'global.controlled',
				expiresAt: '2026-11-12T14:00:00.000Z',
				grantId: GRANT_ID,
				resourceId: 'STUDY-A1',
				result: 'succeeded',
				role: 'viewer',
				sourceIp: '127.0.0.1',
				type: 'grant.selfCreation',
			},
		]);
		assert.deepEqual(severities(stand), [['grant.selfCreation', 'warning']]);
	});

	test("takes a platform administrator's self-grant as a request someone else decides, tells each owner of the resource, and answers 202 with the request", async (context) => {
		const stand = standUp(context);

		const asked = await selfGrant(stand, 'administrator');

		assert.equal(asked.statusCode, 202);
		assert.deepEqual(firstWritten(asked), {
			category: 'global.controlled',
			decidedAt: null,
			expiresAt: '2026-11-12T14:00:00.000Z',
			grantId: null,
			holder: { hasAccount: true, subject: 'subject-administrator' },
			id: REQUEST_ID,
			kind: 'grantRequest',
			requestKind: 'selfGrant',
			requestedAt: '2026-11-12T12:00:00.000Z',
			requestedBy: { subject: 'subject-administrator' },
			resource: 'STUDY-A1',
			role: 'viewer',
			state: 'pending',
		});
		assert.deepEqual(methodsCalled(stand), [
			'findRole',
			'readStanding',
			'countLiveAdministrators',
			'findOfferedCategory',
			'findOrRecordPerson',
			'holdsLiveGrant',
			'holdsPendingRequest',
			'insertGrantRequest',
			'countedOwnersOf',
			'writeNotifications',
		]);
		const terms = {
			holderUserId: 'person-administrator',
			recordCategoryId: 'category-controlled',
			resourceId: 'resource-a1',
			roleId: 'role-viewer',
		};
		assert.deepEqual(valuesOf(stand, 'holdsLiveGrant'), [terms, new Date(NOW)]);
		assert.deepEqual(valuesOf(stand, 'holdsPendingRequest'), [
			{
				...terms,
				kind: 'selfGrant',
				now: new Date(NOW),
				requestedBy: 'person-administrator',
			},
		]);
		assert.deepEqual(valuesOf(stand, 'insertGrantRequest'), [
			{
				...terms,
				capabilities: VIEWER.capabilities,
				creationId: CREATION_ID,
				expiresAt: new Date(NOW + 2 * HOUR_MS),
				kind: 'selfGrant',
				requestedAt: new Date(NOW),
				requestedBy: 'person-administrator',
			},
		]);
		assert.deepEqual(valuesOf(stand, 'writeNotifications'), [
			{
				createdAt: new Date(NOW),
				kind: 'grantRequest',
				recipients: ['person-ana', 'person-dana'],
				reference: REQUEST_ID,
			},
		]);
		assert.deepEqual(eventData(stand), [
			{
				category: 'global.controlled',
				expiresAt: '2026-11-12T14:00:00.000Z',
				granteeSubject: 'subject-administrator',
				kind: 'selfGrant',
				requestId: REQUEST_ID,
				resourceId: 'STUDY-A1',
				result: 'succeeded',
				role: 'viewer',
				sourceIp: '127.0.0.1',
				type: 'grant.request',
			},
		]);
		assert.deepEqual(severities(stand), [['grant.request', 'warning']]);
	});

	test('writes no notification for a request on a resource without an owner', async (context) => {
		const stand = standUp(context, { countedOwners: [] });

		const asked = await selfGrant(stand, 'administrator');

		assert.equal(asked.statusCode, 202);
		assert.equal(methodsCalled(stand).includes('writeNotifications'), false);
	});

	test("refuses a counted owner's self-grant 401 stepUpRequired with its challenge when they signed in only at the ordinary level, writing nothing", async (context) => {
		const stand = standUp(context);

		const refused = await selfGrant(stand, 'anaSignedIn');

		assert.deepEqual(outcomeOf(refused), [401, 'stepUpRequired']);
		assert.equal(
			refused.headers['www-authenticate'],
			'Bearer error="insufficient_user_authentication", error_description="A recent step-up is required", acr_values="confirmation", max_age=300',
		);
		assert.deepEqual(methodsCalled(stand), ['findRole', 'readStanding', 'findOfferedCategory']);
		assert.deepEqual(eventData(stand), [
			{
				reason: 'stepUpRequired',
				resourceId: 'STUDY-A1',
				result: 'denied',
				sourceIp: '127.0.0.1',
				type: 'grant.selfCreation',
			},
		]);
	});

	test('judges the step-up after every other refusal of a self-grant', async (context) => {
		const refused = await selfGrant(standUp(context), 'anaSignedIn', { ...SELF_VIEWER, role: 'Viewer' });

		assert.deepEqual(outcomeOf(refused), [422, 'unknownRole']);
	});

	test('refuses a live grant held 409 alreadyHolds, and a request pending and unlapsed on the same terms 409 alreadyRequested, writing nothing', async (context) => {
		const refusals = [
			await selfGrant(standUp(context, { held: true }), 'ana'),
			await selfGrant(standUp(context, { holdsLive: true }), 'administrator'),
			await selfGrant(standUp(context, { pendingRequest: true }), 'administrator'),
		];

		assert.deepEqual(refusals.map(outcomeOf), [
			[409, 'alreadyHolds'],
			[409, 'alreadyHolds'],
			[409, 'alreadyRequested'],
		]);
	});

	test("refuses a control-plane role, an unknown role, and a data-plane role naming no category but submitter, 422 before reading the caller's standing", async (context) => {
		const stand = standUp(context);
		const { categories: _categories, ...uncategorized } = SELF_VIEWER;

		const refused = [
			await selfGrant(stand, 'ana', { ...uncategorized, role: 'owner' }),
			await selfGrant(stand, 'ana', { ...SELF_VIEWER, role: 'Viewer' }),
			await selfGrant(stand, 'ana', uncategorized),
		];
		const submitter = await selfGrant(standUp(context), 'ana', {
			...uncategorized,
			role: 'submitter',
		});

		assert.deepEqual(refused.map(outcomeOf), [
			[422, 'controlPlaneSelfGrant'],
			[422, 'unknownRole'],
			[422, 'categoryRequired'],
		]);
		assert.equal(methodsCalled(stand).includes('readStanding'), false);
		assert.equal(submitter.statusCode, 201);
		assert.equal(firstWritten(submitter)['category'], 'global.controlled');
	});

	test('refuses a self-grant naming global.unmarked, the staged records, 422 stagedRecordsCuratorOnly naming its place in categories, for a viewer, an editor and a submitter, writing nothing', async (context) => {
		const stand = standUp(context, { curatorsReachStagedRecords: true });

		const refused = await ['viewer', 'editor', 'submitter'].reduce<Promise<readonly unknown[]>>(
			async (earlier, role) => [
				...(await earlier),
				await selfGrant(stand, 'ana', {
					...SELF_VIEWER,
					categories: ['global.controlled', 'GLOBAL.Unmarked'],
					role,
				}).then((answered) => [...outcomeOf(answered), parsed(answered)['categoryIndex']]),
			],
			Promise.resolve([]),
		);

		assert.deepEqual(refused, [
			[422, 'stagedRecordsCuratorOnly', 1],
			[422, 'stagedRecordsCuratorOnly', 1],
			[422, 'stagedRecordsCuratorOnly', 1],
		]);
		assert.equal(methodsCalled(stand).includes('insertGrant'), false);
		assert.equal(methodsCalled(stand).includes('insertGrantRequest'), false);
		assert.deepEqual(
			stand.recorded.map(({ data, type }) => [type, data['result']]),
			[
				['grant.selfCreation', 'denied'],
				['grant.selfCreation', 'denied'],
				['grant.selfCreation', 'denied'],
			],
		);
	});

	test("refuses a curator's self-grant naming global.unmarked 422 stagedRecordsCuratorOnly on a resource not letting its curators reach the staged records, and issues it on one that does", async (context) => {
		const body = { ...SELF_VIEWER, categories: ['global.unmarked'], role: 'curator' };
		const notAllowing = standUp(context);
		const allowing = standUp(context, { curatorsReachStagedRecords: true });

		const refused = await selfGrant(notAllowing, 'ana', body);
		const issued = await selfGrant(allowing, 'ana', body);

		assert.deepEqual(
			[...outcomeOf(refused), parsed(refused)['categoryIndex']],
			[422, 'stagedRecordsCuratorOnly', 0],
		);
		assert.equal(methodsCalled(notAllowing).includes('insertGrant'), false);
		assert.equal(issued.statusCode, 201);
		assert.deepEqual(
			[firstWritten(issued)['category'], firstWritten(issued)['role']],
			['global.unmarked', 'curator'],
		);
	});

	test("refuses a platform administrator's self-grant naming global.unmarked as a viewer 422 stagedRecordsCuratorOnly rather than asking for it", async (context) => {
		const stand = standUp(context, { curatorsReachStagedRecords: true });

		const refused = await selfGrant(stand, 'administrator', {
			...SELF_VIEWER,
			categories: ['global.unmarked'],
		});

		assert.deepEqual(outcomeOf(refused), [422, 'stagedRecordsCuratorOnly']);
		assert.equal(methodsCalled(stand).includes('insertGrantRequest'), false);
	});

	test('refuses a submitter self-grant naming no category 422 submitterCategoryUnset while the instance sets no submitter category', async (context) => {
		const stand = standUp(context, { submitterCategory: null });
		const { categories: _categories, ...uncategorized } = SELF_VIEWER;

		const refused = await selfGrant(stand, 'ana', { ...uncategorized, role: 'submitter' });

		assert.deepEqual(outcomeOf(refused), [422, 'submitterCategoryUnset']);
		assert.equal(methodsCalled(stand).includes('insertGrant'), false);
	});

	test('answers a principal who may not see the resource as for one that does not exist, recording a refusal of authority, and one who may see it and owns it not 403 noAuthorityOnResource', async (context) => {
		const stand = standUp(context);

		const answers = [
			await selfGrant(stand, 'eli'),
			await selfGrant(stand, 'eli', { ...SELF_VIEWER, resource: 'STUDY-ZZ' }),
			await selfGrant(stand, 'cy'),
		];

		assert.deepEqual(answers.map(outcomeOf), [
			[404, 'resourceNotFound'],
			[404, 'resourceNotFound'],
			[403, 'noAuthorityOnResource'],
		]);
		assert.equal(answers[0]?.body, answers[1]?.body);
		assert.deepEqual(
			eventData(stand).map(({ reason, resourceId, type }) => [type, resourceId, reason]),
			[
				['grant.selfCreation', 'STUDY-A1', 'noAuthorityOnResource'],
				['grant.selfCreation', 'STUDY-ZZ', 'resourceNotFound'],
				['grant.selfCreation', 'STUDY-A1', 'noAuthorityOnResource'],
			],
		);
		assert.equal(methodsCalled(stand).includes('insertGrant'), false);
	});

	test('refuses a body breaking its rules before any transaction, a platform administrator naming owner 403 administratorSelfOwnership, and a service account 403', async (context) => {
		const stand = standUp(context);

		const refused = [
			await selfGrant(stand, 'administrator', {
				...SELF_VIEWER,
				expiresAt: new Date(NOW + 86_400_000 + 1000).toISOString(),
			}),
			await selfGrant(stand, 'administrator', {
				expiresAt: SELF_VIEWER.expiresAt,
				resource: 'STUDY-A1',
				role: 'owner',
			}),
			await selfGrant(stand, 'serviceAccount'),
		];

		assert.deepEqual(refused.map(outcomeOf), [
			[422, 'selfGrantTooLong'],
			[403, 'administratorSelfOwnership'],
			[403, 'serviceAccountNotPermitted'],
		]);
		assert.equal(stand.transactions.count, 0);
	});
});

suite('deciding a grant request', () => {
	test('grants for a counted owner, the resource locked before the request, writing the grant asked for with the acceptance shown at the request, and answers 200 with the grant', async (context) => {
		const stand = standUp(context);

		const granted = await decide(stand, 'ana', { decision: 'grant' });

		assert.equal(granted.statusCode, 200);
		assert.deepEqual(parsed(granted), {
			category: 'global.controlled',
			decision: {
				capabilities: ['record.count', 'record.view'],
				decidedAt: '2026-11-12T12:00:00.000Z',
				decision: 'accepted',
			},
			expiresAt: '2026-11-12T14:00:00.000Z',
			grantedAt: '2026-11-12T12:00:00.000Z',
			grantedBy: { subject: 'subject-ana' },
			holder: { hasAccount: true, subject: 'subject-administrator' },
			id: GRANT_ID,
			kind: 'grant',
			resource: 'STUDY-A1',
			revokedAt: null,
			revokedBy: null,
			role: 'viewer',
			selfGrant: true,
			state: 'accepted',
		});
		assert.deepEqual(methodsCalled(stand), [
			'locateGrantRequest',
			'lockResource',
			'readGrantRequest',
			'findPerson',
			'readStanding',
			'findOrRecordPerson',
			'findRole',
			'endReplaceableGrant',
			'insertGrant',
			'appendDecision',
			'recordDecision',
		]);
		assert.deepEqual(valuesOf(stand, 'insertGrant'), [
			{
				creationId: null,
				expiresAt: new Date(NOW + 2 * HOUR_MS),
				grantedAt: new Date(NOW),
				grantedBy: 'person-ana',
				holderUserId: 'person-administrator',
				origin: 'managementApi',
				recordCategoryId: 'category-controlled',
				requestedBy: 'person-administrator',
				resourceId: 'resource-a1',
				roleId: 'role-viewer',
			},
		]);
		assert.deepEqual(valuesOf(stand, 'appendDecision'), [
			{
				capabilities: ['record.count', 'record.view'],
				decision: 'accepted',
				grantId: GRANT_ID,
				now: new Date(NOW),
				origin: 'managementApi',
				userId: 'person-administrator',
			},
		]);
		assert.deepEqual(valuesOf(stand, 'recordDecision'), [
			{
				decidedAt: new Date(NOW),
				decidedBy: 'person-ana',
				decision: 'granted',
				grantId: GRANT_ID,
				requestId: REQUEST_ID,
			},
		]);
		assert.deepEqual(eventData(stand), [
			{
				category: 'global.controlled',
				decision: 'granted',
				expiresAt: '2026-11-12T14:00:00.000Z',
				grantId: GRANT_ID,
				granteeSubject: 'subject-administrator',
				requestId: REQUEST_ID,
				requestedBySubject: 'subject-administrator',
				resourceId: 'STUDY-A1',
				result: 'succeeded',
				role: 'viewer',
				sourceIp: '127.0.0.1',
				type: 'grant.requestDecision',
			},
		]);
		assert.deepEqual(severities(stand), [['grant.requestDecision', 'warning']]);
	});

	test('refuses for another platform administrator, recording the decision alone with its holder, and answers 200 with the decided request', async (context) => {
		const stand = standUp(context);

		const refused = await decide(stand, 'secondAdministrator', {
			decision: 'decline',
		});

		assert.equal(refused.statusCode, 200);
		assert.deepEqual(
			[
				parsed(refused)['kind'],
				parsed(refused)['state'],
				parsed(refused)['decidedAt'],
				parsed(refused)['grantId'],
			],
			['grantRequest', 'declined', '2026-11-12T12:00:00.000Z', null],
		);
		assert.equal(methodsCalled(stand).includes('insertGrant'), false);
		assert.deepEqual(valuesOf(stand, 'recordDecision'), [
			{
				decidedAt: new Date(NOW),
				decidedBy: 'person-second-administrator',
				decision: 'declined',
				grantId: null,
				requestId: REQUEST_ID,
			},
		]);
		assert.deepEqual(eventData(stand), [
			{
				decision: 'declined',
				granteeSubject: 'subject-administrator',
				requestId: REQUEST_ID,
				requestedBySubject: 'subject-administrator',
				result: 'succeeded',
				sourceIp: '127.0.0.1',
				type: 'grant.requestDecision',
			},
		]);
		assert.deepEqual(severities(stand), [['grant.requestDecision', 'info']]);
	});

	test("names an orphaned resource's holder as granteeSubject when another platform administrator refuses its request", async (context) => {
		const stand = standUp(context, { ...UNOWNED, grantRequest: ORPHANED_ASKED });

		const refused = await decide(stand, 'secondAdministrator', { decision: 'decline' });

		assert.equal(refused.statusCode, 200);
		assert.deepEqual(eventData(stand), [
			{
				decision: 'declined',
				granteeSubject: 'subject-cy',
				requestId: REQUEST_ID,
				requestedBySubject: 'subject-administrator',
				result: 'succeeded',
				sourceIp: '127.0.0.1',
				type: 'grant.requestDecision',
			},
		]);
	});

	test("grants an orphaned resource's request as another platform administrator while its resource has no counted owner, writing the grant pending its holder's answer, granted by that administrator and requested by the one who asked", async (context) => {
		const stand = standUp(context, {
			...UNOWNED,
			grantRequest: ORPHANED_ASKED,
		});

		const granted = await decide(stand, 'secondAdministrator', {
			decision: 'grant',
		});

		assert.equal(granted.statusCode, 200);
		assert.deepEqual(parsed(granted), {
			category: 'global.controlled',
			decision: null,
			expiresAt: '2026-11-12T14:00:00.000Z',
			grantedAt: '2026-11-12T12:00:00.000Z',
			grantedBy: { subject: 'subject-second-administrator' },
			holder: { hasAccount: true, subject: 'subject-cy' },
			id: GRANT_ID,
			kind: 'grant',
			resource: 'STUDY-A1',
			revokedAt: null,
			revokedBy: null,
			role: 'viewer',
			selfGrant: false,
			state: 'pending',
		});
		assert.deepEqual(methodsCalled(stand), [
			'locateGrantRequest',
			'lockResource',
			'readGrantRequest',
			'findPerson',
			'countedOwnersOf',
			'findOrRecordPerson',
			'findRole',
			'endReplaceableGrant',
			'insertGrant',
			'recordDecision',
		]);
		assert.deepEqual(valuesOf(stand, 'insertGrant'), [
			{
				creationId: null,
				expiresAt: new Date(NOW + 2 * HOUR_MS),
				grantedAt: new Date(NOW),
				grantedBy: 'person-second-administrator',
				holderUserId: 'person-cy',
				origin: 'managementApi',
				recordCategoryId: 'category-controlled',
				requestedBy: 'person-administrator',
				resourceId: 'resource-a1',
				roleId: 'role-viewer',
			},
		]);
		assert.deepEqual(eventData(stand), [
			{
				category: 'global.controlled',
				decision: 'granted',
				expiresAt: '2026-11-12T14:00:00.000Z',
				grantId: GRANT_ID,
				granteeSubject: 'subject-cy',
				requestId: REQUEST_ID,
				requestedBySubject: 'subject-administrator',
				resourceId: 'STUDY-A1',
				result: 'succeeded',
				role: 'viewer',
				sourceIp: '127.0.0.1',
				type: 'grant.requestDecision',
			},
		]);
	});

	test("records the holder's acceptance of what the role confers at the grant with an orphaned resource's grant when auto-accept is on", async (context) => {
		const stand = standUp(context, { ...UNOWNED, grantRequest: ORPHANED_ASKED }, true);

		const granted = await decide(stand, 'secondAdministrator', {
			decision: 'grant',
		});

		assert.equal(parsed(granted)['state'], 'accepted');
		assert.deepEqual(valuesOf(stand, 'appendDecision'), [
			{
				capabilities: VIEWER.capabilities,
				decision: 'accepted',
				grantId: GRANT_ID,
				now: new Date(NOW),
				origin: 'managementApi',
				userId: 'person-cy',
			},
		]);
	});

	test("refuses a platform administrator who is not a counted owner granting an orphaned resource's request 403 administratorGrantsNoConsumerAccess once its resource has one, ahead of whether it is decided, and lets them refuse it and a counted owner grant it", async (context) => {
		const owned = { grantRequest: ORPHANED_ASKED };
		const refusedStand = standUp(context, owned);
		const decidedAlready = {
			grantRequest: {
				...ORPHANED_ASKED,
				decidedAt: new Date(NOW - 1000),
				decision: 'declined' as const,
			},
		};

		const answers = [
			await decide(refusedStand, 'secondAdministrator', {
				decision: 'grant',
			}),
			await decide(standUp(context, decidedAlready), 'secondAdministrator', {
				decision: 'grant',
			}),
			await decide(standUp(context, owned), 'secondAdministrator', {
				decision: 'decline',
			}),
			await decide(standUp(context, owned), 'ana', { decision: 'grant' }),
			await decide(
				standUp(context, {
					...owned,
					countedOwners: ['person-ana', 'person-second-administrator'],
				}),
				'secondAdministrator',
				{ decision: 'grant' },
			),
		];

		assert.deepEqual(answers.map(outcomeOf), [
			[403, 'administratorGrantsNoConsumerAccess'],
			[403, 'administratorGrantsNoConsumerAccess'],
			[200, undefined],
			[200, undefined],
			[200, undefined],
		]);
		assert.equal(methodsCalled(refusedStand).includes('recordDecision'), false);
		assert.deepEqual(
			eventData(refusedStand).map(({ reason, result, type }) => [type, result, reason]),
			[['grant.requestDecision', 'denied', 'administratorGrantsNoConsumerAccess']],
		);
	});

	test("refuses whoever asked for an orphaned resource's request and its holder 403 ownRequest", async (context) => {
		const stand = standUp(context, {
			...UNOWNED,
			grantRequest: ORPHANED_ASKED,
		});

		const answers = [
			await decide(stand, 'administrator', { decision: 'grant' }),
			await decide(stand, 'cy', { decision: 'grant' }),
		];

		assert.deepEqual(answers.map(outcomeOf), [
			[403, 'ownRequest'],
			[403, 'ownRequest'],
		]);
	});

	test('lets a platform administrator grant a self-grant request on a resource with a counted owner, reading none of its owners', async (context) => {
		const stand = standUp(context);

		const granted = await decide(stand, 'secondAdministrator', {
			decision: 'grant',
		});

		assert.equal(granted.statusCode, 200);
		assert.equal(methodsCalled(stand).includes('countedOwnersOf'), false);
	});

	test('refuses whoever asked and the holder 403 ownRequest, deciding nothing', async (context) => {
		const stand = standUp(context);

		const refused = await decide(stand, 'administrator', {
			decision: 'grant',
		});

		assert.deepEqual(outcomeOf(refused), [403, 'ownRequest']);
		assert.equal(methodsCalled(stand).includes('recordDecision'), false);
	});

	test('answers anyone without authority, an unknown or malformed id, and a request on a retired resource 404 requestNotFound alike, recording the refusal of authority apart', async (context) => {
		const stand = standUp(context);
		const retired = standUp(context, {
			grantRequest: { ...ASKED, resourceRetired: true },
		});

		const answers = [
			await decide(stand, 'cy', { decision: 'decline' }),
			await decide(stand, 'ana', { decision: 'grant' }, UNKNOWN_GRANT_ID),
			await decide(stand, 'ana', { decision: 'grant' }, 'not-a-uuid'),
			await decide(retired, 'ana', { decision: 'grant' }),
		];

		answers.forEach((answered) => {
			assert.deepEqual(outcomeOf(answered), [404, 'requestNotFound']);
			assert.equal(answered.body, answers[0]?.body);
		});
		assert.deepEqual(
			eventData(stand).map(({ decision, reason, requestId, type }) => [type, decision, requestId, reason]),
			[
				['grant.requestDecision', 'declined', REQUEST_ID, 'noAuthorityOnResource'],
				['grant.requestDecision', 'granted', undefined, 'requestNotFound'],
				['grant.requestDecision', 'granted', undefined, 'requestNotFound'],
			],
		);
		assert.equal(methodsCalled(stand).includes('recordDecision'), false);
	});

	test('refuses a request decided already 409 requestDecided, whatever its expiry, and an undecided one at or past its expiry 409 requestLapsed', async (context) => {
		const decided = {
			...ASKED,
			decidedAt: new Date(NOW - 1000),
			decision: 'declined' as const,
		};
		const requests = [
			decided,
			{ ...decided, expiresAt: new Date(NOW - 500) },
			{ ...ASKED, expiresAt: new Date(NOW) },
		];

		const answers = await Promise.all(
			requests.map((grantRequest) =>
				decide(standUp(context, { grantRequest }), 'ana', {
					decision: 'grant',
				}),
			),
		);

		assert.deepEqual(answers.map(outcomeOf), [
			[409, 'requestDecided'],
			[409, 'requestDecided'],
			[409, 'requestLapsed'],
		]);
	});

	test('refuses to grant a request for a holder holding the grant live already 409 alreadyHolds, recording no decision', async (context) => {
		const stand = standUp(context, { held: true });

		const refused = await decide(stand, 'ana', { decision: 'grant' });

		assert.deepEqual(outcomeOf(refused), [409, 'alreadyHolds']);
		assert.equal(methodsCalled(stand).includes('recordDecision'), false);
	});

	test('refuses a decision other than grant or decline 422 before any transaction, its event naming no decision', async (context) => {
		const stand = standUp(context);

		const refused = await decide(stand, 'ana', { decision: 'accepted' });

		assert.deepEqual(outcomeOf(refused), [422, 'unknownDecision']);
		assert.equal(stand.transactions.count, 0);
		assert.deepEqual(
			eventData(stand).map(({ reason, type, ...members }) => [type, reason, Object.hasOwn(members, 'decision')]),
			[['grant.requestDecision', 'unknownDecision', false]],
		);
	});
});

suite('listing grant requests', () => {
	const row = (id: string): Readonly<Record<string, unknown>> => ({
		category: 'global.controlled',
		decidedAt: null,
		decision: null,
		expiresAt: new Date(NOW + 2 * HOUR_MS),
		grantId: null,
		holderSubject: 'subject-administrator',
		id,
		kind: 'selfGrant',
		requestedAt: new Date(NOW - 60_000),
		requestedBySubject: 'subject-administrator',
		resource: 'STUDY-A1',
		role: 'viewer',
	});

	test('lists the requests the caller may decide or made, a page at a time, naming the page after the last', async (context) => {
		const stand = standUp(context, {
			requestRows: [row(REQUEST_ID), row(UNKNOWN_GRANT_ID)],
		});

		const listed = await listRequests(stand, 'ana', '?limit=1');

		assert.equal(listed.statusCode, 200);
		assert.deepEqual(parsed(listed), {
			next: cursorAfterId(REQUEST_ID),
			requests: [
				{
					category: 'global.controlled',
					decidedAt: null,
					expiresAt: '2026-11-12T14:00:00.000Z',
					grantId: null,
					holder: { hasAccount: true, subject: 'subject-administrator' },
					id: REQUEST_ID,
					kind: 'grantRequest',
					requestKind: 'selfGrant',
					requestedAt: '2026-11-12T11:59:00.000Z',
					requestedBy: { subject: 'subject-administrator' },
					resource: 'STUDY-A1',
					role: 'viewer',
					state: 'pending',
				},
			],
		});
		assert.deepEqual(stand.reads.at(-1)?.values, [ISSUER, 'subject-ana', new Date(NOW), false, null, 2]);
	});

	test('names no next page once the store gives no more than the page holds', async (context) => {
		const stand = standUp(context, { requestRows: [row(REQUEST_ID)] });

		const listed = await listRequests(stand, 'administrator', `?cursor=${cursorAfterId(UNKNOWN_GRANT_ID)}`);

		assert.equal(parsed(listed)['next'], null);
		assert.deepEqual(stand.reads.at(-1)?.values, [
			ISSUER,
			'subject-administrator',
			new Date(NOW),
			true,
			UNKNOWN_GRANT_ID,
			101,
		]);
	});

	test('refuses a query it cannot read before reading the store', async (context) => {
		const stand = standUp(context);

		const refused = await listRequests(stand, 'ana', '?state=pending');

		assert.deepEqual(outcomeOf(refused), [400, 'unreadableQuery']);
		assert.deepEqual(stand.reads, []);
	});
});

const change = (stand: Stand, caller: string, body: unknown, grantId: string = GRANT_ID) =>
	send(stand, caller, {
		body,
		method: 'PATCH',
		url: `/admin/grants/${encodeURIComponent(grantId)}`,
	});

// Cy's accepted viewer grant on STUDY-A1, ending in a day.
const ENDING: StoredGrant = {
	...PENDING,
	decision: {
		capabilities: VIEWER.capabilities,
		decidedAt: new Date(NOW - 30_000),
		decision: 'accepted',
	},
	expiresAt: new Date(NOW + 24 * HOUR_MS),
};

suite('changing a grant', () => {
	test("moves a grant's end later for a counted owner of its resource, its resource locked first, recording grant.extension at info, and answers 200 with the grant", async (context) => {
		const stand = standUp(context, { grant: ENDING });

		const changed = await change(stand, 'ana', {
			expiresAt: new Date(NOW + 48 * HOUR_MS).toISOString(),
		});

		assert.equal(changed.statusCode, 200);
		assert.deepEqual(
			[parsed(changed)['kind'], parsed(changed)['expiresAt'], parsed(changed)['state']],
			['grant', '2026-11-14T12:00:00.000Z', 'accepted'],
		);
		assert.deepEqual(methodsCalled(stand), [
			'locateGrant',
			'readStanding',
			'readGrant',
			'findRole',
			'findPerson',
			'changeGrant',
		]);
		assert.equal((valuesOf(stand, 'readStanding') as readonly { lock: string }[])[0]?.lock, 'noKeyUpdate');
		assert.deepEqual(valuesOf(stand, 'findPerson'), ['subject-ana']);
		assert.deepEqual(valuesOf(stand, 'changeGrant'), [
			{
				expiresAt: new Date(NOW + 48 * HOUR_MS),
				grantId: GRANT_ID,
				roleId: 'role-viewer',
			},
		]);
		assert.deepEqual(eventData(stand), [
			{
				category: 'global.controlled',
				endAfter: '2026-11-14T12:00:00.000Z',
				endBefore: '2026-11-13T12:00:00.000Z',
				grantId: GRANT_ID,
				granteeSubject: 'subject-cy',
				resourceId: 'STUDY-A1',
				result: 'succeeded',
				sourceIp: '127.0.0.1',
				type: 'grant.extension',
			},
		]);
		assert.deepEqual(severities(stand), [['grant.extension', 'info']]);
	});

	test('records an end moved earlier as grant.reduction at warning, a removed one as grant.extension with no end after, and a role change as grant.roleChange, at warning when it widens, each naming the grant', async (context) => {
		const stand = standUp(context, { grant: ENDING });

		await change(stand, 'ana', {
			expiresAt: new Date(NOW + HOUR_MS).toISOString(),
		});
		await change(stand, 'ana', { expiresAt: null });
		await change(stand, 'ana', { role: 'submitter' });

		assert.deepEqual(
			stand.recorded.map(({ data, severity, type }) => [
				type,
				severity,
				type === 'grant.roleChange' ? data['roleBefore'] : data['endBefore'],
				type === 'grant.roleChange' ? data['roleAfter'] : data['endAfter'],
				data['grantId'],
				data['granteeSubject'],
			]),
			[
				[
					'grant.reduction',
					'warning',
					'2026-11-13T12:00:00.000Z',
					'2026-11-12T13:00:00.000Z',
					GRANT_ID,
					'subject-cy',
				],
				['grant.extension', 'info', '2026-11-13T12:00:00.000Z', null, GRANT_ID, 'subject-cy'],
				['grant.roleChange', 'warning', 'viewer', 'submitter', GRANT_ID, undefined],
			],
		);
		assert.deepEqual(eventData(stand).at(-1), {
			category: 'global.controlled',
			grantId: GRANT_ID,
			resourceId: 'STUDY-A1',
			result: 'succeeded',
			roleAfter: 'submitter',
			roleBefore: 'viewer',
			sourceIp: '127.0.0.1',
			type: 'grant.roleChange',
		});
	});

	test('changes nothing of the grant and records no event of its own for a change keeping the end and the role', async (context) => {
		const stand = standUp(context, { grant: ENDING });

		const kept = await change(stand, 'ana', { role: 'viewer' });

		assert.equal(kept.statusCode, 200);
		assert.equal(methodsCalled(stand).includes('changeGrant'), false);
		assert.deepEqual(stand.recorded, []);
	});

	test("answers anyone without authority on the grant's resource, an unknown or malformed id, and a grant on a retired resource 404 grantNotFound alike, recording the refusal of authority apart", async (context) => {
		const stand = standUp(context, { grant: ENDING });
		const retired = standUp(context, {
			grant: ENDING,
			standings: {
				'subject-ana': { countedOwner: true, holder: true, retired: true },
			},
		});
		const later = { expiresAt: new Date(NOW + 48 * HOUR_MS).toISOString() };

		const answers = [
			await change(stand, 'cy', later),
			await change(stand, 'ana', later, UNKNOWN_GRANT_ID),
			await change(stand, 'ana', later, 'not-a-uuid'),
			await change(retired, 'ana', later),
		];

		answers.forEach((answered) => {
			assert.deepEqual(outcomeOf(answered), [404, 'grantNotFound']);
			assert.equal(answered.body, answers[0]?.body);
		});
		assert.deepEqual(
			eventData(stand).map(({ grantId, reason, type }) => [type, grantId, reason]),
			[
				['grant.extension', GRANT_ID, 'noAuthorityOnResource'],
				['grant.extension', undefined, 'grantNotFound'],
				['grant.extension', undefined, 'grantNotFound'],
			],
		);
		assert.equal(methodsCalled(stand).includes('changeGrant'), false);
	});

	test("lets a platform administrator reduce a consumer grant and refuses their extension of it 403, judging the change's rules first", async (context) => {
		const stand = standUp(context, { grant: ENDING });

		const answers = [
			await change(stand, 'administrator', {
				expiresAt: new Date(NOW + HOUR_MS).toISOString(),
			}),
			await change(stand, 'administrator', {
				expiresAt: new Date(NOW + 48 * HOUR_MS).toISOString(),
			}),
			await change(stand, 'administrator', { role: 'owner' }),
		];

		assert.deepEqual(answers.map(outcomeOf), [
			[200, undefined],
			[403, 'administratorGrantsNoConsumerAccess'],
			[422, 'roleInOtherPlane'],
		]);
	});

	test('refuses a revoked grant 409 doesNotHold, a replaced one 409 grantReplaced, a role the instance does not define 422, and a body in any media type but a merge patch 415', async (context) => {
		const later = { expiresAt: new Date(NOW + 48 * HOUR_MS).toISOString() };
		const revoked = standUp(context, {
			grant: { ...ENDING, revokedAt: new Date(NOW - 1000) },
		});
		const replaced = standUp(context, {
			grant: {
				...ENDING,
				endedAt: new Date(NOW - 1000),
				expiresAt: new Date(NOW - 2000),
			},
		});
		const stand = standUp(context, { grant: ENDING });

		const answers = [
			await change(revoked, 'ana', later),
			await change(replaced, 'ana', later),
			await change(stand, 'ana', { role: 'reviewer' }),
			await stand.server.inject({
				headers: {
					authorization: 'Bearer ana',
					'content-type': 'application/json',
				},
				method: 'PATCH',
				payload: JSON.stringify(later),
				url: `/admin/grants/${GRANT_ID}`,
			}),
		];

		assert.deepEqual(answers.map(outcomeOf), [
			[409, 'doesNotHold'],
			[409, 'grantReplaced'],
			[422, 'unknownRole'],
			[415, 'unsupportedMediaType'],
		]);
	});

	test("holds a self-grant's end within the longest self-grant life of its request", async (context) => {
		const stand = standUp(context, {
			grant: {
				...ENDING,
				expiresAt: new Date(NOW + 2 * HOUR_MS),
				selfGrant: true,
				selfGrantSince: new Date(NOW - 2 * HOUR_MS),
			},
		});

		const answers = [
			await change(stand, 'ana', {
				expiresAt: new Date(NOW + 23 * HOUR_MS).toISOString(),
			}),
			await change(stand, 'ana', { expiresAt: null }),
		];

		assert.deepEqual(answers.map(outcomeOf), [
			[422, 'selfGrantTooLong'],
			[422, 'selfGrantExpiryRequired'],
		]);
	});

	test("refuses a platform administrator extending or widening a grant they hold 403 selfWideningNotPermitted, the holder found by the caller's person, and lets them end it earlier", async (context) => {
		const submitting = { ...ENDING, role: 'submitter' };
		const stand = standUp(context, {
			grant: {
				...submitting,
				holderSubject: 'subject-administrator',
				holderUserId: 'person-administrator',
			},
		});
		const elsewhere = standUp(context, {
			grant: {
				...submitting,
				holderSubject: 'subject-administrator',
				holderUserId: 'person-elsewhere',
			},
		});
		const later = { expiresAt: new Date(NOW + 48 * HOUR_MS).toISOString() };

		const answers = [
			await change(stand, 'administrator', later),
			await change(stand, 'administrator', { expiresAt: null }),
			await change(stand, 'administrator', { role: 'viewer' }),
			await change(stand, 'administrator', {
				expiresAt: new Date(NOW + HOUR_MS).toISOString(),
			}),
			await change(elsewhere, 'administrator', later),
		];

		assert.deepEqual(answers.map(outcomeOf), [
			[403, 'selfWideningNotPermitted'],
			[403, 'selfWideningNotPermitted'],
			[403, 'selfWideningNotPermitted'],
			[200, undefined],
			[200, undefined],
		]);
		assert.deepEqual(valuesOf(stand, 'findPerson'), ['subject-administrator']);
	});

	test("holds a counted owner extending a grant they hold to an expiry within the longest self-grant life of the change's instant", async (context) => {
		const stand = standUp(context, {
			grant: {
				...ENDING,
				expiresAt: new Date(NOW + 2 * HOUR_MS),
				holderSubject: 'subject-ana',
				holderUserId: 'person-ana',
			},
		});

		const answers = [
			await change(stand, 'ana', {
				expiresAt: new Date(NOW + 24 * HOUR_MS + 1000).toISOString(),
			}),
			await change(stand, 'ana', { expiresAt: null }),
			await change(stand, 'ana', {
				expiresAt: new Date(NOW + 24 * HOUR_MS).toISOString(),
			}),
		];

		assert.deepEqual(answers.map(outcomeOf), [
			[422, 'selfGrantTooLong'],
			[422, 'selfGrantExpiryRequired'],
			[200, undefined],
		]);
	});

	test('refuses a counted owner extending or widening a grant they hold 401 stepUpRequired unless they stepped up, and holds no one ending it earlier to that', async (context) => {
		const stand = standUp(context, {
			grant: {
				...ENDING,
				expiresAt: new Date(NOW + 2 * HOUR_MS),
				holderSubject: 'subject-ana',
				holderUserId: 'person-ana',
			},
		});

		const answers = [
			await change(stand, 'anaSignedIn', { expiresAt: new Date(NOW + 3 * HOUR_MS).toISOString() }),
			await change(stand, 'anaSignedIn', { expiresAt: new Date(NOW + HOUR_MS).toISOString() }),
			await change(stand, 'ana', { expiresAt: new Date(NOW + 3 * HOUR_MS).toISOString() }),
		];

		assert.deepEqual(answers.map(outcomeOf), [
			[401, 'stepUpRequired'],
			[200, undefined],
			[200, undefined],
		]);
		assert.match(
			String(answers[0]?.headers['www-authenticate']),
			/^Bearer error="insufficient_user_authentication"/u,
		);
	});

	test('refuses moving a grant naming global.unmarked to any role but curator 422 stagedRecordsCuratorOnly, even where the resource lets its curators reach the staged records, changing nothing', async (context) => {
		const stand = standUp(context, {
			curatorsReachStagedRecords: true,
			grant: { ...ENDING, category: 'global.unmarked', role: 'curator' },
		});

		const refused = await ['viewer', 'editor', 'submitter'].reduce<Promise<readonly unknown[]>>(
			async (earlier, role) => [...(await earlier), outcomeOf(await change(stand, 'ana', { role }))],
			Promise.resolve([]),
		);

		assert.deepEqual(refused, [
			[422, 'stagedRecordsCuratorOnly'],
			[422, 'stagedRecordsCuratorOnly'],
			[422, 'stagedRecordsCuratorOnly'],
		]);
		assert.equal(methodsCalled(stand).includes('changeGrant'), false);
		assert.deepEqual(
			stand.recorded.map(({ data, type }) => [type, data['result']]),
			[
				['grant.roleChange', 'denied'],
				['grant.roleChange', 'denied'],
				['grant.roleChange', 'denied'],
			],
		);
	});

	test('refuses moving a grant naming global.unmarked to curator 422 stagedRecordsCuratorOnly on a resource not letting its curators reach the staged records, and moves it on one that does', async (context) => {
		const held: StoredGrant = { ...ENDING, category: 'global.unmarked' };
		const notAllowing = standUp(context, { grant: held });
		const allowing = standUp(context, { curatorsReachStagedRecords: true, grant: held });

		const refused = await change(notAllowing, 'ana', { role: 'curator' });
		const moved = await change(allowing, 'ana', { role: 'curator' });

		assert.deepEqual(outcomeOf(refused), [422, 'stagedRecordsCuratorOnly']);
		assert.equal(methodsCalled(notAllowing).includes('changeGrant'), false);
		assert.equal(moved.statusCode, 200);
		assert.equal(parsed(moved)['role'], 'curator');
		assert.deepEqual(valuesOf(allowing, 'curatorsReachStagedRecords'), ['resource-a1']);
	});

	test("moves the end of a curator's grant naming global.unmarked on a resource no longer letting its curators reach the staged records, since its role is kept", async (context) => {
		const stand = standUp(context, { grant: { ...ENDING, category: 'global.unmarked', role: 'curator' } });

		const shortened = await change(stand, 'ana', { expiresAt: new Date(NOW + HOUR_MS).toISOString() });

		assert.equal(shortened.statusCode, 200);
	});
});

suite('counting grant writes against the grant rate', () => {
	test('counts each grant write once, by its caller, in the transaction committing it, and no listing', async (context) => {
		const stand = standUp(context);
		const ending = standUp(context, { grant: ENDING });
		const submitting = standUp(context, { submitterGrants: BO_SUBMITS });

		const answers = [
			await create(stand, 'ana'),
			await create(stand, 'administrator', submitterAt('sub.bo@example.org')),
			await create(stand, 'ana', {
				...VIEWER_CREATION,
				holder: { email: 'nobody@example.org' },
			}),
			await answer(stand, 'cy', ACCEPTING),
			await revoke(stand, 'ana'),
			await selfGrant(stand, 'ana'),
			await selfGrant(stand, 'administrator'),
			await decide(stand, 'ana', { decision: 'grant' }),
			await change(stand, 'ana', { role: 'viewer' }),
			await listRequests(stand, 'ana'),
			await change(ending, 'ana', {
				expiresAt: new Date(NOW + 48 * HOUR_MS).toISOString(),
			}),
			await removeAt(submitting, 'administrator', 'sub.bo@example.org'),
		];

		assert.deepEqual(
			answers.map(({ statusCode }) => statusCode),
			[201, 201, 202, 204, 200, 201, 202, 200, 200, 200, 200, 204],
		);
		assert.deepEqual(stand.counted, [
			'subject-ana',
			'subject-administrator',
			'subject-ana',
			'subject-cy',
			'subject-ana',
			'subject-ana',
			'subject-administrator',
			'subject-ana',
			'subject-ana',
		]);
		assert.deepEqual(ending.counted, ['subject-ana']);
		assert.deepEqual(submitting.counted, ['subject-administrator']);
	});

	test('counts each refused or failed grant write once, by its caller, with the event recording it, whether refused before, inside or at the commit of its transaction', async (context) => {
		const stand = standUp(context);
		const retiredFirst = standUp(context, {
			commitFailure: Object.assign(new Error('a retired resource'), {
				code: '23514',
				constraint: 'resources_retired_without_live_grants',
			}),
		});
		const unanswering = standUp(context, { directory: 'unavailable' });

		const answers = [
			await create(stand, 'ana', { ...VIEWER_CREATION, role: 'Viewer' }),
			await create(stand, 'serviceAccount'),
			await create(stand, 'ana', { ...VIEWER_CREATION, resource: 7 }),
			await revoke(stand, 'ana', 'not-a-grant'),
			await answer(stand, 'bo', ACCEPTING),
			await selfGrant(stand, 'ana', { ...SELF_VIEWER, role: 'owner' }),
			await decide(stand, 'administrator', { decision: 'grant' }),
			await change(stand, 'bo', { role: 'viewer' }),
			await create(retiredFirst, 'ana'),
			await create(unanswering, 'administrator', submitterAt('sub.bo@example.org')),
		];

		answers.forEach((refused) => {
			assert.ok(refused.statusCode >= 400, String(refused.statusCode));
		});
		assert.deepEqual(stand.counted, [
			'subject-ana',
			'subject-service',
			'subject-ana',
			'subject-ana',
			'subject-bo',
			'subject-ana',
			'subject-administrator',
			'subject-bo',
		]);
		assert.deepEqual(retiredFirst.counted, ['subject-ana']);
		assert.deepEqual(unanswering.counted, ['subject-administrator']);
	});
});

const CLAIMED_INVITATION: StoredInvitation = {
	categories: [
		{ id: 'category-controlled', scopedName: 'global.controlled' },
		{ id: 'category-anyone', scopedName: 'global.anyone' },
	],
	expiresAt: null,
	id: INVITATION_ID,
	inviterSubject: 'subject-ana',
	inviterUserId: 'person-ana',
	resource: 'STUDY-A1',
	resourceId: 'resource-a1',
	role: 'viewer',
};

// An invitation Ana made to Cy's address, whose account holds it verified.
const INVITED: Partial<World> = {
	categories: { 'global.anyone': 'category-anyone', 'global.controlled': 'category-controlled' },
	accountsBySubject: {
		'subject-ana': { email: 'ana@example.org', emailVerified: true },
		'subject-bo': { email: 'cy@example.org', emailVerified: false },
		'subject-cy': { email: 'cy@example.org', emailVerified: true },
	},
	invitation: { claimableBy: 'cy@example.org', stored: CLAIMED_INVITATION },
};

const claim = (stand: Stand, caller: string, invitationId: string = INVITATION_ID) =>
	send(stand, caller, {
		method: 'POST',
		url: `/admin/invitations/${encodeURIComponent(invitationId)}/claims`,
	});

const withdraw = (stand: Stand, caller: string, invitationId: string = INVITATION_ID) =>
	send(stand, caller, {
		method: 'DELETE',
		url: `/admin/invitations/${encodeURIComponent(invitationId)}`,
	});

suite('claiming an invitation', () => {
	test('writes a grant for each category in the order named, the holder the caller and the granter the inviter, deletes the invitation, records the claim without the address, counts nothing, and answers 201 with the grants', async (context) => {
		const stand = standUp(context, INVITED);

		const claimed = await claim(stand, 'cy');

		assert.equal(claimed.statusCode, 201);
		const { grants } = parsed(claimed) as { grants: readonly Readonly<Record<string, unknown>>[] };
		assert.deepEqual(
			grants.map(({ grantedBy, holder, state }) => ({ grantedBy, holder, state })),
			[0, 1].map(() => ({
				grantedBy: { subject: 'subject-ana' },
				holder: { hasAccount: true, subject: 'subject-cy' },
				state: 'pending',
			})),
		);
		const written = stand.calls
			.filter(({ method }) => method === 'insertGrant')
			.map(({ values }) => values[0] as NewGrant);
		assert.deepEqual(
			written.map(({ expiresAt, grantedBy, holderUserId, recordCategoryId, resourceId, roleId }) => ({
				expiresAt,
				grantedBy,
				holderUserId,
				recordCategoryId,
				resourceId,
				roleId,
			})),
			['category-controlled', 'category-anyone'].map((recordCategoryId) => ({
				expiresAt: null,
				grantedBy: 'person-ana',
				holderUserId: 'person-cy',
				recordCategoryId,
				resourceId: 'resource-a1',
				roleId: 'role-viewer',
			})),
		);
		assert.equal(new Set(written.map(({ creationId }) => creationId)).size, 1);
		assert.deepEqual(
			stand.invitationCalls.map(({ method }) => method),
			['locateInvitation', 'readClaimableInvitation', 'deleteInvitation'],
		);
		assert.deepEqual(
			eventsOf(stand).map(({ type, ...data }) => [
				type,
				data['invitationId'],
				data['granteeSubject'],
				data['grantIds'],
			]),
			[
				['grant.creation', INVITATION_ID, 'subject-cy', undefined],
				['grant.creation', INVITATION_ID, 'subject-cy', undefined],
				['invitation.claim', INVITATION_ID, undefined, [GRANT_ID, GRANT_ID]],
			],
		);
		assert.equal(JSON.stringify(eventsOf(stand)).toLowerCase().includes('cy@example.org'), false);
		assert.deepEqual(stand.counted, []);
	});

	test('answers 404 invitationNotFound alike, writing nothing and recording the refusal denied, for an id naming none, an id in no form, an account holding no verified address, an address other than the invitation names, and an account the directory does not hold', async (context) => {
		const stand = standUp(context, INVITED);

		const answers = [
			await claim(stand, 'cy', '0c2d4e6f-1a3b-4c5d-8e9f-0a1b2c3d4e5f'),
			await claim(stand, 'cy', 'not-an-id'),
			await claim(stand, 'bo'),
			await claim(stand, 'eli'),
			await claim(stand, 'ana'),
		];

		assert.deepEqual(
			answers.map(outcomeOf),
			answers.map(() => [404, 'invitationNotFound']),
		);
		assert.equal(new Set(answers.map(({ body }) => body)).size, 1);
		assert.equal(methodsCalled(stand).includes('insertGrant'), false);
		assert.equal(
			stand.invitationCalls.some(({ method }) => method === 'deleteInvitation'),
			false,
		);
		assert.deepEqual(
			eventsOf(stand).map(({ reason, result, severity, type }) => [type, result, reason, severity]),
			answers.map(() => ['invitation.claim', 'denied', 'invitationNotFound', 'warning']),
		);
	});

	test('answers the inviter 404 invitationNotFound for an invitation to an address their own account holds, since a grant to themself is refused by every route', async (context) => {
		const stand = standUp(context, {
			...INVITED,
			invitation: { claimableBy: 'ana@example.org', stored: CLAIMED_INVITATION },
		});

		const claimed = await claim(stand, 'ana');

		assert.deepEqual(outcomeOf(claimed), [404, 'invitationNotFound']);
		assert.equal(methodsCalled(stand).includes('insertGrant'), false);
	});

	test('refuses 409 alreadyHolds, naming the place of the first category, a caller holding a grant on its terms, deleting nothing', async (context) => {
		const stand = standUp(context, { ...INVITED, held: true });

		const claimed = await claim(stand, 'cy');

		assert.deepEqual(outcomeOf(claimed), [409, 'alreadyHolds']);
		assert.equal(parsed(claimed)['categoryIndex'], 0);
		assert.equal(
			stand.invitationCalls.some(({ method }) => method === 'deleteInvitation'),
			false,
		);
	});

	test('answers 503 for a directory that cannot answer, and for none configured, before the store is asked anything, recording each failed', async (context) => {
		const unavailable = standUp(context, { ...INVITED, directory: 'unavailable' });
		const unconfigured = standUp(context, { ...INVITED, directory: 'unconfigured' });

		const answers = [await claim(unavailable, 'cy'), await claim(unconfigured, 'cy')];

		assert.deepEqual(answers.map(outcomeOf), [
			[503, 'directoryUnavailable'],
			[503, 'directoryNotConfigured'],
		]);
		[unavailable, unconfigured].forEach((stand) => {
			assert.deepEqual(stand.invitationCalls, []);
			assert.deepEqual(
				eventsOf(stand).map(({ result, severity, type }) => [type, result, severity]),
				[['invitation.claim', 'failed', stand === unavailable ? 'error' : 'warning']],
			);
		});
	});

	test('refuses a service account 403 before anything is read', async (context) => {
		const stand = standUp(context, INVITED);

		const claimed = await claim(stand, 'serviceAccount');

		assert.deepEqual(outcomeOf(claimed), [403, 'serviceAccountNotPermitted']);
		assert.deepEqual(stand.invitationCalls, []);
	});
});

suite('withdrawing an invitation', () => {
	test('records the withdrawal by the caller, recorded on first meeting them, without the address, for a counted owner of its resource and for a platform administrator, answering 204', async (context) => {
		const stand = standUp(context, INVITED);

		const answers = [await withdraw(stand, 'ana'), await withdraw(stand, 'administrator')];

		assert.deepEqual(
			answers.map(({ statusCode }) => statusCode),
			[204, 204],
		);
		assert.deepEqual(
			stand.invitationCalls
				.filter(({ method }) => method === 'withdrawInvitation')
				.map(({ values }) => (values[0] as { withdrawnBy: string }).withdrawnBy),
			['person-ana', 'person-administrator'],
		);
		assert.deepEqual(stand.counted, ['subject-ana', 'subject-administrator']);
		assert.deepEqual(
			eventsOf(stand).map(({ type, ...data }) => [
				type,
				data['invitationId'],
				data['resourceId'],
				data['role'],
				data['result'],
			]),
			[
				['invitation.withdrawal', INVITATION_ID, 'STUDY-A1', 'viewer', 'succeeded'],
				['invitation.withdrawal', INVITATION_ID, 'STUDY-A1', 'viewer', 'succeeded'],
			],
		);
	});

	test('answers anyone without authority on its resource, an id naming none and an id in no form 404 invitationNotFound alike, recording the refusal of authority apart', async (context) => {
		const stand = standUp(context, INVITED);

		const answers = [
			await withdraw(stand, 'cy'),
			await withdraw(stand, 'ana', '0c2d4e6f-1a3b-4c5d-8e9f-0a1b2c3d4e5f'),
			await withdraw(stand, 'ana', 'not-an-id'),
		];

		assert.deepEqual(
			answers.map(outcomeOf),
			answers.map(() => [404, 'invitationNotFound']),
		);
		assert.equal(
			stand.invitationCalls.some(({ method }) => method === 'withdrawInvitation'),
			false,
		);
		assert.deepEqual(
			eventsOf(stand).map(({ reason }) => reason),
			['noAuthorityOnResource', 'invitationNotFound', 'invitationNotFound'],
		);
		assert.deepEqual(stand.counted, ['subject-cy', 'subject-ana', 'subject-ana']);
	});
});

suite("claiming an invitation judged again in the resource's current state", () => {
	test('refuses 422 unknownRole a role the instance no longer defines, and 422 categoryNotOffered, naming its place, a category the resource no longer offers, writing nothing and keeping the invitation', async (context) => {
		const undefinedRole = standUp(context, {
			...INVITED,
			invitation: { claimableBy: 'cy@example.org', stored: { ...CLAIMED_INVITATION, role: 'invented' } },
		});
		const notOffered = standUp(context, {
			...INVITED,
			categories: { 'global.controlled': 'category-controlled' },
		});

		const answers = [await claim(undefinedRole, 'cy'), await claim(notOffered, 'cy')];

		assert.deepEqual(answers.map(outcomeOf), [
			[422, 'unknownRole'],
			[422, 'categoryNotOffered'],
		]);
		assert.equal(parsed(answers[1] ?? { body: '{}' })['categoryIndex'], 1);
		[undefinedRole, notOffered].forEach((stand) => {
			assert.equal(methodsCalled(stand).includes('insertGrant'), false);
			assert.equal(
				stand.invitationCalls.some(({ method }) => method === 'deleteInvitation'),
				false,
			);
		});
	});

	test('refuses 422 stagedRecordsCuratorOnly, naming the place, for the staged records as any role but a curator, or a curator on a resource not letting its curators reach them, names them', async (context) => {
		const staged = (role: string) => ({
			...INVITED,
			categories: { 'global.controlled': 'category-controlled', 'global.unmarked': 'category-unmarked' },
			invitation: {
				claimableBy: 'cy@example.org',
				stored: {
					...CLAIMED_INVITATION,
					categories: [
						{ id: 'category-controlled', scopedName: 'global.controlled' },
						{ id: 'category-unmarked', scopedName: 'global.unmarked' },
					],
					role,
				},
			},
		});
		const viewer = standUp(context, staged('viewer'));
		const curatorOnClosed = standUp(context, staged('curator'));
		const curatorOnOpen = standUp(context, { ...staged('curator'), curatorsReachStagedRecords: true });

		const answers = [
			await claim(viewer, 'cy'),
			await claim(curatorOnClosed, 'cy'),
			await claim(curatorOnOpen, 'cy'),
		];

		assert.deepEqual(answers.map(outcomeOf), [
			[422, 'stagedRecordsCuratorOnly'],
			[422, 'stagedRecordsCuratorOnly'],
			[201, undefined],
		]);
		assert.equal(parsed(answers[0] ?? { body: '{}' })['categoryIndex'], 1);
	});

	test('answers 404 invitationNotFound for an invitation whose inviter no longer owns the resource, nor is a live administrator for a role an administrator grants, and proceeds for an administrator inviting an owner', async (context) => {
		const inviterIs = (subject: string, role: string) => ({
			...INVITED,
			invitation: {
				claimableBy: 'cy@example.org',
				stored: {
					...CLAIMED_INVITATION,
					categories: role === 'owner' ? [] : CLAIMED_INVITATION.categories,
					inviterSubject: subject,
					inviterUserId: `person-${subject}`,
					role,
				},
			},
		});
		const lostOwnership = standUp(context, inviterIs('subject-bo', 'viewer'));
		const administratorGrantingViewer = standUp(context, inviterIs('subject-administrator', 'viewer'));
		const departedAdministrator = standUp(context, inviterIs('subject-departed', 'owner'));
		const administratorGrantingOwner = standUp(context, inviterIs('subject-administrator', 'owner'));

		const answers = [
			await claim(lostOwnership, 'cy'),
			await claim(administratorGrantingViewer, 'cy'),
			await claim(departedAdministrator, 'cy'),
			await claim(administratorGrantingOwner, 'cy'),
		];

		assert.deepEqual(answers.map(outcomeOf), [
			[404, 'invitationNotFound'],
			[404, 'invitationNotFound'],
			[404, 'invitationNotFound'],
			[201, undefined],
		]);
	});

	test('answers 404 invitationNotFound for an invitation on a suppressed resource', async (context) => {
		const stand = standUp(context, {
			...INVITED,
			standings: { ...WORLD.standings, 'subject-cy': { suppressed: true } },
		});

		const claimed = await claim(stand, 'cy');

		assert.deepEqual(outcomeOf(claimed), [404, 'invitationNotFound']);
		assert.equal(methodsCalled(stand).includes('insertGrant'), false);
	});
});
