import { latestDecisionOf, liveGrantCondition } from './liveGrant.js';

/**
 * The days a grant its holder never answers waits before it lapses, counted from when it was given.
 * An invitation keeps its own, shorter life.
 */
export const PENDING_GRANT_LAPSE_DAYS = 14;

const MILLISECONDS_PER_DAY = 86_400_000;

/**
 * The cutoff of a pending grant's lapse: a grant given at or before it has lapsed by `now`. It is
 * `lapseDays` exact days of milliseconds before `now`, so it holds the same instant in every session
 * time zone and across a daylight-saving change. Both {@link pendingGrantLapsed} and the statements
 * judging a lapse in SQL take it, so they agree; SQL never adds an interval to a grant's instant.
 *
 * @param now the instant judged.
 * @param lapseDays the days a grant waits for its holder's answer.
 */
export const pendingGrantLapseCutoff = (now: Date, lapseDays: number): Date =>
	new Date(now.getTime() - lapseDays * MILLISECONDS_PER_DAY);

/**
 * Whether a grant its holder has not answered has lapsed: it lapses `lapseDays` days after it was
 * given, at that instant exactly, and stays lapsed after. A lapsed grant confers nothing, can no
 * longer be answered, and no longer stops its granter granting it again. The grant's own answers,
 * ends and revocation are judged by the caller: this judges the wait alone.
 *
 * @param grantedAt when the grant was given.
 * @param now the instant judged.
 * @param lapseDays the days it waits for its holder's answer.
 */
export const pendingGrantLapsed = (grantedAt: Date, now: Date, lapseDays: number): boolean =>
	grantedAt.getTime() <= pendingGrantLapseCutoff(now, lapseDays).getTime();

/**
 * The condition, in SQL, that the grant a statement names by an alias has lapsed, as {@link
 * pendingGrantLapsed} judges it: a person's grant, live, that its holder has never answered, given
 * at or before the cutoff. A grant already expired, ended or revoked is no lapsed grant, and a
 * group's grant, which no one answers, never lapses.
 *
 * @param schema the Controller's schema.
 * @param alias the alias the statement gives the grant's row.
 * @param placeholders the placeholders the configured clock's instant and the lapse's cutoff, from
 *   {@link pendingGrantLapseCutoff}, are bound to as timestamps, such as `$3::timestamptz`.
 */
export const lapsedGrantCondition = (
	schema: string,
	alias: string,
	{ cutoff, now }: { cutoff: string; now: string },
): string =>
	`(${alias}.holder_user_id IS NOT NULL
    AND ${liveGrantCondition(alias, now)}
    AND ${latestDecisionOf(schema, alias)} IS NULL
    AND ${alias}.granted_at <= ${cutoff})`;
