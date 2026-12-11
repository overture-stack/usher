import type pg from 'pg';

import type { Directory } from '../directory/index.js';
import type { AuditTrail } from '../eventLog/index.js';
import type { NamedHolder } from '../grants/index.js';
import type { StoreReader } from '../managementApi/index.js';
import type { AccessLevel } from '../resourceStanding/index.js';
import type { ControllerSettings } from '../settings/index.js';

export type { AccessLevel };

/**
 * Who a resource is answered to: a platform administrator, a counted owner of it, or any other
 * principal who may see it.
 */
export type Reader = 'administrator' | 'owner' | 'signedIn';

/**
 * The rule of an externalId's form a value breaks: its normalization form, its length, its
 * characters, or a filter marker held.
 */
export type ExternalIdRule = 'characters' | 'filterMarker' | 'length' | 'normalization';

/**
 * One form rule broken by an externalId, finer than {@link ExternalIdRule}: empty; not in Unicode
 * normalization form C; longer than its limit; a first character other than a letter or a digit; a
 * character outside the allowed set; `__proto__`; or holding a filter marker.
 */
export type ExternalIdRuleDetail =
	'characters' | 'empty' | 'filterMarker' | 'firstCharacter' | 'length' | 'normalization' | 'prototypeName';

/** The rule of a resource detail's name a value breaks: its length, or its characters. */
export type ResourceDetailNameRule = 'characters' | 'length';

/**
 * An inclusive range of characters, each bound a single code point: every character from `from`
 * through `to` in code-point order belongs to it.
 */
export type CharacterRange = {
	/** The first character of the range, a single code point. */
	readonly from: string;

	/** The last character of the range, a single code point. */
	readonly to: string;
};

/**
 * The rules a resource's externalId, display name and description keep, as the Management API
 * answers them, built from the constants registration and update enforce, so a form checking a
 * value before sending it agrees with them. Every length counts Unicode code points once the text is
 * normalized to NFC.
 */
export type ResourceValueRules = {
	/** The rules a description keeps. */
	readonly description: {
		/** The longest a description may be, in code points once normalized to NFC. */
		readonly maximumLength: number;
	};

	/** The rules a display name keeps. */
	readonly displayName: {
		/** Whether a display name empty once trimmed is refused; whitespace is as `String.prototype.trim` defines it. */
		readonly blankRefused: boolean;

		/** The longest a display name may be, in code points once normalized to NFC. */
		readonly maximumLength: number;
	};

	/** The rules an externalId keeps. */
	readonly externalId: {
		/** The inclusive ranges of code points an externalId may hold, anywhere in it. */
		readonly characters: readonly CharacterRange[];

		/** The inclusive ranges of code points an externalId may start with. */
		readonly firstCharacters: readonly CharacterRange[];

		/** The longest an externalId may be, in code points once normalized to NFC. */
		readonly maximumLength: number;

		/** The shortest an externalId may be, in code points once normalized to NFC. */
		readonly minimumLength: number;

		/** Whether an externalId not already in NFC is refused, rather than normalized. */
		readonly nfcRequired: boolean;

		/** The substrings an externalId may not contain anywhere: the filter markers a search reads as instructions. */
		readonly refusedSubstrings: readonly string[];

		/** The externalIds refused whole: each is refused as the entire value, never as a part of one. */
		readonly refusedValues: readonly string[];

		/** Whether one externalId names one resource in any letter case under ICU's root collation, a retired one included. */
		readonly uniqueIgnoringLetterCase: boolean;
	};
};

/** The rule of a resource's description a value breaks: longer than its limit. */
export type DescriptionRule = 'tooLong';

/** The rule of a resource's display name a value breaks: blank, or longer than its limit. */
export type DisplayNameRule = 'blank' | 'tooLong';

/** A registration as read from its body, every rule of its form kept, each text as it is stored. */
export interface Registration {
	accessLevel: AccessLevel;

	/** The ids sent, as sent: whether each names a registered application is the store's to say. */
	applications: readonly string[];

	/** Whether its curators reach its staged records, `global.unmarked`: `false` when none was sent. */
	curatorsReachStagedRecords: boolean;

	/** Exactly as given; `null` when none was sent. */
	description: string | null;

	/** Exactly as given. */
	displayName: string;

	externalId: string;

	/** The values it gives for resource details, by detail name, as sent; the store judges the names. */
	details: Readonly<Record<string, string>>;

	/** Its first owners, in the order named, each one person by subject or by address, as given. */
	owners: readonly NamedHolder[];
}

/** A resource detail's definition as read from its body: its name, and its description, `null` when none was sent. */
export interface ResourceDetailDefinition {
	description: string | null;
	name: string;
}

/** What writing a resource detail's definition did: the detail written, or the spelling of the one holding the name. */
export type ResourceDetailInsertion = { kind: 'inserted' } | { existing: string; kind: 'taken' };

/** A decision on a widening request as read from its body, the word sent stored as `confirmed` or `declined`. */
export type WideningDecision = { decision: 'confirmed' | 'declined' };

