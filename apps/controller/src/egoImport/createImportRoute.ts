import { randomUUID } from 'node:crypto';

import type { RouteOptions } from 'fastify';
import type pg from 'pg';

import type { Directory } from '../directory/index.js';
import type { Actor, AuditEvent, AuditTrail, EventLog, JsonValue } from '../eventLog/index.js';
import { findOrRecordPerson } from '../findOrRecordPerson.js';
import { sqlGrantStore, writeGrant } from '../grants/index.js';
import type { Problem } from '../http/index.js';
import {
	type ManagementDependencies,
	type ManagementOperation,
	managementRoute,
	OperationDefect,
	type OperationOutcome,
	type Principal,
	type StoreReader,
} from '../managementApi/index.js';
import { insertResource, registeredApplications, serveResource } from '../resources/index.js';
import type { ControllerSettings } from '../settings/index.js';
import { IMPORT_PROBLEMS } from './importProblems.js';
import { importLookups } from './importLookups.js';
import { readImportState, writeDetailValues } from './importStore.js';
import { lookUpAll } from './lookUpAll.js';
import { planImport } from './planImport.js';
import { type ImportRequest, readImportRequest } from './readImportRequest.js';
import type { DirectoryAnswers, ImportPlan, ImportReport } from './types.js';

/** The import's request body limit: 10 MiB, for an export of up to 2,000 policies and 20,000 people. */
export const IMPORT_BODY_LIMIT_BYTES = 10 * 1024 * 1024;

// A real run's own transaction timeout, in place of the store's: long enough to write every
// resource and grant of an instance's whole EGO export in one transaction, as a one-off run does.
const IMPORT_TIMEOUT_MILLISECONDS = 15 * 60 * 1000;

/** What the EGO import's route is built on. */
export interface ImportRouteSettings {
	/** Where each member's account is sought. */
	directory: Pick<Directory, 'accountOf' | 'resolveAddress'>;

	/** Where a dry run's line is written. */
	eventLog: Pick<EventLog, 'info'>;

	/**
	 * The clock, the schema, the trusted issuer, the instance's maximum externalId length, and the
	 * submitter category an imported grant takes.
	 */
	settings: Pick<
		ControllerSettings,
		'clock' | 'databaseSchema' | 'externalIdMaximumLength' | 'identityProviderIssuer' | 'submitterCategory'
	>;

	/** Where a dry run reads the store, on the control pool. */
	store: StoreReader;

	/** Where a real run runs, on the control pool, recording its events. */
	trail: Pick<AuditTrail<pg.PoolClient>, 'inTransaction'>;
}

// A refusal reached inside a real run's transaction, thrown so it rolls back whole.
class RefusedWithin extends Error {
	readonly problem: Problem;

	constructor(problem: Problem) {
		super(problem.code);
		this.problem = problem;
	}
}

const refuseWithin = (problem: Problem): never => {
	throw new RefusedWithin(problem);
};

const actorOf = ({ subject, type }: Principal): Actor => ({ id: subject, type });

const answered = (report: ImportReport, dryRun: boolean): OperationOutcome => ({
	body: JSON.parse(JSON.stringify({ ...report, dryRun })) as JsonValue,
	forbidsStoring: true,
	kind: 'answered',
	status: 200,
});

// The counts `import.run` and a dry run's line carry, by the names the audit events give them.
const countsOf = (report: ImportReport): Readonly<Record<string, number>> => ({
	allStudyHoldings: report.allStudyAccess.length,
	dataWithoutPolicy: report.dataWithoutPolicy.length,
	grantsWritten: report.studies.flatMap(({ members }) => members).filter(({ reason }) => reason === null).length,
	resourcesWithoutOwner: report.resourcesWithoutOwner.length,
	selfGrantsRefused: report.studies.flatMap(({ members }) => members).filter(({ reason }) => reason === 'selfNamed')
		.length,
	studiesRegistered: report.studies.filter(({ outcome }) => outcome === 'registered').length,
	studiesReported: report.studies.filter(({ outcome }) => outcome === 'reported').length,
	studiesSkipped: report.studies.filter(({ outcome }) => outcome === 'skipped').length,
});

// Plans a run. A throw from the planner is a Controller defect, not a store failure.
const planned = (input: Parameters<typeof planImport>[0]): ImportPlan => {
	try {
		return planImport(input);
	} catch (failure) {
		throw new OperationDefect('the import could not be planned from the answers it gathered', { cause: failure });
	}
};

