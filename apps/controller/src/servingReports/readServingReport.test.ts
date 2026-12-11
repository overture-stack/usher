import assert from 'node:assert/strict';
import { suite, test } from 'node:test';

import { readServingReport } from './readServingReport.js';

const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text);

const JSON_TYPE = 'application/json';

const outcomeOf = (text: string | undefined, contentType: string | undefined = JSON_TYPE): string => {
	const reading = readServingReport(text === undefined ? undefined : bytesOf(text), contentType);
	return reading.kind === 'read'
		? `read ${JSON.stringify(reading.report)}`
		: `${reading.problem.status} ${reading.problem.code}`;
};

suite("a serving report's body", () => {
	test('reads a code, and a detail where there is one, the detail null when none is sent', () => {
		assert.equal(outcomeOf('{"code":"resourceRefused"}'), 'read {"code":"resourceRefused","detail":null}');
		assert.equal(
			outcomeOf('{"code":"resourceRefused","detail":"SONG refused it"}'),
			'read {"code":"resourceRefused","detail":"SONG refused it"}',
		);
	});

	test('refuses the shape a body must not have 400, the rule naming the members it takes and never one sent', () => {
		assert.deepEqual(
			[
				undefined,
				'',
				'{',
				'[]',
				'"resourceRefused"',
				'{"detail":"x"}',
				'{"code":"resourceRefused","other":1}',
				'{"code":1}',
				'{"code":"resourceRefused","detail":null}',
				'{"code":"a","code":"b"}',
				'{"code":"a","__proto__":{}}',
			].map((text) => outcomeOf(text)),
			Array.from({ length: 11 }, () => '400 unreadableBody'),
		);
	});

	test('refuses a body in another media type 415', () => {
		assert.equal(outcomeOf('{"code":"resourceRefused"}', 'text/plain'), '415 unsupportedMediaType');
		assert.equal(
			(() => {
				const reading = readServingReport(bytesOf('{"code":"resourceRefused"}'), undefined);
				return reading.kind === 'refused' ? reading.problem.status : reading.kind;
			})(),
			415,
		);
	});

	test('refuses a code breaking its rule 422, judged before the detail, and a detail breaking its rule 422', () => {
		assert.equal(outcomeOf('{"code":"Resource","detail":"a\\u0007"}'), '422 servingReportCode');
		assert.equal(outcomeOf('{"code":"resourceRefused","detail":"a\\u0007"}'), '422 servingReportDetail');
		assert.equal(outcomeOf(`{"code":"resourceRefused","detail":"${'x'.repeat(257)}"}`), '422 servingReportDetail');
	});

	test('never repeats a value it was sent in a refusal', () => {
		const reading = readServingReport(bytesOf('{"code":"Secret-marker","detail":"another-marker"}'), JSON_TYPE);

		assert.equal(reading.kind, 'refused');
		assert.equal(
			reading.kind === 'refused' ? JSON.stringify(reading.problem).includes('marker') : undefined,
			false,
		);
	});
});
