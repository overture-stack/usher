import { afterEach, describe, expect, it, vi } from 'vitest';

import { createDraftStore, type DraftStore } from './draftStore.js';
import type { ManagementHost, ManagementRequest, ManagementResponse, StepUpChallenge } from './hostInterface.js';
import { sendRequest, type RequestDraft, type RequestSettings } from './sendRequest.js';

const STEP_UP_HEADER = 'Bearer error="insufficient_user_authentication", acr_values="gold", max_age=300';
const CHALLENGE: StepUpChallenge = { acrValues: 'gold', maxAgeSeconds: 300 };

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

const stepUpAnswer = (): ManagementResponse =>
	response(401, { code: 'stepUpRequired' }, { 'WWW-Authenticate': STEP_UP_HEADER });

// A Storage holding its entries in a Map, as sessionStorage would.
const memoryStorage = (): Storage => {
	const entries = new Map<string, string>();
	return {
		clear: () => entries.clear(),
		getItem: (key) => entries.get(key) ?? null,
		key: (index) => [...entries.keys()][index] ?? null,
		get length() {
			return entries.size;
		},
		removeItem: (key) => {
			entries.delete(key);
		},
		setItem: (key, value) => {
			entries.set(key, value);
		},
	};
};

const draftStoreOver = (storage: Storage): DraftStore =>
	createDraftStore({ now: () => 1_000_000, owner: () => 'owner-a', storage: () => storage });

// Settings whose host answers each request with the next of the given answers.
const settingsWith = (
	answers: readonly (ManagementResponse | Error)[],
	overrides: Partial<ManagementHost> & Partial<Omit<RequestSettings, 'host'>> = {},
): RequestSettings & { requests: ManagementRequest[]; storage: Storage } => {
	const requests: ManagementRequest[] = [];
	const storage = memoryStorage();
	const request = vi.fn(async (sent: ManagementRequest): Promise<ManagementResponse> => {
		const answer = answers[requests.length];
		requests.push(sent);
		if (answer instanceof Error) {
			throw answer;
		}
		if (answer === undefined) {
			throw new Error('the test gave no answer for this request');
		}
		return answer;
	});
	const { confirmStepUp, drafts, ...hostOverrides } = overrides;
	return {
		confirmStepUp: confirmStepUp ?? (async () => true),
		drafts: drafts ?? draftStoreOver(storage),
		host: { request, stepUp: async () => 'completed', ...hostOverrides },
		requests,
		storage,
	};
};

const LIST_RESOURCES: ManagementRequest = { method: 'GET', path: '/admin/resources' };

const REVOKE: ManagementRequest = {
	body: { reason: 'grantedInError' },
	method: 'DELETE',
	path: '/admin/grants/grant-1',
};

const DRAFT = {
	fields: { reason: 'grantedInError' },
	operation: 'revokeGrant',
	screen: 'grants:STUDY-A1',
} satisfies RequestDraft;

afterEach(() => {
	vi.restoreAllMocks();
});

