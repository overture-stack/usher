import { type Problem, problem } from '../http/index.js';
import { STANDING_PROBLEMS } from '../resourceStanding/index.js';
import { EXTERNAL_ID_MINIMUM_LENGTH, FILTER_MARKERS } from './externalId.js';
import { RESOURCE_DETAIL_NAME_MAXIMUM_LENGTH } from './resourceDetailName.js';
import type { ExternalIdRule, ResourceDetailNameRule } from './types.js';
import { WIDENING_LAPSE_DAYS } from './wideningRequest.js';

/** The longest a resource's display name may be, in characters once normalized to NFC. */
export const DISPLAY_NAME_MAXIMUM_LENGTH = 256;

/** The longest a resource's description may be, in characters once normalized to NFC. */
export const DESCRIPTION_MAXIMUM_LENGTH = 4096;

/** The refusals the resource operations answer, beside those every Management API operation may. */
export const RESOURCE_PROBLEMS = Object.freeze({
	accessLevelRequired: problem(
		'accessLevelRequired',
		422,
		'Access level required',
		'A registration names its accessLevel: open, registered or grant.',
	),
	alreadyExists: problem(
		'alreadyExists',
		409,
		'Resource already registered',
		'A resource holds this externalId in some letter case, a retired one included: one externalId names one resource.',
	),
	applicationNotFound: problem(
		'applicationNotFound',
		404,
		'Application not found',
		'No registered application has the applicationId named.',
	),
	descriptionTooLong: problem(
		'descriptionTooLong',
		422,
		'Description too long',
		`description holds at most ${DESCRIPTION_MAXIMUM_LENGTH} characters once normalized to NFC.`,
	),
	displayNameBlank: problem(
		'displayNameBlank',
		422,
		'Display name blank',
		'displayName must hold more than whitespace.',
	),
	displayNameTooLong: problem(
		'displayNameTooLong',
		422,
		'Display name too long',
		`displayName holds at most ${DISPLAY_NAME_MAXIMUM_LENGTH} characters once normalized to NFC.`,
	),
	grantsOrInvitationsRemain: problem(
		'grantsOrInvitationsRemain',
		409,
		'Grants or invitations remain',
		"A resource can be retired only when its owner grants are its only live grants and no invitation to it is pending. Revoke the other grants first; revoking the resource's access revokes them and withdraws its pending invitations at once.",
	),
	invalidResourceRevocationReason: problem(
		'invalidResourceRevocationReason',
		422,
		'Reason not accepted',
		'reason is one of credentialCompromise, custodianRequest or securityIncident.',
	),
	memberNotSettable: problem(
		'memberNotSettable',
		422,
		'Member not settable',
		'The update names a member it may not set. Only accessLevel, curatorsReachStagedRecords, description, details and displayName can be changed; a resource keeps the externalId it was registered under.',
	),
	noAuthorityOnResource: STANDING_PROBLEMS.noAuthorityOnResource,
	ownerNamedTwice: problem(
		'ownerNamedTwice',
		422,
		'Owner named twice',
		'owners names each person once, by one subject or one address.',
	),
	ownWideningRequest: problem(
		'ownWideningRequest',
		403,
		'Own widening request',
		'A widening request is confirmed or declined by someone other than the person who asked for it: ask another owner or a platform administrator to decide it, or withdraw the request.',
	),
	registrationHasHistory: problem(
		'registrationHasHistory',
		422,
		'Registration has history',
		'Only a registration that never held a grant, an invitation, a grant request or a group, and was never retired, can be deleted. Retire the resource instead.',
	),
	resourceNotFound: STANDING_PROBLEMS.resourceNotFound,
	retiredListedToAdministrators: problem(
		'administratorOnly',
		403,
		'For platform administrators alone',
		'Retired resources are listed to platform administrators alone: leave includeRetired out, or send it false.',
	),
	unknownAccessLevel: problem(
		'unknownAccessLevel',
		422,
		'Unknown access level',
		'accessLevel is one of open, registered and grant.',
	),
	unknownApplication: problem(
		'unknownApplication',
		422,
		'Unknown application',
		'Each id in applications names a registered application; nothing of the registration was written.',
	),
	unknownResourceDetail: problem(
		'unknownResourceDetail',
		422,
		'Unknown resource detail',
		'Each member of details names a resource detail the instance defines; GET /admin/resource-details lists them.',
	),
	unknownWideningDecision: problem('unknownDecision', 422, 'Unknown decision', 'decision is confirm or decline.'),
	wideningAskerLostStanding: problem(
		'wideningAskerLostStanding',
		409,
		'Asker lost standing',
		'The person who asked for this widening no longer owns the resource and is no longer a platform administrator, so the widening cannot be confirmed. They or someone else may ask again.',
	),
	wideningDecided: problem(
		'wideningDecided',
		409,
		'Widening already decided',
		'This widening request was confirmed or declined already, and keeps that decision.',
	),
	wideningLapsed: problem(
		'wideningLapsed',
		409,
		'Widening lapsed',
		`This widening request reached ${WIDENING_LAPSE_DAYS} days undecided and can no longer be decided: ask again.`,
	),
	wideningNotAlone: problem(
		'wideningNotAlone',
		422,
		'Widening not alone',
		'An update that widens the access level, or turns curatorsReachStagedRecords on, waits for someone else to confirm it, so it may change nothing else: send the widening alone and the other changes separately.',
	),
	wideningOfRetiredResource: problem(
		'wideningOfRetiredResource',
		409,
		'Widening of a retired resource',
		"The resource is retired, and a retired resource's access is never widened.",
	),
	wideningPending: problem(
		'wideningPending',
		409,
		'Widening already pending',
		'The resource already has a widening request waiting for a decision: decide it or withdraw it first.',
	),
	wideningRequestNotFound: problem(
		'wideningRequestNotFound',
		404,
		'Widening request not found',
		'No widening request has the id, or you may neither confirm nor see it.',
	),
	wideningSuperseded: problem(
		'wideningSuperseded',
		409,
		'Widening superseded',
		"The resource's access level, or whether its curators reach its staged records, changed after this widening was asked for, which closed it: ask again if the widening is still wanted.",
	),
	wideningWithdrawn: problem(
		'wideningWithdrawn',
		409,
		'Widening withdrawn',
		'The person who asked withdrew this widening request, so it can no longer be decided.',
	),
});

