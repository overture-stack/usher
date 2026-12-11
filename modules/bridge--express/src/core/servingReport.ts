import { hkdfSync, randomUUID, webcrypto } from 'node:crypto';

import { SignJWT } from 'jose';

import type { Clock } from './clocks.js';
import { plainControllerUrlOf } from './configuration.js';
import type { ControllerFetch } from './controllerClient.js';
import { keyBytes, SUBKEY_LABELS } from './keys.js';
import { textWithin } from './responseBody.js';

/** The audience named by every serving report assertion: the Controller. */
export const SERVING_REPORT_ASSERTION_AUDIENCE = 'usher:controller';

/** The `typ` of every serving report assertion. */
export const SERVING_REPORT_ASSERTION_TYPE = 'usher-report+jwt';

const LIFETIME_S = 60;

/** The most bytes of an answer's body read for its problem code: 2 KiB. */
const PROBLEM_READ_CAP_BYTES = 2_048;

/** How long a report or a clearing waits for the Controller's answer by default, in milliseconds. */
export const SERVING_REPORT_TIMEOUT_MILLISECONDS = 10_000;

const EMPTY_SALT = Buffer.alloc(0);

const SUBKEY_BYTES = 32;

const HMAC_SHA256: webcrypto.HmacImportParams = {
	hash: 'SHA-256',
	length: 256,
	name: 'HMAC',
};

/**
 * Derives the serving report subkey of an application key: 32 bytes of HKDF-SHA256 over the key
 * with an empty salt and the label `usher/v1/serving-report` as info, as the Controller derives
 * it. The subkey signs serving reports and nothing else, so a process holding it alone, such as a job
 * creating a study in a data service, can report that a resource cannot be served and clear the
 * report, and can neither exchange a credential nor read a notice nor open a token. It is in the
 * form of an application key: 43 base64url characters.
 *
 * Rotating the application's key changes the subkey, and revoking the key ends what the subkey may
 * do, so the subkey is derived again from the application's current key.
 *
 * @param applicationKey the application key: 43 base64url characters in canonical form.
 * @throws {RangeError} for any other value.
 */
export const servingReportKeyOf = (applicationKey: string): string => {
	const bytes = keyBytes(applicationKey);
	try {
		return Buffer.from(hkdfSync('sha256', bytes, EMPTY_SALT, SUBKEY_LABELS.servingReport, SUBKEY_BYTES)).toString(
			'base64url',
		);
	} finally {
		bytes.fill(0);
	}
};

/** The report an application makes about a resource it cannot serve. */
export interface ServingReport {
	/** A camelCase identifier the application chooses, 1 to 64 characters, such as `resourceRefused`. */
	code: string;

	/** Plain text of at most 256 code points in Unicode normalization form C, never a record's data. */
	detail?: string;
}

/**
 * What a report or a clearing gave:
 * - `succeeded` for a 204;
 * - `notServed` for a 404: the application serves no resource with the externalId, which is also how
 *   a resource that does not exist answers;
 * - `refused` for a 400, 413, 415 or 422, with the problem code the Controller named, `unknown` when
 *   its body named none readable, so the report's text breaks a rule and sending it again changes nothing;
 *   it is also the answer, with `unrepresentableText` and no request sent, to an externalId holding an
 *   unpaired surrogate;
 * - `failed` for everything else, with a cause: `assertionRefused` for a 401, `status` for any other
 *   status, `network` for a request that failed to reach the Controller, `timeout` once the timeout
 *   passed, and `defect` when signing threw and nothing was sent. A 503 carrying a valid `Retry-After`
 *   gives its seconds.
 */
export type ServingReportResult =
	| {
			kind: 'failed';
			cause: 'assertionRefused' | 'defect' | 'network' | 'status' | 'timeout';
			retryAfterSeconds?: number;
	  }
	| { kind: 'notServed' }
	| { kind: 'refused'; problem: string }
	| { kind: 'succeeded' };

