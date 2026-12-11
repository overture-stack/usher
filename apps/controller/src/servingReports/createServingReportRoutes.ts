import type { FastifyError, FastifyReply, FastifyRequest, RouteOptions } from 'fastify';
import type pg from 'pg';

import { SHARE_EXCEEDED_RETRY_AFTER_SECONDS } from '../admission/index.js';
import type { Actor, AuditTransaction } from '../eventLog/index.js';
import { failureCodeOf, failureNameOf } from '../failures/index.js';
import { PROBLEMS, unreadableBody } from '../managementApi/index.js';
import { isStorableText } from '../store/index.js';
import { CommitUnconfirmed } from '../storeTimeout/index.js';
import { readServingReport } from './readServingReport.js';
import { servingReportClearedEvent, servingReportedEvent } from './servingReportEvents.js';
import { SERVING_REPORT_PROBLEMS, sendServingReportProblem } from './servingReportProblems.js';
import { findServedResource, removeServingReport, writeServingReport } from './servingReportStore.js';
import type { ServingReportSettings } from './types.js';

/** The path the serving report routes are served at, `{externalId}` standing for a resource's. */
export const SERVING_REPORT_PATH = '/serving-reports/:externalId';

/** The line naming a failure of the store while a serving report was answered. */
export const SERVING_REPORT_STORE_FAILED = 'servingReports.storeFailed';

/** The line naming a failure the Controller did not expect, answered 500. */
export const SERVING_REPORT_UNEXPECTED_FAILURE = 'servingReports.unexpectedFailure';

/**
 * What a report assertion's `jti` is recorded after, in the table the stream's assertions share, so a
 * report's `jti` and a channel assertion's can never be taken for one another.
 */
const SERVING_REPORT_JTI_PREFIX = 'servingReport:';

/** The largest request body the routes read, in bytes: 64 KiB. */
const BODY_LIMIT_BYTES = 65_536;

const BODY_TOO_LARGE = 'FST_ERR_CTP_BODY_TOO_LARGE';

// The framework's codes for a body it could not read, each answered as the request's fault.
const CONTENT_PARSING = 'FST_ERR_CTP_';

// A report is the application's own act: the application, by its id, is the actor.
const actorOf = (applicationId: string): Actor => ({ id: applicationId, type: 'application' });

// What a change gave: it was made, or the application serves no such resource.
type Outcome = { kind: 'changed' } | { kind: 'notServed' };

const CHANGED: Outcome = Object.freeze({ kind: 'changed' });

const NOT_SERVED: Outcome = Object.freeze({ kind: 'notServed' });

const externalIdOf = ({ params }: FastifyRequest): string =>
	typeof params === 'object' && params !== null && 'externalId' in params && typeof params.externalId === 'string'
		? params.externalId
		: '';

const bodyOf = ({ body }: FastifyRequest): Uint8Array | undefined => (body instanceof Uint8Array ? body : undefined);

const answered = (reply: FastifyReply): FastifyReply => reply.code(204).header('cache-control', 'no-store').send();

/**
 * Creates the routes an application serving a resource reports it cannot serve it by, and clears the
 * report by, outside `/admin` and beside the revocation channel: `PUT /serving-reports/{externalId}`
 * with a body of `code` and, where there is one, `detail`, which sets the application's one report on
 * the resource, replacing the one it held; and `DELETE /serving-reports/{externalId}`, which clears
 * it. Each answers 204.
 *
 * Every request carries a serving report assertion, checked first, from memory, and refused 401 as the
 * revocation channel refuses a channel assertion: one that could not be verified is counted, and one
 * that verified and is refused anyway is handed to the instance's recorder of refused assertions. An
 * assertion verified is recorded as used, once across every instance sharing the store, before
 * anything else the request carries is read, and a second presentation is refused 401 as
 * `reusedAssertion`. Each request's store work, recording the assertion and then the change, takes a
 * place within its application's share of the pool, and one past its share while the pool is
 * contended is refused 503 `admissionShareExceeded` at once, with `Retry-After`. The body is read
 * as the Management API reads one, then its code and detail are judged by the report's rules, refused
 * 422. A path naming text the store cannot hold is refused 400 `unrepresentableText` before the
 * assertion is recorded, which leaves it unspent. A resource the application does not serve, and one
 * that does not exist, are both refused 404
 * `resourceNotServed`, one answer, whatever the resource is. A change commits in one transaction with
 * its `resource.servingReport` event, which never records the detail; clearing a report the
 * application does not hold succeeds and records nothing. A store that cannot take the change is
 * answered 503, and no report is written. Every answer is `no-store`.
 *
 * @param settings what the routes verify, record and write with.
 */
