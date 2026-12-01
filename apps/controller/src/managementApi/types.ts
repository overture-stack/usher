import type pg from 'pg';

import type { AuditEventType, AuditTrail, AuditTransaction, EventLog, JsonValue } from '../eventLog/index.js';
import type { PersonIdentity } from '../findOrRecordPerson.js';
import type { Problem } from '../http/index.js';
import type { TokenVerification } from '../identityProvider/index.js';
import type { ControllerSettings, Settings } from '../settings/index.js';
import type { CurrencyRefusal, Session, StandingQuestion, StoredRefusal } from '../signInTokens/index.js';
import type { WindowedRefusals } from '../windowedRefusals/index.js';

/** What a management token says of the sign-in it came from, each member where the token carries it. */
export interface SignIn {
	/** The token's `auth_time`, in milliseconds since the Unix epoch, where it is a number. */
	authenticatedAt?: number;

	/** The token's `acr`, the level the sign-in reached, where it is text. */
	level?: string;
}

/** Who an accepted management token speaks for. */
export interface Principal {
	/**
	 * Whether the store records the person holding the token's subject under the trusted issuer as an
	 * administrator, read on each request and never from the token.
	 */
	administrator: boolean;

	/** Whether the token is the first user as the configuration names one: holding its realm role, or bearing its subject. */
	firstUser: boolean;

	/** The identity provider's subject, the token's `sub`. */
	subject: string;

	/**
	 * What the token says of its sign-in, which a step-up is judged by; absent where nothing was
	 * read of one, which counts as no step-up.
	 */
	signIn?: SignIn;

	/** The seconds between the token's issue and its expiry, `exp` less `iat`, which a change of the sign-in token maximum judges. */
	tokenLifetimeSeconds: number;

	type: 'human' | 'serviceAccount';
}

/**
 * The admin status the store holds for one request: whether Usher has any administrator yet, and
 * whether the person holding the principal's identity is one.
 */
export interface AdministratorStatus {
	administrator: boolean;
	anyAdministrator: boolean;
}

/** What the management API reads of the configuration to judge a management token. */
export type ManagementTokenSettings = Pick<
	ControllerSettings,
	'managementAudience' | 'managementClients' | 'serviceAccountRole'
> &
	Pick<Settings, 'firstUser'> &
	Pick<ControllerSettings, 'signInTokenMaximumFor'>;

/**
 * Where the management API verifies a management token: its signature, under the trusted issuer's
 * published keys alone, and its `iss`. A verifier judges no other claim, since the management API
 * judges each one itself and records a refusal by its reason.
 */
export interface TokenVerifier {
	/**
	 * Verifies a compact signed token, giving its claims once its signature and issuer verify, why it
	 * was not verified, that the trusted issuer's keys could not be had to verify it, or that its
	 * signing key is not confirmed yet, with the whole seconds the caller is told to wait before trying
	 * again.
	 *
	 * @param token the token carried by a request's Bearer credential.
	 */
	verify(token: string): Promise<TokenVerification>;
}

/**
 * What a verified management token's claims gave: a principal; a refusal naming its reason and the
 * token's subject, its times refused as {@link CurrencyRefusal} gives them, `otherAudience` for an
 * `aud` or `azp` the management API does not take, and `otherType` for a token not recognized as an
 * access token; a token naming no subject to act for; or one whose subject or session cannot be
 * stored.
 */
export type ClaimsReading =
	| {
			kind: 'accepted';

			/** The principal as the token's claims say, its admin status being the store's. */
			principal: Omit<Principal, 'administrator'>;

			session: Session;
	  }
	| {
			kind: 'refused';
			reason: 'otherAudience' | 'otherType' | CurrencyRefusal;
			subject: string;
	  }
	| { kind: 'unreadable' }
	| { kind: 'unrepresentable' };

/**
 * Where the management API, and each operation built on it, reads the store outside any transaction:
 * one statement at a time, each within the store timeout, so a request is refused rather than held
 * open when the store stops answering.
 */
export interface StoreReader {
	/**
	 * Runs one statement on a connection of its own, within the store timeout.
	 *
	 * @param text the statement, every value bound.
	 * @param values the values bound to it.
	 */
	query<Row extends pg.QueryResultRow>(text: string, values?: readonly unknown[]): Promise<pg.QueryResult<Row>>;
}

