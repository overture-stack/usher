import { describe, expect, it } from 'vitest';

import { managementPath } from './managementPath.js';

describe('managementPath', () => {
	it("fills a contract path's parameter with its value", () => {
		expect(managementPath('/admin/resources/{externalId}/grants', { externalId: 'STUDY-A1' })).toBe(
			'/admin/resources/STUDY-A1/grants',
		);
	});

	it('percent-encodes a value holding a slash, so it stays one segment', () => {
		expect(managementPath('/admin/resources/{externalId}/grants', { externalId: 'STUDY/A1' })).toBe(
			'/admin/resources/STUDY%2FA1/grants',
		);
	});

	it('percent-encodes an email address, its plus sign and at sign included', () => {
		expect(managementPath('/admin/grants/{grantId}', { grantId: 'ana+lab@example.org' })).toBe(
			'/admin/grants/ana%2Blab%40example.org',
		);
	});

	it('percent-encodes a value holding a query or fragment marker, so the path ends where the contract says', () => {
		expect(managementPath('/admin/resources/{externalId}/grants', { externalId: 'A?b=1#c' })).toBe(
			'/admin/resources/A%3Fb%3D1%23c/grants',
		);
	});

	it('fills every parameter of a path naming several', () => {
		expect(managementPath('/admin/{first}/x/{second}', { first: 'a b', second: 'c&d' })).toBe(
			'/admin/a%20b/x/c%26d',
		);
	});

	it('refuses a path naming a parameter it was given no value for', () => {
		expect(() => managementPath('/admin/grants/{grantId}', {})).toThrow('grantId');
	});
});
