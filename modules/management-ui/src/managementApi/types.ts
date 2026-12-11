import { type FieldManifest, fieldsOf } from './fieldManifest.js';

/** An instant, as RFC 3339 text in UTC (the contract's `Instant`). */
export type Instant = string;

/** A resource's id as its registering service names it (the contract's `ExternalId`). */
export type ExternalId = string;

/** A capability's name, such as `record.view` (the contract's `CapabilityName`). */
export type CapabilityName = string;

/** The states a grant may be in (the contract's `GrantState`). */
export const GRANT_STATES = ['accepted', 'declined', 'expired', 'lapsed', 'pending', 'revoked'] as const;

/** A grant's state. */
export type GrantState = (typeof GRANT_STATES)[number];

/** The answers a grant's holder may give (the contract's `Decision.decision`). */
export const DECISIONS = ['accepted', 'declined'] as const;

/** A capability as a listing shows it (the contract's `Capability`). */
export interface Capability {
	/** `null` for a capability with no description. */
	description: string | null;
	displayName: string;
	name: CapabilityName;
}

/** A global category, one any resource may offer (the contract's `Category`). */
export interface Category {
	/** `null` for a category with no description. */
	description: string | null;

	/** Its scoped name, such as `global.controlled`. */
	name: string;
}

/** The global categories, ordered by name (the contract's `CategoryList`). */
export interface CategoryList {
	categories: readonly Category[];
}

/** A holder's answer to a grant (the contract's `Decision`). */
export interface Decision {
	/** The capabilities accepted with it. */
	capabilities: readonly CapabilityName[];
	decidedAt: Instant;
	decision: (typeof DECISIONS)[number];
}

/** A grant's holder as a listing shows them (the contract's `HolderView`). */
export interface HolderView {
	/** Shown only to a principal who may see it. */
	email?: string;
	hasAccount: boolean;
	subject: string;
}

/** A principal named by subject (the contract's `PrincipalBySubject`). */
export interface PrincipalBySubject {
	subject: string;
}

/** A principal named by display name, as an owner or a recipient sees a granter. */
export interface PrincipalByName {
	name: string;
}

/** Who did something, by subject to an administrator and by name otherwise (the contract's `NamedPrincipal`). */
export type NamedPrincipal = PrincipalByName | PrincipalBySubject;

/** A grant as a listing shows it (the contract's `Grant`). */
export interface Grant {
	/** The capabilities the grant's role confers, shown to its holder. */
	capabilities?: readonly Capability[];

	/** The record category it covers, `null` for the whole resource. */
	category: string | null;

	/** The holder's answer, `null` while none is given. */
	decision?: Decision | null;

	/** `null` for a grant that does not expire. */
	expiresAt: Instant | null;

	grantedAt: Instant;
	grantedBy: NamedPrincipal;
	holder: HolderView;
	id: string;
	kind: 'grant';
	resource: ExternalId;

	/** `null` for a grant not revoked. */
	revokedAt: Instant | null;

	/** `null` for a grant not revoked. */
	revokedBy?: NamedPrincipal | null;

	role: string;
	selfGrant: boolean;
	state: GrantState;
}

/** A resource's base tier (the contract's `AccessLevel`). */
export const ACCESS_LEVELS = ['grant', 'open', 'registered'] as const;

/** A resource's base tier. */
export type AccessLevel = (typeof ACCESS_LEVELS)[number];

/** An application's id, a generated uuid (the contract's `ApplicationId`); the uuid format is not enforced here. */
export type ApplicationId = string;

/** A counted owner's answer to a grant whose holder they named by address (the contract's `GrantByAddress`). */
export interface GrantByAddress {
	/** The scoped record categories the grants take, in order; left out for a grant on the whole resource. */
	categories?: readonly string[];

	/** The address, exactly as given. */
	email: string;

	/** Marks the answer as a grant named by address, beside `grant` on a `Grant`. */
	kind: 'grantByAddress';
	resource: ExternalId;
	role: string;
}

/**
 * A request to write grants (the contract's `GrantCreation`); `categories` holds one or more entries;
 * the minimum is not typed.
 */
export interface GrantCreation {
	/** Scoped record categories, one grant each, in the order given; left out for an owner grant or a submitter grant. */
	categories?: readonly string[];

	/** When the grant ends, an RFC 3339 instant with an offset; left out for a grant that never expires. */
	expiresAt?: string;

	holder: Holder;
	resource: ExternalId;

	/** A role defined by the instance. */
	role: string;
}

/**
 * The grants a creation wrote (the contract's `GrantList`); holds one or more entries; the minimum is
 * not typed.
 */
export interface GrantList {
	grants: readonly Grant[];
}

/** A page of grants with the cursor of the next page (the contract's `GrantPage`). */
export interface GrantPage {
	grants: readonly Grant[];

	/** `null` or left out on the last page. */
	next?: string | null;
}

/** A principal's request for a grant (the contract's `GrantRequest`). */
export interface GrantRequest {
	/** The scoped record category the grant would apply to. */
	category: string;

