import type { RouteOptions } from 'fastify';

import {
	type EventMembers,
	type ManagementDependencies,
	type ManagementOperation,
	managementRoute,
	type NamedByRequest,
	type OperationOutcome,
} from '../managementApi/index.js';
import { actorOf, answered, changeOutcome, noInput, refuseWithin } from './operationOutcomes.js';
import { readResourceDetailDefinition } from './readResourceDetailDefinition.js';
import { resourceDetailNameRuleBroken } from './resourceDetailName.js';
import { resourceDetailAlreadyExists } from './resourceProblems.js';
import { insertResourceDetail, listResourceDetails } from './resourceStore.js';
import type { ResourceDetailDefinition, ResourceDetailOperationsSettings } from './types.js';

// The detail a refused definition names, recorded beside its refusal when the name is one a detail could take: the
// caller's text is never recorded as it was sent.
const namedDefinition = async ({ body }: NamedByRequest): Promise<EventMembers> => {
	const name = body?.['name'];
	return typeof name === 'string' && resourceDetailNameRuleBroken(name) === undefined ? { detailName: name } : {};
};

/**
 * Creates the routes of the Management API's resource detail operations: listing the definitions and defining one.
 * Both refuse a service account 403 `serviceAccountNotPermitted`, and everyone while Usher has no administrator
 * 403 `noAdministratorYet`, before anything is read.
 *
 * Listing (`listResourceDetails`, `GET /admin/resource-details`) is for any signed-in principal. It answers every
 * definition as its name and its description, ordered by name in byte order, and never a value any resource holds.
 * It records nothing.
 *
 * Defining (`defineResourceDetail`, `POST /admin/resource-details`) is for platform administrators alone, refused
 * 403 `administratorOnly` before the body is read. The body is read as {@link readResourceDetailDefinition} reads
 * it: a shape it cannot take is 400, a name breaking its form 422 `resourceDetailNameLength` or
 * `resourceDetailNameCharacters`, and a description over its limit 422 `descriptionTooLong`. A name another
 * detail holds in any letter case is refused 409 `alreadyExists`, naming that detail, judged by the store's own
 * index inside the change's transaction, so no second row is written even by a concurrent definition. A
 * definition commits its row with its `resourceDetail.definition` event, at `info`, naming the detail and its
 * description, and answers 201 with the name and the description. A refusal is recorded as
 * `resourceDetail.definition` at warning, naming the detail where its name is one a detail could take. A definition
 * takes no lock on the lookups of details: details are defined and listed, never removed nor renamed.
 *
 * @param settings the schema, the store and the trail.
 * @param dependencies what every Management API operation's route is built on.
 */
export const createResourceDetailRoutes = (
	{ settings: { databaseSchema }, store, trail }: ResourceDetailOperationsSettings,
	dependencies: ManagementDependencies,
): readonly RouteOptions[] => {
	const listing: ManagementOperation<undefined> = {
		administratorOnly: false,
		body: 'none',
		method: 'GET',
		readInput: noInput,
		route: '/admin/resource-details',
		run: async () => {
			const details = await listResourceDetails(store, databaseSchema);
			return answered(200, { details: details.map(({ description, name }) => ({ description, name })) });
		},
	};

	const definition: ManagementOperation<ResourceDetailDefinition> = {
		administratorOnly: true,
		body: 'required',
		event: { named: namedDefinition, type: 'resourceDetail.definition' },
		method: 'POST',
		readInput: (body) => readResourceDetailDefinition(body),
		route: '/admin/resource-details',
		run: ({ input, principal, sourceIp }) =>
			changeOutcome(
				trail.inTransaction(actorOf(principal), async ({ connection, record }): Promise<OperationOutcome> => {
					const insertion = await insertResourceDetail(connection, databaseSchema, input);
					if (insertion.kind === 'taken') {
						refuseWithin(resourceDetailAlreadyExists(insertion.existing));
					}
					await record({
						data: {
							description: input.description,
							detailName: input.name,
							result: 'succeeded',
							sourceIp,
						},
						severity: 'info',
						type: 'resourceDetail.definition',
					});
					return answered(201, { description: input.description, name: input.name });
				}),
			),
	};

	return [managementRoute(listing, dependencies), managementRoute(definition, dependencies)];
};
