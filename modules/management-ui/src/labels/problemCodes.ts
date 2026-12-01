/** A problem code the package shows a message of its own for, as Usher's answers carry it. */
export type LabelledProblemCode =
	| 'addressForm'
	| 'administratorGrantsNoConsumerAccess'
	| 'administratorOnly'
	| 'administratorRoleNotGranted'
	| 'administratorSelfOwnership'
	| 'alreadyHolds'
	| 'alreadyRequested'
	| 'bodyTooLarge'
	| 'categoryNotOffered'
	| 'categoryRequired'
	| 'credentialRefused'
	| 'directoryNotConfigured'
	| 'directoryUnavailable'
	| 'doesNotHold'
	| 'duplicateCategory'
	| 'expiryNotAnInstant'
	| 'expiryPassed'
	| 'fieldCategoryNotTaken'
	| 'grantedByNotTaken'
	| 'grantNotFound'
	| 'holderNotFound'
	| 'holderNotOnePerson'
	| 'identityProviderUnavailable'
	| 'malformedCredential'
	| 'noAdministratorYet'
	| 'noAuthorityOnResource'
	| 'orphanedResourceExpiryRequired'
	| 'orphanedResourceGrantTooLong'
	| 'outcomeUnknown'
	| 'ownerGrantsDoNotExpire'
	| 'pageSizeTooSmall'
	| 'resourceNeedsAnOwner'
	| 'resourceNotFound'
	| 'selfNamed'
	| 'serviceAccountNotPermitted'
	| 'signingKeyUnconfirmed'
	| 'storeUnavailable'
	| 'unknownRevocationReason'
	| 'unknownRole'
	| 'unreadableBody'
	| 'unreadablePath'
	| 'unreadableQuery'
	| 'unrepresentableText'
	| 'unsupportedMediaType'
	| 'wholeResourceRole';

/**
 * The problem codes the package shows a message of its own for: those the contract names for the
 * operations it calls (listResources, listResourceGrants, createGrant, revokeGrant), and those the
 * Controller's grant operations can answer on the way to adding or removing a person's grant. Any other
 * code shows the generic message. Written by hand, because the contract does not list each
 * operation's codes.
 */
export const LABELLED_PROBLEM_CODES: readonly LabelledProblemCode[] = Object.freeze([
	'addressForm',
	'administratorGrantsNoConsumerAccess',
	'administratorOnly',
	'administratorRoleNotGranted',
	'administratorSelfOwnership',
	'alreadyHolds',
	'alreadyRequested',
	'bodyTooLarge',
	'categoryNotOffered',
	'categoryRequired',
	'credentialRefused',
	'directoryNotConfigured',
	'directoryUnavailable',
	'doesNotHold',
	'duplicateCategory',
	'expiryNotAnInstant',
	'expiryPassed',
	'fieldCategoryNotTaken',
	'grantedByNotTaken',
	'grantNotFound',
	'holderNotFound',
	'holderNotOnePerson',
	'identityProviderUnavailable',
	'malformedCredential',
	'noAdministratorYet',
	'noAuthorityOnResource',
	'orphanedResourceExpiryRequired',
	'orphanedResourceGrantTooLong',
	'outcomeUnknown',
	'ownerGrantsDoNotExpire',
	'pageSizeTooSmall',
	'resourceNeedsAnOwner',
	'resourceNotFound',
	'selfNamed',
	'serviceAccountNotPermitted',
	'signingKeyUnconfirmed',
	'storeUnavailable',
	'unknownRevocationReason',
	'unknownRole',
	'unreadableBody',
	'unreadablePath',
	'unreadableQuery',
	'unrepresentableText',
	'unsupportedMediaType',
	'wholeResourceRole',
]);
