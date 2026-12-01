import { describe, expect, it } from 'vitest';

import type { ManagementResponse } from './hostInterface.js';
import { outcomeOf } from './outcomeOf.js';

const STEP_UP_HEADER = 'Bearer error="insufficient_user_authentication", acr_values="gold", max_age=300';

const response = (
	status: number,
	body: unknown,
	headers: Readonly<Record<string, string>> = {},
): ManagementResponse => ({
	body,
	header: (name) =>
		Object.entries(headers).find(([headerName]) => headerName.toLowerCase() === name.toLowerCase())?.[1] ?? null,
	status,
});

describe('outcomeOf', () => {
	it('answers a 2XX with its body', () => {
		const answer = response(200, { resources: [] });

		expect(outcomeOf(answer)).toEqual({ body: { resources: [] }, kind: 'answered', status: 200 });
	});

	it('answers a 204 with no body', () => {
		expect(outcomeOf(response(204, undefined))).toEqual({ body: undefined, kind: 'answered', status: 204 });
	});

	it("reads a step-up from a 401's challenge, whatever its body's code", () => {
		const answer = response(401, { code: 'somethingElse' }, { 'WWW-Authenticate': STEP_UP_HEADER });

		expect(outcomeOf(answer)).toEqual({ challenge: { acrValues: 'gold', maxAgeSeconds: 300 }, kind: 'stepUp' });
	});

	it("reads signed out from Usher's credentialRefused, keeping the answer for the host", () => {
		const answer = response(401, { code: 'credentialRefused' }, { 'WWW-Authenticate': 'Bearer' });

		expect(outcomeOf(answer)).toEqual({ kind: 'signedOut', response: answer });
	});

	it("reads signed out from a host's own 401 carrying no challenge", () => {
		const answer = response(401, { error: 'session_ended' });

		expect(outcomeOf(answer)).toEqual({ kind: 'signedOut', response: answer });
	});

	it("reads a step-up it cannot handle from Usher's stepUpRequired whose challenge cannot be read, never signed out", () => {
		const answer = response(
			401,
			{ code: 'stepUpRequired' },
			{ 'WWW-Authenticate': 'Bearer error="insufficient_user_authentication"' },
		);

		expect(outcomeOf(answer)).toEqual({ kind: 'stepUpUnreadable' });
	});

	it("reads a refusal's code from its problem details", () => {
		expect(outcomeOf(response(403, { code: 'noAuthorityOnResource', detail: 'not shown' }))).toEqual({
			code: 'noAuthorityOnResource',
			kind: 'refused',
			status: 403,
		});
	});

	it('reads a refusal with no readable code as one with no code, never showing its body', () => {
		expect(outcomeOf(response(502, '<html>Bad gateway</html>'))).toEqual({
			code: undefined,
			kind: 'refused',
			status: 502,
		});
		expect(outcomeOf(response(409, { code: 42 }))).toEqual({ code: undefined, kind: 'refused', status: 409 });
	});

	it("reads a 503's Retry-After in whole seconds, and none from a date or a bad value", () => {
		expect(outcomeOf(response(503, { code: 'storeUnavailable' }, { 'Retry-After': '30' }))).toEqual({
			code: 'storeUnavailable',
			kind: 'refused',
			retryAfterSeconds: 30,
			status: 503,
		});
		expect(outcomeOf(response(503, { code: 'storeUnavailable' }, { 'Retry-After': 'soon' }))).toEqual({
			code: 'storeUnavailable',
			kind: 'refused',
			status: 503,
		});
	});
});