describe('sendRequest', () => {
	it('passes the request to the host as given', async () => {
		const settings = settingsWith([response(200, { resources: [] })]);

		await sendRequest(settings, REVOKE);

		expect(settings.requests).toEqual([REVOKE]);
	});

	it('answers a 2XX with its body and status', async () => {
		const settings = settingsWith([response(200, { resources: [] })]);

		expect(await sendRequest(settings, LIST_RESOURCES)).toEqual({
			body: { resources: [] },
			kind: 'answered',
			status: 200,
		});
	});

	it("gives a refusal's code, status and Retry-After, and starts no step-up", async () => {
		const stepUp = vi.fn(async () => 'completed' as const);
		const settings = settingsWith([response(503, { code: 'storeUnavailable' }, { 'Retry-After': '30' })], {
			stepUp,
		});

		expect(await sendRequest(settings, LIST_RESOURCES)).toEqual({
			code: 'storeUnavailable',
			kind: 'refused',
			retryAfterSeconds: 30,
			status: 503,
		});
		expect(stepUp).not.toHaveBeenCalled();
	});

	it('logs a refusal whose code has no message of its own at debug level, naming only its code and status', async () => {
		const debug = vi.spyOn(console, 'debug').mockImplementation(() => undefined);
		const settings = settingsWith([response(409, { code: 'somethingNew', detail: 'a value sent' })]);

		await sendRequest(settings, REVOKE);

		expect(debug).toHaveBeenCalledWith({
			code: 'somethingNew',
			event: 'usherManagementUi.problemUnrecognized',
			status: 409,
		});
	});

	it('logs a refusal carrying no code it can read', async () => {
		const debug = vi.spyOn(console, 'debug').mockImplementation(() => undefined);
		const settings = settingsWith([response(502, 'Bad Gateway')]);

		await sendRequest(settings, LIST_RESOURCES);

		expect(debug).toHaveBeenCalledWith({
			code: undefined,
			event: 'usherManagementUi.problemUnrecognized',
			status: 502,
		});
	});

	it('logs nothing for a refusal whose code has a message of its own', async () => {
		const debug = vi.spyOn(console, 'debug').mockImplementation(() => undefined);
		const settings = settingsWith([response(409, { code: 'doesNotHold' })]);

		await sendRequest(settings, REVOKE);

		expect(debug).not.toHaveBeenCalled();
	});

	it('answers unreachable when the host gets no answer', async () => {
		const settings = settingsWith([new TypeError('Failed to fetch')]);

		expect(await sendRequest(settings, LIST_RESOURCES)).toEqual({ kind: 'unreachable' });
	});

	it("answers aborted when the request's own signal was aborted", async () => {
		const controller = new AbortController();
		controller.abort();
		const settings = settingsWith([Object.assign(new Error('aborted'), { name: 'AbortError' })]);

		expect(await sendRequest(settings, { ...LIST_RESOURCES, signal: controller.signal })).toEqual({
			kind: 'aborted',
		});
	});

	it("hands a 401 that is no step-up to the host's onSignedOut, as Usher answered it", async () => {
		const answer = response(401, { code: 'credentialRefused' }, { 'WWW-Authenticate': 'Bearer' });
		const onSignedOut = vi.fn();
		const settings = settingsWith([answer], { onSignedOut });

		expect(await sendRequest(settings, LIST_RESOURCES)).toEqual({ handledByHost: true, kind: 'signedOut' });
		expect(onSignedOut).toHaveBeenCalledWith(answer);
	});

	it('answers signed out for the screen to show when the host has no onSignedOut', async () => {
		const settings = settingsWith([response(401, { code: 'credentialRefused' })]);

		expect(await sendRequest(settings, LIST_RESOURCES)).toEqual({ handledByHost: false, kind: 'signedOut' });
	});

	it('answers a step-up it cannot start when the challenge cannot be read, and asks nothing', async () => {
		const confirmStepUp = vi.fn(async () => true);
		const settings = settingsWith([response(401, { code: 'stepUpRequired' }, { 'WWW-Authenticate': 'Bearer' })], {
			confirmStepUp,
		});

		expect(await sendRequest(settings, REVOKE)).toEqual({ kind: 'stepUpUnreadable' });
		expect(confirmStepUp).not.toHaveBeenCalled();
	});

	describe('on a step-up refusal', () => {
		it('asks the person before signing in again, with the challenge', async () => {
			const confirmStepUp = vi.fn(async () => true);
			const settings = settingsWith([stepUpAnswer(), response(204, undefined)], { confirmStepUp });

			await sendRequest(settings, REVOKE, DRAFT);

			expect(confirmStepUp).toHaveBeenCalledWith(CHALLENGE);
		});

		it('saves the draft before handing the challenge to the host', async () => {
			const storage = memoryStorage();
			const drafts = draftStoreOver(storage);
			const seenAtStepUp: (string | null)[] = [];
			const stepUp = vi.fn(async () => {
				seenAtStepUp.push(storage.getItem('usher-management-ui:draft:grants:STUDY-A1'));
				return new Promise<'completed'>(() => undefined);
			});
			const settings = settingsWith([stepUpAnswer()], { drafts, stepUp });

			void sendRequest(settings, REVOKE, DRAFT);
			await vi.waitFor(() => expect(stepUp).toHaveBeenCalledWith(CHALLENGE));

			expect(JSON.parse(seenAtStepUp[0] ?? 'null')).toMatchObject({
				fields: DRAFT.fields,
				operation: 'revokeGrant',
			});
		});

		it('sends the refused request once more and gives its answer when the sign-in completes', async () => {
			const settings = settingsWith([stepUpAnswer(), response(204, undefined)]);

			expect(await sendRequest(settings, REVOKE, DRAFT)).toEqual({
				body: undefined,
				kind: 'answered',
				status: 204,
			});
			expect(settings.requests).toEqual([REVOKE, REVOKE]);
		});

		it('clears the draft once the sign-in completes', async () => {
			const settings = settingsWith([stepUpAnswer(), response(204, undefined)]);

			await sendRequest(settings, REVOKE, DRAFT);

			expect(settings.drafts.take(DRAFT.screen)).toBeUndefined();
		});

		it('starts no second sign-in when the request sent again meets another step-up', async () => {
			const stepUp = vi.fn(async () => 'completed' as const);
			const settings = settingsWith([stepUpAnswer(), stepUpAnswer(), response(204, undefined)], { stepUp });

			expect(await sendRequest(settings, REVOKE, DRAFT)).toEqual({ kind: 'stepUpAbandoned' });
			expect(stepUp).toHaveBeenCalledTimes(1);
			expect(settings.requests).toHaveLength(2);
		});

		it('answers abandoned and clears the draft when the sign-in is abandoned', async () => {
			const settings = settingsWith([stepUpAnswer()], { stepUp: async () => 'abandoned' });

			expect(await sendRequest(settings, REVOKE, DRAFT)).toEqual({ kind: 'stepUpAbandoned' });
			expect(settings.drafts.take(DRAFT.screen)).toBeUndefined();
			expect(settings.requests).toHaveLength(1);
		});

		it('saves no draft, starts no sign-in and clears an earlier draft when the person cancels', async () => {
			const stepUp = vi.fn(async () => 'completed' as const);
			const settings = settingsWith([stepUpAnswer()], { confirmStepUp: async () => false, stepUp });
			settings.drafts.save(DRAFT.screen, 'createGrant', { email: 'ana@example.org' });

			expect(await sendRequest(settings, REVOKE, DRAFT)).toEqual({ kind: 'stepUpAbandoned' });
			expect(stepUp).not.toHaveBeenCalled();
			expect(settings.drafts.take(DRAFT.screen)).toBeUndefined();
		});

		it('signs in again without a draft when the request carries none', async () => {
			const settings = settingsWith([stepUpAnswer(), response(200, { resources: [] })]);

			expect(await sendRequest(settings, LIST_RESOURCES)).toEqual({
				body: { resources: [] },
				kind: 'answered',
				status: 200,
			});
			expect(settings.storage.length).toBe(0);
		});

		it('answers unreachable when the host loses the request sent again', async () => {
			const settings = settingsWith([stepUpAnswer(), new TypeError('Failed to fetch')]);

			expect(await sendRequest(settings, REVOKE, DRAFT)).toEqual({ kind: 'unreachable' });
		});
	});
});
