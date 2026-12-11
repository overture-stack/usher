import type { Directory } from '../directory/index.js';
import { type ManagementOperation, type OperationOutcome, pageOf } from '../managementApi/index.js';
import { maySee, readResourceStanding } from '../resourceStanding/index.js';
import { unnamedByDirectory, unreadOwnAddress } from './directoryOutcome.js';
import { GRANT_PROBLEMS } from './grantProblems.js';
import { cursorAfterInvitation } from './invitationCursor.js';
import { readInvitationPage } from './invitationPage.js';
import { invitationView } from './invitationView.js';
import { namingBy, readListedPeople } from './listedPeople.js';
import { answered, refused } from './operationOutcome.js';
import { readInvitationListing } from './readInvitationListing.js';
import type { GrantOperationsSettings, InvitationListing, ListedInvitation } from './types.js';

/**
 * An invitation listing's answer: 200 with a page of the pending invitations read, `{ invitations,
 * next }`, each as {@link invitationView} shows it, its inviter by `subject` to a platform
 * administrator and by `name` to anyone else. The directory is asked for each inviter the page
 * names that way, and for nobody on an empty page; while it cannot answer, the listing is answered
 * as {@link unnamedByDirectory} decides.
 *
 * @param directory where each inviter is read.
 * @param read the invitations read for the page, one more than it holds where another page follows.
 * @param limit the most invitations on the page.
 * @param principals whether an inviter is shown by `subject` or by `name`.
 */
const invitationsAnswer = async (
	directory: Pick<Directory, 'accountOf'>,
	read: readonly ListedInvitation[],
	limit: number,
	principals: 'name' | 'subject',
): Promise<OperationOutcome> => {
	const { entries, next } = pageOf(read, limit, ({ place }) => cursorAfterInvitation(place));
	const people = await readListedPeople(
		directory,
		principals === 'name' ? entries.map(({ inviterSubject }) => inviterSubject) : [],
	);
	if (people.kind === 'unavailable') {
		return unnamedByDirectory();
	}
	const naming = namingBy(people.people, principals);
	return answered(200, {
		invitations: entries.map((invitation) => invitationView(invitation, naming)),
		next,
	});
};

/**
 * The operation listing the pending invitations to a resource, `GET
 * /admin/resources/{externalId}/invitations`, the externalId matched exactly, reading its query with
 * {@link readInvitationListing}, then the principal's standing on the resource and the page with
 * {@link readInvitationPage}, each outside any transaction, at the configured clock's instant. A
 * principal who may not see the resource, a retired one seen only by a platform administrator, is
 * answered 404 `resourceNotFound` exactly as for one that does not exist; one who may see it and is
 * neither a platform administrator nor a counted owner of it, 403 `noAuthorityOnResource`, as the
 * resource's grant listing answers. Only invitations neither withdrawn nor lapsed are listed, in
 * the order they were made and then by id, as {@link invitationsAnswer} answers; each inviter is
 * shown by subject to a platform administrator and by name to an owner. It records no event, and a
 * service account is refused 403 `serviceAccountNotPermitted`.
 *
 * @param operations the directory, the settings and the store reader.
 */
export const resourceInvitationListingOperation = ({
	directory,
	settings: { clock, databaseSchema, identityProviderIssuer },
	store,
}: GrantOperationsSettings): ManagementOperation<InvitationListing> => ({
	administratorOnly: false,
	body: 'none',
	method: 'GET',
	readInput: (_body, context) => readInvitationListing(context),
	route: '/admin/resources/{externalId}/invitations',
	run: async ({ input, params, principal }) => {
		const now = new Date(clock.now());
		const standing = await readResourceStanding(store, databaseSchema, {
			externalId: params['externalId'] ?? '',
			issuer: identityProviderIssuer,
			lock: 'none',
			now,
			subject: principal.subject,
		});
		if (
			standing === undefined ||
			!maySee(standing, {
				administrator: principal.administrator,
				asksForRetired: true,
			})
		) {
			return refused(GRANT_PROBLEMS.resourceNotFound);
		}
		if (!principal.administrator && !standing.countedOwner) {
			return refused(GRANT_PROBLEMS.noAuthorityOnResource);
		}
		const read = await readInvitationPage(store, databaseSchema, {
			...input,
			issuer: identityProviderIssuer,
			now,
			scope: { kind: 'on', resourceId: standing.id },
		});
		return invitationsAnswer(directory, read, input.limit, principal.administrator ? 'subject' : 'name');
	},
	takesQuery: true,
});

const NO_INVITATIONS = Object.freeze({ invitations: [], next: null });

/**
 * The operation listing the pending invitations to the caller's own address, `GET
 * /admin/me/invitations`, reading its query with {@link readInvitationListing} and the caller's
 * account through the directory, never from the token's claims. The address is the one the
 * directory holds for the caller's account, and only when the account has verified it; an account
 * holding none, or none verified, and an account the directory no longer holds, are answered an
 * empty page. A directory that cannot answer, and none configured, are answered as {@link
 * unreadOwnAddress} decides, as a claim is.
 * Invitations to that address, in any letter case, are listed pending only, as the resource's
 * listing lists them, each inviter by name. It records no event, and a service account is refused
 * 403 `serviceAccountNotPermitted`.
 *
 * @param operations the directory, the settings and the store reader.
 */
export const ownInvitationListingOperation = ({
	directory,
	settings: { clock, databaseSchema, identityProviderIssuer },
	store,
}: GrantOperationsSettings): ManagementOperation<InvitationListing> => ({
	administratorOnly: false,
	body: 'none',
	method: 'GET',
	readInput: (_body, context) => readInvitationListing(context),
	route: '/admin/me/invitations',
	run: async ({ input, principal }) => {
		const account = await directory.accountOf(principal.subject);
		if (account.kind === 'unavailable' || account.kind === 'unconfigured') {
			return unreadOwnAddress(account);
		}
		if (account.kind !== 'held' || !account.account.emailVerified || account.account.email === null) {
			return answered(200, NO_INVITATIONS);
		}
		const read = await readInvitationPage(store, databaseSchema, {
			...input,
			issuer: identityProviderIssuer,
			now: new Date(clock.now()),
			scope: { address: account.account.email, kind: 'addressedTo' },
		});
		return invitationsAnswer(directory, read, input.limit, 'name');
	},
	takesQuery: true,
});
