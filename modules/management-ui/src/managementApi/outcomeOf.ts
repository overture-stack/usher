import type { ManagementResponse, StepUpChallenge } from './hostInterface.js';
import { stepUpChallengeOf } from './stepUpChallenge.js';

/** What the package does with an answer, classified from its status, challenge and problem code. */
export type Outcome =
	| { body: unknown; kind: 'answered'; status: number }
	| { challenge: StepUpChallenge; kind: 'stepUp' }
	| {
			/** The problem's `code`; `undefined` where the answer carried none it could read. */
			code: string | undefined;
			kind: 'refused';

			/** From a `Retry-After` in whole seconds; absent when the header is missing or gives a date. */
			retryAfterSeconds?: number;

			status: number;
	  }
	| { kind: 'signedOut'; response: ManagementResponse }
	| { kind: 'stepUpUnreadable' };

const WHOLE_SECONDS = /^\d+$/;

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

const codeOf = (body: unknown): string | undefined => {
	const code = isRecord(body) ? body['code'] : undefined;
	return typeof code === 'string' ? code : undefined;
};

/**
 * Classifies an answer: a `2XX` is answered; a `401` is a step-up when its `WWW-Authenticate` names one,
 * a step-up the package cannot handle when Usher's `stepUpRequired` comes with a challenge it cannot
 * read, and otherwise signed out, whatever its code; any other status is a refusal, named only by its
 * problem's `code`, so no text the answer carries is ever shown.
 *
 * @param response the host's answer.
 */
export const outcomeOf = (response: ManagementResponse): Outcome => {
	if (response.status >= 200 && response.status < 300) {
		return { body: response.body, kind: 'answered', status: response.status };
	}
	if (response.status === 401) {
		const challenge = stepUpChallengeOf(response.header('WWW-Authenticate'));
		if (challenge !== undefined) {
			return { challenge, kind: 'stepUp' };
		}
		return codeOf(response.body) === 'stepUpRequired'
			? { kind: 'stepUpUnreadable' }
			: { kind: 'signedOut', response };
	}
	const retryAfter = response.header('Retry-After');
	return {
		code: codeOf(response.body),
		kind: 'refused',
		...(retryAfter !== null && WHOLE_SECONDS.test(retryAfter.trim())
			? { retryAfterSeconds: Number(retryAfter.trim()) }
			: {}),
		status: response.status,
	};
};
