/** A value JSON can carry, as a request body holds it. */
export type JsonValue =
	boolean | null | number | string | readonly JsonValue[] | { readonly [member: string]: JsonValue };

/**
 * One Management API call the package asks the host to make. The package names the operation by the
 * contract's method and path and never builds a URL: the host decides how the call reaches Usher,
 * such as through a server proxy that attaches the person's access token.
 *
 * A host routing these through a proxy allows only the contract's paths and methods and never
 * forwards whatever a request names: the package's requests are input to the proxy, not instructions
 * to it.
 */
export interface ManagementRequest {
	/** Sent as JSON; absent for a request carrying no body. */
	body?: JsonValue;

	method: 'DELETE' | 'GET' | 'PATCH' | 'POST' | 'PUT';

	/**
	 * The contract's path with its parameters filled in, each segment already percent-encoded, such as
	 * `/admin/resources/STUDY-A1/grants`. Never a full URL and never carrying a prefix of the host's.
	 */
	path: string;

	/** Query parameters by name, their values unencoded: the host encodes them as it builds the call. */
	query?: Readonly<Record<string, string>>;

	/**
	 * Aborted when the package no longer needs the answer, as when a screen unmounts or a newer read
	 * replaces an older one. A host passes it to its own fetch.
	 */
	signal?: AbortSignal;
}

/** The host's answer to a {@link ManagementRequest}, as Usher gave it. */
export interface ManagementResponse {
	/** The parsed JSON body; `undefined` for an answer carrying none, such as a `204`. */
	body: unknown;

	/**
	 * A header of the answer by name, ignoring case; `null` when absent. The package reads
	 * `WWW-Authenticate` and `Retry-After` only.
	 */
	header(name: string): string | null;

	status: number;
}

/**
 * Makes one Management API call. Every call the package makes goes through this function, the first
 * read included. It rejects only when no answer came back at all, such as a network failure or an
 * abort; any answer Usher gave, a refusal included, resolves.
 */
export type ManagementRequestFunction = (request: ManagementRequest) => Promise<ManagementResponse>;

/**
 * What a step-up refusal asks for: a `401` whose `WWW-Authenticate` challenge carries RFC 9470's
 * `error="insufficient_user_authentication"`, the authentication level to sign in at and how recently.
 * The package recognizes a step-up refusal by that challenge alone, so a host relays the header as
 * Usher sent it.
 */
export interface StepUpChallenge {
	/** The level, as the challenge's `acr_values` names it. */
	acrValues: string;

	/** The most seconds that may have passed since the sign-in, as the challenge's `max_age` names it. */
	maxAgeSeconds: number;
}

/**
 * Signs the person in again at the level a challenge names.
 *
 * On a step-up refusal the package first explains, in its own configurable words, that the person must
 * sign in again at a higher level and why, offering to continue or cancel; cancelling counts as
 * `abandoned`. On continuing, and only while {@link ManagementHost.draftOwner} answers a key, it
 * clears any earlier draft for that screen and saves a new one in `sessionStorage`. It saves only the
 * fields the person typed, with the draft owner and the time; never anything derived or fetched, and
 * never a token or a response. It then calls this function.
 *
 * - Answering `completed`, as a popup sign-in can, has the package send the refused request once more
 *   and clear the draft. The refused request wrote nothing, so sending it again needs no guard against a
 *   repeat.
 * - Answering `abandoned` has the package clear the draft and show that a higher sign-in level is
 *   needed.
 * - Never resolving, as a full-page redirect does, is allowed. When the page comes back, the screen
 *   restores the draft into its form with a configurable note, by default "Your earlier entry has been
 *   restored. Review it and send it again.", and clears it at once. The note claims nothing about the
 *   sign-in, which the person may have left unfinished. The package never sends a write by itself on
 *   load, so a reload cannot repeat one. A draft is discarded unread when its owner differs from
 *   what {@link ManagementHost.draftOwner} answers now, when it is older than
 *   {@link DRAFT_LIFETIME_MINUTES}, or when it cannot be read.
 *
 * Where `sessionStorage` is unavailable, the package works without it, and the returning form is
 * empty.
 */
export type StepUpFunction = (challenge: StepUpChallenge) => Promise<'abandoned' | 'completed'>;

/** How long a step-up draft is kept for its return, in minutes from when it was saved. */
export const DRAFT_LIFETIME_MINUTES = 15;

/** What a host gives the package: how to reach Usher, how to sign the person in again, and whose drafts are whose. */
export interface ManagementHost {
	/**
	 * The signed-in person's opaque key, read when a step-up draft is saved and again when it would be
	 * restored: the same for one person and different between people, such as a hash of the session's
	 * subject, never the raw subject or an email address; `undefined` when nobody is signed in. A draft
	 * is restored only when both reads give the same key. Without this function, or while it answers
	 * `undefined`, the package saves no draft, and a form returning from step-up is empty.
	 */
	draftOwner?: () => string | undefined;

	/**
	 * Called with Usher's answer, as the host relayed it, on any `401` that is not a step-up refusal,
	 * so the host can tell an ended session from a refused configuration and sign the person out only
	 * for the first. The package never redirects by itself; without this, it shows that the person is
	 * signed out.
	 */
	onSignedOut?: (response: ManagementResponse) => void;

	request: ManagementRequestFunction;
	stepUp: StepUpFunction;
}
