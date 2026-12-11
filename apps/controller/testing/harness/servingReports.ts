import { hkdfSync, randomUUID } from 'node:crypto';

import { SignJWT } from 'jose';
import type pg from 'pg';

import type { ControllerApplication } from './controller.js';
import { mergedHeaders, SYSTEM_CLOCK, type WireResponse } from './exchange.js';
import { POLICY_TABLES, qualified } from './policy.js';

// The serving report routes as the contract names them (the contract's `reportServing` and
// `clearServingReport`): an application serving a resource reports that it cannot serve it with a PUT,
// and clears the report with a DELETE, each under a serving report assertion. Every path, member,
// header, label and vocabulary the tests assume of them lives here, and every table in policy.ts.

/**
 * The HKDF label of the serving report subkey, as the Controller derives it from an application's
 * key: HKDF-SHA256 with an empty salt and the label as info, as every subkey is.
 */
export const SERVING_REPORT_SUBKEY_LABEL = 'usher/v1/serving-report';

/** The `typ` of a serving report assertion. */
export const SERVING_REPORT_ASSERTION_TYPE = 'usher-report+jwt';

/** The `aud` of a serving report assertion, as a channel assertion's: the Controller. */
export const SERVING_REPORT_ASSERTION_AUDIENCE = 'usher:controller';

/** The longest a serving report assertion lives, in seconds. */
export const SERVING_REPORT_ASSERTION_LIFETIME_SECONDS = 60;

/** The refusals the routes answer, by the problem code each carries. */
export const SERVING_REPORT_PROBLEM_CODES = Object.freeze({
	admissionShareExceeded: 'admissionShareExceeded',
	assertionRefused: 'servingReportAssertionRefused',
	code: 'servingReportCode',
	detail: 'servingReportDetail',
	notServed: 'resourceNotServed',
	unreadableBody: 'unreadableBody',
});

/** The code and detail rules the contract states, as limits. */
export const SERVING_REPORT_LIMITS = Object.freeze({
	codeLength: 64,
	detailCodePoints: 256,
});

/** The codes the contract recommends, none of them required. */
export const RECOMMENDED_CODES = Object.freeze({
	resourceRefused: 'resourceRefused',
	submissionsClosed: 'submissionsClosed',
});

/**
 * The path a resource's report is at, relative to the Controller's URL: the externalId percent-encoded
 * as one segment.
 *
 * @param externalId the resource's externalId.
 */
export const servingReportPath = (externalId: string): string => `serving-reports/${encodeURIComponent(externalId)}`;

/**
 * The serving report subkey of an application's key, derived as the Controller derives it: the bytes a
 * process holding only the subkey would be given.
 *
 * @param application the application whose key is derived from.
 */
export const reportSubkeyBytes = (application: ControllerApplication): Buffer =>
	Buffer.from(
		hkdfSync('sha256', Buffer.from(application.key, 'base64url'), Buffer.alloc(0), SERVING_REPORT_SUBKEY_LABEL, 32),
	);

/** What a serving report assertion is signed with, and the departures a refusal test makes. */
export interface ReportAssertionOptions {
	/** Claims merged over the assertion's own; one set to `undefined` is left out. */
	claims?: Readonly<Record<string, unknown>>;

	/** The key signing it: the application's serving report subkey by default. */
	key?: Uint8Array;

	/** The instant it is issued at, in milliseconds: the system clock's now by default. */
	now?: number;

	/** The `typ` header; none for `null`; `usher-report+jwt` by default. */
	typ?: string | null;
}

/**
 * Signs a serving report assertion for an application, as a process holding the serving report
 * subkey alone does: HS256, typed `usher-report+jwt`, issued by the application, for the Controller,
 * living 60 seconds, with a fresh `jti`, each of which an option departs from.
 *
 * @param application the application the assertion names as its issuer.
 * @param options the key and the departures.
 */
