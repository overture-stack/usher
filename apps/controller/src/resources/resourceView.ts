import { eventInstant, type JsonValue } from '../eventLog/index.js';
import type { Reader, StoredResource } from './types.js';

/**
 * A resource as an answer shows it: a registration's, a read's, and each entry of a listing alike.
 * A platform administrator's answer and a counted owner's carry `grantSummary`, and `registeredBy`,
 * the registering administrator's subject or `null` where none is recorded, and `servingReports`, the
 * reports of the applications that cannot serve it; anyone else's carries none of them. An entry of a platform administrator's listing carries `grants` too.
 *
 * @param resource the resource as the store holds it.
 * @param reader who it is answered to.
 * @param grants its grants as a listing entry shows them; none for any other answer.
 */
export const resourceView = (
	{
		accessLevel,
		applications,
		categories,
		curatorsReachStagedRecords,
		description,
		displayName,
		externalId,
		details,
		grantSummary,
		registeredAt,
		registeredBy,
		retired,
		servingReports,
		suppressed,
		updatedAt,
	}: StoredResource,
	reader: Reader,
	grants?: readonly JsonValue[],
): JsonValue => ({
	accessLevel,
	applications,
	categories,
	curatorsReachStagedRecords,
	description,
	displayName,
	externalId,
	details,
	...(grants === undefined ? {} : { grants }),
	...(reader === 'signedIn' ? {} : { grantSummary }),
	registeredAt: eventInstant(registeredAt.getTime()),
	...(reader === 'signedIn'
		? {}
		: {
				registeredBy: registeredBy === null ? null : { subject: registeredBy },
			}),
	retired,
	...(reader === 'signedIn'
		? {}
		: {
				servingReports: servingReports.map(({ applicationId, code, detail, reportedAtMilliseconds }) => ({
					applicationId,
					code,
					detail,
					reportedAt: eventInstant(reportedAtMilliseconds),
				})),
			}),
	suppressed,
	updatedAt: eventInstant(updatedAt.getTime()),
});
