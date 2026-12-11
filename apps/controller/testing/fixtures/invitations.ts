import pg from 'pg';

import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';

import { type AdminCaller, administratorCaller, assertSucceeded, createGrant, personCaller } from '../harness/admin.js';
import type { Person } from '../harness/exchange.js';
import { type Harness, withHarness } from '../harness/harness.js';
import { type PolicyFixture, POLICY_TABLES, qualified } from '../harness/policy.js';
import { cleanupFor } from '../harness/waiting.js';
import { type DirectoryStandIn, startDirectory } from '../peripherals/directory.js';
import { ANYONE, CAST, CONTROLLED, grantsFixture, STUDY_A1 } from './grants.js';

// The fixture helpers of the invitation tests alone: reading the invitations the store holds. Every
// table and column comes from policy.ts.

const { categories, changeRecords, invitationCategories, invitations, resources, roles, userIdentities } =
	POLICY_TABLES;

const at = (alias: string, column: string): string => `${alias}.${pg.escapeIdentifier(column)}`;

/** An invitation as the store holds it, people by subject, the resource by externalId and the categories scoped. */
export interface StoredInvitation {
	/** When its address was erased; `null` while it holds one. */
	addressErasedAt: Date | null;

	/** The scoped categories, in the order the call named them; none for the whole resource. */
	categories: readonly string[];

	/** The invited address, lower-cased; `null` once erased. */
	email: string | null;

	expiresAt: Date | null;
	id: string;
	invitedAt: Date;
	inviterSubject: string;

	/** The hash of its link's token; `null`, since no unit issues one yet. */
	linkTokenHash: Buffer | null;

	/** By externalId. */
	resource: string;

	role: string;
	withdrawnAt: Date | null;
	withdrawnBySubject: string | null;
}

/** Which invitations to read: each member narrows, and none reads them all. */
export interface InvitationFilter {
	id?: string;

	/** By externalId. */
	resource?: string;
}

/**
 * The invitations the store holds, withdrawn and lapsed ones included, in the order they were made.
 *
 * @param harness the harness, read under the migration role.
 * @param filter the id and the resource.
 */
export const storedInvitations = async (
	harness: Harness,
	{ id, resource }: InvitationFilter = {},
): Promise<readonly StoredInvitation[]> => {
	const { rows } = await harness.clients.migration.query<StoredInvitation>(
		`SELECT ${at('held', invitations.columns.addressErasedAt)} AS "addressErasedAt",
            coalesce(ARRAY(SELECT category.scope || '.' || category.name
                             FROM ${qualified(invitationCategories)} link
                             JOIN ${qualified(categories)} category ON category.id = link.${invitationCategories.columns.categoryId}
                            WHERE link.${invitationCategories.columns.invitationId} = held.${invitations.columns.id}
                            ORDER BY link.${invitationCategories.columns.position}), '{}') AS categories,
            ${at('held', invitations.columns.email)} AS email,
            ${at('held', invitations.columns.expiresAt)} AS "expiresAt",
            ${at('held', invitations.columns.id)}::text AS id,
            ${at('held', invitations.columns.invitedAt)} AS "invitedAt",
            ${at('inviter', userIdentities.columns.idpSubjectId)} AS "inviterSubject",
            ${at('held', invitations.columns.linkTokenHash)} AS "linkTokenHash",
            ${at('resource_row', resources.columns.externalId)} AS resource,
            ${at('role_row', roles.columns.name)} AS role,
            ${at('held', invitations.columns.withdrawnAt)} AS "withdrawnAt",
            ${at('withdrawer', userIdentities.columns.idpSubjectId)} AS "withdrawnBySubject"
       FROM ${qualified(invitations)} held
       JOIN ${qualified(userIdentities)} inviter ON ${at('inviter', userIdentities.columns.userId)} = ${at('held', invitations.columns.invitedBy)}
       JOIN ${qualified(resources)} resource_row ON ${at('resource_row', resources.columns.id)} = ${at('held', invitations.columns.resourceId)}
       JOIN ${qualified(roles)} role_row ON ${at('role_row', roles.columns.id)} = ${at('held', invitations.columns.roleId)}
       LEFT JOIN ${qualified(userIdentities)} withdrawer ON ${at('withdrawer', userIdentities.columns.userId)} = ${at('held', invitations.columns.withdrawnBy)}
      WHERE ($1::text IS NULL OR ${at('held', invitations.columns.id)}::text = $1)
        AND ($2::text IS NULL OR ${at('resource_row', resources.columns.externalId)} = $2)
      ORDER BY ${at('held', invitations.columns.invitedAt)}, ${at('held', invitations.columns.id)}`,
		[id ?? null, resource ?? null],
	);
	return rows;
};

/**
 * The ids of the invitations the store holds, in the order they were made.
 *
 * @param harness the harness.
 */
export const invitationIds = async (harness: Harness): Promise<readonly string[]> =>
	(await storedInvitations(harness)).map(({ id }) => id);

/** A day, in milliseconds. */
export const DAY_MS = 86_400_000;

