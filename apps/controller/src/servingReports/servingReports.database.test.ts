import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { suite, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { createServingReporter, servingReportKeyOf } from '@overture-stack/usher-bridge--express';

import {
	administratorCaller,
	assertSucceeded,
	bodyObjectOf,
	deleteResource,
	listedResource,
	listResources,
	personCaller,
	readResource,
	readResourceView,
	registerResource,
	retireResource,
	revokeApplicationKey,
	serveResource,
	stopServingResource,
} from '../../testing/harness/admin.js';
import { AUDIT_EVENT_TYPES, auditRows, auditRowTexts, dataOf, emittedType } from '../../testing/harness/auditEvents.js';
import { poll } from '../../testing/harness/channel.js';
import { captureLog } from '../../testing/harness/controller.js';
import { untilBlocked, whileHolding } from '../../testing/harness/database.js';
import { comparableWireRefusal, exchange, freshAssertion, type WireResponse } from '../../testing/harness/exchange.js';
import { type Harness, withHarness } from '../../testing/harness/harness.js';
import { inTransactionAs, POLICY_TABLES, qualified, seededId, SYSTEM_ACTOR } from '../../testing/harness/policy.js';
import {
	deleteServingReport,
	putServingReport,
	RECOMMENDED_CODES,
	reportAssertionFor,
	reportSubkeyBytes,
	SERVING_REPORT_LIMITS,
	SERVING_REPORT_PROBLEM_CODES,
	storedServingReports,
} from '../../testing/harness/servingReports.js';
import { startDirectory } from '../../testing/peripherals/directory.js';
import {
	ABSENT,
	CAST,
	CLINICAL,
	ENVIRONMENTAL,
	registration,
	RESOURCES,
	resourcesFixture,
} from '../../testing/fixtures/resources.js';
import { createChannelAssertion, importApplicationKey } from '../../testing/peripherals/bridgeWire.js';
import { cleanupFor, eventually } from '../../testing/harness/waiting.js';

// Both applications serve STUDY-A1, and the clinical one serves STUDY-B2 too, which only Dana owns, so
// its retirement is not refused.
const FIXTURE = resourcesFixture({
	applications: {
		[CLINICAL]: { serves: [RESOURCES.a1, RESOURCES.b2] },
		[ENVIRONMENTAL]: { serves: [RESOURCES.a1] },
	},
});

// The people the fixture seeds, as the directory stand-in holds them.
const ACCOUNTS = Object.values(CAST).map(({ email, subject }) => ({ email, id: subject }));

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

// The reports a resource view holds, each as the record it is, or none for a view holding no list.
const reportRecords = (view: { servingReports: unknown }): readonly Readonly<Record<string, unknown>>[] =>
	Array.isArray(view.servingReports) ? view.servingReports.filter(isRecord) : [];

const problemOf = ({ body }: WireResponse): Readonly<Record<string, unknown>> => {
	const problem: unknown = JSON.parse(body);
	return isRecord(problem) ? problem : assert.fail('the answer holds no problem details');
};

const codeOf = (answer: WireResponse): unknown => problemOf(answer)['code'];

// The events of the serving report type the audit log holds, as their rows hold them.
const reportEvents = async (
	harness: Harness,
): Promise<readonly { data: Readonly<Record<string, unknown>>; severity: unknown }[]> =>
	(await auditRows(harness.clients.migration))
		.filter((row) => row.type === emittedType(AUDIT_EVENT_TYPES.resourceServingReport))
		.map((row) => ({ data: dataOf(row), severity: row.severity }));

const clinical = (harness: Harness) => harness.application(CLINICAL);

const environmental = (harness: Harness) => harness.application(ENVIRONMENTAL);

const withReports = (
	context: Parameters<typeof cleanupFor>[0],
	work: (harness: Harness) => Promise<void>,
	configuration: Partial<Harness['configuration']> = {},
): Promise<void> => withHarness({ configuration, fixture: FIXTURE }, work, context);

suite('the serving reports, in the store', () => {
	test('sets an application report on a resource it serves, answering 204 and writing its row and a warning event that names the code and never the detail', async (context) => {
		await withReports(context, async (harness) => {
			const application = clinical(harness);
			const before = Date.now();

			const answer = await putServingReport(harness.url, {
				application,
				externalId: RESOURCES.a1,
				report: {
					code: RECOMMENDED_CODES.resourceRefused,
					detail: 'SONG refused the study: duplicate identifier',
				},
			});

			assert.equal(answer.status, 204);
			assert.equal(answer.body, '');
			assert.equal(answer.headers.get('cache-control'), 'no-store');
			const rows = await storedServingReports(harness.clients.migration);
			assert.deepEqual(
				rows.map(({ applicationId, code, detail, resourceExternalId }) => ({
					applicationId,
					code,
					detail,
					resourceExternalId,
				})),
				[
					{
						applicationId: application.id,
						code: 'resourceRefused',
						detail: 'SONG refused the study: duplicate identifier',
						resourceExternalId: RESOURCES.a1,
					},
				],
			);
			assert.ok((rows[0]?.reportedAt.getTime() ?? 0) >= before - 1000);
			const events = await reportEvents(harness);
			assert.equal(events.length, 1);
			assert.equal(events[0]?.severity, 'warning');
			assert.deepEqual(events[0]?.data, {
				actorId: application.id,
				actorType: 'application',
				change: 'reported',
				code: 'resourceRefused',
				instance: events[0]?.data['instance'],
				resourceId: RESOURCES.a1,
				result: 'succeeded',
				sourceIp: events[0]?.data['sourceIp'],
			});
			assert.deepEqual(
				(await auditRowTexts(harness.clients.migration)).filter((text) =>
					text.includes('duplicate identifier'),
				),
				[],
				'no row of the audit log holds the detail',
			);
		});
	});

	test('replaces the report an application holds, one row with the new code and instant and another warning event, and clears it with a 204 and an info event, a second clearing writing nothing', async (context) => {
		await withReports(context, async (harness) => {
			const application = clinical(harness);
			await putServingReport(harness.url, {
				application,
				externalId: RESOURCES.a1,
				report: { code: 'resourceRefused', detail: 'first' },
			});
			const [first] = await storedServingReports(harness.clients.migration);

			const replaced = await putServingReport(harness.url, {
				application,
				externalId: RESOURCES.a1,
				report: { code: RECOMMENDED_CODES.submissionsClosed },
			});
			const [second, ...others] = await storedServingReports(harness.clients.migration);
			const cleared = await deleteServingReport(harness.url, { application, externalId: RESOURCES.a1 });
			const rowsAfterClearing = await storedServingReports(harness.clients.migration);
			const eventsAfterClearing = await reportEvents(harness);
			const clearedAgain = await deleteServingReport(harness.url, { application, externalId: RESOURCES.a1 });

			assert.equal(replaced.status, 204);
			assert.deepEqual(others, []);
			assert.deepEqual([second?.code, second?.detail], ['submissionsClosed', null]);
			assert.ok((second?.reportedAt.getTime() ?? 0) >= (first?.reportedAt.getTime() ?? 0));
			assert.equal(cleared.status, 204);
			assert.deepEqual(rowsAfterClearing, []);
			assert.deepEqual(
				eventsAfterClearing.map(({ data, severity }) => [data['change'], data['code'], severity]),
				[
					['reported', 'resourceRefused', 'warning'],
					['reported', 'submissionsClosed', 'warning'],
					['cleared', 'submissionsClosed', 'info'],
				],
			);
			assert.equal(clearedAgain.status, 204);
			assert.equal((await reportEvents(harness)).length, 3, 'clearing nothing records nothing');
		});
	});

	test('holds one report for each application on a resource, and clearing one leaves the other', async (context) => {
		await withReports(context, async (harness) => {
			await putServingReport(harness.url, {
				application: clinical(harness),
				externalId: RESOURCES.a1,
				report: { code: 'resourceRefused' },
			});
			await putServingReport(harness.url, {
				application: environmental(harness),
				externalId: RESOURCES.a1,
				report: { code: 'submissionsClosed' },
			});

			await deleteServingReport(harness.url, { application: clinical(harness), externalId: RESOURCES.a1 });

			assert.deepEqual(
				(await storedServingReports(harness.clients.migration)).map(({ applicationId, code }) => [
					applicationId,
					code,
				]),
				[[environmental(harness).id, 'submissionsClosed']],
			);
		});
	});

	test('matches the externalId exactly after percent-decoding it, so an id in another letter case or with a character added names no resource', async (context) => {
		await withReports(context, async (harness) => {
			const application = clinical(harness);
			const fullyEncoded = [...RESOURCES.a1]
				.map((character) => `%${character.charCodeAt(0).toString(16)}`)
				.join('');

			const refused = await Promise.all(
				[RESOURCES.a1.toLowerCase(), `${RESOURCES.a1}%`, `${RESOURCES.a1} `, ABSENT].map((externalId) =>
					putServingReport(harness.url, { application, externalId, report: { code: 'resourceRefused' } }),
				),
			);
			const encoded = await fetch(new URL(`serving-reports/${fullyEncoded}`, harness.url), {
				body: JSON.stringify({ code: 'resourceRefused' }),
				headers: {
					authorization: `Bearer ${await reportAssertionFor(application)}`,
					'content-type': 'application/json',
				},
				method: 'PUT',
			});

			assert.deepEqual(
				refused.map(({ status }) => status),
				[404, 404, 404, 404],
			);
			assert.equal(encoded.status, 204, 'every character of the id percent-encoded names the same resource');
		});
	});
});

suite('the serving reports refused, in the store', () => {
	test('answers 401 servingReportAssertionRefused for no assertion, a bad signature, an expired assertion, a channel assertion, the wrong typ, an unknown application and a key revoked, one answer alike, writing nothing', async (context) => {
		await withReports(context, async (harness) => {
			const application = clinical(harness);
			const other = environmental(harness);
			const now = Date.now();
			const assertions: readonly [string, string | null][] = [
				['no assertion', null],
				['a bad signature', await reportAssertionFor(application, { key: randomBytes(32) })],
				['an expired assertion', await reportAssertionFor(application, { now: now - 120_000 })],
				['an assertion not yet valid', await reportAssertionFor(application, { now: now + 120_000 })],
				['a channel assertion', await freshAssertion(application)],
				[
					'a channel assertion signed under the report subkey',
					await reportAssertionFor(application, { typ: 'usher-channel+jwt' }),
				],
				['an assertion of no typ', await reportAssertionFor(application, { typ: null })],
				[
					'an assertion for another audience',
					await reportAssertionFor(application, { claims: { aud: 'usher:other' } }),
				],
				[
					'an assertion living too long',
					await reportAssertionFor(application, { claims: { exp: Math.floor(now / 1000) + 120 } }),
				],
				['an unknown application', await reportAssertionFor({ id: randomUUID(), key: application.key })],
				[
					'another application signing for this one',
					await reportAssertionFor(application, { key: reportSubkeyBytes(other) }),
				],
			];

			const answers = await Promise.all(
				assertions.map(async ([label, assertion]) => ({
					label,
					put: await putServingReport(harness.url, {
						application,
						assertion,
						externalId: RESOURCES.a1,
						report: { code: 'resourceRefused' },
					}),
					remove: await deleteServingReport(harness.url, {
						application,
						assertion,
						externalId: RESOURCES.a1,
					}),
				})),
			);

			answers.forEach(({ label, put, remove }) => {
				[put, remove].forEach((answer) => {
					assert.equal(answer.status, 401, label);
					assert.equal(codeOf(answer), SERVING_REPORT_PROBLEM_CODES.assertionRefused, label);
					assert.equal(answer.headers.get('www-authenticate'), 'Bearer', label);
					assert.equal(answer.headers.get('cache-control'), 'no-store', label);
				});
			});
			assert.equal(new Set(answers.map(({ put }) => put.body)).size, 1, 'every refusal is one answer');
			assert.deepEqual(await storedServingReports(harness.clients.migration), []);
			assert.deepEqual(await reportEvents(harness), []);
		});
	});

	test('answers 401 once the application key is revoked, so revoking the key ends the reporting', async (context) => {
		await withReports(context, async (harness) => {
			const application = clinical(harness);
			const administrator = await administratorCaller(harness);
			const accepted = await putServingReport(harness.url, {
				application,
				externalId: RESOURCES.a1,
				report: { code: 'resourceRefused' },
			});

			assertSucceeded(
				await revokeApplicationKey(administrator, application.id, application.keyId),
				'revoking the key',
			);
			const refused = await putServingReport(harness.url, {
				application,
				externalId: RESOURCES.a1,
				report: { code: 'submissionsClosed' },
			});

			assert.equal(accepted.status, 204);
			assert.equal(refused.status, 401);
		});
	});

	test('accepts each assertion once: a second presentation, of the same assertion, is refused 401 whatever it carries', async (context) => {
		await withReports(context, async (harness) => {
			const application = clinical(harness);
			const assertion = await reportAssertionFor(application);

			const first = await putServingReport(harness.url, {
				application,
				assertion,
				externalId: RESOURCES.a1,
				report: { code: 'resourceRefused' },
			});
			const second = await deleteServingReport(harness.url, { application, assertion, externalId: RESOURCES.a1 });
			const third = await putServingReport(harness.url, {
				application,
				assertion,
				externalId: RESOURCES.a1,
				report: { code: 'submissionsClosed' },
			});

			assert.deepEqual([first.status, second.status, third.status], [204, 401, 401]);
			assert.equal(codeOf(second), SERVING_REPORT_PROBLEM_CODES.assertionRefused);
			assert.deepEqual(
				(await storedServingReports(harness.clients.migration)).map(({ code }) => code),
				['resourceRefused'],
			);
		});
	});

	test('spends an assertion before reading anything else it carries, so one refused for its body is spent too', async (context) => {
		await withReports(context, async (harness) => {
			const application = clinical(harness);
			const assertion = await reportAssertionFor(application);

			const unreadable = await putServingReport(harness.url, {
				application,
				assertion,
				body: '{"code":',
				externalId: RESOURCES.a1,
			});
			const again = await putServingReport(harness.url, {
				application,
				assertion,
				externalId: RESOURCES.a1,
				report: { code: 'resourceRefused' },
			});

			assert.deepEqual([unreadable.status, again.status], [400, 401]);
		});
	});

	test('refuses a report assertion on the exchange and the revocation channel, and a channel assertion on the report routes', async (context) => {
		await withReports(context, async (harness) => {
			const application = clinical(harness);
			const report = await reportAssertionFor(application);
			const signedForChannel = await reportAssertionFor(application, { typ: 'usher-channel+jwt' });

			const exchanged = await Promise.all(
				[report, signedForChannel].map((assertion) => exchange(harness.url, { application, assertion })),
			);
			const polled = await Promise.all(
				[report, signedForChannel].map((assertion) => poll(harness.url, { application, assertion })),
			);
			const streamed = await fetch(new URL('notices/stream', harness.url), {
				headers: { accept: 'text/event-stream', authorization: `Bearer ${report}` },
			});
			const channel = await putServingReport(harness.url, {
				application,
				assertion: await freshAssertion(application),
				externalId: RESOURCES.a1,
				report: { code: 'resourceRefused' },
			});
			await streamed.body?.cancel();

			assert.deepEqual(
				[...exchanged, ...polled].map(({ status }) => status),
				[401, 401, 401, 401],
			);
			assert.equal(streamed.status, 401);
			assert.equal(channel.status, 401);
		});
	});

	test('answers 404 resourceNotServed, one answer alike, for a resource the application does not serve and one that does not exist', async (context) => {
		await withReports(context, async (harness) => {
			const application = environmental(harness);

			const notServed = await putServingReport(harness.url, {
				application,
				externalId: RESOURCES.b2,
				report: { code: 'resourceRefused' },
			});
			const absent = await putServingReport(harness.url, {
				application,
				externalId: ABSENT,
				report: { code: 'resourceRefused' },
			});
			const clearingNotServed = await deleteServingReport(harness.url, { application, externalId: RESOURCES.b2 });
			const clearingAbsent = await deleteServingReport(harness.url, { application, externalId: ABSENT });

			[notServed, absent, clearingNotServed, clearingAbsent].forEach((answer) => {
				assert.equal(answer.status, 404);
				assert.equal(codeOf(answer), SERVING_REPORT_PROBLEM_CODES.notServed);
			});
			assert.equal(notServed.body, absent.body);
			assert.equal(clearingNotServed.body, clearingAbsent.body);
			assert.deepEqual(await storedServingReports(harness.clients.migration), []);
		});
	});

	test('refuses a body of the wrong shape 400 unreadableBody, as the Management API reads one, never repeating what it sent', async (context) => {
		await withReports(context, async (harness) => {
			const application = clinical(harness);
			const bodies = [
				['not JSON', '{"code":'],
				['an array', '["resourceRefused"]'],
				['a member twice', '{"code":"resourceRefused","code":"submissionsClosed"}'],
				['a __proto__ member', '{"code":"resourceRefused","__proto__":{}}'],
				['no code', '{"detail":"SONG refused it"}'],
				['an unknown member', '{"code":"resourceRefused","reason":"secret-marker"}'],
				['a code that is no string', '{"code":7}'],
				['a detail that is no string', '{"code":"resourceRefused","detail":["secret-marker"]}'],
				['no body', ''],
			] as const;

			const answers = await Promise.all(
				bodies.map(async ([label, body]) => ({
					answer: await putServingReport(harness.url, {
						application,
						body,
						externalId: RESOURCES.a1,
						headers: body === '' ? { 'content-type': 'application/json' } : {},
					}),
					label,
				})),
			);

			answers.forEach(({ answer, label }) => {
				assert.equal(answer.status, 400, label);
				assert.equal(codeOf(answer), SERVING_REPORT_PROBLEM_CODES.unreadableBody, label);
				assert.equal(answer.body.includes('secret-marker'), false, label);
			});
			const wrongType = await putServingReport(harness.url, {
				application,
				body: '{"code":"resourceRefused"}',
				externalId: RESOURCES.a1,
				headers: { 'content-type': 'text/plain' },
			});
			const withBody = await deleteServingReport(harness.url, {
				application,
				body: '{"code":"resourceRefused"}',
				externalId: RESOURCES.a1,
			});
			assert.equal(wrongType.status, 415);
			assert.equal(withBody.status, 400);
			assert.deepEqual(await storedServingReports(harness.clients.migration), []);
		});
	});

	test('refuses a code breaking its rule 422 servingReportCode, and accepts a code of the longest length', async (context) => {
		await withReports(context, async (harness) => {
			const application = clinical(harness);
			const refused = [
				'ResourceRefused',
				'a'.repeat(SERVING_REPORT_LIMITS.codeLength + 1),
				'',
				'resource-refused',
				'resource_refused',
				'1resource',
				'resource refused',
				'résource',
			];

			const answers = await Promise.all(
				refused.map((code) =>
					putServingReport(harness.url, { application, externalId: RESOURCES.a1, report: { code } }),
				),
			);
			const longest = await putServingReport(harness.url, {
				application,
				externalId: RESOURCES.a1,
				report: { code: `a${'B1'.repeat(31)}c` },
			});

			answers.forEach((answer, index) => {
				assert.equal(answer.status, 422, refused[index]);
				assert.equal(codeOf(answer), SERVING_REPORT_PROBLEM_CODES.code, refused[index]);
				assert.equal(
					refused[index] !== undefined && refused[index].length > 3 && answer.body.includes(refused[index]),
					false,
					'the answer repeats nothing sent',
				);
			});
			assert.equal(longest.status, 204);
		});
	});

	test('refuses a detail breaking its rule 422 servingReportDetail, counting code points once and refusing text not in normalization form C', async (context) => {
		await withReports(context, async (harness) => {
			const application = clinical(harness);
			const limit = SERVING_REPORT_LIMITS.detailCodePoints;
			const refused: readonly [string, string][] = [
				['257 code points', 'x'.repeat(limit + 1)],
				['257 astral code points', '\u{1F600}'.repeat(limit + 1)],
				['not in NFC', 'café'],
				['a bell', 'refused\u0007'],
				['a line break', 'refused\nrefused'],
				['a C1 control', 'refused\u0085'],
				['a delete', 'refused\u007f'],
				['an unpaired surrogate', 'refused\ud800'],
			];

			const answers = await Promise.all(
				refused.map(([, detail]) =>
					putServingReport(harness.url, {
						application,
						externalId: RESOURCES.a1,
						report: { code: 'resourceRefused', detail },
					}),
				),
			);
			const accepted = await Promise.all(
				['x'.repeat(limit), '\u{1F600}'.repeat(limit), 'café', ''].map((detail) =>
					putServingReport(harness.url, {
						application,
						externalId: RESOURCES.a1,
						report: { code: 'resourceRefused', detail },
					}),
				),
			);

			answers.forEach((answer, index) => {
				assert.equal(answer.status, 422, refused[index]?.[0]);
				assert.equal(codeOf(answer), SERVING_REPORT_PROBLEM_CODES.detail, refused[index]?.[0]);
			});
			assert.deepEqual(
				accepted.map(({ status }) => status),
				[204, 204, 204, 204],
			);
		});
	});

	test('stores a detail of 256 astral characters as sent', async (context) => {
		await withReports(context, async (harness) => {
			const detail = '\u{1F600}'.repeat(SERVING_REPORT_LIMITS.detailCodePoints);

			const answer = await putServingReport(harness.url, {
				application: clinical(harness),
				externalId: RESOURCES.a1,
				report: { code: 'resourceRefused', detail },
			});

			assert.equal(answer.status, 204);
			assert.equal((await storedServingReports(harness.clients.migration))[0]?.detail, detail);
			const reader = await readResourceView(await administratorCaller(harness), RESOURCES.a1);
			assert.deepEqual(
				reportRecords(reader).map((report) => report['detail']),
				[detail],
			);
		});
	});
});

suite("the serving reports' admission, in the store", () => {
	test("refuses an application's reports over its share 503 admissionShareExceeded with Retry-After while the exchange pool is contended, as the exchange does, and still admits another application's report within its share", async (context) => {
		await withReports(
			context,
			async (harness) => {
				const { migration } = harness.clients;
				const search = clinical(harness);
				const beside = environmental(harness);

				const during = await whileHolding(harness.database, POLICY_TABLES.auditLog, async () => {
					// The share of the first application, then the connection lent past it.
					const filling = [1, 2].map((index) =>
						putServingReport(harness.url, {
							application: search,
							externalId: RESOURCES.a1,
							report: { code: `filling${index}` },
						}),
					);
					const filled = await untilBlocked(migration, Promise.all(filling), { count: 2 });
					const overShare = await putServingReport(harness.url, {
						application: search,
						externalId: RESOURCES.a1,
						report: { code: 'overShare' },
					});
					const besideAnswer = putServingReport(harness.url, {
						application: beside,
						externalId: RESOURCES.a1,
						report: { code: 'besideTheFlood' },
					});
					return { besideAnswer, filled, filling, overShare };
				});
				const [filled, besideAnswer] = await Promise.all([Promise.all(during.filling), during.besideAnswer]);

				assert.equal(during.filled, true, 'the pool held, each place taken');
				assert.equal(during.overShare.status, 503);
				assert.equal(codeOf(during.overShare), SERVING_REPORT_PROBLEM_CODES.admissionShareExceeded);
				assert.equal(during.overShare.headers.get('retry-after'), '1');
				assert.deepEqual(
					filled.map(({ status }) => status),
					[204, 204],
				);
				assert.equal(besideAnswer.status, 204);
				const stored = await storedServingReports(migration);
				assert.deepEqual(
					stored.filter(({ applicationId }) => applicationId === beside.id).map(({ code }) => code),
					['besideTheFlood'],
				);
				assert.equal(stored.filter(({ applicationId }) => applicationId === search.id).length, 1);
			},
			{ databaseExchangeConnections: 2, storeTimeoutMilliseconds: 15_000 },
		);
	});
});

suite("the serving reports' reach, in the store", () => {
	test("removes an application's report when it stops serving the resource, and keeps a retired resource's reports for an administrator", async (context) => {
		await withReports(context, async (harness) => {
			const administrator = await administratorCaller(harness);
			const application = clinical(harness);
			await putServingReport(harness.url, {
				application,
				externalId: RESOURCES.a1,
				report: { code: 'resourceRefused' },
			});
			await putServingReport(harness.url, {
				application,
				externalId: RESOURCES.b2,
				report: { code: 'submissionsClosed' },
			});
			await putServingReport(harness.url, {
				application: environmental(harness),
				externalId: RESOURCES.a1,
				report: { code: 'resourceRefused' },
			});

			assertSucceeded(await stopServingResource(administrator, RESOURCES.a1, application.id), 'stopping serving');
			const afterStopping = await storedServingReports(harness.clients.migration);
			assertSucceeded(await retireResource(administrator, RESOURCES.b2), 'retiring STUDY-B2');
			const retired = await readResourceView(administrator, RESOURCES.b2);
			const afterRetiring = await storedServingReports(harness.clients.migration);

			assert.deepEqual(
				afterStopping
					.map(({ applicationId, code, resourceExternalId }) => [applicationId, resourceExternalId, code])
					.toSorted(),
				[
					[application.id, RESOURCES.b2, 'submissionsClosed'],
					[environmental(harness).id, RESOURCES.a1, 'resourceRefused'],
				].toSorted(),
			);
			assert.equal(afterRetiring.length, 2, 'retiring a resource keeps its reports');
			assert.equal(retired.retired, true);
			assert.deepEqual(
				reportRecords(retired).map((report) => [report['applicationId'], report['code']]),
				[[application.id, 'submissionsClosed']],
			);
			const afterServing = await serveResource(administrator, RESOURCES.a1, application.id);
			assertSucceeded(afterServing, 'serving again');
			assert.equal(
				(await storedServingReports(harness.clients.migration)).some(
					({ applicationId, resourceExternalId }) =>
						applicationId === application.id && resourceExternalId === RESOURCES.a1,
				),
				false,
				'serving again brings no report back',
			);
			const refused = await putServingReport(harness.url, {
				application,
				externalId: RESOURCES.b2,
				report: { code: 'resourceRefused' },
			});
			assert.equal(refused.status, 404, 'a retired resource is served by no application');
		});
	});

	test("shows an administrator and a counted owner each resource's reports, by application id, with a null detail where none was sent, and a viewer none", async (context) => {
		const directory = await startDirectory({ accounts: ACCOUNTS });
		cleanupFor(context).defer(() => directory.stop());
		await withHarness(
			{ configuration: directory.configuration, fixture: FIXTURE },
			async (harness) => {
				const search = clinical(harness);
				const beside = environmental(harness);
				await putServingReport(harness.url, {
					application: search,
					externalId: RESOURCES.a1,
					report: { code: 'resourceRefused', detail: 'SONG refused it' },
				});
				await putServingReport(harness.url, {
					application: beside,
					externalId: RESOURCES.a1,
					report: { code: 'submissionsClosed' },
				});
				const expected = [
					{ applicationId: search.id, code: 'resourceRefused', detail: 'SONG refused it' },
					{ applicationId: beside.id, code: 'submissionsClosed', detail: null },
				].toSorted((first, second) => first.applicationId.localeCompare(second.applicationId));
				const reportsOf = (view: { servingReports: unknown }): unknown =>
					Array.isArray(view.servingReports)
						? view.servingReports.map((report: unknown) =>
								isRecord(report)
									? {
											applicationId: report['applicationId'],
											code: report['code'],
											detail: report['detail'],
											reportedAt:
												typeof report['reportedAt'] === 'string' &&
												/Z$/u.test(report['reportedAt']),
										}
									: report,
							)
						: view.servingReports;
				const withInstants = expected.map((report) => ({ ...report, reportedAt: true }));

				const administrator = await administratorCaller(harness);
				const owner = await personCaller(harness, CAST.owner);
				const viewer = await personCaller(harness, CAST.holder);
				const readByAdministrator = await readResourceView(administrator, RESOURCES.a1);
				const readByOwner = await readResourceView(owner, RESOURCES.a1);
				const readByViewerResponse = await readResource(viewer, RESOURCES.a1);
				const listedByAdministrator = listedResource(await listResources(administrator), RESOURCES.a1);
				const listedByOwner = listedResource(await listResources(owner), RESOURCES.a1);
				const unreported = await readResourceView(administrator, RESOURCES.o1);
				const [first] = (await storedServingReports(harness.clients.migration)).toSorted((a, b) =>
					a.applicationId.localeCompare(b.applicationId),
				);

				assert.deepEqual(reportsOf(readByAdministrator), withInstants);
				assert.deepEqual(reportsOf(readByOwner), withInstants);
				assert.deepEqual(reportsOf(listedByAdministrator), withInstants);
				assert.deepEqual(reportsOf(listedByOwner), withInstants);
				assert.deepEqual(unreported.servingReports, []);
				assert.equal(readByViewerResponse.status, 200);
				assert.equal(
					Object.hasOwn(bodyObjectOf(readByViewerResponse, 'the viewer read'), 'servingReports'),
					false,
					"a viewer's read carries no serving reports",
				);
				assert.ok(first !== undefined);
				const reportedAt = reportRecords(readByAdministrator).find(
					(report) => report['applicationId'] === first.applicationId,
				)?.['reportedAt'];
				assert.equal(reportedAt, first.reportedAt.toISOString());
			},
			context,
		);
	});
});

suite("the serving reports' life with a resource, in the store", () => {
	test('waits for a retirement in progress on the resource and then answers 404, writing nothing, rather than reporting on a resource the application has left', async (context) => {
		await withReports(context, async (harness) => {
			const application = clinical(harness);
			const session = await harness.database.connect('migration');
			cleanupFor(context).defer(() => session.end());
			const resourceId = seededId(harness.seeded.resources, RESOURCES.b2);
			const retiredBy = seededId(harness.seeded.users, 'administrator');
			const { applicationResources, grants, resources } = POLICY_TABLES;

			// The retirement's own steps, as the Controller takes them: the resource row held for update, the
			// served sets emptied, its grants ended, the resource marked retired, all committed together.
			const retirement = await inTransactionAs(session, SYSTEM_ACTOR, async () => {
				await session.query(`SELECT 1 FROM ${qualified(resources)} WHERE id = $1 FOR UPDATE`, [resourceId]);
				const reporting = putServingReport(harness.url, {
					application,
					externalId: RESOURCES.b2,
					report: { code: 'resourceRefused' },
				});
				const waiting = await untilBlocked(harness.clients.migration, reporting);
				const answeredWhileHeld = await Promise.race([
					reporting.then(() => true),
					delay(300).then(() => false),
				]);
				const rowsWhileHeld = await storedServingReports(harness.clients.migration);
				await session.query(`DELETE FROM ${qualified(applicationResources)} WHERE resource_id = $1`, [
					resourceId,
				]);
				await session.query(
					`UPDATE ${qualified(grants)} SET revoked_at = now(), revoked_by = $2 WHERE resource_id = $1 AND revoked_at IS NULL`,
					[resourceId, retiredBy],
				);
				await session.query(
					`UPDATE ${qualified(resources)} SET retired_at = now(), retired_by = $2 WHERE id = $1`,
					[resourceId, retiredBy],
				);
				return { answeredWhileHeld, reporting, rowsWhileHeld, waiting };
			});
			const answer = await retirement.reporting;

			assert.equal(retirement.waiting, true, 'the report waits on a lock held by the retirement');
			assert.equal(retirement.answeredWhileHeld, false, 'and is unanswered while the retirement is open');
			assert.deepEqual(retirement.rowsWhileHeld, []);
			assert.equal(answer.status, 404);
			assert.equal(codeOf(answer), SERVING_REPORT_PROBLEM_CODES.notServed);
			assert.deepEqual(await storedServingReports(harness.clients.migration), []);
			assert.deepEqual(await reportEvents(harness), []);
		});
	});

	test("removes a deleted registration's reports with it", async (context) => {
		await withReports(context, async (harness) => {
			const administrator = await administratorCaller(harness);
			const application = clinical(harness);
			assertSucceeded(
				await registerResource(administrator, registration('STUDY-N1', { applications: [application.id] })),
				'registering STUDY-N1',
			);
			const reported = await putServingReport(harness.url, {
				application,
				externalId: 'STUDY-N1',
				report: { code: 'resourceRefused' },
			});
			const held = await storedServingReports(harness.clients.migration);

			assertSucceeded(await deleteResource(administrator, 'STUDY-N1'), 'deleting STUDY-N1');

			assert.equal(reported.status, 204);
			assert.equal(held.length, 1);
			assert.deepEqual(await storedServingReports(harness.clients.migration), []);
		});
	});

	test("keeps a retired resource's report for an administrator once the resource is restored, and lets the application clear it once an administrator adds it back to the served set", async (context) => {
		await withReports(context, async (harness) => {
			const administrator = await administratorCaller(harness);
			const application = clinical(harness);
			await putServingReport(harness.url, {
				application,
				externalId: RESOURCES.b2,
				report: { code: 'submissionsClosed' },
			});
			assertSucceeded(await retireResource(administrator, RESOURCES.b2), 'retiring STUDY-B2');
			const whileRetired = await deleteServingReport(harness.url, { application, externalId: RESOURCES.b2 });
			// No operation restores a retirement yet, so the store is put back as a restoration would leave it.
			const { resources } = POLICY_TABLES;
			await inTransactionAs(harness.clients.migration, SYSTEM_ACTOR, () =>
				harness.clients.migration.query(
					`UPDATE ${qualified(resources)} SET retired_at = NULL, retired_by = NULL WHERE id = $1`,
					[seededId(harness.seeded.resources, RESOURCES.b2)],
				),
			);
			const restored = await readResourceView(administrator, RESOURCES.b2);
			const beforeServing = await deleteServingReport(harness.url, { application, externalId: RESOURCES.b2 });
			assertSucceeded(await serveResource(administrator, RESOURCES.b2, application.id), 'serving STUDY-B2 again');
			const cleared = await deleteServingReport(harness.url, { application, externalId: RESOURCES.b2 });

			assert.equal(whileRetired.status, 404, 'the application cannot clear it while the resource is retired');
			assert.equal(restored.retired, false);
			assert.deepEqual(
				reportRecords(restored).map((report) => [report['applicationId'], report['code']]),
				[[application.id, 'submissionsClosed']],
				'the old report is still shown to an administrator',
			);
			assert.equal(
				beforeServing.status,
				404,
				'a restored resource is not served by the application until it is added back',
			);
			assert.equal(cleared.status, 204);
			assert.deepEqual(await storedServingReports(harness.clients.migration), []);
			assert.deepEqual(
				(await reportEvents(harness)).map(({ data }) => [data['change'], data['code']]),
				[
					['reported', 'submissionsClosed'],
					['cleared', 'submissionsClosed'],
				],
			);
		});
	});
});

suite("the serving reports' answers and logs, in the store", () => {
	test('answers a resource not served and one that does not exist alike down to the headers', async (context) => {
		await withReports(context, async (harness) => {
			const application = environmental(harness);

			const [notServedPut, notServedDelete, absentPut, absentDelete] = await Promise.all(
				[RESOURCES.b2, ABSENT].flatMap((externalId) => [
					putServingReport(harness.url, { application, externalId, report: { code: 'resourceRefused' } }),
					deleteServingReport(harness.url, { application, externalId }),
				]),
			);

			assert.ok(notServedPut && notServedDelete && absentPut && absentDelete);
			assert.deepEqual(comparableWireRefusal(notServedPut), comparableWireRefusal(absentPut));
			assert.deepEqual(comparableWireRefusal(notServedDelete), comparableWireRefusal(absentDelete));
			assert.deepEqual(
				[notServedPut, notServedDelete, absentPut, absentDelete].map(({ status }) => status),
				[404, 404, 404, 404],
			);
		});
	});

	test('refuses an externalId holding a NUL as unstorable text before the store is touched, leaving the assertion unspent', async (context) => {
		await withReports(context, async (harness) => {
			const application = clinical(harness);
			const assertion = await reportAssertionFor(application);
			const { usedChannelAssertions } = POLICY_TABLES;
			const used = async (): Promise<number> =>
				Number(
					(
						await harness.clients.migration.query<{ count: string }>(
							`SELECT count(*) FROM ${qualified(usedChannelAssertions)}`,
						)
					).rows[0]?.count,
				);
			const usedBefore = await used();
			const auditBefore = (await auditRows(harness.clients.migration)).length;

			const refused = await putServingReport(harness.url, {
				application,
				assertion,
				externalId: `${RESOURCES.a1}\u0000`,
				report: { code: 'resourceRefused' },
			});

			assert.equal(refused.status, 400);
			assert.equal(codeOf(refused), 'unrepresentableText');
			assert.equal(await used(), usedBefore, 'no assertion was recorded');
			assert.equal((await auditRows(harness.clients.migration)).length, auditBefore, 'no event was recorded');
			assert.deepEqual(await storedServingReports(harness.clients.migration), []);
			const spent = await putServingReport(harness.url, {
				application,
				assertion,
				externalId: RESOURCES.a1,
				report: { code: 'resourceRefused' },
			});
			assert.equal(spent.status, 204, 'the assertion was left unspent');
		});
	});

	test('writes no log line carrying a detail, and none carrying a code where its event does not, for a report, a clearing and each refusal', async (context) => {
		await withReports(context, async (harness) => {
			const log = captureLog();
			await harness.restart({ logStream: log.stream });
			const application = clinical(harness);
			const detail = 'SECRET-DETAIL-MARK';

			const answers = [
				await putServingReport(harness.url, {
					application,
					externalId: RESOURCES.a1,
					report: { code: 'reportedCodeMark', detail },
				}),
				await deleteServingReport(harness.url, { application, externalId: RESOURCES.a1 }),
				await putServingReport(harness.url, {
					application,
					externalId: RESOURCES.a1,
					report: { code: 'BadCodeMark', detail },
				}),
				await putServingReport(harness.url, {
					application,
					externalId: RESOURCES.a1,
					report: { code: 'goodCodeMark', detail: `${detail}\u0007` },
				}),
				await putServingReport(harness.url, {
					application,
					externalId: ABSENT,
					report: { code: 'unservedCodeMark', detail },
				}),
				await putServingReport(harness.url, {
					application,
					assertion: await reportAssertionFor(application, { key: randomBytes(32) }),
					externalId: RESOURCES.a1,
					report: { code: 'unsignedCodeMark', detail },
				}),
				await putServingReport(harness.url, {
					application,
					assertion: await reportAssertionFor(application, { now: Date.now() - 120_000 }),
					externalId: RESOURCES.a1,
					report: { code: 'expiredCodeMark', detail },
				}),
				await putServingReport(harness.url, {
					application,
					body: `{"code":"malformedCodeMark","detail":"${detail}"`,
					externalId: RESOURCES.a1,
				}),
			];
			await harness.stopController();

			assert.deepEqual(
				answers.map(({ status }) => status),
				[204, 204, 422, 422, 404, 401, 401, 400],
			);
			const lines = log.lines();
			assert.ok(lines.length > 0);
			assert.deepEqual(
				lines.filter((line) => line.includes(detail)),
				[],
				'no line carries a detail',
			);
			const carryingCode = lines.filter((line) => /CodeMark/iu.test(line));
			assert.deepEqual(
				carryingCode.map((line) => {
					const event: unknown = JSON.parse(line);
					return isRecord(event) ? event['type'] : undefined;
				}),
				[
					emittedType(AUDIT_EVENT_TYPES.resourceServingReport),
					emittedType(AUDIT_EVENT_TYPES.resourceServingReport),
				],
				'only the two events of the report and the clearing carry a code',
			);
		});
	});
});

suite("a refused assertion's kind, in the store", () => {
	test('records a refused report assertion as servingReport and a refused channel assertion as channel, and counts each under its own kind', async (context) => {
		await withReports(context, async (harness) => {
			const application = clinical(harness);
			const expired = Date.now() - 120_000;
			const { channelAssertionKey } = await importApplicationKey(application.key);
			const staleChannel = await createChannelAssertion({
				application: application.id,
				assertionKey: channelAssertionKey,
				wallClock: { now: () => expired },
			})();

			const refusals = [
				await putServingReport(harness.url, {
					application,
					assertion: await reportAssertionFor(application, { now: expired }),
					externalId: RESOURCES.a1,
					report: { code: 'resourceRefused' },
				}),
				await exchange(harness.url, { application, assertion: staleChannel }),
				await putServingReport(harness.url, {
					application,
					assertion: await reportAssertionFor(application, { key: randomBytes(32) }),
					externalId: RESOURCES.a1,
					report: { code: 'resourceRefused' },
				}),
				await exchange(harness.url, { application, assertion: 'unreadable' }),
			];
			const rejectionRows = async () =>
				(await auditRows(harness.clients.migration)).filter(
					(row) => row.type === emittedType(AUDIT_EVENT_TYPES.channelAssertionRejection),
				);
			const recorded = await eventually(async () => (await rejectionRows()).length >= 2, 10_000);
			await harness.stopController();
			const tallies = (await auditRows(harness.clients.migration)).filter(
				(row) => row.type === emittedType(AUDIT_EVENT_TYPES.channelAssertionRejectionTally),
			);

			assert.deepEqual(
				refusals.map(({ status }) => status),
				[401, 401, 401, 401],
			);
			assert.equal(recorded, true);
			assert.deepEqual(
				(await rejectionRows()).map((row) => [dataOf(row)['assertion'], dataOf(row)['reason']]).toSorted(),
				[
					['channel', 'expiredAssertion'],
					['servingReport', 'expiredAssertion'],
				],
			);
			assert.deepEqual(
				tallies
					.map((row) => [dataOf(row)['assertion'], dataOf(row)['reason'], dataOf(row)['count']])
					.toSorted(),
				[
					['channel', 'unreadableAssertion', 1],
					['servingReport', 'invalidSignature', 1],
				],
			);
		});
	});
});

suite('a process holding only the serving report subkey, in the store', () => {
	test("reports and clears through the Bridge's reporter, derived from the key by the Bridge's own helper, and the subkey mints no assertion the exchange or the channel accepts", async (context) => {
		await withReports(context, async (harness) => {
			const application = clinical(harness);
			const reportKey = servingReportKeyOf(application.key);
			const reporter = createServingReporter({
				applicationId: application.id,
				controllerUrl: harness.url,
				reportKey,
			});

			const reported = await reporter.reportServing(RESOURCES.a1, {
				code: 'resourceRefused',
				detail: 'SONG refused it',
			});
			const rows = await storedServingReports(harness.clients.migration);
			const missing = await reporter.reportServing(ABSENT, { code: 'resourceRefused' });
			const invalid = await reporter.reportServing(RESOURCES.a1, { code: 'Refused' });
			const cleared = await reporter.clearServingReport(RESOURCES.a1);
			const stranger = await createServingReporter({
				applicationId: application.id,
				controllerUrl: harness.url,
				reportKey: servingReportKeyOf(environmental(harness).key),
			}).clearServingReport(RESOURCES.a1);
			const asChannel = await reportAssertionFor(application, { typ: 'usher-channel+jwt' });
			const exchanged = await exchange(harness.url, { application, assertion: asChannel });
			const polled = await poll(harness.url, { application, assertion: asChannel });

			assert.deepEqual(Buffer.from(reportKey, 'base64url'), reportSubkeyBytes(application));
			assert.deepEqual(reported, { kind: 'succeeded' });
			assert.deepEqual(
				rows.map(({ code, detail }) => [code, detail]),
				[['resourceRefused', 'SONG refused it']],
			);
			assert.deepEqual(missing, { kind: 'notServed' });
			assert.deepEqual(invalid, { kind: 'refused', problem: 'servingReportCode' });
			assert.deepEqual(cleared, { kind: 'succeeded' });
			assert.deepEqual(await storedServingReports(harness.clients.migration), []);
			assert.deepEqual(stranger, { cause: 'assertionRefused', kind: 'failed' });
			assert.deepEqual([exchanged.status, polled.status], [401, 401]);
		});
	});
});
