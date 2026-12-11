import type { Clock } from '../configuration/index.js';
import { createAssertionVerifier } from './createChannelAssertionVerifier.js';
import type { ChannelAssertionVerifier, LiveKeys, ServingReportKey } from './types.js';

/** The `typ` every serving report assertion carries, matched exactly. */
export const SERVING_REPORT_ASSERTION_TYPE = 'usher-report+jwt';

/**
 * Creates the verifier of serving report assertions: {@link createAssertionVerifier} for `typ`
 * `usher-report+jwt`, signed under the serving-report subkey of a live key of the application it
 * names, for the audience, lifetime and clock tolerance channel assertions keep. It verifies under
 * that subkey alone, so a channel assertion never verifies as a report, nor a report as a channel
 * assertion, and a process holding the serving-report subkey alone can send reports and nothing else.
 *
 * @param settings the clock times are judged on, and where the live keys are found.
 */
export const createServingReportVerifier = <Key extends ServingReportKey>({
	clock,
	keyRing,
}: {
	clock: Clock;
	keyRing: LiveKeys<Key>;
}): ChannelAssertionVerifier<Key> =>
	createAssertionVerifier({
		clock,
		keyRing,
		signingKeyOf: ({ servingReport }) => servingReport,
		type: SERVING_REPORT_ASSERTION_TYPE,
	});