/** A clock a test moves forward, standing still until it does, so an instant a millisecond short of a lapse is exactly that. */
export interface SteppedClock {
	/** Moves the clock forward. */
	advance(milliseconds: number): void;

	clock: { now(): number };
}

/**
 * A clock standing still until advanced, configured as the Controller's own.
 *
 * @param start the instant it starts at: now by default.
 */
export const steppedClock = (start = Date.now()): SteppedClock => {
	const state = { instant: start };
	return {
		advance: (milliseconds) => {
			state.instant += milliseconds;
		},
		clock: { now: () => state.instant },
	};
};

const mintAt = ({ clock }: SteppedClock): { claims: Record<string, unknown> } => {
	const issuedAt = Math.floor(clock.now() / 1000);
	return { claims: { exp: issuedAt + 300, iat: issuedAt } };
};

/**
 * A person calling the API with a management token minted at a stepped clock's instant, so it is
 * valid however far the clock has moved.
 *
 * @param harness the harness.
 * @param clock the clock the Controller is configured with.
 * @param person who calls.
 */
export const callerAt = (harness: Harness, clock: SteppedClock, person: Person): Promise<AdminCaller> =>
	personCaller(harness, person, { mint: mintAt(clock) });

/**
 * A platform administrator calling the API with a management token minted at a stepped clock's
 * instant.
 *
 * @param harness the harness.
 * @param clock the clock the Controller is configured with.
 */
export const administratorAt = (harness: Harness, clock: SteppedClock): Promise<AdminCaller> =>
	administratorCaller(harness, { mint: mintAt(clock) });

/**
 * Every change record the store holds, as JSON text, for a search of what the history keeps, such as
 * for an address it must never hold.
 *
 * @param harness the harness, read under the migration role.
 */
export const changeRecordTexts = async (harness: Harness): Promise<readonly string[]> => {
	const { rows } = await harness.clients.migration.query<{ text: string }>(
		`SELECT to_jsonb(held)::text AS text FROM ${qualified(changeRecords)} AS held`,
	);
	return rows.map(({ text }) => text);
};

/** The address Ana invites in {@link withInvitation}, as she writes it. */
export const INVITED_ADDRESS = 'Fen@Example.ORG';

/** What Ana's invitation promises in {@link withInvitation}: a viewer on two categories of STUDY-A1, in this order. */
export const INVITED_TERMS = { categories: [ANYONE, CONTROLLED], resource: STUDY_A1, role: 'viewer' } as const;

/**
 * What a test of an invitation holds: a harness whose directory holds no account until a test sets
 * some, a clock standing still until advanced, and the invitation Ana made.
 */
export interface InvitationWorld {
	clock: SteppedClock;
	directory: DirectoryStandIn;
	harness: Harness;

	/** The id of the invitation Ana made to {@link INVITED_ADDRESS}. */
	invitationId: string;

	/** Ana, calling with a token minted at the clock's instant now. */
	owner(): Promise<AdminCaller>;
}

/** What {@link withInvitation} varies. */
export interface InvitationWorldOptions {
	/** Whether a grant is accepted at its creation: false by default. */
	autoAccept?: boolean;

	/** The state the store is put in before the invitation is made: none by default. */
	before?: (harness: Harness) => Promise<void>;

	/** When the grants the invitation promises end, from the clock's instant; never by default. */
	expiresAt?: (now: number) => string;

	/** The fixture the harness starts with: {@link grantsFixture} by default. */
	fixture?: PolicyFixture;

	/** What the invitation promises: {@link INVITED_TERMS} by default, the role, the categories and the resource. */
	terms?: { categories?: readonly string[]; resource: string; role: string };
}

/**
 * Starts a harness with a directory holding no account, and the invitation Ana makes to
 * {@link INVITED_ADDRESS} for {@link INVITED_TERMS}, on a clock standing still, then runs a test in it.
 *
 * @param context the test's context, which stops the harness and the directory.
 * @param work the test.
 * @param options whether grants are accepted at creation, and the expiry the invitation promises.
 */
export const withInvitation = async (
	context: TestContext,
	work: (world: InvitationWorld) => Promise<void>,
	{
		autoAccept = false,
		before,
		expiresAt,
		fixture = grantsFixture(),
		terms = INVITED_TERMS,
	}: InvitationWorldOptions = {},
): Promise<void> => {
	const directory = await startDirectory();
	cleanupFor(context).defer(() => directory.stop());
	const clock = steppedClock();
	await withHarness(
		{
			configuration: { ...directory.configuration, autoAccept, clock: clock.clock },
			fixture,
		},
		async (harness) => {
			await before?.(harness);
			const owner = (): Promise<AdminCaller> => callerAt(harness, clock, CAST.ownerOfA1);
			const created = await createGrant(await owner(), {
				...terms,
				...(expiresAt === undefined ? {} : { expiresAt: expiresAt(clock.clock.now()) }),
				holder: { email: INVITED_ADDRESS },
			});
			assertSucceeded(created, 'the invitation');
			const [invitation] = await storedInvitations(harness);
			assert.ok(invitation, 'the store holds the invitation');
			await work({ clock, directory, harness, invitationId: invitation.id, owner });
		},
	);
};
