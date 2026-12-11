export { createResourceDetailRoutes } from './createResourceDetailRoutes.js';
export { createResourceRoutes } from './createResourceRoutes.js';
export { externalIdRulesBroken } from './externalId.js';
export { descriptionRuleBroken, displayNameRuleBroken } from './resourceDetailRules.js';
export { insertResource, registeredApplications, serveResource } from './resourceStore.js';
export type {
	DescriptionRule,
	DisplayNameRule,
	ExternalIdRuleDetail,
	ResourceDetailOperationsSettings,
	ResourceOperationsSettings,
} from './types.js';
