import { capitalized, type Message } from './vocabulary.js';

/** A piece of the package's own text that is not a problem code's message or a revocation reason's label. */
export type ScreenTextKey =
	| 'accessRemoved'
	| 'accessRequested'
	| 'actionColumn'
	| 'allResources'
	| 'categoryLabel'
	| 'categoryPlaceholder'
	| 'draftRestored'
	| 'emailLabel'
	| 'giveAccess'
	| 'grantsEmpty'
	| 'grantsTitle'
	| 'identifierColumn'
	| 'loading'
	| 'nameColumn'
	| 'problemUnrecognized'
	| 'reasonLabel'
	| 'reasonPlaceholder'
	| 'removeAccess'
	| 'removeCancel'
	| 'removeConfirm'
	| 'resourcesEmpty'
	| 'resourcesTitle'
	| 'roleLabel'
	| 'rolePlaceholder'
	| 'showMore'
	| 'signedOut'
	| 'stateAccepted'
	| 'stateColumn'
	| 'stateDeclined'
	| 'stateExpired'
	| 'stateLapsed'
	| 'statePending'
	| 'stateRevoked'
	| 'stepUpAbandoned'
	| 'stepUpCancel'
	| 'stepUpContinue'
	| 'stepUpExplanation'
	| 'stepUpTitle'
	| 'stepUpUnreadable'
	| 'unreachable'
	| 'wholeResource';

/** The keys whose text is a label, such as a button's, a column's or a title, rather than sentences. */
export const SCREEN_LABEL_KEYS: readonly ScreenTextKey[] = Object.freeze([
	'actionColumn',
	'allResources',
	'categoryLabel',
	'categoryPlaceholder',
	'emailLabel',
	'giveAccess',
	'grantsTitle',
	'identifierColumn',
	'loading',
	'nameColumn',
	'reasonLabel',
	'reasonPlaceholder',
	'removeAccess',
	'removeCancel',
	'removeConfirm',
	'resourcesTitle',
	'roleLabel',
	'rolePlaceholder',
	'showMore',
	'stateAccepted',
	'stateColumn',
	'stateDeclined',
	'stateExpired',
	'stateLapsed',
	'statePending',
	'stateRevoked',
	'stepUpCancel',
	'stepUpContinue',
	'stepUpTitle',
	'wholeResource',
]);

/**
 * The package's own text when a host does not replace it, held to the same rules as the problem
 * messages: plain sentences addressed to "you", never a value sent, an identifier or a count.
 */
export const DEFAULT_SCREEN_TEXT: Readonly<Record<ScreenTextKey, Message>> = Object.freeze({
	accessRemoved: 'Access removed.',
	accessRequested: 'Sent. Access begins once it is accepted.',
	actionColumn: 'Action',
	allResources: ({ resource }) => `All ${resource.plural}`,
	categoryLabel: ({ category }) => capitalized(category.singular),
	categoryPlaceholder: ({ category }) => `Choose ${category.indefinite}`,
	draftRestored: 'Your earlier entry has been restored. Review it and send it again.',
	emailLabel: 'Email',
	giveAccess: 'Give access',
	grantsEmpty: ({ holder, resource }) => `No ${holder.plural} have access to this ${resource.singular} yet.`,
	grantsTitle: ({ holder }) => `${capitalized(holder.plural)} with access`,
	identifierColumn: 'Identifier',
	loading: 'Loading',
	nameColumn: 'Name',
	problemUnrecognized: 'The access service could not complete this request. Reload the page and try again.',
	reasonLabel: 'Reason',
	reasonPlaceholder: 'Choose a reason',
	removeAccess: 'Remove access',
	removeCancel: 'Keep access',
	removeConfirm: 'Confirm removal',
	resourcesEmpty: ({ resource }) => `There are no ${resource.plural} for you to manage here.`,
	resourcesTitle: ({ resource }) => capitalized(resource.plural),
	roleLabel: ({ role }) => capitalized(role.singular),
	rolePlaceholder: ({ role }) => `Choose ${role.indefinite}`,
	showMore: 'Show more',
	signedOut: 'You are signed out. Sign in again to continue.',
	stateAccepted: 'Accepted',
	stateColumn: 'Status',
	stateDeclined: 'Declined',
	stateExpired: 'Expired',
	stateLapsed: 'No reply in time',
	statePending: 'Awaiting a reply',
	stateRevoked: 'Revoked',
	stepUpAbandoned: 'This change needs a higher sign-in level, so it was not saved. Send it again to sign in.',
	stepUpCancel: 'Cancel',
	stepUpContinue: 'Continue',
	stepUpExplanation:
		'This change needs a higher sign-in level than your current one. Continue to sign in again, or cancel to leave the change unsent.',
	stepUpTitle: 'Sign in again',
	stepUpUnreadable:
		"This change needs a higher sign-in level, but this page cannot start that sign-in. This is a problem in the service's setup, not in your request.",
	unreachable: 'The access service cannot be reached. Check your connection and try again.',
	wholeResource: ({ resource }) => `The whole ${resource.singular}`,
});
