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

	/** Its first owners, in the order named, each one person by subject or by address, as given. */
	owners: readonly NamedHolder[];
}

/**
 * An update of a resource's details as read from its JSON Merge Patch, each text as it is stored: a
 * member left out is left as it is, and `null` clears a description or a field's value.
 */
export interface ResourceUpdate {
	accessLevel?: AccessLevel;
	curatorsReachStagedRecords?: boolean;
	description?: string | null;
	displayName?: string;

	/** The values set, or cleared with `null`, by resource field name, as sent. */
	fields?: Readonly<Record<string, string | null>>;
}

/** What the listing reads from its query. */
export interface ListingQuery {
	/** The externalId the page starts after, for a page after the first. */
	after: string | undefined;

	includeRetired: boolean;

	/** The most entries on the page. */
	limit: number;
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

	/** Its values, by resource field name. */
	fields: Readonly<Record<string, string>>;

	/**
	 * How many people hold each role on it by a grant that is live and that their latest answer
	 * accepted, each person counted once per role; a role nobody holds so is left out.
	 */
	grantSummary: Readonly<Record<string, number>>;

	registeredAt: Date;

	/** The subject of the identity that registered it. */
	registeredBy: string | null;

	retired: boolean;
	suppressed: boolean;
	updatedAt: Date;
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
	 * is read from, the schema, and the trusted issuer people are found under.
	 */
	settings: Pick<ControllerSettings, 'clock' | 'databaseSchema' | 'grantAutoAccept' | 'identityProviderIssuer'>;

	/** Where a resource is read, on the control pool. */
	store: StoreReader;

	/** Where each change runs, on the control pool, recording its events. */
	trail: Pick<AuditTrail<pg.PoolClient>, 'inTransaction'>;
}
