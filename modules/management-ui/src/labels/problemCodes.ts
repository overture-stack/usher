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
	| 'grantLapsed'
	| 'grantNotFound'
	| 'holderNotFound'
	| 'holderNotOnePerson'
	| 'identityProviderUnavailable'
	| 'internalError'
	| 'malformedCredential'
	| 'noAdministratorYet'
	| 'noAuthorityOnResource'
	| 'orphanedResourceExpiryRequired'
	| 'orphanedResourceGrantTooLong'
	| 'outcomeUnknown'
	| 'ownerGrantsDoNotExpire'
	| 'ownersAndAdministratorsOnly'
	| 'pageSizeTooSmall'
	| 'resourceNeedsAnOwner'
	| 'resourceNotFound'
	| 'selfNamed'
	| 'serviceAccountNotPermitted'
	| 'signingKeyUnconfirmed'
	| 'stagedRecordsCuratorOnly'
	| 'storeUnavailable'
	| 'submitterCategoryUnset'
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
 * operations it calls (listResources, readResource, listResourceGrants, listCategories, createGrant, revokeGrant), and those the
 * Controller's grant operations can answer on the way to adding or removing a person's grant. Any other
 * code shows the generic message. Written by hand; the package's tests check that every code the
 * contract lists for an operation the package calls is here.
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
	'grantLapsed',
	'grantNotFound',
	'holderNotFound',
	'holderNotOnePerson',
	'identityProviderUnavailable',
	'internalError',
	'malformedCredential',
	'noAdministratorYet',
	'noAuthorityOnResource',
	'orphanedResourceExpiryRequired',
	'orphanedResourceGrantTooLong',
	'outcomeUnknown',
	'ownerGrantsDoNotExpire',
	'ownersAndAdministratorsOnly',
	'pageSizeTooSmall',
	'resourceNeedsAnOwner',
	'resourceNotFound',
	'selfNamed',
	'serviceAccountNotPermitted',
	'signingKeyUnconfirmed',
	'stagedRecordsCuratorOnly',
	'storeUnavailable',
	'submitterCategoryUnset',
	'unknownRevocationReason',
	'unknownRole',
	'unreadableBody',
	'unreadablePath',
	'unreadableQuery',
	'unrepresentableText',
	'unsupportedMediaType',
	'wholeResourceRole',
]);
