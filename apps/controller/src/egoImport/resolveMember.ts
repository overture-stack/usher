import type { DirectoryAnswers, EgoUser, MemberReason, MemberResolution } from './types.js';

/** How a member's account was sought, and what was found: a subject, or why none was. */
export interface Resolved {
	addressDiffers: boolean;
	reason: MemberReason | null;
	resolution: MemberResolution | null;
	subject: string | null;
}

// An address the directory is asked about, as its answers are keyed.
export const addressKey = (address: string): string => address.toLowerCase();

// A Keycloak subject EGO recorded as an address: read as the address it is.
export const isAddressShaped = (text: string): boolean => text.includes('@');

const answerFor = <Answer>(answers: ReadonlyMap<string, Answer>, key: string): Answer => {
	const answer = answers.get(key);
	if (answer === undefined) {
		throw new Error('the directory was not asked a lookup the import needs');
	}
	return answer;
};

// A member sought by an address alone: written only when the directory found the one account holding
// it verified.
const byAddress = (
	directory: DirectoryAnswers,
	address: string | null,
	resolution: 'address' | 'addressAfterUnknownSubject' | 'legacySubjectAsAddress',
): Resolved => {
	if (address === null) {
		return { addressDiffers: false, reason: 'noAddressInEgo', resolution: null, subject: null };
	}
	const answer = answerFor(directory.addresses, addressKey(address));
	if (answer.kind === 'resolved') {
		return { addressDiffers: false, reason: null, resolution, subject: answer.subject };
	}
	return {
		addressDiffers: false,
		reason: answer.kind === 'none' ? 'noAccount' : 'twoAccounts',
		resolution,
		subject: null,
	};
};

/**
 * Seeks a member's account at the identity provider from the directory's answers. A Keycloak user
 * is sought by their subject, and their address is looked up too: one naming another account writes
 * nothing. A subject the directory does not hold falls back to the address; a subject recorded as an
 * address is read as that address; and any other provider's user is sought by address. An address
 * finds an account only when the directory found the one account with that address verified.
 *
 * @param user the member, approved in EGO.
 * @param directory the directory's answers.
 */
export const resolveMember = (user: EgoUser, directory: DirectoryAnswers): Resolved => {
	if (user.providerType !== 'KEYCLOAK') {
		return byAddress(directory, user.email, 'address');
	}
	if (isAddressShaped(user.providerSubjectId)) {
		return byAddress(directory, user.providerSubjectId, 'legacySubjectAsAddress');
	}
	const account = answerFor(directory.subjects, user.providerSubjectId);
	if (account.kind === 'absent') {
		return byAddress(directory, user.email, 'addressAfterUnknownSubject');
	}
	const addressAnswer = user.email === null ? undefined : answerFor(directory.addresses, addressKey(user.email));
	if (addressAnswer?.kind === 'resolved' && addressAnswer.subject !== user.providerSubjectId) {
		return {
			addressDiffers: false,
			reason: 'subjectAddressDisagreement',
			resolution: 'subjectAddressDisagreement',
			subject: null,
		};
	}
	return {
		addressDiffers:
			user.email !== null && account.email !== null && addressKey(account.email) !== addressKey(user.email),
		reason: null,
		resolution: 'subject',
		subject: user.providerSubjectId,
	};
};