	/** When it was granted or declined; `null` while undecided. */
	decidedAt: Instant | null;

	/** When the grant would end, and when the request lapses while undecided. */
	expiresAt: Instant;

	/** The grant written by granting it; `null` unless it was granted. */
	grantId: string | null;

	/** Who would hold the grant, named by subject with `hasAccount` true and no `email`. */
	holder: HolderView;

	/** The request's opaque id. */
	id: string;

	/** Marks the answer as a grant request, beside `grant` on a `Grant`. */
	kind: 'grantRequest';

	requestedAt: Instant;
	requestedBy: PrincipalBySubject;

	/** What is requested: `selfGrant` or `orphanedResource`; other kinds may be added. */
	requestKind: string;

	resource: ExternalId;
	role: string;
	state: GrantRequestState;
}

/**
 * The requests a creation wrote (the contract's `GrantRequestList`); holds one or more entries; the
 * minimum is not typed.
 */
export interface GrantRequestList {
	requests: readonly GrantRequest[];
}

/** The states a grant request may be in (the contract's `GrantRequestState`). */
export const GRANT_REQUEST_STATES = ['declined', 'granted', 'lapsed', 'pending'] as const;

/** A grant request's state. */
export type GrantRequestState = (typeof GRANT_REQUEST_STATES)[number];

/** The reasons a grant may be revoked for (the contract's `GrantRevocation.reason`). */
export const GRANT_REVOCATION_REASONS = [
	'accessNoLongerNeeded',
	'accessReview',
	'custodianRequest',
	'grantedInError',
	'holderLeftProject',
	'requestedByHolder',
	'termsViolation',
] as const;

/** A reason a grant may be revoked for. */
export type GrantRevocationReason = (typeof GRANT_REVOCATION_REASONS)[number];

/** A request to revoke a grant (the contract's `GrantRevocation`). */
export interface GrantRevocation {
	/** Why the grant is revoked, recorded on its `grant.revocation`. */
	reason: GrantRevocationReason;
}

/**
 * A grant's holder, exactly one person by subject or by email (the contract's `Holder`); the type
 * marks neither field required.
 */
export interface Holder {
	/** An address resolved through the directory, stored only on a pending invitation and erased once it has lapsed or been withdrawn. */
	email?: string;
	subject?: string;
}

/** RFC 9457 problem details (the contract's `ProblemDetails`). */
export interface ProblemDetails {
	/** On a refusal of a creation's `categories`, its place in that list, counted from 0 (the contract's minimum is 0). */
	categoryIndex?: number;

	/** Names the refusal. */
	code: string;

	detail?: string;

	/** On a refusal of a registration whose externalId a resource holds already, that resource's externalId as stored. */
	existingExternalId?: string;

	instance?: string;
	status?: number;
	title?: string;
	type?: string;
}

/** An application's report that it cannot serve a resource (the contract's `ServingReport`). */
export interface ServingReport {
	/** The application that reported. */
	applicationId: ApplicationId;

	/** The code the application chose: a camelCase identifier, such as `resourceRefused` or `submissionsClosed`. */
	code: string;

	/** Plain text, `null` when none was sent. */
	detail: string | null;

	/** When the report was set, or last replaced. */
	reportedAt: Instant;
}

/** A resource as a listing shows it (the contract's `Resource`). */
export interface Resource {
	accessLevel: AccessLevel;
	applications: readonly ApplicationId[];

	/** The resource's own categories, scoped. */
	categories: readonly string[];

	/** Whether its curators reach its staged records, `global.unmarked`, through a grant naming that category. */
	curatorsReachStagedRecords: boolean;

	/** `null` for a resource with no description. */
	description: string | null;

	/** Values by resource detail name; a cleared value is left out. */
	details: Readonly<Record<string, string>>;

	displayName: string;
	externalId: ExternalId;

	/** Its grants, revoked ones left out, each with its holder; given in a platform administrator's listing. */
	grants?: readonly Grant[];

	/** How many principals hold each role, counting accepted, unexpired, unrevoked grants alone. */
	grantSummary?: Readonly<Record<string, number>>;

	registeredAt: Instant;

	/** The platform administrator who registered the resource, by subject; `null` where none is recorded. */
	registeredBy?: PrincipalBySubject | null;

	retired: boolean;

	/** The reports of the applications that cannot serve it, sorted by application id; given to platform administrators and the resource's owners. */
	servingReports?: readonly ServingReport[];

	suppressed: boolean;
	updatedAt: Instant;
}

/** A page of resources with the cursor of the next page (the contract's `ResourcePage`). */
export interface ResourcePage {
	/** `null` or left out on the last page. */
	next?: string | null;

	resources: readonly Resource[];
}

/** {@link Capability}'s fields, for the contract test. */
export const CAPABILITY_FIELDS: FieldManifest<Capability> = fieldsOf<Capability>()({
	optional: [],
	required: ['description', 'displayName', 'name'],
});

/** {@link Category}'s fields, for the contract test. */
export const CATEGORY_FIELDS: FieldManifest<Category> = fieldsOf<Category>()({
	optional: [],
	required: ['description', 'name'],
});

