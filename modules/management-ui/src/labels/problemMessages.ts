import type { LabelledProblemCode } from './problemCodes.js';
import type { Message } from './vocabulary.js';

/**
 * The message shown for each labelled problem code when a host does not replace it. Each reads to a
 * person managing who holds access to a resource: one or two plain sentences addressed to "you",
 * naming the rule the request broke or the kind of problem it met, and never a value sent, an
 * identifier, a count or the existence of a resource the reader cannot see, or a person outside what
 * they manage.
 * A message that names one of the instance's words is a function of the vocabulary, so each instance
 * shows its own words.
 */
export const DEFAULT_PROBLEM_MESSAGES: Readonly<Record<LabelledProblemCode, Message>> = Object.freeze({
	addressForm: ({ holder }) =>
		`Enter the ${holder.singular}'s email as one address: text before and after a single @, with no spaces or commas.`,
	administratorGrantsNoConsumerAccess: ({ grant, owner, resource, role }) =>
		`Only ${owner.indefinite} of this ${resource.singular} can give this ${role.singular}, so ask ${owner.indefinite} to make the ${grant.singular}.`,
	administratorOnly: ({ platformAdministrator }) => `This action is for ${platformAdministrator.plural} only.`,
	administratorRoleNotGranted: ({ platformAdministrator }) =>
		`This page cannot make anyone ${platformAdministrator.indefinite}. Someone becomes ${platformAdministrator.indefinite} by accepting a nomination.`,
	administratorSelfOwnership: ({ owner, platformAdministrator, resource }) =>
		`You cannot make yourself ${owner.indefinite} of this ${resource.singular}. Another ${platformAdministrator.singular} can do that.`,
	alreadyHolds: ({ category, grant, holder, resource, role }) =>
		`This ${holder.singular} already has this ${role.singular} on this ${resource.singular} for this ${category.singular}, whether the ${grant.singular} is pending, accepted or declined. Review the existing ${grant.singular} instead.`,
	alreadyRequested: ({ grant }) =>
		`You have already asked for this ${grant.singular}, and the request awaits a decision. You can ask again once it lapses.`,
	bodyTooLarge: 'The request is too large to send. Shorten what you entered and try again.',
	categoryNotOffered: ({ category, resource }) =>
		`This ${resource.singular} does not offer that ${category.singular}. Choose one of the ${category.plural} it offers.`,
	categoryRequired: ({ category, grant, role }) =>
		`This ${role.singular} applies to one ${category.singular} of records, so choose the ${category.singular} this ${grant.singular} covers.`,
	credentialRefused: 'Your sign-in is missing or no longer accepted. Sign in again, then try once more.',
	directoryNotConfigured:
		"Accounts cannot be looked up by email here, because no directory is set up. This is a problem in the service's setup, not in your request.",
	directoryUnavailable: ({ holder }) =>
		`The account directory cannot answer right now, so this ${holder.singular} cannot be found. Try again in a few minutes.`,
	doesNotHold: ({ grant }) =>
		`This ${grant.singular} is already revoked or has expired. Reload the list to see its current state.`,
	duplicateCategory: ({ category }) =>
		`Each ${category.singular} may be chosen only once, whatever its letter case. Remove the repeated ${category.singular}.`,
	expiryNotAnInstant: 'Enter the expiry as a full date and time, including its time zone.',
	expiryPassed: 'The expiry must be a time in the future. Choose a later date and time.',
	fieldCategoryNotTaken: 'This page sent a detail the access service does not accept. Reload the page and try again.',
	grantedByNotTaken: ({ grant }) => `You made this ${grant.singular}, so do not name anyone else as having made it.`,
	grantLapsed: ({ grant }) =>
		`This ${grant.singular} went unanswered for too long, so it can no longer be answered or changed. Give it again if it is still wanted.`,
	grantNotFound: ({ grant }) =>
		`No ${grant.singular} you can act on matches this request. Go back to the list of ${grant.plural} and choose again.`,
	holderNotFound: ({ holder }) =>
		`No single account matches this address, so the ${holder.singular} cannot be found. Check the address and try again.`,
	holderNotOnePerson: ({ holder }) => `Enter one ${holder.singular} only, by a single email address.`,
	identityProviderUnavailable:
		'The sign-in service cannot be reached to check your session. Try again in a few minutes.',
	internalError:
		'The access service failed to answer this request, and nothing was changed. Try again in a few minutes.',
	malformedCredential: 'Your sign-in could not be read. Sign in again, then try once more.',
	noAdministratorYet: ({ platformAdministrator }) =>
		`The access service has no ${platformAdministrator.singular} yet, so this action is not available until one accepts a nomination.`,
	noAuthorityOnResource: ({ owner, platformAdministrator, resource }) =>
		`You do not manage this ${resource.singular}. Only its ${owner.plural} and ${platformAdministrator.plural} can make this change.`,
	orphanedResourceExpiryRequired: ({ grant, owner, resource }) =>
		`This ${resource.singular} has no ${owner.singular}, so ${grant.indefinite} made here needs an expiry. Choose an expiry date and time.`,
	orphanedResourceGrantTooLong: ({ grant, owner, resource }) =>
		`This ${resource.singular} has no ${owner.singular}, so this ${grant.singular} has a maximum length. Choose an earlier expiry.`,
	outcomeUnknown: 'The change may or may not have been saved. Reload to see whether it was before you try again.',
	ownerGrantsDoNotExpire: ({ owner }) =>
		`Access as ${owner.indefinite} lasts until it is revoked, so remove the expiry.`,
	ownersAndAdministratorsOnly: ({ owner, platformAdministrator, resource }) =>
		`This is for ${platformAdministrator.plural} and for anyone who is ${owner.indefinite} of at least one ${resource.singular}.`,
	pageSizeTooSmall: 'The number of items per page must be a whole number of at least 1.',
	resourceNeedsAnOwner: ({ grant, owner, resource }) =>
		`This ${grant.singular} belongs to the only ${owner.singular} of this ${resource.singular} who has accepted, so it cannot be removed. Add another ${owner.singular} first, then try again.`,
	resourceNotFound: ({ resource }) =>
		`No ${resource.singular} you can see matches this link. Go back to your list of ${resource.plural} and choose again.`,
	selfNamed: 'Choose someone other than yourself.',
	serviceAccountNotPermitted:
		'This action is not available to service accounts. Sign in with your own account to continue.',
	signingKeyUnconfirmed: 'The access service is not ready to check your sign-in yet. Try again shortly.',
	stagedRecordsCuratorOnly: ({ resource, role }) =>
		`Staged records can be given only with the curator ${role.singular}, on ${resource.indefinite} that lets its curators reach them.`,
	storeUnavailable: 'The access service cannot answer right now. Try again in a few minutes.',
	submitterCategoryUnset: ({ category }) =>
		`Choose a ${category.singular} for this submitter: the instance has no default ${category.singular} for submitters yet.`,
	unknownRevocationReason: 'Choose a reason from the list offered for this revocation.',
	unknownRole: ({ resource, role }) => `Choose ${role.indefinite} this ${resource.singular} offers.`,
	unreadableBody: 'The request could not be read. Reload the page and try again.',
	unreadablePath: ({ resource }) =>
		`This link could not be read. Go back to your list of ${resource.plural} and try again.`,
	unreadableQuery: 'The request could not be read. Reload the page and try again.',
	unrepresentableText: 'Text you entered holds a character that cannot be stored. Remove it and try again.',
	unsupportedMediaType:
		'The request could not be sent in a format the access service accepts. Reload the page and try again.',
	wholeResourceRole: ({ category, resource, role }) =>
		`This ${role.singular} applies to the whole ${resource.singular}, so leave out the ${category.singular}.`,
});
