import { eventInstant, type JsonValue } from '../eventLog/index.js';
import type { ViewedWideningRequest, WideningOutcome } from './types.js';
import { WIDENING_LAPSE_DAYS, wideningLapsed } from './wideningRequest.js';

const MILLISECONDS_PER_DAY = 86_400_000;

/** A widening request's state, as an answer names it: its outcome once closed, otherwise `pending`. */
export type WideningRequestState = WideningOutcome | 'pending';

/**
 * A widening request's state on the configured clock: its outcome once closed, whatever its lapse; otherwise
 * `lapsed` from its lapse on, then `askerLostStanding` when the caller says the asker lost standing, and `pending`
 * before either.
 *
 * @param request the request's outcome and when it was asked for.
 * @param judged whether the asker lost standing, and the configured clock's instant, in milliseconds since the Unix
 *   epoch.
 */
export const wideningRequestStateOf = (
	{ outcome, requestedAt }: Pick<ViewedWideningRequest, 'outcome' | 'requestedAt'>,
	{ askerLostStanding, now }: { askerLostStanding: boolean; now: number },
): WideningRequestState => {
	if (outcome !== null) {
		return outcome;
	}
	if (wideningLapsed(requestedAt, new Date(now), WIDENING_LAPSE_DAYS)) {
		return 'lapsed';
	}
	return askerLostStanding ? 'askerLostStanding' : 'pending';
};

/**
 * A widening request as an answer shows it: `kind` `wideningRequest`; the access level as a pair of values, before and
 * after, or `null` when it is not widened; whether the curators reach the staged records, as the pair off and on, or
 * `null` when it is not widened; the asker by subject, as `requestedBy`; the resource by externalId; each instant in
 * UTC with `Z`, the lapse being the request's ask plus {@link WIDENING_LAPSE_DAYS} days; and its state on the
 * configured clock.
 *
 * @param request the request.
 * @param judged whether the asker lost standing, and the configured clock's instant, in milliseconds since the Unix
 *   epoch.
 */
export const wideningRequestView = (
	request: ViewedWideningRequest,
	judged: { askerLostStanding: boolean; now: number },
): JsonValue => ({
	accessLevel:
		request.accessLevel === null ? null : { after: request.accessLevel.after, before: request.accessLevel.before },
	closedAt: request.closedAt === null ? null : eventInstant(request.closedAt.getTime()),
	curatorsReachStagedRecords: request.widensCuratorsReachStagedRecords ? { after: true, before: false } : null,
	id: request.id,
	kind: 'wideningRequest',
	lapsesAt: eventInstant(request.requestedAt.getTime() + WIDENING_LAPSE_DAYS * MILLISECONDS_PER_DAY),
	requestedAt: eventInstant(request.requestedAt.getTime()),
	requestedBy: { subject: request.requestedBySubject },
	resource: request.resource,
	state: wideningRequestStateOf(request, judged),
});
