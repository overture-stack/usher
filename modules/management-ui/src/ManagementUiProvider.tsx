import { AlertDialog } from '@base-ui/react/alert-dialog';
import { createContext, useCallback, useContext, useMemo, useRef, useState, type JSX, type ReactNode } from 'react';

import type { LabelledProblemCode } from './labels/problemCodes.js';
import { DEFAULT_PROBLEM_MESSAGES } from './labels/problemMessages.js';
import { DEFAULT_REVOCATION_REASON_LABELS } from './labels/revocationReasons.js';
import { DEFAULT_SCREEN_TEXT, type ScreenTextKey } from './labels/screenText.js';
import { DEFAULT_VOCABULARY, messageText, type Message, type Vocabulary } from './labels/vocabulary.js';
import { createDraftStore, type TakenDraft } from './managementApi/draftStore.js';
import type { ManagementHost, StepUpChallenge } from './managementApi/hostInterface.js';
import { requestOf, type OperationRequest } from './managementApi/operations.js';
import { sendRequest, type RequestDraft, type RequestResult } from './managementApi/sendRequest.js';
import type { GrantRevocationReason } from './managementApi/types.js';

/** A role the instance defines, as the grant form offers it. */
export interface RoleOption {
	/** What the form shows for it, in the instance's words. */
	label: string;

	/** The role's name as Usher knows it, sent as a grant's `role`. */
	name: string;

	/**
	 * Whether a grant of it covers a record category, chosen from the resource's own, as a viewer grant
	 * does; an owner grant covers none.
	 */
	takesCategories: boolean;
}

/** What a host gives the management UI. */
export interface ManagementUiProviderProps {
	children?: ReactNode;
	host: ManagementHost;

	/** Messages replacing the package's own, by problem code. */
	problemMessages?: Partial<Readonly<Record<LabelledProblemCode, Message>>>;

	/** Labels replacing the package's own, by revocation reason. */
	revocationReasonLabels?: Partial<Readonly<Record<GrantRevocationReason, Message>>>;

	/** The roles a grant may give, since the Management API lists none. */
	roles: readonly RoleOption[];

	/** Text replacing the package's own, by key. */
	screenText?: Partial<Readonly<Record<ScreenTextKey, Message>>>;

	/** The instance's words, each replacing the default noun it names. */
	vocabulary?: Partial<Vocabulary>;
}

/** What the management UI's screens read from their provider. */
export interface ManagementUi {
	/**
	 * The message for a refusal's problem code, in the instance's words: the host's own, else the
	 * package's, else the generic message.
	 */
	problemMessage(code: string | undefined): string;

	/** A revocation reason's label, in the instance's words: the host's own, else the package's. */
	reasonLabel(reason: GrantRevocationReason): string;

	roles: readonly RoleOption[];

	/**
	 * Sends one of the package's operations through the host, handling a step-up on the way. The host
	 * is asked for the operation's method and path as the package's list gives them, so no operation
	 * outside the list can be sent.
	 *
	 * @param request the operation, with the values for its path, query and body.
	 * @param draft the typed fields of the form sending it, kept across a step-up's sign-in.
	 */
	send(request: OperationRequest, draft?: RequestDraft): Promise<RequestResult>;

	/** Removes and gives back a screen's step-up draft, if one is still good for the person signed in. */
	takeDraft(screen: string): TakenDraft | undefined;

	text(key: ScreenTextKey): string;
	vocabulary: Vocabulary;
}

interface PendingStepUp {
	resolve: (confirmed: boolean) => void;
}

const ManagementUiContext = createContext<ManagementUi | undefined>(undefined);

const ownEntry = <Value,>(record: Partial<Readonly<Record<string, Value>>>, key: string): Value | undefined =>
	Object.hasOwn(record, key) ? record[key] : undefined;

const sessionStorageOrNone = (): Storage | undefined =>
	typeof window === 'undefined' ? undefined : window.sessionStorage;

const noOwner = (): undefined => undefined;

// Shared, so a provider given none keeps the same value between renders.
const NONE = Object.freeze({});

/**
 * Gives the management UI's screens the host, the instance's words and roles, and one way to send
 * requests, and explains a step-up refusal before the host signs the person in again. Its children
 * render inside the element the package's stylesheet applies in.
 *
 * @throws when the host lacks its `request` or `stepUp` function.
 */
