import { problem, type Problem } from '../http/index.js';

/** The refusals the settings operations answer beyond the Management API's own. */
export const SETTINGS_PROBLEMS = Object.freeze({
	backChannelLogoutNeedsAudiences: problem(
		'backChannelLogoutNeedsAudiences',
		409,
		'Back-channel logout needs audiences',
		'The backChannelLogout setting cannot be on while USHER_BACK_CHANNEL_LOGOUT_AUDIENCES is empty: list the platform client identifiers there, or set backChannelLogout to false.',
	),
	changeLocksOutCaller: problem(
		'changeLocksOutCaller',
		409,
		'Change locks out the caller',
		"The caller's own access token would fail under the new signInTokenMaximumLifetimeSeconds, so the change is refused. Request a change the caller's token can meet.",
	),
	storedSettingsInvalid: problem(
		'storedSettingsInvalid',
		503,
		'Stored settings invalid',
		'A stored setting breaks its rule, so the settings cannot be answered. Correct its row in the store, then try again.',
	),
	unregisteredRuleCategory: problem(
		'unregisteredRuleCategory',
		422,
		'Unregistered rule category',
		'Each category a grant rule names is a global category the instance has registered.',
	),
	unregisteredSubmitterCategory: problem(
		'unregisteredSubmitterCategory',
		422,
		'Unregistered submitter category',
		'The submitter category is a global category the instance has registered.',
	),
}) satisfies Readonly<Record<string, Problem>>;

/**
 * The refusal of a lowering of `externalIdMaximumLength` below the longest externalId a resource holds, a retired
 * one included. It names that length and never the externalId.
 *
 * @param longest the length, in characters, of the longest externalId held.
 */
export const longerExternalIdHeld = (longest: number): Problem =>
	problem(
		'longerExternalIdHeld',
		409,
		'Longer externalId held',
		`A resource holds an externalId of ${longest} characters, a retired one included, so externalIdMaximumLength cannot be set below ${longest}.`,
	);
