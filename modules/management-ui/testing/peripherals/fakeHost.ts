import type { ManagementHost, ManagementRequest, ManagementResponse } from '../../src/managementApi/hostInterface.js';

/** Answers one request, by the operation's method and path. */
export type FakeRoute = (request: ManagementRequest) => ManagementResponse;

/** A host answering by route, recording every request it was given. */
export interface FakeHost extends ManagementHost {
	requests: ManagementRequest[];
}

/**
 * A Management API answer with the given status, JSON body and headers.
 *
 * @param status the status.
 * @param body the parsed body.
 * @param headers the headers by name.
 */
export const answer = (
	status: number,
	body: unknown,
	headers: Readonly<Record<string, string>> = {},
): ManagementResponse => ({
	body,
	header: (name) =>
		Object.entries(headers).find(([headerName]) => headerName.toLowerCase() === name.toLowerCase())?.[1] ?? null,
	status,
});

/**
 * A host answering each request by the route named `METHOD path`, and with a `404` for any other.
 *
 * @param routes the answers by `METHOD path`, such as `GET /admin/resources`.
 * @param overrides host members replacing the fake's own.
 */
export const fakeHost = (
	routes: Readonly<Record<string, FakeRoute>>,
	overrides: Partial<ManagementHost> = {},
): FakeHost => {
	const requests: ManagementRequest[] = [];
	return {
		request: async (request) => {
			requests.push(request);
			const route = routes[`${request.method} ${request.path}`];
			return route === undefined ? answer(404, { code: 'notFound' }) : route(request);
		},
		requests,
		stepUp: async () => 'completed',
		...overrides,
	};
};
