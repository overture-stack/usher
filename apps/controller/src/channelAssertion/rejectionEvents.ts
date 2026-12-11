import type { AuditEvent } from '../eventLog/index.js';
import type { AssertionKind, RejectionReason, VerifiedRejectionReason } from './types.js';

/**
 * The `channelAssertion.rejection` recording an instance's first refusal of an assertion that verified
 * under its application's key: `denied`, which kind of assertion it was, its reason, that application
 * and the request's address, nothing else the assertion carried.
 *
 * @param rejection why it was refused, the application whose key it verified under, the request's
 *   address, and the kind of assertion.
 */
export const rejectionEvent = ({
	applicationId,
	assertion,
	reason,
	sourceIp,
}: {
	applicationId: string;
	assertion: AssertionKind;
	reason: VerifiedRejectionReason;
	sourceIp: string;
}): AuditEvent => ({
	data: { applicationId, assertion, reason, result: 'denied', sourceIp },
	severity: 'warning',
	type: 'channelAssertion.rejection',
});

/**
 * The `channelAssertion.rejectionTally` recording one interval's count of refusals not recorded one by
 * one: those of assertions that could not be verified, every later refusal of an assertion that
 * verified, and any refusal of one the instance could not record within its bounds. It carries their
 * reason, the kind of assertion, the count, and the application they name only while it is registered.
 *
 * @param reason why they were refused.
 * @param applicationId the registered application they name, or `undefined` for none.
 * @param count how many the interval held.
 * @param assertion the kind of assertion they were.
 */
export const rejectionTallyEvent = (
	reason: RejectionReason,
	applicationId: string | undefined,
	count: number,
	assertion: AssertionKind,
): AuditEvent => ({
	data: {
		...(applicationId === undefined ? {} : { applicationId }),
		assertion,
		count,
		reason,
	},
	severity: 'warning',
	type: 'channelAssertion.rejectionTally',
});