/** How a widening request closed: decided by a person, withdrawn, superseded, or closed by the Controller alone. */
export type WideningOutcome = 'askerLostStanding' | 'confirmed' | 'declined' | 'lapsed' | 'superseded' | 'withdrawn';

/** A widening request as the store holds it, locked, with the ids the change checks against: the asker's and the resource's. */
export interface StoredWideningRequest extends ViewedWideningRequest {
	/** The resource's id, which never leaves the store's own statements. */
	resourceId: string;

	/** The asker's users.id. */
	requestedById: string;
}

/** A widening request as an answer shows it: its pairs of values, and when and how it closed, if it did. */
export interface ViewedWideningRequest {
	/** The access level before and after the widening, or `null` when the request does not widen it. */
	accessLevel: { after: AccessLevel; before: AccessLevel } | null;

	/** When it closed; `null` while it is open. */
	closedAt: Date | null;

	id: string;

	/** The outcome it closed with; `null` while it is open. */
	outcome: WideningOutcome | null;

	requestedAt: Date;

	/** The subject of the person who asked for it. */
	requestedBySubject: string;

	/** The resource's externalId. */
	resource: string;

	/** Whether the request turns on whether the curators reach the staged records, from off. */
	widensCuratorsReachStagedRecords: boolean;
}

/**
 * An update of a resource's details as read from its JSON Merge Patch, each text as it is stored: a
 * member left out is left as it is, and `null` clears a description or a detail's value.
 */
export interface ResourceUpdate {
	accessLevel?: AccessLevel;
	curatorsReachStagedRecords?: boolean;
	description?: string | null;
	displayName?: string;

	/** The values set, or cleared with `null`, by resource detail name, as sent. */
	details?: Readonly<Record<string, string | null>>;
}

/** What the widening request listing reads from its query: the id it starts after, and the page size. */
export interface WideningRequestListing {
	/** The id of the request the page starts after, for a page after the first. */
	after: string | undefined;

	/** The most requests on the page. */
	limit: number;
}

/** What the listing reads from its query. */
export interface ListingQuery {
	/** The externalId the page starts after, for a page after the first. */
	after: string | undefined;

	includeRetired: boolean;

	/** The most entries on the page. */
	limit: number;
}

/** The report an application serving a resource made that it cannot serve it, as the store holds it. */
export interface StoredServingReport {
	/** The id of the application that reported. */
	applicationId: string;

	/** The code the application chose. */
	code: string;

	/** Plain text, or `null` when none was sent. */
	detail: string | null;

	/** When it was set or last replaced, in milliseconds since the Unix epoch. */
	reportedAtMilliseconds: number;
}

/** A resource as the store holds it, as an answer shows it to a platform administrator. */
export interface StoredResource {
	accessLevel: AccessLevel;

	/** The ids of the applications serving it, sorted. */
	applications: readonly string[];

	/** Its own categories, scoped as `resource.<name>`, sorted. */
	categories: readonly string[];

	/** Whether its curators reach its staged records, `global.unmarked`, through a grant naming that category. */
	curatorsReachStagedRecords: boolean;

	description: string | null;
	displayName: string;
	externalId: string;

	/** Its values, by resource detail name. */
	details: Readonly<Record<string, string>>;

	/**
	 * How many people hold each role on it by a grant that is live and that their latest answer
	 * accepted, each person counted once per role; a role nobody holds so is left out.
	 */
	grantSummary: Readonly<Record<string, number>>;

	registeredAt: Date;

	/** The subject of the identity that registered it. */
	registeredBy: string | null;

	retired: boolean;

	/** The reports of the applications that cannot serve it, sorted by application id. */
	servingReports: readonly StoredServingReport[];

	suppressed: boolean;
	updatedAt: Date;
}

/** What the resource detail operations are created from. */
export interface ResourceDetailOperationsSettings {
	/** The schema. */
	settings: Pick<ControllerSettings, 'databaseSchema'>;

	/** Where the details are listed, on the control pool. */
	store: StoreReader;

	/** Where each definition runs, on the control pool, recording its event. */
	trail: Pick<AuditTrail<pg.PoolClient>, 'inTransaction'>;
}

/** What the resource operations are created from. */
export interface ResourceOperationsSettings {
	/**
	 * Where an address naming a registration's owner is resolved to the subject of its account, and
	 * where an administrator's listing reads each holder it names.
	 */
	directory: Pick<Directory, 'accountOf' | 'resolveAddress'>;

	/**
	 * Whether an owner grant written at registration is accepted with it, the clock each time written
	 * is read from, the schema, the trusted issuer people are found under, the step-up's level and
	 * window, which confirming a widening needs, and the longest externalId a registration accepts.
	 */
	settings: Pick<
		ControllerSettings,
		| 'clock'
		| 'databaseSchema'
		| 'externalIdMaximumLength'
		| 'grantAutoAccept'
		| 'identityProviderIssuer'
		| 'stepUpLevel'
		| 'stepUpWindowSeconds'
	>;

	/** Where a resource is read, on the control pool. */
	store: StoreReader;

	/** Where each change runs, on the control pool, recording its events. */
	trail: Pick<AuditTrail<pg.PoolClient>, 'inTransaction'>;
}