/** {@link CategoryList}'s fields, for the contract test. */
export const CATEGORY_LIST_FIELDS: FieldManifest<CategoryList> = fieldsOf<CategoryList>()({
	optional: [],
	required: ['categories'],
});

/** {@link Decision}'s fields, for the contract test. */
export const DECISION_FIELDS: FieldManifest<Decision> = fieldsOf<Decision>()({
	optional: [],
	required: ['capabilities', 'decidedAt', 'decision'],
});

/** {@link Grant}'s fields, for the contract test. */
export const GRANT_FIELDS: FieldManifest<Grant> = fieldsOf<Grant>()({
	optional: ['capabilities', 'decision', 'revokedBy'],
	required: [
		'category',
		'expiresAt',
		'grantedAt',
		'grantedBy',
		'holder',
		'id',
		'kind',
		'resource',
		'revokedAt',
		'role',
		'selfGrant',
		'state',
	],
});

/** {@link GrantByAddress}'s fields, for the contract test. */
export const GRANT_BY_ADDRESS_FIELDS: FieldManifest<GrantByAddress> = fieldsOf<GrantByAddress>()({
	optional: ['categories'],
	required: ['email', 'kind', 'resource', 'role'],
});

/** {@link GrantCreation}'s fields, for the contract test. */
export const GRANT_CREATION_FIELDS: FieldManifest<GrantCreation> = fieldsOf<GrantCreation>()({
	optional: ['categories', 'expiresAt'],
	required: ['holder', 'resource', 'role'],
});

/** {@link GrantList}'s fields, for the contract test. */
export const GRANT_LIST_FIELDS: FieldManifest<GrantList> = fieldsOf<GrantList>()({
	optional: [],
	required: ['grants'],
});

/** {@link GrantPage}'s fields, for the contract test. */
export const GRANT_PAGE_FIELDS: FieldManifest<GrantPage> = fieldsOf<GrantPage>()({
	optional: ['next'],
	required: ['grants'],
});

/** {@link GrantRequest}'s fields, for the contract test. */
export const GRANT_REQUEST_FIELDS: FieldManifest<GrantRequest> = fieldsOf<GrantRequest>()({
	optional: [],
	required: [
		'category',
		'decidedAt',
		'expiresAt',
		'grantId',
		'holder',
		'id',
		'kind',
		'requestedAt',
		'requestedBy',
		'requestKind',
		'resource',
		'role',
		'state',
	],
});

/** {@link GrantRequestList}'s fields, for the contract test. */
export const GRANT_REQUEST_LIST_FIELDS: FieldManifest<GrantRequestList> = fieldsOf<GrantRequestList>()({
	optional: [],
	required: ['requests'],
});

/** {@link GrantRevocation}'s fields, for the contract test. */
export const GRANT_REVOCATION_FIELDS: FieldManifest<GrantRevocation> = fieldsOf<GrantRevocation>()({
	optional: [],
	required: ['reason'],
});

/** {@link Holder}'s fields, for the contract test. */
export const HOLDER_FIELDS: FieldManifest<Holder> = fieldsOf<Holder>()({
	optional: ['email', 'subject'],
	required: [],
});

/** {@link HolderView}'s fields, for the contract test. */
export const HOLDER_VIEW_FIELDS: FieldManifest<HolderView> = fieldsOf<HolderView>()({
	optional: ['email'],
	required: ['hasAccount', 'subject'],
});

/** {@link PrincipalBySubject}'s fields, for the contract test. */
export const PRINCIPAL_BY_SUBJECT_FIELDS: FieldManifest<PrincipalBySubject> = fieldsOf<PrincipalBySubject>()({
	optional: [],
	required: ['subject'],
});

/** {@link ProblemDetails}'s fields, for the contract test. */
export const PROBLEM_DETAILS_FIELDS: FieldManifest<ProblemDetails> = fieldsOf<ProblemDetails>()({
	optional: ['categoryIndex', 'detail', 'existingExternalId', 'instance', 'status', 'title', 'type'],
	required: ['code'],
});

/** {@link Resource}'s fields, for the contract test. */
export const RESOURCE_FIELDS: FieldManifest<Resource> = fieldsOf<Resource>()({
	optional: ['grants', 'grantSummary', 'registeredBy', 'servingReports'],
	required: [
		'accessLevel',
		'applications',
		'categories',
		'curatorsReachStagedRecords',
		'description',
		'details',
		'displayName',
		'externalId',
		'registeredAt',
		'retired',
		'suppressed',
		'updatedAt',
	],
});

/** {@link ServingReport}'s fields, for the contract test. */
export const SERVING_REPORT_FIELDS: FieldManifest<ServingReport> = fieldsOf<ServingReport>()({
	optional: [],
	required: ['applicationId', 'code', 'detail', 'reportedAt'],
});

/** {@link ResourcePage}'s fields, for the contract test. */
export const RESOURCE_PAGE_FIELDS: FieldManifest<ResourcePage> = fieldsOf<ResourcePage>()({
	optional: ['next'],
	required: ['resources'],
});
