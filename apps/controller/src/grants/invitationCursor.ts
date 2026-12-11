import type { InvitationPlace } from './types.js';

const BASE64URL = /^[A-Za-z0-9_-]+$/u;

// The instant as the store writes it in UTC with microseconds, a bar and an id in the store's form.
const PLACE =
	/^(?<invitedAt>\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z)\|(?<id>[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/u;

/**
 * The cursor of the page after the one ending with a pending invitation: the instant it was made,
 * as the store writes it, and its id, as unpadded base64url of their text.
 *
 * @param place the place of the last invitation on the page.
 */
export const cursorAfterInvitation = ({ id, invitedAt }: InvitationPlace): string =>
	Buffer.from(`${invitedAt}|${id}`, 'utf8').toString('base64url');

/**
 * The place a cursor names, read only from the form {@link cursorAfterInvitation} writes for an
 * instant and an id in the store's form: any other text names none.
 *
 * @param cursor the cursor sent.
 * @returns the place, or `undefined` for a cursor no listing gave.
 */
export const placeOfCursor = (cursor: string): InvitationPlace | undefined => {
	if (!BASE64URL.test(cursor)) {
		return undefined;
	}
	const text = Buffer.from(cursor, 'base64url').toString('utf8');
	const groups = PLACE.exec(text)?.groups;
	const invitedAt = groups?.['invitedAt'];
	const id = groups?.['id'];
	return invitedAt !== undefined &&
		id !== undefined &&
		!Number.isNaN(Date.parse(invitedAt)) &&
		cursorAfterInvitation({ id, invitedAt }) === cursor
		? { id, invitedAt }
		: undefined;
};