/**
 * Creates the route of the EGO import, `POST /admin/imports/ego`, for platform administrators, reading
 * a body of up to {@link IMPORT_BODY_LIMIT_BYTES} once the administrator is admitted. The instance's
 * `externalIdMaximumLength` is read once per run: a study whose id is longer is reported `tooLong`.
 *
 * A run names its configuration, its audiences and EGO's export in its body, as
 * {@link readImportRequest} reads them. A run naming no audience is refused 422
 * `importNeedsAnAudience`. Every lookup {@link importLookups} names is then asked of the directory, a
 * few at a time: with no directory configured the run is answered 503 `directoryNotConfigured`, and
 * with one unable to answer any lookup, 503 `directoryUnavailable`, nothing written either way.
 *
 * A dry run reads the store, plans the run as {@link planImport} does, writes one
 * `egoImport.dryRun` line naming the administrator and the counts, and answers the report with
 * `dryRun` true; a plan writing a submitter grant while the instance sets no submitter category is
 * refused 422 `submitterCategoryUnset` instead, as a real run is. A real run does the same inside one transaction of its own timeout: an audience
 * naming no registered application refuses it 422 `unknownApplication`; it registers each resource
 * the plan registers, served by every audience, and writes each grant the plan writes, a submitter
 * grant on the instance's submitter category with its holder's acceptance recorded on their behalf. A
 * plan writing a submitter grant while the instance sets no submitter category refuses it 422
 * `submitterCategoryUnset`, before anything is written.
 * Every registration, grant and acceptance it records carries `origin` `egoImport` and `causedBy`,
 * the id of the `import.run` event recorded last, at `warning` severity, with the run's counts. If
 * another request registers one of the run's resources while it runs, the run is refused 409
 * `alreadyExists` and nothing is written. A plan the Controller cannot make from the answers it
 * gathered is a defect, answered 500.
 *
 * @param settings the directory, event log, Controller settings, store and trail.
 * @param dependencies what every Management API operation's route is built on.
 */