export const reportAssertionFor = (
	application: ControllerApplication,
	{
		claims = {},
		key = reportSubkeyBytes(application),
		now = SYSTEM_CLOCK.now(),
		typ = SERVING_REPORT_ASSERTION_TYPE,
	}: ReportAssertionOptions = {},
): Promise<string> => {
	const issuedAt = Math.floor(now / 1000);
	return new SignJWT(
		Object.fromEntries(
			Object.entries({
				aud: SERVING_REPORT_ASSERTION_AUDIENCE,
				exp: issuedAt + SERVING_REPORT_ASSERTION_LIFETIME_SECONDS,
				iat: issuedAt,
				iss: application.id,
				jti: randomUUID(),
				...claims,
			}).filter(([, value]) => value !== undefined),
		),
	)
		.setProtectedHeader(typ === null ? { alg: 'HS256' } : { alg: 'HS256', typ })
		.sign(key);
};

/** What one request to a serving report route sends. */
export interface ReportRequest {
	/** The application whose subkey signs the fresh assertion, and which the report is for. */
	application: ControllerApplication;

	/** An assertion sent in place of a fresh one; `null` sends no `authorization` header. */
	assertion?: string | null;

	/** A raw body sent in place of the JSON of `report`. */
	body?: string;

	/** The resource's externalId, percent-encoded into the path. */
	externalId: string;

	/** Headers merged over the defaults, by lower-case name; one set to `undefined` is left out. */
	headers?: Readonly<Record<string, string | undefined>>;

	/** The members of a PUT's JSON body. */
	report?: Readonly<Record<string, unknown>>;
}

const send = async (
	controllerUrl: URL,
	method: 'DELETE' | 'PUT',
	{ application, assertion, body, externalId, headers = {}, report }: ReportRequest,
): Promise<WireResponse> => {
	const sent = body ?? (report === undefined ? undefined : JSON.stringify(report));
	const response = await fetch(new URL(servingReportPath(externalId), controllerUrl), {
		...(sent === undefined ? {} : { body: sent }),
		headers: mergedHeaders(
			{
				...(assertion === null
					? {}
					: { authorization: `Bearer ${assertion ?? (await reportAssertionFor(application))}` }),
				...(sent === undefined ? {} : { 'content-type': 'application/json' }),
			},
			headers,
		),
		method,
		redirect: 'manual',
	});
	return { body: await response.text(), headers: response.headers, status: response.status };
};

/**
 * Sends `PUT serving-reports/{externalId}`, relative to the Controller's URL: a report under a fresh
 * serving report assertion, its body the JSON of `report` unless a raw one is given.
 *
 * @param controllerUrl the Controller's URL, ending in `/`.
 * @param request the application, the resource, the report and any departure.
 */
export const putServingReport = (controllerUrl: URL, request: ReportRequest): Promise<WireResponse> =>
	send(controllerUrl, 'PUT', request);

/**
 * Sends `DELETE serving-reports/{externalId}`, relative to the Controller's URL, under a fresh
 * serving report assertion, with no body unless a raw one is given.
 *
 * @param controllerUrl the Controller's URL, ending in `/`.
 * @param request the application, the resource and any departure.
 */
export const deleteServingReport = (controllerUrl: URL, request: ReportRequest): Promise<WireResponse> =>
	send(controllerUrl, 'DELETE', request);

/** A report as the store holds it, with the resource by its externalId. */
export interface StoredReportRow {
	applicationId: string;
	code: string;
	detail: string | null;
	reportedAt: Date;
	resourceExternalId: string;
}

/**
 * Every report the store holds, by application id and externalId, under the migration role.
 *
 * @param client a connection under the migration role.
 */
export const storedServingReports = async (client: pg.ClientBase): Promise<readonly StoredReportRow[]> => {
	const { columns } = POLICY_TABLES.servingReports;
	const { resources } = POLICY_TABLES;
	const { rows } = await client.query<StoredReportRow>(
		`SELECT report.${columns.applicationId}::text AS "applicationId", report.${columns.code} AS code,
            report.${columns.detail} AS detail, report.${columns.reportedAt} AS "reportedAt",
            resource.${resources.columns.externalId} AS "resourceExternalId"
       FROM ${qualified(POLICY_TABLES.servingReports)} report
       JOIN ${qualified(resources)} resource ON resource.${resources.columns.id} = report.${columns.resourceId}
      ORDER BY report.${columns.applicationId}::text, resource.${resources.columns.externalId}`,
	);
	return rows;
};
