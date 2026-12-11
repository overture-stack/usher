import type {
	EventMembers,
	InputReading,
	ManagementOperation,
	NamedByRequest,
	OperationOutcome,
} from '../managementApi/index.js';
import type { countedWithRefusal } from './countedWithRefusal.js';
import { GRANT_PROBLEMS } from './grantProblems.js';
import { actorOf, answered, changeOutcome, refused, refuseWithin, STORED_ID_FORM } from './operationOutcome.js';
import type { GrantOperationsSettings } from './types.js';

const noInput = (): InputReading<undefined> => ({ input: undefined, kind: 'read' });

/**
 * The operation withdrawing an invitation, `DELETE /admin/invitations/{invitationId}`, for a
 * platform administrator and for a counted owner of the invitation's resource, as revoking a grant
 * is. Anyone else is answered 404 `invitationNotFound`, as revoking a grant answers 404
 * `grantNotFound` to anyone without authority, the event recording `noAuthorityOnResource` as its
 * reason, so a caller learns nothing of an invitation they may not act on. So is an id naming no
 * invitation, malformed or not, one on a retired resource, one already withdrawn, one that has
 * lapsed, seven days after it was made, exactly, and one already claimed, whose row is gone.
 *
 * The withdrawal commits in one transaction, the resource's row locked before the invitation's,
 * setting its withdrawal instant and the person who withdrew it, recorded on first meeting them, as
 * revoking a resource's access withdraws its pending invitations; the row and its categories are
 * kept, so a registration that held one keeps that history. It records `invitation.withdrawal`
 * naming the invitation, the resource and the role, never the address, and answers 204. Each
 * request is counted against the grant rate once, by its caller, as the last step of the
 * transaction withdrawing, or in the transaction recording its refusal or failure, as revoking a
 * grant is.
 *
 * @param operations the grant rate, the grant and invitation stores, the settings and the trail.
 * @param named what a refused request names, as an event reads it.
 * @param recordedWith the work counting a refused or failed request, run with its event.
 */
export const invitationWithdrawalOperation = (
	{ grantRate, grantStoreOf, invitationStoreOf, settings: { clock }, trail }: GrantOperationsSettings,
	named: (request: NamedByRequest) => Promise<EventMembers>,
	recordedWith: ReturnType<typeof countedWithRefusal>,
): ManagementOperation<undefined> => ({
	administratorOnly: false,
	body: 'none',
	event: { named, recordedWith, type: 'invitation.withdrawal' },
	method: 'DELETE',
	readInput: noInput,
	route: '/admin/invitations/{invitationId}',
	run: async ({ params, principal, sourceIp }): Promise<OperationOutcome> => {
		const invitationId = params['invitationId'] ?? '';
		if (!STORED_ID_FORM.test(invitationId)) {
			return refused(GRANT_PROBLEMS.invitationNotFound);
		}
		const now = new Date(clock.now());
		return changeOutcome(
			trail.inTransaction(actorOf(principal), async ({ connection, record }): Promise<OperationOutcome> => {
				const grants = grantStoreOf(connection);
				const invitations = invitationStoreOf(connection);
				const located =
					(await invitations.locateInvitation(invitationId)) ??
					refuseWithin(GRANT_PROBLEMS.invitationNotFound);
				const standing = await grants.readStanding({
					externalId: located.externalId,
					lock: 'noKeyUpdate',
					now,
					subject: principal.subject,
				});
				if (standing === undefined || standing.retired) {
					refuseWithin(GRANT_PROBLEMS.invitationNotFound);
				}
				if (!principal.administrator && standing?.countedOwner !== true) {
					refuseWithin(GRANT_PROBLEMS.invitationNotFound, GRANT_PROBLEMS.noAuthorityOnResource.code);
				}
				const invitation =
					(await invitations.readPendingInvitation({ invitationId, now })) ??
					refuseWithin(GRANT_PROBLEMS.invitationNotFound);
				await invitations.withdrawInvitation({
					invitationId,
					now,
					withdrawnBy: await grants.findOrRecordPerson(principal.subject, now),
				});
				await record({
					data: {
						invitationId,
						resourceId: invitation.resource,
						result: 'succeeded',
						role: invitation.role,
						sourceIp,
					},
					severity: 'info',
					type: 'invitation.withdrawal',
				});
				await grantRate.count({ connection, record }, { sourceIp, subject: principal.subject });
				return answered(204, undefined);
			}),
		);
	},
});
