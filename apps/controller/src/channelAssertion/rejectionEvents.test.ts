import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { suite, test } from 'node:test';

import { rejectionEvent, rejectionTallyEvent } from './rejectionEvents.js';

suite("a refused assertion's events", () => {
	test("records a verified assertion refused anyway as channelAssertion.rejection, denied, by its reason, its application and the request's address, at warning", () => {
		const applicationId = randomUUID();

		const events = [
			rejectionEvent({
				applicationId,
				assertion: 'channel',
				reason: 'notYetValid',
				sourceIp: '192.0.2.10',
			}),
			rejectionEvent({
				applicationId,
				assertion: 'servingReport',
				reason: 'reusedAssertion',
				sourceIp: '2001:db8::10',
			}),
		];

		assert.deepEqual(events, [
			{
				data: {
					applicationId,
					assertion: 'channel',
					reason: 'notYetValid',
					result: 'denied',
					sourceIp: '192.0.2.10',
				},
				severity: 'warning',
				type: 'channelAssertion.rejection',
			},
			{
				data: {
					applicationId,
					assertion: 'servingReport',
					reason: 'reusedAssertion',
					result: 'denied',
					sourceIp: '2001:db8::10',
				},
				severity: 'warning',
				type: 'channelAssertion.rejection',
			},
		]);
	});

	test('records a count of refusals not recorded one by one as channelAssertion.rejectionTally by its reason and count, naming an application only when one is registered, at warning', () => {
		const applicationId = randomUUID();

		const events = [
			rejectionTallyEvent('noLiveKey', applicationId, 3, 'channel'),
			rejectionTallyEvent('missingAssertion', undefined, 1, 'servingReport'),
			rejectionTallyEvent('expiredAssertion', applicationId, 2, 'channel'),
		];

		assert.deepEqual(events, [
			{
				data: { applicationId, assertion: 'channel', count: 3, reason: 'noLiveKey' },
				severity: 'warning',
				type: 'channelAssertion.rejectionTally',
			},
			{
				data: { assertion: 'servingReport', count: 1, reason: 'missingAssertion' },
				severity: 'warning',
				type: 'channelAssertion.rejectionTally',
			},
			{
				data: { applicationId, assertion: 'channel', count: 2, reason: 'expiredAssertion' },
				severity: 'warning',
				type: 'channelAssertion.rejectionTally',
			},
		]);
	});
});
