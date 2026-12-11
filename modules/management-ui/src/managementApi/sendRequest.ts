import { LABELLED_PROBLEM_CODES } from '../labels/problemCodes.js';
import type { DraftFields, DraftStore } from './draftStore.js';
import type { ManagementHost, ManagementRequest, ManagementResponse, StepUpChallenge } from './hostInterface.js';
import type { OperationKey } from './operations.js';
import { outcomeOf } from './outcomeOf.js';

/** What a screen does with a request it sent, once any step-up is over. */
export type RequestResult =
	| { body: unknown; kind: 'answered'; status: number }
	| { code: string | undefined; kind: 'refused'; retryAfterSeconds?: number; status: number }
	| {
			/** Whether the host's `onSignedOut` took it; when not, the screen shows that the person is signed out. */
			handledByHost: boolean;
			kind: 'signedOut';
	  }
	| { kind: 'aborted' }
	| { kind: 'stepUpAbandoned' }
	| { kind: 'stepUpUnreadable' }
	| { kind: 'unreachable' };

/** The typed fields of the form a request came from, kept across a step-up's sign-in. */
export interface RequestDraft {
	fields: DraftFields;

	/** The operation being sent, by the contract's operationId, such as `revokeGrant`. */
	operation: OperationKey;

	/** The screen and what it shows, such as `grants:STUDY-A1`. */
	screen: string;
}

/** What sending a request needs: the host, the draft store, and how to ask the person before a step-up. */
export interface RequestSettings {
	/**
	 * Explains that the change needs a higher sign-in level and asks whether to continue, answering
	 * `false` when the person cancels.
	 */
	confirmStepUp: (challenge: StepUpChallenge) => Promise<boolean>;

	drafts: DraftStore;
	host: ManagementHost;
}

const LABELLED_CODES: ReadonlySet<string> = new Set(LABELLED_PROBLEM_CODES);

// Undefined when the host got no answer at all.
const answerTo = async (host: ManagementHost, request: ManagementRequest): Promise<ManagementResponse | undefined> => {
	try {
		return await host.request(request);
	} catch {
		return undefined;
	}
};

// Signs the person in again for a step-up refusal: true when the refused request should be sent once more.
const stepUp = async (
	settings: RequestSettings,
	challenge: StepUpChallenge,
	draft: RequestDraft | undefined,
): Promise<boolean> => {
	const confirmed = await settings.confirmStepUp(challenge);
	if (confirmed && draft !== undefined) {
		settings.drafts.save(draft.screen, draft.operation, draft.fields);
	}
	const signedIn = confirmed ? (await settings.host.stepUp(challenge)) === 'completed' : false;
	if (draft !== undefined) {
		settings.drafts.clear(draft.screen);
	}
	return signedIn;
};

const send = async (
	settings: RequestSettings,
	request: ManagementRequest,
	draft: RequestDraft | undefined,
	mayStepUp: boolean,
): Promise<RequestResult> => {
	const response = await answerTo(settings.host, request);
	if (response === undefined) {
		return request.signal?.aborted === true ? { kind: 'aborted' } : { kind: 'unreachable' };
	}
	const outcome = outcomeOf(response);
	switch (outcome.kind) {
		case 'answered':
			return outcome;
		case 'refused': {
			if (outcome.code === undefined || !LABELLED_CODES.has(outcome.code)) {
				console.debug({
					code: outcome.code,
					event: 'usherManagementUi.problemUnrecognized',
					status: outcome.status,
				});
			}
			return outcome;
		}
		case 'signedOut': {
			settings.host.onSignedOut?.(outcome.response);
			return { handledByHost: settings.host.onSignedOut !== undefined, kind: 'signedOut' };
		}
		case 'stepUp': {
			const signedIn = mayStepUp && (await stepUp(settings, outcome.challenge, draft));
			return signedIn ? send(settings, request, draft, false) : { kind: 'stepUpAbandoned' };
		}
		case 'stepUpUnreadable':
			return outcome;
	}
};

/**
 * Sends one Management API request through the host and settles what came back. A step-up refusal is
 * explained to the person first; on continuing, the draft is saved, the host signs them in again, and
 * the refused request is sent once more, never starting a second sign-in. A refusal whose code has no
 * message of its own is logged at debug level by its code and status alone.
 *
 * @param settings the host, the draft store, and how to ask before a step-up.
 * @param request the request.
 * @param draft the typed fields of the form sending it, kept across the sign-in; absent for a read.
 */
export const sendRequest = (
	settings: RequestSettings,
	request: ManagementRequest,
	draft?: RequestDraft,
): Promise<RequestResult> => send(settings, request, draft, true);