export const ManagementUiProvider = ({
	children,
	host,
	problemMessages = NONE,
	revocationReasonLabels = NONE,
	roles,
	screenText = NONE,
	vocabulary = NONE,
}: ManagementUiProviderProps): JSX.Element => {
	if (typeof host?.request !== 'function' || typeof host?.stepUp !== 'function') {
		throw new Error('The management UI needs a host with request and stepUp functions.');
	}
	const rootRef = useRef<HTMLDivElement>(null);
	const [pendingStepUp, setPendingStepUp] = useState<PendingStepUp | undefined>(undefined);

	const words = useMemo<Vocabulary>(() => ({ ...DEFAULT_VOCABULARY, ...vocabulary }), [vocabulary]);

	const drafts = useMemo(
		() =>
			createDraftStore({
				now: () => Date.now(),
				owner: host.draftOwner ?? noOwner,
				storage: sessionStorageOrNone,
			}),
		[host],
	);

	const confirmStepUp = useCallback(
		(_challenge: StepUpChallenge): Promise<boolean> =>
			new Promise((resolve) => {
				setPendingStepUp({ resolve });
			}),
		[],
	);

	const settle = (confirmed: boolean): void => {
		pendingStepUp?.resolve(confirmed);
		setPendingStepUp(undefined);
	};

	const ui = useMemo<ManagementUi>(() => {
		const text = (key: ScreenTextKey): string =>
			messageText(ownEntry(screenText, key) ?? DEFAULT_SCREEN_TEXT[key], words);
		const problemMessage = (code: string | undefined): string => {
			const message =
				code === undefined
					? undefined
					: (ownEntry(problemMessages, code) ?? ownEntry(DEFAULT_PROBLEM_MESSAGES, code));
			return message === undefined ? text('problemUnrecognized') : messageText(message, words);
		};
		return {
			problemMessage,
			reasonLabel: (reason) =>
				messageText(
					ownEntry(revocationReasonLabels, reason) ?? DEFAULT_REVOCATION_REASON_LABELS[reason],
					words,
				),
			roles,
			send: (request, draft) => sendRequest({ confirmStepUp, drafts, host }, requestOf(request), draft),
			takeDraft: (screen) => drafts.take(screen),
			text,
			vocabulary: words,
		};
	}, [confirmStepUp, drafts, host, problemMessages, revocationReasonLabels, roles, screenText, words]);

	return (
		<ManagementUiContext.Provider value={ui}>
			<div
				className="usher-root"
				ref={rootRef}
			>
				{children}
				<AlertDialog.Root
					onOpenChange={(open) => {
						if (!open) {
							settle(false);
						}
					}}
					open={pendingStepUp !== undefined}
				>
					<AlertDialog.Portal container={rootRef}>
						<AlertDialog.Backdrop className="usher:fixed usher:inset-0 usher:bg-black/40" />
						<AlertDialog.Popup className="usher:fixed usher:top-1/2 usher:left-1/2 usher:w-96 usher:max-w-[calc(100vw-2rem)] usher:-translate-x-1/2 usher:-translate-y-1/2 usher:rounded-lg usher:bg-white usher:p-6 usher:shadow-lg">
							<AlertDialog.Title className="usher:text-lg usher:font-medium">
								{ui.text('stepUpTitle')}
							</AlertDialog.Title>
							<AlertDialog.Description className="usher:mt-2">
								{ui.text('stepUpExplanation')}
							</AlertDialog.Description>
							<div className="usher:mt-6 usher:flex usher:justify-end usher:gap-2">
								<button
									className="usher:rounded-md usher:px-3 usher:py-2"
									onClick={() => settle(false)}
									type="button"
								>
									{ui.text('stepUpCancel')}
								</button>
								<button
									className="usher:rounded-md usher:px-3 usher:py-2"
									onClick={() => settle(true)}
									type="button"
								>
									{ui.text('stepUpContinue')}
								</button>
							</div>
						</AlertDialog.Popup>
					</AlertDialog.Portal>
				</AlertDialog.Root>
			</div>
		</ManagementUiContext.Provider>
	);
};

/**
 * What the nearest {@link ManagementUiProvider} gives its screens.
 *
 * @throws when there is no provider above.
 */
export const useManagementUi = (): ManagementUi => {
	const ui = useContext(ManagementUiContext);
	if (ui !== undefined) {
		return ui;
	}
	throw new Error('The management UI is used outside its ManagementUiProvider.');
};
