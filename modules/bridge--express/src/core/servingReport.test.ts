import assert from 'node:assert/strict';
import { hkdfSync } from 'node:crypto';
import { createServer, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { suite, test } from 'node:test';

import { decodeProtectedHeader, jwtVerify } from 'jose';

import type { ControllerFetch } from './controllerClient.js';
import { SUBKEY_LABELS } from './keys.js';
import {
	createServingReporter,
	createServingReporterFromKey,
	type ServingReportResult,
	servingReportKeyOf,
} from './servingReport.js';
import { TEST_KEY, TEST_KEY_BYTES } from './testTokens.js';

const APPLICATION_ID = '6f1c1f4e-2a0b-4a3e-9d57-5c9f3b0a1d11';

const NOW_MS = 1_767_225_600_500;

// The subkey as the Controller derives it, with node:crypto, from the application key's bytes.
const controllerSubkey = Buffer.from(
	hkdfSync('sha256', TEST_KEY_BYTES, new Uint8Array(0), 'usher/v1/serving-report', 32),
);

interface Received {
	body: string;
	headers: IncomingHttpHeaders;
	method: string | undefined;
	url: string | undefined;
}

type Handler = (request: IncomingMessage, response: ServerResponse) => void;

// Runs a scripted Controller on 127.0.0.1, recording what it received.
const against = async <Result>(
	handler: Handler,
	run: (controllerUrl: URL, received: Received[]) => Promise<Result>,
): Promise<{ received: Received[]; result: Result }> => {
	const received: Received[] = [];
	const server = createServer((request, response) => {
		const chunks: Buffer[] = [];
		request.on('data', (chunk: Buffer) => chunks.push(chunk));
		request.on('end', () => {
			received.push({
				body: Buffer.concat(chunks).toString('utf8'),
				headers: request.headers,
				method: request.method,
				url: request.url,
			});
			handler(request, response);
		});
	});
	await new Promise<void>((resolve) => {
		server.listen(0, '127.0.0.1', resolve);
	});
	try {
		const { port } = server.address() as AddressInfo;
		const result = await run(new URL(`http://127.0.0.1:${port}/api/`), received);
		return { received, result };
	} finally {
		server.closeAllConnections();
		await new Promise<void>((resolve) => {
			server.close(() => resolve());
		});
	}
};

const answering =
	(status: number, body = '', headers: Record<string, string> = {}): Handler =>
	(_request, response) => {
		response.writeHead(status, headers);
		response.end(body);
	};

const reporterFor = (controllerUrl: URL, options: { fetch?: ControllerFetch } = {}) =>
	createServingReporter({
		applicationId: APPLICATION_ID,
		clock: { now: () => NOW_MS },
		controllerUrl,
		reportKey: servingReportKeyOf(TEST_KEY),
		...options,
	});

const bearerOf = (headers: IncomingHttpHeaders): string => (headers.authorization ?? '').replace(/^Bearer /u, '');

suite('servingReportKeyOf', () => {
	test('is the subkey the Controller derives: HKDF-SHA256 over the key, an empty salt and the serving-report label', () => {
		assert.equal(servingReportKeyOf(TEST_KEY), controllerSubkey.toString('base64url'));
		assert.equal(SUBKEY_LABELS.servingReport, 'usher/v1/serving-report');
	});

	test('is in the form of an application key, apart from it and from the other subkeys', () => {
		const subkey = servingReportKeyOf(TEST_KEY);

		assert.match(subkey, /^[A-Za-z0-9_-]{43}$/u);
		assert.notEqual(subkey, TEST_KEY);
		assert.notEqual(
			subkey,
			Buffer.from(
				hkdfSync('sha256', TEST_KEY_BYTES, new Uint8Array(0), SUBKEY_LABELS.channelAssertion, 32),
			).toString('base64url'),
		);
	});

	test('refuses a key that is not 43 base64url characters in canonical form', () => {
		assert.throws(() => servingReportKeyOf(`${TEST_KEY}=`), RangeError);
		assert.throws(() => servingReportKeyOf('short'), RangeError);
	});
});

suite('a serving reporter', () => {
	test('reports with a PUT of the code and the detail under a fresh report assertion of the contract', async () => {
		const { received, result } = await against(answering(204), (url) =>
			reporterFor(url).reportServing('STUDY A/1', { code: 'resourceRefused', detail: 'SONG refused it' }),
		);

		assert.deepEqual(result, { kind: 'succeeded' });
		const [request] = received;
		assert.equal(request?.method, 'PUT');
		assert.equal(request?.url, '/api/serving-reports/STUDY%20A%2F1');
		assert.equal(request?.headers['content-type'], 'application/json');
		assert.deepEqual(JSON.parse(request?.body ?? ''), { code: 'resourceRefused', detail: 'SONG refused it' });
		const assertion = bearerOf(request?.headers ?? {});
		const { payload, protectedHeader } = await jwtVerify(assertion, controllerSubkey, {
			algorithms: ['HS256'],
			audience: 'usher:controller',
			currentDate: new Date(NOW_MS),
			issuer: APPLICATION_ID,
			typ: 'usher-report+jwt',
		});
		assert.deepEqual(protectedHeader, { alg: 'HS256', typ: 'usher-report+jwt' });
		assert.equal(payload.iat, Math.floor(NOW_MS / 1000));
		assert.equal((payload.exp ?? 0) - (payload.iat ?? 0), 60);
		assert.equal(typeof payload.jti, 'string');
	});

	test('leaves the detail out of the body when none is given, and sends a DELETE with no body to clear', async () => {
		const { received } = await against(answering(204), async (url) => {
			const reporter = reporterFor(url);
			await reporter.reportServing('STUDY-A1', { code: 'submissionsClosed' });
			await reporter.clearServingReport('STUDY-A1');
		});

		assert.deepEqual(
			received.map(({ body, method }) => [method, body]),
			[
				['PUT', JSON.stringify({ code: 'submissionsClosed' })],
				['DELETE', ''],
			],
		);
		assert.equal(received[1]?.headers['content-type'], undefined);
	});

	test('signs a fresh assertion for each call, none verifying under the channel-assertion subkey or the application key', async () => {
		const { received } = await against(answering(204), async (url) => {
			const reporter = reporterFor(url);
			await reporter.clearServingReport('STUDY-A1');
			await reporter.clearServingReport('STUDY-A1');
		});

		const jtis = received
			.map(({ headers }) => bearerOf(headers))
			.map((assertion) => {
				assert.equal(decodeProtectedHeader(assertion).typ, 'usher-report+jwt');
				return JSON.parse(Buffer.from(assertion.split('.')[1] ?? '', 'base64url').toString('utf8'))
					.jti as string;
			});
		assert.equal(new Set(jtis).size, 2);
		const channelSubkey = hkdfSync('sha256', TEST_KEY_BYTES, new Uint8Array(0), SUBKEY_LABELS.channelAssertion, 32);
		await assert.rejects(jwtVerify(bearerOf(received[0]?.headers ?? {}), new Uint8Array(channelSubkey)));
		await assert.rejects(jwtVerify(bearerOf(received[0]?.headers ?? {}), TEST_KEY_BYTES));
	});

	test('is built from the whole application key by the convenience, signing under the same subkey', async () => {
		const { received } = await against(answering(204), (url) =>
			createServingReporterFromKey({
				applicationId: APPLICATION_ID,
				applicationKey: TEST_KEY,
				controllerUrl: url,
			}).clearServingReport('STUDY-A1'),
		);

		await jwtVerify(bearerOf(received[0]?.headers ?? {}), controllerSubkey, { algorithms: ['HS256'] });
	});

	test('maps each answer to its typed result', async () => {
		const answers: readonly [string, Handler, ServingReportResult][] = [
			['204', answering(204), { kind: 'succeeded' }],
			['404', answering(404, '{"code":"resourceNotServed"}'), { kind: 'notServed' }],
			['422', answering(422, '{"code":"servingReportCode"}'), { kind: 'refused', problem: 'servingReportCode' }],
			['400', answering(400, '{"code":"unreadableBody"}'), { kind: 'refused', problem: 'unreadableBody' }],
			['422 with no readable problem', answering(422, 'nope'), { kind: 'refused', problem: 'unknown' }],
			[
				'401',
				answering(401, '{"code":"servingReportAssertionRefused"}'),
				{ cause: 'assertionRefused', kind: 'failed' },
			],
			['500', answering(500), { cause: 'status', kind: 'failed' }],
			[
				'503 with Retry-After',
				answering(503, '{"code":"admissionShareExceeded"}', { 'retry-after': '3' }),
				{ cause: 'status', kind: 'failed', retryAfterSeconds: 3 },
			],
			['503', answering(503), { cause: 'status', kind: 'failed' }],
			['302', answering(302, '', { location: 'http://127.0.0.1:1/' }), { cause: 'network', kind: 'failed' }],
		];

		const results = await Promise.all(
			answers.map(async ([label, handler]) => [
				label,
				(
					await against(handler, (url) =>
						reporterFor(url).reportServing('STUDY-A1', { code: 'resourceRefused' }),
					)
				).result,
			]),
		);

		assert.deepEqual(
			results,
			answers.map(([label, , expected]) => [label, expected]),
		);
	});

	test('answers a network failure as failed, and a request past its timeout as a timeout', async () => {
		const unreachable: ControllerFetch = () => Promise.reject(new TypeError('fetch failed'));
		const slow: ControllerFetch = (_url, { signal }) =>
			new Promise((_resolve, reject) => {
				signal.addEventListener('abort', () => reject(new Error('aborted')));
			});

		const network = await reporterFor(new URL('http://127.0.0.1:1/'), { fetch: unreachable }).reportServing(
			'STUDY-A1',
			{ code: 'resourceRefused' },
		);
		const timeout = await createServingReporter({
			applicationId: APPLICATION_ID,
			controllerUrl: 'http://127.0.0.1:1/',
			fetch: slow,
			reportKey: servingReportKeyOf(TEST_KEY),
			timeoutMilliseconds: 20,
		}).clearServingReport('STUDY-A1');

		assert.deepEqual(
			[network, timeout],
			[
				{ cause: 'network', kind: 'failed' },
				{ cause: 'timeout', kind: 'failed' },
			],
		);
	});

	test('refuses an externalId holding an unpaired surrogate without sending a request', async () => {
		const { received, result } = await against(answering(204), (url) =>
			reporterFor(url).reportServing('STUDY-\ud800', { code: 'resourceRefused' }),
		);

		assert.deepEqual(result, { kind: 'refused', problem: 'unrepresentableText' });
		assert.deepEqual(received, []);
	});

	test('refuses at creation a Controller URL over plain http beyond loopback, and a malformed subkey', () => {
		const make = (controllerUrl: string, reportKey = servingReportKeyOf(TEST_KEY)) =>
			createServingReporter({ applicationId: APPLICATION_ID, controllerUrl, reportKey });

		assert.throws(() => make('http://usher.example.org/'), RangeError);
		assert.throws(() => make('https://user:secret@usher.example.org/'), RangeError);
		assert.throws(() => make('https://usher.example.org/', 'short'), RangeError);
		assert.doesNotThrow(() => make('https://usher.example.org/controller'));
	});
});