/** What a process reporting serving is created from. */
export interface ServingReporterOptions {
	/** The application's id: the `iss` of every assertion. */
	applicationId: string;

	/** The clock `iat` and `exp` are read from: the system's wall clock when omitted. */
	clock?: Clock;

	/**
	 * The Controller's base URL: an `https` URL, or `http` only to a loopback host, with no
	 * credentials, query or fragment.
	 */
	controllerUrl: string | URL;

	/** The fetch used for every request: the global `fetch` when omitted. */
	fetch?: ControllerFetch;

	/** The application's serving report subkey, as {@link servingReportKeyOf} gives it: 43 base64url characters. */
	reportKey: string;

	/** How long a request waits for the answer, in milliseconds: {@link SERVING_REPORT_TIMEOUT_MILLISECONDS} when omitted. */
	timeoutMilliseconds?: number;
}

/** Reports that a resource cannot be served, and clears the report. */
export interface ServingReporter {
	/**
	 * Clears the application's report on a resource, a success whether or not it held one.
	 *
	 * @param externalId the resource's externalId.
	 */
	clearServingReport(externalId: string): Promise<ServingReportResult>;

	/**
	 * Sets the application's report on a resource, replacing the one it held. The report holds no
	 * record's data.
	 *
	 * @param externalId the resource's externalId.
	 * @param report the code, and the detail where there is one.
	 */
	reportServing(externalId: string, report: ServingReport): Promise<ServingReportResult>;
}

const RETRY_AFTER_GRAMMAR = /^[0-9]{1,6}$/u;

const retryAfterSecondsOf = (value: string | null): number | undefined => {
	const seconds = value !== null && RETRY_AFTER_GRAMMAR.test(value) ? Number(value) : 0;
	return seconds > 0 ? seconds : undefined;
};

// The problem code a refusal's body names, read from no more than 2 KiB; `unknown` for none readable.
const problemCodeOf = async (response: Awaited<ReturnType<ControllerFetch>>): Promise<string> => {
	try {
		const parsed: unknown = JSON.parse((await textWithin(response, PROBLEM_READ_CAP_BYTES)) ?? '');
		const code: unknown =
			typeof parsed === 'object' && parsed !== null
				? Object.getOwnPropertyDescriptor(parsed, 'code')?.value
				: undefined;
		return typeof code === 'string' && code !== '' ? code : 'unknown';
	} catch {
		return 'unknown';
	}
};

const REFUSED_STATUSES: ReadonlySet<number> = new Set([400, 413, 415, 422]);

/**
 * Creates the client of the serving report routes. Each call signs a fresh assertion, HS256 under the
 * serving report subkey, typed `usher-report+jwt`, issued by the application, for `usher:controller`,
 * living 60 seconds, with a fresh `jti`, so the Controller accepts it once. No redirect is followed.
 * It needs only the subkey: no framework, and no application key. A request resolves to:
 *
 * - for a 204, `succeeded`;
 * - for a 404, `notServed`;
 * - for a 400, 413, 415 or 422, `refused` with the problem code the body names, read no further than
 *   2 KiB;
 * - for an externalId holding an unpaired surrogate, which no path can carry, `refused` with
 *   `unrepresentableText`, and no request sent;
 * - for a 401, `failed` with cause `assertionRefused`;
 * - for any other status, `failed` with cause `status`, and for a 503 carrying a valid `Retry-After`,
 *   its seconds;
 * - for a failure once the timeout has passed, `failed` with cause `timeout`;
 * - for a throw while signing, `failed` with cause `defect`, and no request sent;
 * - for any other failure, a redirect included, `failed` with cause `network`.
 *
 * @param options the application, the Controller, the subkey, and the seams.
 * @throws {RangeError} for a subkey that is not 43 base64url characters in canonical form, or a
 *   Controller URL that is not plain as {@link ServingReporterOptions.controllerUrl} says.
 */
