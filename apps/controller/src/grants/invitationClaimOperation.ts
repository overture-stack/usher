import { randomUUID } from 'node:crypto';

import type {
	EventMembers,
	InputReading,
	ManagementOperation,
	NamedByRequest,
	OperationOutcome,
} from '../managementApi/index.js';
import { unreadOwnAddress } from './directoryOutcome.js';
import { administratorGrants } from './grantAuthority.js';
import { categoryNamingsOf, forCategory, judgeStagedRecords, offeredCategory } from './grantCategory.js';
import { GRANT_PROBLEMS } from './grantProblems.js';
import { grantView } from './grantView.js';
import { inOrder } from './inOrder.js';
import { actorOf, answered, changeOutcome, refused, refuseWithin, STORED_ID_FORM } from './operationOutcome.js';
import type { GrantOperationsSettings } from './types.js';
import { writeGrant } from './writeGrant.js';

const noInput = (): InputReading<undefined> => ({ input: undefined, kind: 'read' });

/**
 * The operation claiming an invitation, `POST /admin/invitations/{invitationId}/claims`, for a
 * signed-in person; a service account is refused 403 `serviceAccountNotPermitted`. A grant is the
 * promise of a person the data steward chose, so an invitation binds only to an account holding the
 * invited address, verified, and the link that brings the invitee here is never a credential. The
 * caller's account is read through the directory, outside any transaction, by the caller's subject
 * and never from the token's claims; a directory that cannot answer is answered as {@link
 * unreadOwnAddress} decides, nothing written.
 *
 * Every failure to claim is answered 404 `invitationNotFound` alike, so a caller learns nothing of
 * what exists: an id naming no invitation, malformed or not; an invitation to another address, in
 * any letter case; an account holding no address, or an address it has not verified; an invitation
 * that has lapsed, seven days after it was made, exactly; one withdrawn; one already claimed, whose
 * row is gone; one on a retired or a suppressed resource; one promising grants that have already
 * expired; one the caller made themself, as a grant to themself is refused as it is by any other
 * route; and one whose inviter no longer may grant its role on its resource: neither a counted owner
 * of the resource nor, for `owner` and `submitter` alone, a live platform administrator.
 *
 * Every other rule of a creation is judged again at the claim, in the resource's current state, and
 * refused as a creation refuses it, nothing written and the invitation kept: a role the instance no
 * longer defines, 422 `unknownRole`; a category the resource no longer offers, 422
 * `categoryNotOffered`; and the staged records, `global.unmarked`, named by any role but `curator`,
 * or by a curator on a resource that no longer lets its curators reach them, 422
 * `stagedRecordsCuratorOnly`; each naming the category's place in `categoryIndex`.
 *
 * A claim writes in one transaction, the resource's row locked for share before the invitation's,
 * the grants the invitation promises exactly as a creation writes them for the holder: one for each
 * category in the order the call named them, or one on the whole resource, pending the holder's
 * acceptance, or accepted at once under auto-accept, their granter the inviter and each
 * `grant.creation` naming `invitationId`. A caller already holding a grant on one of its terms,
 * live and not lapsed unanswered, is refused 409 `alreadyHolds` naming the category's place, nothing
 * written and the invitation kept. The invitation is then deleted with its categories, its grants
 * carrying the history, `invitation.claim` is recorded naming the invitation, the resource and the
 * grants, never the address, and the answer is 201 with the grants, as a creation answers them. A
 * claim is not counted against the grant rate: the invitation was, when it was made.
 *
 * @param operations the directory, the grant and invitation stores, the settings and the trail.
 * @param named what a refused request names, as an event reads it.
 */
