import assert from 'node:assert/strict';
import { suite, test, type TestContext } from 'node:test';

import type { FastifyInstance } from 'fastify';
import pg from 'pg';

import type { AuditEvent } from '../eventLog/index.js';
import { createServer } from '../http/index.js';
import { createResourceDetailRoutes } from './createResourceDetailRoutes.js';

const NOW = Date.UTC(2026, 11, 8, 12, 0, 0);

const ISSUER = 'https://auth.example.org/realms/usher';

/** A resource detail as the fake store holds one. */
interface Detail {
	description: string | null;
	name: string;
}

interface Stand {
	/** The details as the store holds them after the requests. */
	details: Detail[];

	/** The statements sent inside a transaction, as sent. */
	writes: { text: string; values: readonly unknown[] }[];

	/** The statements read outside a transaction. */
	reads: string[];

	recorded: AuditEvent[];
	server: FastifyInstance;

	/** How many transactions the operations began. */
	transactions: { count: number };
}

const HELD: readonly Detail[] = [
	{ description: 'Who runs the study', name: 'organization' },
	{ description: null, name: 'Funder' },
];

const tokenOf = (subject: string, roles: readonly string[], departures: Readonly<Record<string, unknown>> = {}) => ({
	claims: {
		aud: ['usher-management'],
		azp: 'usher-ui',
		exp: Math.floor(NOW / 1000) + 300,
		iat: Math.floor(NOW / 1000) - 10,
		iss: ISSUER,
		realm_access: { roles },
		sub: subject,
		typ: 'Bearer',
		...departures,
	},
	header: { alg: 'RS256', typ: 'JWT' },
	kind: 'verified' as const,
});

// The bearer credential each caller sends, by the caller's name.
const TOKENS: Readonly<Record<string, ReturnType<typeof tokenOf>>> = {
	ana: tokenOf('subject-ana', []),
	bo: tokenOf('subject-bo', []),
	service: tokenOf('service-1', ['usher-service-account'], { client_id: 'lyric-svc' }),
};

