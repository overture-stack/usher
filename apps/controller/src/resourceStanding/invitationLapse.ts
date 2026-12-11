import { pendingGrantLapseCutoff } from './grantLapse.js';

/**
 * How long an invitation stays open, in days from its `invited_at`: unclaimed by then, it has
 * lapsed (`.dev/design/permissions-model.md`, "An invitation lapses seven days after it is
 * created"). A pending invitation was made fewer than `INVITATION_LAPSE_DAYS` days ago and is
 * neither claimed nor withdrawn; a lapsed or withdrawn one is history alone.
 *
 * The invitations table's CHECK `invitations_address_erased_once_ended` holds a copy of this
 * interval, which refuses erasing the address of an invitation still pending. If the lapse ever
 * becomes a setting, that CHECK has to go; a test of the Controller fails until the two agree.
 */
export const INVITATION_LAPSE_DAYS = 7;

/**
 * The cutoff of an invitation's lapse: an invitation made at or before it has lapsed by `now`. It
 * is {@link INVITATION_LAPSE_DAYS} exact days of milliseconds before `now`, so it holds the same
 * instant in every session time zone and across a daylight-saving change, and the statements judging
 * a lapse in SQL bind it rather than adding an interval to an invitation's instant.
 *
 * @param now the instant judged.
 */
export const invitationLapseCutoff = (now: Date): Date => pendingGrantLapseCutoff(now, INVITATION_LAPSE_DAYS);
