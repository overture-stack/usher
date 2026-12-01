import type { GrantRevocationReason } from '../managementApi/types.js';
import type { Message } from './vocabulary.js';

/** The label each revocation reason shows in the reason list when a host does not replace it. */
export const DEFAULT_REVOCATION_REASON_LABELS: Readonly<Record<GrantRevocationReason, Message>> = Object.freeze({
	accessNoLongerNeeded: 'Access no longer needed',
	accessReview: 'Removed during an access review',
	custodianRequest: 'Requested by the data custodian',
	grantedInError: 'Granted in error',
	holderLeftProject: 'Left the project',
	requestedByHolder: ({ holder }) => `Requested by the ${holder.singular} themselves`,
	termsViolation: 'Violated the terms of use',
});
