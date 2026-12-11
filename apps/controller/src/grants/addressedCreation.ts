import type { AuditEvent } from '../eventLog/index.js';
import type { OperationOutcome } from '../managementApi/index.js';
import { grantView } from './grantView.js';
import { answered } from './operationOutcome.js';
import type { ViewedGrant } from './types.js';

/** The terms of a grant whose holder is named by address, as its creation names them. */
export interface AddressedTerms {
	/** The scoped record categories the grants take, in order; none for the whole resource. */
	categories: readonly string[] | undefined;

	/** The address, exactly as given. */
	email: string;

	/** The externalId. */
	resource: string;

	role: string;
}

// The answer of a creation naming its holder by address when it writes no grant the caller is told of:
// the terms and the address as given, naming no grant, no invitation and no holder, so nothing tells
// the caller whether an account holds the address.
const byAddressAnswer = ({ categories, email, resource, role }: AddressedTerms): OperationOutcome =>
	answered(202, {
		...(categories === undefined ? {} : { categories: [...categories] }),
		email,
		kind: 'grantByAddress',
		resource,
		role,
	});

/**
 * How a creation naming its holder by address is answered, decided here alone. For an address held
 * by no single account, an invitation is written, and a platform administrator and a counted owner
 * are answered 202 alike, naming the terms and the address as given, never the invitation's id nor
 * a holder's subject. For an address an account holds, a counted owner is answered 202 the same,
 * and a platform administrator 201 with the grants written for the account.
 *
 * @param caller whether the caller is a platform administrator.
 * @param terms the grant's terms and the address as given.
 * @param written the grants written for the account holding the address, or none for an address held
 *   by no single account, for which an invitation is written.
 * @param now the configured clock's instant, in milliseconds since the Unix epoch.
 */
export const addressedAnswer = (
	{ administrator }: { administrator: boolean },
	terms: AddressedTerms,
	written: readonly ViewedGrant[] | undefined,
	now: number,
): OperationOutcome =>
	administrator && written !== undefined
		? answered(201, { grants: written.map((grant) => grantView(grant, now)) })
		: byAddressAnswer(terms);

/**
 * The `grant.creation` event recording a creation refused though its answer does not say so: naming
 * the resource, and the reason.
 *
 * @param resource the externalId.
 * @param reason the refusal's reason.
 * @param sourceIp the address the request came from.
 */
export const unansweredRefusal = (resource: string, reason: string, sourceIp: string): AuditEvent => ({
	data: { reason, resourceId: resource, result: 'denied', sourceIp },
	severity: 'warning',
	type: 'grant.creation',
});