/**
 * The refusal of a registration whose externalId a resource holds already, naming that resource's externalId as
 * stored when one is found, and left without it when the re-read finds none.
 *
 * @param existing the externalId as stored of the resource holding the one sent, or `undefined` when none is found.
 */
export const resourceAlreadyExists = (existing: string | undefined): Problem =>
	existing === undefined
		? RESOURCE_PROBLEMS.alreadyExists
		: Object.freeze({ ...RESOURCE_PROBLEMS.alreadyExists, existingExternalId: existing });

// The items of a list in prose: `a`, `a and b`, or `a, b and c`, each item as given.
const inProse = (items: readonly string[]): string => {
	const last = items.at(-1) ?? '';
	return items.length < 2 ? last : `${items.slice(0, -1).join(', ')} and ${last}`;
};

// One refusal for each rule of an externalId's form that names no length, each naming its rule alone.
const EXTERNAL_ID_PROBLEMS: Readonly<Record<Exclude<ExternalIdRule, 'length'>, Problem>> = Object.freeze({
	characters: problem(
		'externalIdCharacters',
		422,
		'externalId holds a character it may not',
		'externalId starts with an ASCII letter or digit, and holds ASCII letters, digits, dots, underscores and hyphens alone.',
	),
	filterMarker: problem(
		'externalIdFilterMarker',
		422,
		'externalId holds a filter marker',
		`externalId holds none of the filter markers ${inProse(FILTER_MARKERS)}.`,
	),
	normalization: problem(
		'externalIdNotNormalized',
		422,
		'externalId not in NFC',
		'externalId is sent in Unicode normalization form C.',
	),
});

// The refusal of an externalId holding too many or too few characters, naming the instance's maximum.
const externalIdLengthProblem = (maximumLength: number): Problem =>
	problem(
		'externalIdLength',
		422,
		'externalId length',
		`externalId holds from ${EXTERNAL_ID_MINIMUM_LENGTH} to ${maximumLength} characters.`,
	);

/**
 * The refusal of an externalId breaking a rule of its form, naming that rule. A length rule names the instance's
 * maximum, and no refusal quotes the externalId sent.
 *
 * @param rule the rule broken.
 * @param maximumLength the instance's `externalIdMaximumLength` setting.
 */
export const externalIdProblem = (rule: ExternalIdRule, maximumLength: number): Problem =>
	rule === 'length' ? externalIdLengthProblem(maximumLength) : EXTERNAL_ID_PROBLEMS[rule];

// One refusal for each rule of a resource detail's name, each naming its rule alone.
const RESOURCE_DETAIL_NAME_PROBLEMS: Readonly<Record<ResourceDetailNameRule, Problem>> = Object.freeze({
	characters: problem(
		'resourceDetailNameCharacters',
		422,
		'Resource detail name holds a character it may not',
		'name starts with an ASCII letter and holds ASCII letters, digits and underscores alone.',
	),
	length: problem(
		'resourceDetailNameLength',
		422,
		'Resource detail name length',
		`name holds from 1 to ${RESOURCE_DETAIL_NAME_MAXIMUM_LENGTH} characters.`,
	),
});

/**
 * The refusal of a resource detail's name breaking a rule of its form, naming that rule.
 *
 * @param rule the rule broken.
 */
export const resourceDetailNameProblem = (rule: ResourceDetailNameRule): Problem => RESOURCE_DETAIL_NAME_PROBLEMS[rule];

/**
 * The refusal of a definition whose name a resource detail already holds in some letter case, naming that detail by
 * the spelling it was defined under.
 *
 * @param existing the name of the detail holding the name.
 */
export const resourceDetailAlreadyExists = (existing: string): Problem =>
	problem(
		'alreadyExists',
		409,
		'Resource detail already defined',
		`The resource detail ${existing} holds that name, in some letter case, so choose another name.`,
	);
