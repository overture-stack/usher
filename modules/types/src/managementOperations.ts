/** An HTTP method the Management API answers on some path. */
export type ManagementMethod = 'DELETE' | 'GET' | 'PATCH' | 'POST' | 'PUT';

/**
 * One Management API path, as the contract names it with its parameters in braces, and the methods it
 * answers.
 */
export interface ManagementOperation {
	/** Sorted, as the Controller's contract test compares them. */
	readonly methods: readonly ManagementMethod[];

	/** Such as `/admin/resources/{externalId}/grants`; each `{parameter}` stands for one path segment. */
	readonly path: string;
}

/**
 * Every Management API path and the methods it answers, as the Controller's contract lists them, for a
 * host's proxy to allowlist: a proxy forwards a request only when its path matches one of these
 * paths, each `{parameter}` standing for exactly one segment, and its method is one listed for it.
 * The list includes operations the contract marks planned, which the Controller answers `501`.
 * Frozen, so no importer can widen an allowlist built on it.
 */
export const MANAGEMENT_OPERATIONS: readonly ManagementOperation[] = Object.freeze([
	Object.freeze({ methods: Object.freeze(['GET'] as const), path: '/admin/administrators' }),
	Object.freeze({ methods: Object.freeze(['DELETE'] as const), path: '/admin/administrators/{subject}' }),
	Object.freeze({ methods: Object.freeze(['POST'] as const), path: '/admin/applications' }),
	Object.freeze({ methods: Object.freeze(['GET'] as const), path: '/admin/applications/{applicationId}' }),
	Object.freeze({ methods: Object.freeze(['POST'] as const), path: '/admin/applications/{applicationId}/keys' }),
	Object.freeze({
		methods: Object.freeze(['DELETE'] as const),
		path: '/admin/applications/{applicationId}/keys/{keyId}',
	}),
	Object.freeze({ methods: Object.freeze(['GET'] as const), path: '/admin/audit' }),
	Object.freeze({ methods: Object.freeze(['GET', 'POST'] as const), path: '/admin/categories' }),
	Object.freeze({ methods: Object.freeze(['PATCH'] as const), path: '/admin/categories/{scopedName}' }),
	Object.freeze({ methods: Object.freeze(['GET'] as const), path: '/admin/grant-requests' }),
	Object.freeze({
		methods: Object.freeze(['POST'] as const),
		path: '/admin/grant-requests/{grantRequestId}/decisions',
	}),
	Object.freeze({ methods: Object.freeze(['POST'] as const), path: '/admin/grants' }),
	Object.freeze({ methods: Object.freeze(['POST'] as const), path: '/admin/grants/self' }),
	Object.freeze({ methods: Object.freeze(['DELETE', 'PATCH'] as const), path: '/admin/grants/{grantId}' }),
	Object.freeze({ methods: Object.freeze(['POST'] as const), path: '/admin/grants/{grantId}/decisions' }),
	Object.freeze({ methods: Object.freeze(['POST'] as const), path: '/admin/imports/ego' }),
	Object.freeze({ methods: Object.freeze(['DELETE'] as const), path: '/admin/invitations/{invitationId}' }),
	Object.freeze({ methods: Object.freeze(['POST'] as const), path: '/admin/invitations/{invitationId}/claims' }),
	Object.freeze({ methods: Object.freeze(['GET'] as const), path: '/admin/me/grants' }),
	Object.freeze({ methods: Object.freeze(['GET'] as const), path: '/admin/me/invitations' }),
	Object.freeze({ methods: Object.freeze(['GET'] as const), path: '/admin/me/nominations' }),
	Object.freeze({ methods: Object.freeze(['GET', 'POST'] as const), path: '/admin/nominations' }),
	Object.freeze({ methods: Object.freeze(['DELETE'] as const), path: '/admin/nominations/{nominationId}' }),
	Object.freeze({ methods: Object.freeze(['POST'] as const), path: '/admin/nominations/{nominationId}/decisions' }),
	Object.freeze({ methods: Object.freeze(['POST'] as const), path: '/admin/people/grants' }),
	Object.freeze({ methods: Object.freeze(['POST'] as const), path: '/admin/people/revocations' }),
	Object.freeze({ methods: Object.freeze(['POST'] as const), path: '/admin/people/revocations/lifts' }),
	Object.freeze({ methods: Object.freeze(['GET', 'POST'] as const), path: '/admin/resource-details' }),
	Object.freeze({ methods: Object.freeze(['GET'] as const), path: '/admin/resource-value-rules' }),
	Object.freeze({ methods: Object.freeze(['GET', 'POST'] as const), path: '/admin/resources' }),
	Object.freeze({
		methods: Object.freeze(['DELETE', 'GET', 'PATCH'] as const),
		path: '/admin/resources/{externalId}',
	}),
	Object.freeze({
		methods: Object.freeze(['DELETE', 'PUT'] as const),
		path: '/admin/resources/{externalId}/applications/{applicationId}',
	}),
	Object.freeze({ methods: Object.freeze(['GET'] as const), path: '/admin/resources/{externalId}/grants' }),
	Object.freeze({ methods: Object.freeze(['GET'] as const), path: '/admin/resources/{externalId}/invitations' }),
	Object.freeze({ methods: Object.freeze(['POST'] as const), path: '/admin/resources/{externalId}/restoration' }),
	Object.freeze({ methods: Object.freeze(['POST'] as const), path: '/admin/resources/{externalId}/retirement' }),
	Object.freeze({ methods: Object.freeze(['POST'] as const), path: '/admin/resources/{externalId}/revocations' }),
	Object.freeze({
		methods: Object.freeze(['POST'] as const),
		path: '/admin/resources/{externalId}/submitters/removal',
	}),
	Object.freeze({ methods: Object.freeze(['POST'] as const), path: '/admin/resources/{externalId}/suppression' }),
	Object.freeze({ methods: Object.freeze(['PUT'] as const), path: '/admin/roles/{roleName}/capabilities' }),
	Object.freeze({ methods: Object.freeze(['GET', 'PATCH'] as const), path: '/admin/settings' }),
	Object.freeze({ methods: Object.freeze(['GET', 'PUT'] as const), path: '/admin/settings/grant-rules' }),
	Object.freeze({ methods: Object.freeze(['POST'] as const), path: '/admin/sign-outs' }),
	Object.freeze({ methods: Object.freeze(['GET'] as const), path: '/admin/widening-requests' }),
	Object.freeze({
		methods: Object.freeze(['DELETE'] as const),
		path: '/admin/widening-requests/{wideningRequestId}',
	}),
	Object.freeze({
		methods: Object.freeze(['POST'] as const),
		path: '/admin/widening-requests/{wideningRequestId}/decisions',
	}),
]);