/**
 * Why a management credential that did not verify is refused, each the `reason` of its
 * `managementToken.refusal` and of the `managementToken.refusalTally` closing its window: it could
 * not be read as exactly one Bearer credential (`malformedCredential`), or its token could not be
 * verified, being unreadable as a signed token (`unreadableToken`), naming an issuer other than the
 * trusted one (`otherIssuer`), or verifying under none of the trusted issuer's published keys
 * (`invalidSignature`). The management API lists these itself, since they are its audit trail's
 * vocabulary: a reason the verifier adds is mapped onto one of them, or added here, by a decision
 * made in this module.
 */
export type UnverifiedCredentialReason = 'invalidSignature' | 'malformedCredential' | 'otherIssuer' | 'unreadableToken';

/** An event's members, as an operation names them. */
export type EventMembers = { readonly [member: string]: JsonValue };

/** What an operation is asked, once its caller is admitted and its request read. */
export interface OperationRequest<Input> {
	/** What the operation read from the body. */
	input: Input;

	/** The path's parameters, by the names the route gives them, decoded. */
	params: Readonly<Record<string, string>>;

	principal: Principal;

	/** The address the request came from, behind any trusted proxies. */
	sourceIp: string;
}

/**
 * What an operation answered: a success; a refusal; or a dependency beyond the store that could not
 * answer, such as the directory, answered with its problem and recorded `failed` at error, its
 * reason the problem's code.
 */
export type OperationOutcome =
	| {
			/** The answer's JSON body, or none for a success answered with no content. */
			body: JsonValue | undefined;

			/** Whether the answer forbids storing it, as one carrying a key's value does. */
			forbidsStoring: boolean;

			kind: 'answered';
			status: number;
	  }
	| {
			/** The `WWW-Authenticate` value a 401 answers with, in place of the bare `Bearer`. */
			challenge?: string;

			kind: 'refused';
			problem: Problem;

			/**
			 * The reason the refusal's event records, where it differs from the code answered: as where a
			 * `404` stands in for a refusal of authority, so the caller cannot tell what they may not act
			 * on from what does not exist, while the event says what happened.
			 */
			recordedReason?: string;
	  }
	| {
			kind: 'unavailable';
			problem: Problem;
			/**
			 * The severity the event records the unavailable answer at: `error` unless the answer names a fault
			 * in configuration, which is `warning`. Read as `error` when none is given.
			 */
			severity?: 'error' | 'warning';
	  };

/** What an operation read from a request's body and query: its input, or the refusal it earned. */
export type InputReading<Input> = { input: Input; kind: 'read' } | { kind: 'refused'; problem: Problem };

/** A request's query parameters, decoded, in the order sent, one sent twice listed twice. */
export type QueryParameters = readonly (readonly [name: string, value: string])[];

/** What an operation reads its input beside the body from: who calls, and the query sent. */
export interface InputContext {
	principal: Principal;

	/** The query's parameters: none for an operation taking none, which refuses any sent. */
	query: QueryParameters;
}

/** What a request names, as the event recording its refusal reads it. */
export interface NamedByRequest {
	/**
	 * The body's object, none for a request sending none, one not yet read, or one holding text that
	 * cannot be stored.
	 */
	body: Readonly<Record<string, unknown>> | undefined;

	/** The path's parameters, by the names the route gives them, decoded. */
	params: Readonly<Record<string, string>>;
}

/** An event an operation records, and so records `denied` when it refuses. */
export interface OperationEvent {
	/**
	 * The entities a request names, as the event's members, for the event recording its refusal or
	 * its failure: never one the request would have created, nor an identifier in its path naming
	 * nothing.
	 */
	named(request: NamedByRequest): Promise<EventMembers>;

	/**
	 * Work run in the transaction recording the event of a refusal or a failure, once its row is
	 * written; none by default. An operation naming it must run the same work in the transaction of
	 * each change it commits, and the work is then done once for each request admitted, however it is
	 * answered.
	 *
	 * @param transaction the transaction recording the event.
	 * @param principal whose request was refused or failed.
	 * @param sourceIp the address the request came from.
	 */
	recordedWith?(transaction: AuditTransaction<pg.ClientBase>, principal: Principal, sourceIp: string): Promise<void>;

	/**
	 * The event's type, or how it is read from what the request names, for an operation whose
	 * request says which of its events it would record.
	 */
	type: AuditEventType | ((request: NamedByRequest) => AuditEventType);
}

