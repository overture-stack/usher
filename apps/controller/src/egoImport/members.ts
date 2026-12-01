import { sortedText } from './readPolicies.js';
import type { EgoAccessLevel, EgoExport, EgoGroup, EgoPolicy, EgoUser, MemberReason } from './types.js';

/** One way a user holds a policy: through a group, or directly. */
export interface Holding {
	accessLevel: EgoAccessLevel;

	/** The group it is held through; `undefined` for the user's own permission. */
	group: EgoGroup | undefined;

	policy: EgoPolicy;
	user: EgoUser;
}

/** A user, with every holding of the policies they were found under. */
export interface Member {
	holdings: readonly Holding[];
	user: EgoUser;
}

// The export's groups and users by id.
export const indexOf = (exported: EgoExport) => ({
	groups: new Map(exported.groups.map((group) => [group.id, group])),
	users: new Map(exported.users.map((user) => [user.id, user])),
});

const found = <Value>(map: ReadonlyMap<string, Value>, id: string): Value => {
	const value = map.get(id);
	if (value === undefined) {
		throw new Error('the export names a group or user it does not hold');
	}
	return value;
};

/**
 * Every holding of the policies given: each group permission once for each of the group's members,
 * and each user permission once.
 *
 * @param policies the policies.
 * @param index the export's groups and users by id.
 */
export const holdingsOf = (policies: readonly EgoPolicy[], index: ReturnType<typeof indexOf>): readonly Holding[] =>
	policies.flatMap((policy) => [
		...policy.groupPermissions.flatMap(({ accessLevel, groupId }) => {
			const group = found(index.groups, groupId);
			return group.members.map((userId) => ({ accessLevel, group, policy, user: found(index.users, userId) }));
		}),
		...policy.userPermissions.map(({ accessLevel, userId }) => ({
			accessLevel,
			group: undefined,
			policy,
			user: found(index.users, userId),
		})),
	]);

/**
 * The members found under a study's policies, each once, ordered by EGO id.
 *
 * @param holdings every holding of the study's policies.
 */
export const membersOf = (holdings: readonly Holding[]): readonly Member[] =>
	sortedText(new Set(holdings.map(({ user }) => user.id))).map((id) => {
		const own = holdings.filter(({ user }) => user.id === id);
		const [first] = own;
		if (first === undefined) {
			throw new Error('a member is found under at least one holding');
		}
		return { holdings: own, user: first.user };
	});

const STATUS_REASONS: Readonly<Record<EgoUser['status'], MemberReason | null>> = Object.freeze({
	APPROVED: null,
	DISABLED: 'disabledInEgo',
	PENDING: 'pendingInEgo',
	REJECTED: 'rejectedInEgo',
});

/**
 * Why a member gets no grant before their account is sought: EGO not holding them as approved; any
 * holding denying them the study; or no group giving them WRITE (WRITE held directly, or READ
 * alone, is not enough). `null` for a member to seek.
 *
 * @param member the member.
 */
export const reasonBeforeSeeking = (member: Member): MemberReason | null => {
	const status = STATUS_REASONS[member.user.status];
	if (status !== null) {
		return status;
	}
	if (member.holdings.some(({ accessLevel }) => accessLevel === 'DENY')) {
		return 'denied';
	}
	if (member.holdings.some(({ accessLevel, group }) => accessLevel === 'WRITE' && group !== undefined)) {
		return null;
	}
	return member.holdings.some(({ accessLevel }) => accessLevel === 'WRITE') ? 'userPermission' : 'readPermission';
};
