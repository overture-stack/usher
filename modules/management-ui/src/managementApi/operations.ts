import type { JsonValue, ManagementRequest } from './hostInterface.js';
import { managementPath } from './managementPath.js';

/** The Management API call one operation makes: its method and its path as the contract's template. */
export interface OperationTemplate {
	method: ManagementRequest['method'];

	/** The contract's path, each parameter in braces, such as `/admin/resources/{externalId}/grants`. */
	template: string;
}

/** The contract's operationId of an operation the package calls. */
export type OperationKey =
	'createGrant' | 'listCategories' | 'listResourceGrants' | 'listResources' | 'readResource' | 'revokeGrant';

/**
 * Every Management API operation the package calls, by the operationId the contract gives it. The
 * package builds each request from one of these, so a call to an operation not listed cannot be
 * written, and {@link MANAGEMENT_UI_OPERATIONS} is derived from the same list.
 */
export const OPERATIONS: Readonly<Record<OperationKey, Readonly<OperationTemplate>>> = Object.freeze({
	createGrant: Object.freeze({ method: 'POST', template: '/admin/grants' }),
	listCategories: Object.freeze({ method: 'GET', template: '/admin/categories' }),
	listResourceGrants: Object.freeze({ method: 'GET', template: '/admin/resources/{externalId}/grants' }),
	listResources: Object.freeze({ method: 'GET', template: '/admin/resources' }),
	readResource: Object.freeze({ method: 'GET', template: '/admin/resources/{externalId}' }),
	revokeGrant: Object.freeze({ method: 'DELETE', template: '/admin/grants/{grantId}' }),
});

/** What a screen asks for when it sends an operation: the operation, and what fills in its call. */
export interface OperationRequest {
	body?: JsonValue;
	operation: OperationKey;

	/** The path's parameters by name, their values unencoded: the path encodes them as it fills them in. */
	parameters?: Readonly<Record<string, string>>;

	query?: Readonly<Record<string, string>>;
	signal?: AbortSignal;
}

/**
 * The request the host is asked to make for an operation, its method and path taken from the
 * operation's entry in the package's list.
 *
 * @param request the operation, with the values for its path, query and body.
 * @throws when the operation's path names a parameter with no value given.
 */
export const requestOf = ({
	body,
	operation,
	parameters = {},
	query,
	signal,
}: OperationRequest): ManagementRequest => ({
	...(body === undefined ? {} : { body }),
	method: OPERATIONS[operation].method,
	path: managementPath(OPERATIONS[operation].template, parameters),
	...(query === undefined ? {} : { query }),
	...(signal === undefined ? {} : { signal }),
});

/** One path of the Management API the package calls, and the methods it calls on it. */
export interface ManagementUiOperation {
	/** Sorted. */
	readonly methods: readonly ManagementRequest['method'][];

	/** The contract's template, each `{parameter}` standing for one path segment. */
	readonly path: string;
}

const groupedByPath = (): readonly ManagementUiOperation[] => {
	const methodsByPath = Object.values<OperationTemplate>(OPERATIONS).reduce<
		Readonly<Record<string, readonly ManagementRequest['method'][]>>
	>((grouped, { method, template }) => ({ ...grouped, [template]: [...(grouped[template] ?? []), method] }), {});
	return Object.entries(methodsByPath)
		.map(([path, methods]) => Object.freeze({ methods: Object.freeze(methods.toSorted()), path }))
		.toSorted((first, second) => (first.path < second.path ? -1 : 1));
};

/**
 * The Management API operations this package calls, by path and method, the same shape as
 * `MANAGEMENT_OPERATIONS` in `@overture-stack/usher-types`, with each `path` the contract's template
 * and each `{parameter}` standing for exactly one path segment. A host that forwards the package's
 * requests, as through a server proxy, must allow these and no more. A host that allows more widens
 * what the browser can reach through it, since the package never needs the rest. Frozen at every
 * level, so no importer can widen an allowlist built on it.
 */
export const MANAGEMENT_UI_OPERATIONS: readonly ManagementUiOperation[] = Object.freeze(groupedByPath());
