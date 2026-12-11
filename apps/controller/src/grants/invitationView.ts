import { eventInstant, type JsonValue } from '../eventLog/index.js';
import { INVITATION_LAPSE_DAYS } from '../resourceStanding/index.js';
import type { PeopleNaming } from './listedPeople.js';
import type { ViewedInvitation } from './types.js';

const MILLISECONDS_PER_DAY = 86_400_000;

/**
 * A pending invitation as a listing shows it: `kind` `invitation`; the resource by externalId; the
 * invited address as it is stored, in lower case; the role; the scoped categories in the order the
 * call named them, none for the whole resource; the inviter as the listing's naming shows a
 * granter; each instant in UTC with `Z`; `lapsesAt`, {@link INVITATION_LAPSE_DAYS} exact days after
 * it was made; and `expiresAt`, when the grants it promises end, `null` for grants that never do.
 * It shows no token of any link, since none is held against it.
 *
 * @param invitation the invitation.
 * @param naming how the listing shows people.
 */
export const invitationView = (
	{ categories, email, expiresAt, id, invitedAt, inviterSubject, resource, role }: ViewedInvitation,
	naming: PeopleNaming,
): JsonValue => ({
	address: email,
	categories: [...categories],
	expiresAt: expiresAt === null ? null : eventInstant(expiresAt.getTime()),
	id,
	invitedAt: eventInstant(invitedAt.getTime()),
	invitedBy: naming.principal(inviterSubject),
	kind: 'invitation',
	lapsesAt: eventInstant(invitedAt.getTime() + INVITATION_LAPSE_DAYS * MILLISECONDS_PER_DAY),
	resource,
	role,
});