export const invitationClaimOperation = (
	{ directory, grantStoreOf, invitationStoreOf, settings, trail }: GrantOperationsSettings,
	named: (request: NamedByRequest) => Promise<EventMembers>,
): ManagementOperation<undefined> => ({
	administratorOnly: false,
	body: 'none',
	event: { named, type: 'invitation.claim' },
	method: 'POST',
	readInput: noInput,
	route: '/admin/invitations/{invitationId}/claims',
	run: async ({ params, principal, sourceIp }): Promise<OperationOutcome> => {
		const invitationId = params['invitationId'] ?? '';
		if (!STORED_ID_FORM.test(invitationId)) {
			return refused(GRANT_PROBLEMS.invitationNotFound);
		}
		const account = await directory.accountOf(principal.subject);
		if (account.kind === 'unavailable' || account.kind === 'unconfigured') {
			return unreadOwnAddress(account);
		}
		const address = account.kind === 'held' && account.account.emailVerified ? account.account.email : null;
		if (address === null) {
			return refused(GRANT_PROBLEMS.invitationNotFound);
		}
		const now = new Date(settings.clock.now());
		return changeOutcome(
			trail.inTransaction(actorOf(principal), async ({ connection, record }): Promise<OperationOutcome> => {
				const grants = grantStoreOf(connection);
				const invitations = invitationStoreOf(connection);
				const located =
					(await invitations.locateInvitation(invitationId)) ??
					refuseWithin(GRANT_PROBLEMS.invitationNotFound);
				const standing = await grants.readStanding({
					externalId: located.externalId,
					lock: 'share',
					now,
					subject: principal.subject,
				});
				if (standing === undefined || standing.retired || standing.suppressed) {
					refuseWithin(GRANT_PROBLEMS.invitationNotFound);
				}
				const invitation =
					(await invitations.readClaimableInvitation({ address, invitationId, now })) ??
					refuseWithin(GRANT_PROBLEMS.invitationNotFound);
				if ((await grants.findPerson(principal.subject)) === invitation.inviterUserId) {
					refuseWithin(GRANT_PROBLEMS.invitationNotFound);
				}
				const inviterStanding = await grants.readStanding({
					externalId: invitation.resource,
					lock: 'none',
					now,
					subject: invitation.inviterSubject,
				});
				const inviterMayGrant =
					inviterStanding?.countedOwner === true ||
					(administratorGrants(invitation.role) &&
						(await grants.isLiveAdministrator(invitation.inviterSubject)));
				if (!inviterMayGrant) {
					refuseWithin(GRANT_PROBLEMS.invitationNotFound);
				}
				const role = (await grants.findRole(invitation.role)) ?? refuseWithin(GRANT_PROBLEMS.unknownRole);
				const namings = categoryNamingsOf(
					role,
					invitation.categories.length === 0
						? undefined
						: invitation.categories.map(({ scopedName }) => scopedName),
					settings.submitterCategory,
				);
				const placements = await inOrder(namings, async (naming) => {
					const category = await offeredCategory(grants, naming, invitation.resourceId);
					await judgeStagedRecords(grants, { category, naming, resourceId: invitation.resourceId, role });
					return { category, naming };
				});
				const creationId = randomUUID();
				const written = await inOrder(placements, async ({ category, naming }) => {
					const grant = await writeGrant(grants, record, {
						autoAccept: settings.grantAutoAccept,
						category,
						creationId,
						expiresAt: invitation.expiresAt,
						grantedAt: now,
						granter: { subject: invitation.inviterSubject, userId: invitation.inviterUserId },
						holderSubject: principal.subject,
						invitationId,
						origin: 'managementApi',
						resource: { externalId: invitation.resource, id: invitation.resourceId },
						role,
						sourceIp,
					});
					return grant ?? refuseWithin(forCategory(GRANT_PROBLEMS.alreadyHolds, naming));
				});
				await invitations.deleteInvitation(invitationId);
				await record({
					data: {
						grantIds: written.map(({ id }) => id),
						invitationId,
						resourceId: invitation.resource,
						result: 'succeeded',
						sourceIp,
					},
					severity: 'info',
					type: 'invitation.claim',
				});
				return answered(201, { grants: written.map((grant) => grantView(grant, now.getTime())) });
			}),
		);
	},
});