export const createServingReportRoutes = ({
	admission,
	assertionRefusals,
	clock,
	databaseSchema,
	eventLog,
	rejections,
	sharesExceeded,
	trail,
	usedAssertions,
	verifier,
}: ServingReportSettings): readonly RouteOptions[] => {
	// The application a request's assertion verified for, once it is admitted.
	const admitted = new WeakMap<FastifyRequest, string>();

	const storeFailed = (reply: FastifyReply, failure: unknown): FastifyReply => {
		if (failure instanceof CommitUnconfirmed) {
			return sendServingReportProblem(reply, SERVING_REPORT_PROBLEMS.outcomeUnknown);
		}
		const code = failureCodeOf(failure);
		eventLog.error(SERVING_REPORT_STORE_FAILED, {
			...(code === undefined ? {} : { code }),
			route: SERVING_REPORT_PATH,
		});
		return sendServingReportProblem(reply, SERVING_REPORT_PROBLEMS.storeUnavailable);
	};

	const overShare = (reply: FastifyReply, applicationId: string): FastifyReply => {
		sharesExceeded.count(applicationId);
		return sendServingReportProblem(
			reply,
			SERVING_REPORT_PROBLEMS.admissionShareExceeded,
			SHARE_EXCEEDED_RETRY_AFTER_SECONDS,
		);
	};

	// An assertion that could not be verified costs nothing to send, so it is counted; one that verified
	// and is refused anyway goes to the recorder. Either is answered from memory, so the store never
	// delays it. One verified is recorded as used within its application's share, before anything else
	// the request carries is read.
	const admit = async (request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply | undefined> => {
		const check = await verifier.verify(request.raw.rawHeaders);
		if (check.kind === 'unverified') {
			rejections.count(check.reason, check.applicationId);
			return sendServingReportProblem(reply, SERVING_REPORT_PROBLEMS.servingReportAssertionRefused);
		}
		if (check.kind === 'refused') {
			assertionRefusals.refused({
				applicationId: check.applicationId,
				reason: check.reason,
				signingInputDigest: check.signingInputDigest,
				sourceIp: request.ip,
			});
			return sendServingReportProblem(reply, SERVING_REPORT_PROBLEMS.servingReportAssertionRefused);
		}
		const { acceptedUntil, id, key, signingInputDigest } = check.assertion;
		const { applicationId } = key;
		// A path holding a NUL or an unpaired surrogate names no resource the store could hold, and is
		// refused before the store is touched, the assertion left unspent.
		if (!isStorableText(externalIdOf(request))) {
			return sendServingReportProblem(reply, PROBLEMS.unrepresentableText);
		}
		const recorded = await admission
			.within(applicationId, 'credential', () =>
				usedAssertions.record(applicationId, `${SERVING_REPORT_JTI_PREFIX}${id}`, acceptedUntil),
			)
			.then(
				(outcome) => ({ kind: 'recorded' as const, outcome }),
				(failure: unknown) => ({ failure, kind: 'failed' as const }),
			);
		if (recorded.kind === 'failed') {
			return storeFailed(reply, recorded.failure);
		}
		if (recorded.outcome.kind === 'overShare') {
			return overShare(reply, applicationId);
		}
		if (!recorded.outcome.result) {
			assertionRefusals.refused({
				applicationId,
				reason: 'reusedAssertion',
				signingInputDigest,
				sourceIp: request.ip,
			});
			return sendServingReportProblem(reply, SERVING_REPORT_PROBLEMS.servingReportAssertionRefused);
		}
		admitted.set(request, applicationId);
		return undefined;
	};

	// A change in one transaction with its event, within the application's share. A resource the
	// application serves not, or one no resource holds, gives the one outcome.
	const change = async (
		reply: FastifyReply,
		applicationId: string,
		externalId: string,
		apply: (transaction: AuditTransaction<pg.PoolClient>, resourceId: string) => Promise<void>,
	): Promise<FastifyReply> => {
		const outcome = await admission
			.within(applicationId, 'credential', () =>
				trail.inTransaction(actorOf(applicationId), async (transaction): Promise<Outcome> => {
					const resourceId = await findServedResource(transaction.connection, databaseSchema, {
						applicationId,
						externalId,
					});
					if (resourceId === undefined) {
						return NOT_SERVED;
					}
					await apply(transaction, resourceId);
					return CHANGED;
				}),
			)
			.then(
				(admittedOutcome) => ({ kind: 'settled' as const, admittedOutcome }),
				(failure: unknown) => ({ failure, kind: 'failed' as const }),
			);
		if (outcome.kind === 'failed') {
			return storeFailed(reply, outcome.failure);
		}
		if (outcome.admittedOutcome.kind === 'overShare') {
			return overShare(reply, applicationId);
		}
		return outcome.admittedOutcome.result.kind === 'changed'
			? answered(reply)
			: sendServingReportProblem(reply, SERVING_REPORT_PROBLEMS.resourceNotServed);
	};

	const errorHandler = async (
		error: FastifyError,
		_request: FastifyRequest,
		reply: FastifyReply,
	): Promise<FastifyReply | undefined> => {
		const code = failureCodeOf(error);
		if (code === BODY_TOO_LARGE) {
			return sendServingReportProblem(reply, PROBLEMS.bodyTooLarge);
		}
		if (code?.startsWith(CONTENT_PARSING) === true && (error.statusCode ?? 500) < 500) {
			return sendServingReportProblem(reply, unreadableBody('could not be read'));
		}
		eventLog.error(SERVING_REPORT_UNEXPECTED_FAILURE, {
			error: code ?? failureNameOf(error),
			route: SERVING_REPORT_PATH,
		});
		return reply.sent ? undefined : sendServingReportProblem(reply, SERVING_REPORT_PROBLEMS.internalError);
	};

	const setting: RouteOptions = {
		bodyLimit: BODY_LIMIT_BYTES,
		errorHandler,
		exposeHeadRoute: false,
		handler: async (request, reply) => {
			const applicationId = admitted.get(request);
			if (applicationId === undefined) {
				return sendServingReportProblem(reply, SERVING_REPORT_PROBLEMS.internalError);
			}
			const reading = readServingReport(bodyOf(request), request.headers['content-type']);
			if (reading.kind === 'refused') {
				return sendServingReportProblem(reply, reading.problem);
			}
			const { report } = reading;
			const externalId = externalIdOf(request);
			return change(reply, applicationId, externalId, async ({ connection, record }, resourceId) => {
				await writeServingReport(connection, databaseSchema, {
					applicationId,
					report,
					reportedAt: new Date(clock.now()),
					resourceId,
				});
				await record(servingReportedEvent({ code: report.code, externalId, sourceIp: request.ip }));
			});
		},
		method: 'PUT',
		onRequest: admit,
		url: SERVING_REPORT_PATH,
	};

	const clearing: RouteOptions = {
		bodyLimit: BODY_LIMIT_BYTES,
		errorHandler,
		exposeHeadRoute: false,
		handler: async (request, reply) => {
			const applicationId = admitted.get(request);
			if (applicationId === undefined) {
				return sendServingReportProblem(reply, SERVING_REPORT_PROBLEMS.internalError);
			}
			const body = bodyOf(request);
			if (body !== undefined && body.length > 0) {
				return sendServingReportProblem(reply, unreadableBody('is not taken by this operation'));
			}
			const externalId = externalIdOf(request);
			return change(reply, applicationId, externalId, async ({ connection, record }, resourceId) => {
				const code = await removeServingReport(connection, databaseSchema, { applicationId, resourceId });
				if (code !== undefined) {
					await record(servingReportClearedEvent({ code, externalId, sourceIp: request.ip }));
				}
			});
		},
		method: 'DELETE',
		onRequest: admit,
		url: SERVING_REPORT_PATH,
	};

	return [setting, clearing];
};
