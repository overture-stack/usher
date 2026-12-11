import { type InputContext, type InputReading, readPageQuery } from '../managementApi/index.js';
import { placeOfCursor } from './invitationCursor.js';
import { GRANT_PAGE_DEFAULT, GRANT_PAGE_MAXIMUM } from './readGrantListing.js';
import type { InvitationListing } from './types.js';

/**
 * Reads an invitation listing's query, as {@link readPageQuery} reads a listing's, and as a grant
 * listing's is read: `cursor`, as a previous page named it; and `limit`, the page size, as many as a
 * grant listing's page holds when left out and at most as many as its largest. An invitation
 * listing withholds nothing, so it takes no other parameter.
 *
 * @param context who calls, and the query's parameters.
 */
export const readInvitationListing = (context: InputContext): InputReading<InvitationListing> => {
	const reading = readPageQuery(context, {
		afterOf: (cursor) => (placeOfCursor(cursor) === undefined ? undefined : cursor),
		defaultSize: GRANT_PAGE_DEFAULT,
		maximumSize: GRANT_PAGE_MAXIMUM,
	});
	return reading.kind === 'read'
		? {
				input: {
					after: reading.input.after === undefined ? undefined : placeOfCursor(reading.input.after),
					limit: reading.input.limit,
				},
				kind: 'read',
			}
		: reading;
};
