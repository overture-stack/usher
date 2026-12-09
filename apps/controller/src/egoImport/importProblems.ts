import { problem } from '../http/index.js';

/** The refusals the EGO import answers of its own. */
export const IMPORT_PROBLEMS = Object.freeze({
	alreadyExists: problem(
		'alreadyExists',
		409,
		'Resource registered meanwhile',
		"A resource was registered under one of the run's study ids while it ran, so nothing of the run was written. Run it again.",
	),
	directoryNotConfigured: problem(
		'directoryNotConfigured',
		503,
		'Directory not configured',
		"The import finds each member's account through the identity provider's directory, and none is configured.",
	),
	directoryUnavailable: problem(
		'directoryUnavailable',
		503,
		'Directory unavailable',
		"The identity provider's directory could not answer every lookup the run needs, so nothing of it was written. Try again later.",
	),
	importNeedsAnAudience: problem(
		'importNeedsAnAudience',
		422,
		'No audience named',
		'audiences names at least one application, to serve each resource the run registers.',
	),
	submitterCategoryMissing: problem(
		'categoryNotOffered',
		422,
		'Submitter category missing',
		"This instance's submitter category is not in the store: a problem in the instance's configuration, not in this request.",
	),
	submitterCategoryUnset: problem(
		'submitterCategoryUnset',
		422,
		'Submitter category not set',
		"The import gives each submitter a grant on the instance's submitter category, and the instance sets none: set submitterCategory, then import again.",
	),
	unknownApplication: problem(
		'unknownApplication',
		422,
		'Unknown application',
		'Each id in audiences names a registered application; nothing of the run was written.',
	),
});