/**
 * A step an operation may name, to be run once its change has committed and before it is answered, so
 * the instance answering holds what the change made: `keyReload` reads the live application keys
 * again. A step also runs for a change whose `COMMIT` the store did not confirm, so it runs whether or
 * not the commit took effect and must be safe either way, as a step that only reads is; every step
 * added here is held to that.
 */
export type AfterCommitStepName = 'keyReload' | 'settingsReread';

/** One Management API operation, as its route and its reading of a request define it. */
export interface ManagementOperation<Input> {
	/** Whether it is for platform administrators alone, refusing everyone else before any lookup. */
	administratorOnly: boolean;

	/**
	 * The steps its change needs, run in turn once it has answered a change it committed, or once its
	 * change's `COMMIT` went unconfirmed, and before the answer is sent; none for an operation naming
	 * none, and none for a refusal or any other failure.
	 */
	afterCommit?: readonly AfterCommitStepName[];

	/**
	 * Whether it is answered before Usher's first administrator has accepted, as nominating and
	 * accepting the first are; every other operation is refused 403 `noAdministratorYet` until then.
	 */
	beforeFirstAdministrator?: boolean;

	/** Whether it takes a body: never, when the request sends one, or always. */
	body: 'none' | 'optional' | 'required';

	/** The most bytes of body it reads, 413 `bodyTooLarge` beyond them: 64 KiB unless given. */
	bodyLimitBytes?: number;

	/** The event it records; an operation recording none, such as a read, records no refusal. */
	event?: OperationEvent;

	/**
	 * Whether it is for the first user alone, refusing a principal whose token lacks the first-user
	 * role before its body is read.
	 */
	firstUserOnly?: boolean;

	/**
	 * Whether it is for the first user while no administrator has accepted, and for an administrator from
	 * then on: the first user alone until then, refusing any other principal 403 `notFirstUser`, and an
	 * administrator alone after, refusing any other 403 `administratorOnly`. A service account is refused
	 * before either.
	 */
	firstUserUntilAdministrator?: boolean;

	/** Its method: a `PATCH` takes its body as a JSON Merge Patch, any other as JSON. */
	method: 'DELETE' | 'GET' | 'PATCH' | 'POST' | 'PUT';

	/**
	 * Reads its input from the body's object, none when the request sent no body, and from the query's
	 * parameters, for an operation taking any, judging the principal's standing for what they name.
	 */
	readInput(body: Readonly<Record<string, unknown>> | undefined, context: InputContext): InputReading<Input>;

	/** The route's template, its parameters in braces, as the contract writes it. */
	route: string;

	/** Whether it takes query parameters; one taking none refuses any sent, 400 `unreadableQuery`. */
	takesQuery?: boolean;

	/**
	 * Answers an admitted, readable request. A failure it throws is the store's; any other dependency
	 * it reaches answers its failure as an `unavailable` outcome instead.
	 */
	run(request: OperationRequest<Input>): Promise<OperationOutcome>;
}

/** What every management operation's route is built on. */
export interface ManagementDependencies {
	/**
	 * Reads, from the store, whether Usher has an administrator yet and whether the person holding an
	 * identity is one: on every request, and never from a cache.
	 */
	administratorStatus(identity: PersonIdentity): Promise<AdministratorStatus>;

	/** Where an operational line is written. */
	eventLog: Pick<EventLog, 'error'>;

	/** Where each refused credential is counted, the refusal opening a window recorded. */
	refusals: Pick<WindowedRefusals, 'refuse'>;

	/**
	 * Runs the steps an operation names, in turn, once its change has committed or may have. It never
	 * rejects: a step that fails is written to the log, since the answer must say what the commit did.
	 */
	runAfterCommit(steps: readonly AfterCommitStepName[]): Promise<void>;

	settings: ManagementTokenSettings & Pick<ControllerSettings, 'clock' | 'identityProviderIssuer'>;

	/** Reads whether the store refuses a principal, by a revocation of the person or the platform, or a sign-out. */
	storedRefusal(question: StandingQuestion): Promise<StoredRefusal | undefined>;

	tokenVerifier: TokenVerifier;

	/** Where refusals and failures are recorded. */
	trail: Pick<AuditTrail<pg.ClientBase>, 'recordEvent'>;
}
