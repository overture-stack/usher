import type pg from 'pg';

import type { Admission } from '../admission/index.js';
import type { ChannelAssertionVerifier, RefusalRecorder } from '../channelAssertion/index.js';
import type { AuditTrail, EventLog } from '../eventLog/index.js';
import type { RejectionCounter, UsedAssertions } from '../noticeChannel/index.js';
import type { ControllerSettings } from '../settings/index.js';

/** A serving report as a request sends it: the code, and the detail where one was sent. */
export interface ServingReportBody {
	code: string;

	/** Plain text, or `null` when none was sent. */
	detail: string | null;
}

/** The application a live key belongs to, as the serving report routes use it: only the application it names. */
export interface ReportingApplication {
	applicationId: string;
}

/** Where the routes count each request refused over its application's share. */
export interface ShareExceededCounter {
	/**
	 * Counts one refusal.
	 *
	 * @param applicationId the application the refused request was for.
	 */
	count(applicationId: string): void;
}

/** What the serving report routes are created from. */
export interface ServingReportSettings {
	/** Admits each application's requests within its share of the pool the trail uses. */
	admission: Pick<Admission, 'within'>;

	/**
	 * Takes each refusal of an assertion that verified, recording the instance's first refusal of each
	 * assertion and counting the rest, never holding up the answer.
	 */
	assertionRefusals: RefusalRecorder;

	/** The configured clock the report's instant is read from. */
	clock: ControllerSettings['clock'];

	/** The schema. */
	databaseSchema: ControllerSettings['databaseSchema'];

	/** Where the routes write their operational lines. */
	eventLog: Pick<EventLog, 'error'>;

	/** Where each assertion that could not be verified is counted. */
	rejections: RejectionCounter;

	/** Where each request refused over its share is counted. */
	sharesExceeded: ShareExceededCounter;

	/** Where each change runs, recording its event, on the pool the admission shares divide. */
	trail: Pick<AuditTrail<pg.PoolClient>, 'inTransaction'>;

	/** Records each assertion presented, on the pool the admission shares divide. */
	usedAssertions: UsedAssertions;

	/** Checks each request's serving report assertion, from memory alone. */
	verifier: ChannelAssertionVerifier<ReportingApplication>;
}
