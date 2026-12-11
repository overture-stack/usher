import type { AccessLevel } from '../resourceStanding/index.js';

/** How a run of the EGO import reads EGO's policies, as its request names it. */
export interface EgoImportConfiguration {
	/** The base tier each resource registered by a run takes. */
	accessLevel: AccessLevel;

	/** The names of EGO's policies granting every study, each named once; possibly none. */
	allStudyPolicies: readonly string[];

	/** The prefixes reading a resource's externalId from a policy's name: at least one, unique ignoring letter case. */
	policyPrefixes: readonly string[];
}

/** An access level EGO gives a permission. */
export type EgoAccessLevel = 'DENY' | 'READ' | 'WRITE';

/** An EGO policy, with the permissions groups and users hold under it. */
export interface EgoPolicy {
	groupPermissions: readonly { accessLevel: EgoAccessLevel; groupId: string }[];
	id: string;

	/** The name from which a configured prefix reads a study's id. */
	name: string;

	userPermissions: readonly { accessLevel: EgoAccessLevel; userId: string }[];
}

/** An EGO group and its members, by EGO user id. */
export interface EgoGroup {
	description: string | null;
	id: string;
	members: readonly string[];
	name: string;
}

/** An EGO user. */
export interface EgoUser {
	email: string | null;

	/** EGO's own id for the user. */
	id: string;

	/** The user's id at the provider they sign in through; for Keycloak, the subject. */
	providerSubjectId: string;

	providerType: 'FACEBOOK' | 'GITHUB' | 'GOOGLE' | 'KEYCLOAK' | 'LINKEDIN' | 'ORCID';
	status: 'APPROVED' | 'DISABLED' | 'PENDING' | 'REJECTED';
}

/** Details EGO holds for a study. */
export interface EgoStudyDetails {
	description?: string;
	displayName?: string;

	/** Values by resource detail name. */
	details?: Readonly<Record<string, string>>;

	studyId: string;
}

/** An export of EGO, already read and checked whole: every group and user it names is in it. */
export interface EgoExport {
	formatVersion: 1;
	groups: readonly EgoGroup[];
	policies: readonly EgoPolicy[];
	studiesHoldingData: readonly string[];
	studyDetails?: readonly EgoStudyDetails[];
	users: readonly EgoUser[];
}

/** What the store holds that a run judges against. */
export interface ImportStore {
	/** The resource details the instance defines, by name. */
	definedDetailNames: readonly string[];

	/** The instance's cap on an externalId's length, in characters: an id over it is `tooLong`. */
	externalIdMaximumLength: number;

	/** Every resource the store holds, retired ones included. */
	resources: readonly { externalId: string; retired: boolean }[];

	/** Every submitter grant on those resources held by a person: live, declined or revoked. */
	submitterGrants: readonly { externalId: string; state: 'declined' | 'live' | 'revoked'; subject: string }[];
}

/** What the directory answered for one subject: its account's address, or no account holding it. */
export type SubjectAnswer = { email: string | null; kind: 'held' } | { kind: 'absent' };

/**
 * What the directory answered for one address: the subject of the one account with that address
 * verified, no account with it verified, or several holding it.
 */
export type AddressAnswer = { kind: 'none' } | { kind: 'resolved'; subject: string } | { kind: 'several' };

/** The directory's answers to every lookup {@link importLookups} names. */
export interface DirectoryAnswers {
	/** By address in lower case. */
	addresses: ReadonlyMap<string, AddressAnswer>;

	/** By subject. */
	subjects: ReadonlyMap<string, SubjectAnswer>;
}

/** Everything a run is planned from. */
export interface ImportInput {
	/** The subject of the administrator running the run, who is never written a grant. */
	administratorSubject: string;

	configuration: EgoImportConfiguration;
	directory: DirectoryAnswers;
	export: EgoExport;
	store: ImportStore;
}

/** How a member's account was sought at the identity provider. */
export type MemberResolution =
	'address' | 'addressAfterUnknownSubject' | 'legacySubjectAsAddress' | 'subject' | 'subjectAddressDisagreement';

/** Why a member was written nothing. */
export type MemberReason =
	| 'alreadyInStudy'
	| 'declined'
	| 'denied'
	| 'disabledInEgo'
	| 'noAccount'
	| 'noAddressInEgo'
	| 'pendingInEgo'
	| 'readPermission'
	| 'rejectedInEgo'
	| 'revoked'
	| 'selfNamed'
	| 'studyNotImported'
	| 'subjectAddressDisagreement'
	| 'twoAccounts'
	| 'userPermission';

/** Why a study was reported or skipped. */
export type StudyReason =
	| 'badFirstCharacter'
	| 'caseVariant'
	| 'caseVariantOfResource'
	| 'descriptionTooLong'
	| 'displayNameBlank'
	| 'displayNameTooLong'
	| 'emptyId'
	| 'filterMarker'
	| 'notNfc'
	| 'outsideCharacterSet'
	| 'prototypeName'
	| 'retiredResource'
	| 'tooLong';

/** One member of a study, as the report shows them. */
export interface ReportedMember {
	address: string | null;
	addressDiffers: boolean;
	egoId: string;
	policies: readonly string[];
	reason: MemberReason | null;
	resolution: MemberResolution | null;
	subject: string | null;
}

/** One study, as the report shows it. */
export interface ReportedStudy {
	members: readonly ReportedMember[];
	missingFromSomeGroups: readonly { address: string | null; egoId: string }[];
	otherReadings: readonly string[];
	outcome: 'existing' | 'registered' | 'reported' | 'skipped';
	policies: readonly string[];
	reasons: readonly StudyReason[];
	studyId: string;
	undefinedDetails: readonly { name: string; value: string }[];
}

/** One holding of a policy granting every study. */
export interface AllStudyHolding {
	accessLevel: EgoAccessLevel;
	address: string | null;
	egoId: string;

	/** The name of the group through which it is held; `null` for the user's own permission. */
	group: string | null;

	policy: string;
	resolution: MemberResolution | null;
	subject: string | null;
}

/** What a run reports, apart from whether it was dry. */
export interface ImportReport {
	allStudyAccess: readonly AllStudyHolding[];
	caseOnlyMatches: readonly string[];
	dataWithoutPolicy: readonly string[];
	resourcesWithoutOwner: readonly string[];
	studies: readonly ReportedStudy[];
	unmatchedPolicies: readonly string[];
}

/** A resource a real run registers. */
export interface ResourceToRegister {
	accessLevel: AccessLevel;
	description: string | null;
	externalId: string;

	/** Values for the resource details the instance defines, by name. */
	detailValues: Readonly<Record<string, string>>;

	name: string;
}

/** What a real run writes: resources first, then one submitter grant per member who gets one. */
export interface ImportWrites {
	grants: readonly { externalId: string; subject: string }[];
	resources: readonly ResourceToRegister[];
}

/** A planned run: its report, and what a real run writes. */
export interface ImportPlan {
	report: ImportReport;
	writes: ImportWrites;
}