// The route over a store that holds the details given, answering the statements the operations send as the
// store's SQL would: an insertion that skips a name another holds in any letter case, the name found beside it, and the
// listing in byte order.
const standUp = (
	context: TestContext,
	{ anyAdministrator = true, held = HELD }: { anyAdministrator?: boolean; held?: readonly Detail[] } = {},
): Stand => {
	const details: Detail[] = [...held];
	const stand = {
		details,
		reads: [] as string[],
		recorded: [] as AuditEvent[],
		transactions: { count: 0 },
		writes: [] as Stand['writes'],
	};
	const holding = (name: string): Detail | undefined =>
		details.find((stored) => stored.name.toLowerCase() === name.toLowerCase());
	const connection = Object.assign(new pg.Client(), {
		query: async (text: string, values: readonly unknown[] = []) => {
			stand.writes.push({ text, values });
			const [name, description] = values as [string, string | null];
			if (text.includes('INSERT INTO')) {
				if (holding(name) !== undefined) {
					return { rows: [] };
				}
				details.push({ description, name });
				return { rows: [{ id: `detail-${name}` }] };
			}
			return { rows: [{ name: holding(name)?.name }] };
		},
		release: () => undefined,
	});
	const server = createServer({
		isLive: () => true,
		isReady: async () => true,
		trustedProxies: [],
	});
	createResourceDetailRoutes(
		{
			settings: { databaseSchema: 'usher' },
			store: {
				query: async <Row extends pg.QueryResultRow>(text: string): Promise<pg.QueryResult<Row>> => {
					stand.reads.push(text);
					return {
						rows: details.toSorted((left, right) => (left.name < right.name ? -1 : 1)),
					} as unknown as pg.QueryResult<Row>;
				},
			},
			trail: {
				inTransaction: async (_actor, work) => {
					stand.transactions.count += 1;
					const recorded: AuditEvent[] = [];
					const result = await work({
						connection: connection as unknown as pg.PoolClient,
						record: async (event) => {
							recorded.push(event);
							return 'event-id';
						},
					});
					stand.recorded.push(...recorded);
					return result;
				},
			},
		},
		{
			administratorStatus: async ({ subject }) => ({
				administrator: subject === 'subject-ana',
				anyAdministrator,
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
				recordEvent: async (_actor, event) => {
					stand.recorded.push(event);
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

const define = ({ server }: Stand, caller: string, body: unknown) =>
	server.inject({
		headers: { authorization: `Bearer ${caller}`, 'content-type': 'application/json' },
		method: 'POST',
		payload: JSON.stringify(body),
		url: '/admin/resource-details',
	});

const list = ({ server }: Stand, caller: string) =>
	server.inject({
		headers: { authorization: `Bearer ${caller}` },
		method: 'GET',
		url: '/admin/resource-details',
	});

const codeOf = (answer: { body: string }): unknown => Reflect.get(Object(JSON.parse(answer.body)), 'code');

const eventsOf = ({ recorded }: Stand): readonly unknown[] =>
	recorded.map(({ data, severity, type }) => ({ data, severity, type }));

suite('listing the resource details', () => {
	test('lists every definition to a signed-in principal who is no administrator, each as its name and its description, never a value, and records nothing', async (context) => {
		const stand = standUp(context);

		const answers = await Promise.all([list(stand, 'bo'), list(stand, 'ana')]);

		assert.deepEqual(
			answers.map(({ statusCode }) => statusCode),
			[200, 200],
		);
		assert.deepEqual(JSON.parse(answers[0]?.body ?? ''), {
			details: [
				{ description: null, name: 'Funder' },
				{ description: 'Who runs the study', name: 'organization' },
			],
		});
		assert.deepEqual(answers[1]?.body, answers[0]?.body);
		assert.equal(stand.transactions.count, 0);
		assert.deepEqual(eventsOf(stand), []);
		assert.ok(stand.reads.every((text) => !text.includes('resource_detail_values')));
	});

	test('lists none as an empty list', async (context) => {
		const stand = standUp(context, { held: [] });

		const answer = await list(stand, 'bo');

		assert.equal(answer.statusCode, 200);
		assert.deepEqual(JSON.parse(answer.body), { details: [] });
	});

	test('refuses a service account 403 serviceAccountNotPermitted before any read', async (context) => {
		const stand = standUp(context);

		const answer = await list(stand, 'service');

		assert.deepEqual([answer.statusCode, codeOf(answer)], [403, 'serviceAccountNotPermitted']);
		assert.deepEqual(stand.reads, []);
	});

	test('refuses every caller 403 noAdministratorYet while Usher has no administrator', async (context) => {
		const stand = standUp(context, { anyAdministrator: false });

		const answer = await list(stand, 'bo');

		assert.deepEqual([answer.statusCode, codeOf(answer)], [403, 'noAdministratorYet']);
	});

	test('refuses a credential it cannot verify 401, reading nothing', async (context) => {
		const stand = standUp(context);

		const answer = await list(stand, 'nobody');

		assert.equal(answer.statusCode, 401);
		assert.deepEqual(stand.reads, []);
	});
});

suite('defining a resource detail', () => {
	test('defines a detail by its name and its description, answering 201 with both, and records resourceDetail.definition at info', async (context) => {
		const stand = standUp(context);

		const answer = await define(stand, 'ana', { description: 'Which programme funds it', name: 'programme' });

		assert.equal(answer.statusCode, 201);
		assert.deepEqual(JSON.parse(answer.body), { description: 'Which programme funds it', name: 'programme' });
		assert.equal(stand.transactions.count, 1);
		assert.deepEqual(stand.details.at(-1), { description: 'Which programme funds it', name: 'programme' });
		assert.deepEqual(eventsOf(stand), [
			{
				data: {
					description: 'Which programme funds it',
					detailName: 'programme',
					result: 'succeeded',
					sourceIp: '127.0.0.1',
				},
				severity: 'info',
				type: 'resourceDetail.definition',
			},
		]);
	});

	test('defines a detail by its name alone, answering a null description, and keeps the name in the letter case sent', async (context) => {
		const stand = standUp(context);

		const answer = await define(stand, 'ana', { name: 'Programme_2' });

		assert.equal(answer.statusCode, 201);
		assert.deepEqual(JSON.parse(answer.body), { description: null, name: 'Programme_2' });
		assert.deepEqual(stand.details.at(-1), { description: null, name: 'Programme_2' });
	});

	test('refuses everyone but a platform administrator 403 administratorOnly before the body is read, the body valid or not, beginning no transaction', async (context) => {
		const stand = standUp(context);

		const answers = await Promise.all([
			define(stand, 'bo', { name: 'programme' }),
			define(stand, 'bo', { name: '__proto__' }),
		]);

		assert.deepEqual(
			answers.map((answer) => [answer.statusCode, codeOf(answer)]),
			[
				[403, 'administratorOnly'],
				[403, 'administratorOnly'],
			],
		);
		assert.equal(stand.transactions.count, 0);
		assert.deepEqual(stand.writes, []);
	});

	test('refuses a service account 403 serviceAccountNotPermitted, beginning no transaction', async (context) => {
		const stand = standUp(context);

		const answer = await define(stand, 'service', { name: 'programme' });

		assert.deepEqual([answer.statusCode, codeOf(answer)], [403, 'serviceAccountNotPermitted']);
		assert.equal(stand.transactions.count, 0);
	});

	test('refuses a body that is not a name and a description 400 unreadableBody, beginning no transaction', async (context) => {
		const stand = standUp(context);

		const answers = await Promise.all(
			[
				{ description: 'x' },
				{ name: 7 },
				{ description: 7, name: 'programme' },
				{ extra: true, name: 'programme' },
			].map((body) => define(stand, 'ana', body)),
		);

		assert.deepEqual(
			answers.map((answer) => [answer.statusCode, codeOf(answer)]),
			[400, 400, 400, 400].map((status) => [status, 'unreadableBody']),
		);
		assert.equal(stand.transactions.count, 0);
	});

	test('refuses a name breaking its form 422, by the rule it breaks, writing nothing, and records the refusal denied without the name', async (context) => {
		const stand = standUp(context);
		const names = ['', 'a'.repeat(129), '__proto__', '2fast', 'org-name', 'org.name', 'Étude'];

		const answers = await Promise.all(names.map((name) => define(stand, 'ana', { name })));

		assert.deepEqual(
			answers.map((answer) => [answer.statusCode, codeOf(answer)]),
			[
				[422, 'resourceDetailNameLength'],
				[422, 'resourceDetailNameLength'],
				[422, 'resourceDetailNameCharacters'],
				[422, 'resourceDetailNameCharacters'],
				[422, 'resourceDetailNameCharacters'],
				[422, 'resourceDetailNameCharacters'],
				[422, 'resourceDetailNameCharacters'],
			],
		);
		assert.equal(stand.transactions.count, 0);
		assert.deepEqual(stand.details, [...HELD]);
		assert.deepEqual(
			eventsOf(stand).map((event) => Object.keys(Reflect.get(Object(event), 'data')).toSorted()),
			names.map(() => ['reason', 'result', 'sourceIp']),
		);
	});

	test('refuses a description over 4096 characters 422 descriptionTooLong, writing nothing', async (context) => {
		const stand = standUp(context);

		const answer = await define(stand, 'ana', { description: 'a'.repeat(4097), name: 'programme' });

		assert.deepEqual([answer.statusCode, codeOf(answer)], [422, 'descriptionTooLong']);
		assert.equal(stand.transactions.count, 0);
	});

	test('refuses a name a detail holds already 409 alreadyExists, naming that detail, writing nothing, and records it denied under the name given', async (context) => {
		const stand = standUp(context);

		const answer = await define(stand, 'ana', { name: 'organization' });

		assert.deepEqual([answer.statusCode, codeOf(answer)], [409, 'alreadyExists']);
		assert.match(String(Reflect.get(Object(JSON.parse(answer.body)), 'detail')), /organization/u);
		assert.deepEqual(stand.details, [...HELD]);
		assert.deepEqual(eventsOf(stand), [
			{
				data: {
					reason: 'alreadyExists',
					detailName: 'organization',
					result: 'denied',
					sourceIp: '127.0.0.1',
				},
				severity: 'warning',
				type: 'resourceDetail.definition',
			},
		]);
	});

	test('refuses a name a detail holds in another letter case 409 alreadyExists, naming the spelling it was defined under', async (context) => {
		const stand = standUp(context);

		const answers = await Promise.all([
			define(stand, 'ana', { name: 'ORGANIZATION' }),
			define(stand, 'ana', { name: 'funder' }),
		]);

		assert.deepEqual(
			answers.map((answer) => [answer.statusCode, codeOf(answer)]),
			[
				[409, 'alreadyExists'],
				[409, 'alreadyExists'],
			],
		);
		assert.match(String(Reflect.get(Object(JSON.parse(answers[0]?.body ?? '')), 'detail')), /organization/u);
		assert.match(String(Reflect.get(Object(JSON.parse(answers[1]?.body ?? '')), 'detail')), /Funder/u);
		assert.deepEqual(stand.details, [...HELD]);
	});
});
