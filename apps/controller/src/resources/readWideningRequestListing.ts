import { idOfCursor } from '../grants/index.js';
import { type InputContext, type InputReading, readPageQuery } from '../managementApi/index.js';
import type { WideningRequestListing } from './types.js';

/** The most widening requests on a page of the listing when the query names no page size. */
export const WIDENING_REQUEST_PAGE_DEFAULT = 100;

/** The most widening requests on any page of the listing: a larger page size is answered with this many. */
export const WIDENING_REQUEST_PAGE_MAXIMUM = 1000;

/**
 * Reads the widening request listing's query, as {@link readPageQuery} reads a listing's: `cursor`, as a previous page
 * named it, and `limit`, the page size, {@link WIDENING_REQUEST_PAGE_DEFAULT} when left out and at most
 * {@link WIDENING_REQUEST_PAGE_MAXIMUM}.
 *
 * @param context who calls, and the query's parameters.
 */
export const readWideningRequestListing = (context: InputContext): InputReading<WideningRequestListing> => {
	const reading = readPageQuery(context, {
		afterOf: idOfCursor,
		defaultSize: WIDENING_REQUEST_PAGE_DEFAULT,
		maximumSize: WIDENING_REQUEST_PAGE_MAXIMUM,
	});
	return reading.kind === 'read'
		? {
				input: { after: reading.input.after, limit: reading.input.limit },
				kind: 'read',
			}
		: reading;
};
