/** The days a pending widening request waits for a decision before it lapses, counted from when it was asked. */
export const WIDENING_LAPSE_DAYS = 14;

const MILLISECONDS_PER_DAY = 86_400_000;

/**
 * The cutoff of a pending widening request's lapse: a request asked at or before it has lapsed by `now`. It is
 * `lapseDays` exact days of milliseconds before `now`, so it holds the same instant in every session time zone and
 * across a daylight-saving change. Both {@link wideningLapsed} and the listing's SQL take it, so they agree.
 *
 * @param now the instant judged.
 * @param lapseDays the days a request waits for a decision.
 */
export const wideningLapseCutoff = (now: Date, lapseDays: number): Date =>
	new Date(now.getTime() - lapseDays * MILLISECONDS_PER_DAY);

/**
 * Whether a pending widening request has lapsed: it lapses at `lapseDays` days after it was asked, exactly, and
 * stays lapsed after. A request lapsed can no longer be decided, and its asker may ask again.
 *
 * @param askedAt when the widening was asked for.
 * @param now the instant judged.
 * @param lapseDays the days it waits for a decision.
 */
export const wideningLapsed = (askedAt: Date, now: Date, lapseDays: number): boolean =>
	askedAt.getTime() <= wideningLapseCutoff(now, lapseDays).getTime();

/** The standing a widening's asker holds: as a counted owner, as a platform administrator, or neither. */
export type AskerStanding = 'administrator' | 'none' | 'owner';

/**
 * The standing of the person asking for a widening: `owner` for a counted owner of the resource, whether or not
 * also a platform administrator; `administrator` for a platform administrator who is not a counted owner; and
 * `none` for neither, meaning the asker has lost the standing they asked with.
 *
 * @param asker whether the asker is a platform administrator, and whether they are a counted owner of the resource.
 */
export const askerStandingOf = ({
	administrator,
	countedOwner,
}: {
	administrator: boolean;
	countedOwner: boolean;
}): AskerStanding => {
	if (countedOwner) {
		return 'owner';
	}
	return administrator ? 'administrator' : 'none';
};

/**
 * Whether someone besides the asker could confirm a widening, counted when it is asked for: true when another
 * counted owner of the resource or another standing platform administrator exists. The callers pass counts that
 * already leave out the asker.
 *
 * One rule serves both kinds of asker. An owner's widening is confirmed by a fellow owner or by an administrator.
 * An administrator's widening is confirmed by an owner where the resource has one, and by another administrator only
 * where it has none. Where the resource has an owner, the administrator asking is answered by that owner, so the
 * owner count covers them; where it has none, the administrator count does. So for either asker, someone could
 * confirm exactly when another owner or another administrator exists.
 *
 * @param others the counts of the other platform administrators and of the other counted owners of the resource.
 */
export const someoneElseCouldConfirm = ({
	otherAdministrators,
	otherCountedOwners,
}: {
	otherAdministrators: number;
	otherCountedOwners: number;
}): boolean => otherAdministrators > 0 || otherCountedOwners > 0;

/**
 * Whether a confirmer may confirm a pending widening, judged at the decision against the resource as it stands then.
 * The caller has already excluded the asker themself. An owner's widening is confirmed by a counted owner or a
 * platform administrator. An administrator's widening is confirmed by a counted owner where the resource has one,
 * since an administrator who is not an owner may not confirm it, and by a platform administrator only where the
 * resource has no counted owner.
 *
 * @param judged the asker's standing kind, the confirmer's standing, and whether the resource has a counted owner now.
 */
export const mayConfirm = ({
	asker,
	confirmer,
	resourceHasCountedOwner,
}: {
	asker: 'administrator' | 'owner';
	confirmer: { administrator: boolean; countedOwner: boolean };
	resourceHasCountedOwner: boolean;
}): boolean => {
	if (asker === 'owner') {
		return confirmer.countedOwner || confirmer.administrator;
	}
	return resourceHasCountedOwner ? confirmer.countedOwner : confirmer.administrator;
};