export const createServingReporter = ({
	applicationId,
	clock = { now: () => Date.now() },
	controllerUrl,
	fetch = globalThis.fetch,
	reportKey,
	timeoutMilliseconds = SERVING_REPORT_TIMEOUT_MILLISECONDS,
}: ServingReporterOptions): ServingReporter => {
	const baseUrl = plainControllerUrlOf(controllerUrl);
	if (baseUrl === undefined) {
		throw new RangeError(
			'the controller URL uses https, or plain http only to 127.0.0.1, localhost or [::1], and holds no credentials, query or fragment',
		);
	}
	const bytes = keyBytes(reportKey);
	const signingKey = webcrypto.subtle
		.importKey('raw', bytes, HMAC_SHA256, false, ['sign'])
		.finally(() => bytes.fill(0));
	// A rejection no request has awaited yet is not an unhandled one: each request awaits it.
	signingKey.catch(() => undefined);

	const assertion = async (): Promise<string> => {
		const issuedAt = Math.floor(clock.now() / 1000);
		return new SignJWT({})
			.setProtectedHeader({ alg: 'HS256', typ: SERVING_REPORT_ASSERTION_TYPE })
			.setIssuer(applicationId)
			.setAudience(SERVING_REPORT_ASSERTION_AUDIENCE)
			.setIssuedAt(issuedAt)
			.setExpirationTime(issuedAt + LIFETIME_S)
			.setJti(randomUUID())
			.sign(await signingKey);
	};

	const signed = async (): Promise<string | undefined> => {
		try {
			return await assertion();
		} catch {
			return undefined;
		}
	};

	const send = async (
		externalId: string,
		method: 'DELETE' | 'PUT',
		body: string | undefined,
	): Promise<ServingReportResult> => {
		if (!externalId.isWellFormed()) {
			return { kind: 'refused', problem: 'unrepresentableText' };
		}
		const token = await signed();
		if (token === undefined) {
			return { cause: 'defect', kind: 'failed' };
		}
		const signal = AbortSignal.timeout(timeoutMilliseconds);
		try {
			const response = await fetch(new URL(`serving-reports/${encodeURIComponent(externalId)}`, baseUrl), {
				...(body === undefined ? {} : { body }),
				headers: {
					authorization: `Bearer ${token}`,
					...(body === undefined ? {} : { 'content-type': 'application/json' }),
				},
				method,
				redirect: 'error',
				signal,
			});
			if (response.status === 204) {
				void response.body?.cancel().catch(() => undefined);
				return { kind: 'succeeded' };
			}
			if (response.status === 404) {
				void response.body?.cancel().catch(() => undefined);
				return { kind: 'notServed' };
			}
			if (REFUSED_STATUSES.has(response.status)) {
				return { kind: 'refused', problem: await problemCodeOf(response) };
			}
			const retryAfterSeconds =
				response.status === 503 ? retryAfterSecondsOf(response.headers.get('retry-after')) : undefined;
			void response.body?.cancel().catch(() => undefined);
			return {
				cause: response.status === 401 ? 'assertionRefused' : 'status',
				kind: 'failed',
				...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
			};
		} catch {
			return { cause: signal.aborted ? 'timeout' : 'network', kind: 'failed' };
		}
	};

	return {
		clearServingReport: (externalId) => send(externalId, 'DELETE', undefined),
		reportServing: (externalId, { code, detail }) =>
			send(externalId, 'PUT', JSON.stringify(detail === undefined ? { code } : { code, detail })),
	};
};

/**
 * Creates the client of the serving report routes for a process holding the application's whole key,
 * such as the application's own: it derives the subkey with {@link servingReportKeyOf}, and holds
 * nothing but the subkey after, as {@link createServingReporter} does.
 *
 * @param options as {@link createServingReporter}, with `applicationKey` in place of `reportKey`.
 * @throws {RangeError} for a key not in an application key's form, or a Controller URL not plain.
 */
export const createServingReporterFromKey = ({
	applicationKey,
	...options
}: Omit<ServingReporterOptions, 'reportKey'> & { applicationKey: string }): ServingReporter =>
	createServingReporter({ ...options, reportKey: servingReportKeyOf(applicationKey) });
