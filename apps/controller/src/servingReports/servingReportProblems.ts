import type { FastifyReply } from 'fastify';

import { problem, type Problem } from '../http/index.js';
import {
	SERVING_REPORT_CODE_MAXIMUM_LENGTH,
	SERVING_REPORT_CODE_MINIMUM_LENGTH,
	SERVING_REPORT_DETAIL_MAXIMUM_LENGTH,
} from './servingReportRules.js';

/**
 * The refusals the serving report routes answer, each naming the rule broken and no value sent. Every
 * refused assertion is answered alike, and a resource the application does not serve is answered as
 * one that does not exist.
 */
export const SERVING_REPORT_PROBLEMS = Object.freeze({
	admissionShareExceeded: problem(
		'admissionShareExceeded',
		503,
		'Admission share exceeded',
		"The application's requests in flight fill its share of the controller, and no connection is free to lend, so nothing was recorded. Try again once the seconds in Retry-After have passed.",
	),
	internalError: problem(
		'internalError',
		500,
		'Internal error',
		'The Controller failed to answer this request, and nothing of it was written.',
	),
	outcomeUnknown: problem(
		'outcomeUnknown',
		503,
		'Outcome unknown',
		'The store did not confirm whether this change was made. Send the same request again with a new assertion.',
	),
	resourceNotServed: problem(
		'resourceNotServed',
		404,
		'Resource not served',
		'This application serves no resource with that externalId.',
	),
	servingReportAssertionRefused: problem(
		'servingReportAssertionRefused',
		401,
		'Serving report assertion refused',
		'Send one Bearer serving report assertion: HS256 under the serving-report subkey of a live key of the application it names in iss, typed usher-report+jwt, for usher:controller, living at most 60 seconds, current, and with a jti never presented before.',
	),
	servingReportCode: problem(
		'servingReportCode',
		422,
		'Serving report code refused',
		`A code is a camelCase identifier of ${SERVING_REPORT_CODE_MINIMUM_LENGTH} to ${SERVING_REPORT_CODE_MAXIMUM_LENGTH} characters: a lowercase letter, then letters and digits.`,
	),
	servingReportDetail: problem(
		'servingReportDetail',
		422,
		'Serving report detail refused',
		`A detail is plain text of at most ${SERVING_REPORT_DETAIL_MAXIMUM_LENGTH} code points, in Unicode normalization form C, holding no control character.`,
	),
	storeUnavailable: problem(
		'storeUnavailable',
		503,
		'Policy store unavailable',
		'The policy store cannot take this request now, and nothing of it was written. Try again with a new assertion.',
	),
});

/**
 * Answers a refusal of the serving report routes: its status, its problem details as JSON, `no-store`,
 * the `WWW-Authenticate` naming the Bearer scheme for a refused assertion, so every one is answered
 * alike, and `Retry-After` when the refusal names a time to wait.
 *
 * @param reply the reply.
 * @param refusal the problem.
 * @param retryAfterSeconds the whole seconds to wait before trying again, for a refusal naming them.
 */
export const sendServingReportProblem = (
	reply: FastifyReply,
	refusal: Problem,
	retryAfterSeconds?: number,
): FastifyReply =>
	reply
		.code(refusal.status)
		.headers({
			'cache-control': 'no-store',
			'content-type': 'application/problem+json',
			...(retryAfterSeconds === undefined ? {} : { 'retry-after': String(retryAfterSeconds) }),
			...(refusal.status === 401 ? { 'www-authenticate': 'Bearer' } : {}),
		})
		.send(JSON.stringify(refusal));