export const createImportRoute = (
	{ directory, eventLog, settings, store, trail }: ImportRouteSettings,
	dependencies: ManagementDependencies,
): RouteOptions => {
	const { clock, databaseSchema, identityProviderIssuer } = settings;

	const realRun = (
		{ audiences, configuration, export: exported }: ImportRequest,
		answers: DirectoryAnswers,
		principal: Principal,
		sourceIp: string,
		externalIdMaximumLength: number,
	): Promise<OperationOutcome> => {
		const now = new Date(clock.now());
		const runId = randomUUID();
		return trail
			.inTransaction(
				actorOf(principal),
				async ({ connection, record }): Promise<OperationOutcome> => {
					const applicationIds = await registeredApplications(connection, databaseSchema, audiences);
					if (applicationIds.length !== new Set(audiences.map((id) => id.toLowerCase())).size) {
						refuseWithin(IMPORT_PROBLEMS.unknownApplication);
					}
					const state = await readImportState(connection, {
						externalIdMaximumLength,
						issuer: identityProviderIssuer,
						now,
						schema: databaseSchema,
					});
					const plan = planned({
						administratorSubject: principal.subject,
						configuration,
						directory: answers,
						export: exported,
						store: state,
					});
					// A run writing submitter grants needs the category they take, so one finding none is
					// refused before anything is written, and the transaction rolls back whole.
					const submitterCategory =
						plan.writes.grants.length === 0
							? undefined
							: (settings.submitterCategory ?? refuseWithin(IMPORT_PROBLEMS.submitterCategoryUnset));
					const grants = sqlGrantStore(connection, {
						issuer: identityProviderIssuer,
						schema: databaseSchema,
					});
					const administrator = await findOrRecordPerson(
						connection,
						databaseSchema,
						{ issuer: identityProviderIssuer, subject: principal.subject },
						now,
					);
					const imported = { causedBy: runId, origin: 'egoImport' } as const;
					const registered = await plan.writes.resources.reduce<Promise<ReadonlyMap<string, string>>>(
						async (earlier, resource) => {
							const ids = await earlier;
							const id =
								(await insertResource(connection, databaseSchema, {
									accessLevel: resource.accessLevel,
									description: resource.description,
									displayName: resource.name,
									externalId: resource.externalId,
									owners: [],
									registeredAt: now,
									registeredBy: administrator,
								})) ?? refuseWithin(IMPORT_PROBLEMS.alreadyExists);
							await serveResource(connection, databaseSchema, { applicationIds, resourceId: id });
							await writeDetailValues(connection, databaseSchema, id, resource.detailValues);
							await record({
								data: {
									...imported,
									initialOwnerSubject: null,
									resourceId: resource.externalId,
									result: 'succeeded',
									sourceIp,
								},
								severity: 'info',
								type: 'resource.registration',
							});
							await applicationIds.reduce<Promise<unknown>>(
								(served, applicationId) =>
									served.then(() =>
										record({
											data: {
												applicationId,
												change: 'added',
												resourceId: resource.externalId,
												result: 'succeeded',
												sourceIp,
											},
											severity: 'info',
											type: 'application.servedResourcesChange',
										}),
									),
								Promise.resolve(),
							);
							return new Map([...ids, [resource.externalId, id]]);
						},
						Promise.resolve(new Map()),
					);
					const resourceIdOf = (externalId: string): string =>
						registered.get(externalId) ??
						state.resourceIds.get(externalId) ??
						(() => {
							throw new OperationDefect('a grant names a resource the run neither registered nor found');
						})();
					const role = plan.writes.grants.length === 0 ? undefined : await grants.findRole('submitter');
					const category =
						submitterCategory === undefined
							? undefined
							: ((await grants.findOfferedCategory(submitterCategory, '')) ??
								refuseWithin(IMPORT_PROBLEMS.submitterCategoryMissing));
					await plan.writes.grants.reduce<Promise<unknown>>(
						(earlier, { externalId, subject }) =>
							earlier.then(async () => {
								if (role === undefined || category === undefined) {
									throw new OperationDefect('a grant is written with no role or category found');
								}
								const written =
									(await writeGrant(grants, record, {
										autoAccept: true,
										category,
										causedBy: runId,
										creationId: runId,
										expiresAt: null,
										grantedAt: now,
										granter: { subject: principal.subject, userId: administrator },
										holderSubject: subject,
										origin: 'egoImport',
										resource: { externalId, id: resourceIdOf(externalId) },
										role,
										sourceIp,
									})) ??
									(() => {
										throw new OperationDefect('a grant the plan writes was held already');
									})();
								await record({
									data: {
										...imported,
										category: category.scopedName,
										decision: 'accepted',
										grantId: written.id,
										resourceId: externalId,
										result: 'succeeded',
										role: role.name,
										sourceIp,
									},
									severity: 'info',
									type: 'grant.decision',
								});
							}),
						Promise.resolve(),
					);
					const event: AuditEvent = {
						data: { ...countsOf(plan.report), result: 'succeeded', sourceIp },
						id: runId,
						severity: 'warning',
						type: 'import.run',
					};
					await record(event);
					return answered(plan.report, false);
				},
				{ timeoutMilliseconds: IMPORT_TIMEOUT_MILLISECONDS },
			)
			.catch((failure: unknown) => {
				if (failure instanceof RefusedWithin) {
					return { kind: 'refused' as const, problem: failure.problem };
				}
				throw failure;
			});
	};

	const dryRun = async (
		{ configuration, export: exported }: ImportRequest,
		answers: DirectoryAnswers,
		principal: Principal,
		externalIdMaximumLength: number,
	): Promise<OperationOutcome> => {
		const state = await readImportState(store, {
			externalIdMaximumLength,
			issuer: identityProviderIssuer,
			now: new Date(clock.now()),
			schema: databaseSchema,
		});
		const plan = planned({
			administratorSubject: principal.subject,
			configuration,
			directory: answers,
			export: exported,
			store: state,
		});
		if (plan.writes.grants.length > 0 && settings.submitterCategory === null) {
			return { kind: 'refused', problem: IMPORT_PROBLEMS.submitterCategoryUnset };
		}
		eventLog.info('egoImport.dryRun', { actorId: principal.subject, ...countsOf(plan.report) });
		return answered(plan.report, true);
	};

	const operation: ManagementOperation<ImportRequest> = {
		administratorOnly: true,
		body: 'required',
		bodyLimitBytes: IMPORT_BODY_LIMIT_BYTES,
		event: { named: async () => ({}), type: 'import.run' },
		method: 'POST',
		readInput: (body) => readImportRequest(body),
		route: '/admin/imports/ego',
		run: async ({ input, principal, sourceIp }) => {
			if (input.audiences.length === 0) {
				return { kind: 'refused', problem: IMPORT_PROBLEMS.importNeedsAnAudience };
			}
			const externalIdMaximumLength = settings.externalIdMaximumLength;
			const lookedUp = await lookUpAll(
				directory,
				importLookups(input.export, input.configuration, externalIdMaximumLength),
			);
			if (lookedUp.kind === 'unconfigured') {
				return { kind: 'unavailable', problem: IMPORT_PROBLEMS.directoryNotConfigured, severity: 'warning' };
			}
			if (lookedUp.kind === 'unavailable') {
				return { kind: 'unavailable', problem: IMPORT_PROBLEMS.directoryUnavailable };
			}
			return input.apply
				? realRun(input, lookedUp.answers, principal, sourceIp, externalIdMaximumLength)
				: dryRun(input, lookedUp.answers, principal, externalIdMaximumLength);
		},
	};
	return managementRoute(operation, dependencies);
};
