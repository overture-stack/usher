# Security Workflow

_Status: specced. This is the most fully designed part of Usher. Rationale is documented for each
decision._

See [concepts.md](../../docs/concepts.md) for definitions of JWE, PDP, PEP, fail-secure, and other terms
used here. See [security-threat-model.md](security-threat-model.md) for the full OWASP Top
10:2025 mapping.

**Primary OWASP categories addressed here:**

- **A01 Broken Access Control:** server-side enforcement, short-lived tokens, emergency
  revocation, fail-secure on revocation channel disruption.
- **A04 Cryptographic Failures:** JWE (encrypted, not just signed), TLS on all channels,
  no sensitive claims in logs.
- **A07 Authentication Failures:** strict IdP token validation (`aud`, `iss`, `exp`, scope),
  delegation to established IdP infrastructure.
- **A10 Exceptional Conditions:** fail-secure failure mode; on uncertain revocation state a
  principal is suspended to the open tier, and the application answers 503 (unavailable), not 200
  or 401, to what that tier cannot settle.

---

## Overview

    User --IdP JWT--> App (with the bridge + adapter / PEP)
                            |
                            | Bridge exchanges IdP JWT for Usher token (once per TTL window)
                            |
                            v
                     +-------------+
                     |  Controller |
                     |    (PDP)    |
                     +------+------+
                            |
                 +----------+----------+
                 |                     |
          Validate token          Look up policy
          with IdP (PIP)          in Usher DB
          Keycloak / Entra ID     (resources, categories, grants)
                 |                     |
                 +----------+----------+
                            |
                     Compute grants
                            |
                            v
                  Encrypted Usher token (JWE)
                  [ payload, readable only by that application's bridge (its key): ]
                  {
                    "payloadVersion": 1,
                    "sub": "user-id",           // null for anonymous access
                    "iss": "https://usher.example.org",
                    "aud": "arranger-prod",
                    "iat": 1718611200,
                    "exp": 1718611500,
                    "generatedAt": 1718611200,
                    "permissions": {
                      "COHORT_A": {"global.anyone":{"record":["view"]}, "global.indigenous":{"record":["view"]}},
                      "COHORT_B": {"global.anyone":{"record":["view","update"]}}
                    }
                  }
                            |
                            v
                 Bridge caches token; validates locally on
                 every request within the TTL window.
                 Bridge renders an enforcement result per catalogue;
                 adapter applies it in app-native form:
                   - Arranger: SQON filter object
                   - Lyric: database WHERE clause
                   - Stage: API query parameters

---

## Usher token format: JWE

Usher issues Usher tokens as **JWE (JSON Web Encryption)**: encrypted JWTs, not merely
signed ones. See [concepts.md, JWS vs JWE](../../docs/concepts.md#jws-json-web-signature-signed-jwt)
for the distinction.

### Design rationale

**Why encrypted (not just signed):** The token never reaches a browser, so the reason is not the
user. Encrypting to one application's key means a token computed for the wrong recipient fails to
decrypt there rather than being quietly honoured, so the mistake is a visible error instead of a
silent leak. And grant contents stay out of the logs, error reports, crash dumps and tracing spans
that collect whatever passes through a service.

**Why self-contained (not opaque):** An opaque token requires a network call to Usher to resolve
its contents. Self-contained tokens are validated and decoded locally by the Bridge using the
decryption key. This removes Usher from the hot path of every request, which is the mechanism that
caused per-request auth service crashes in prior instances.

**Why JWE over a custom encrypted format:** JWE is defined in RFC 7516 and supported by all major
JWT libraries. No custom token infrastructure is needed, and any security engineer can audit the
implementation against a published standard.

**The key is per application, and that is what matters rather than whether it is symmetric.** One key
exists per Controller-and-application pair, so no Bridge can decrypt another application's token and
the `aud` claim is a cryptographic boundary rather than a claim-level assertion. The key is symmetric.
The Controller generates it when the application is registered, keeps it encrypted under its
key-encryption key, and shows it once, for the application's own secrets. Onboarding an application
is that one secret written to the application, with nothing in the Controller's deployment changed or
restarted; see [schema.md](schema.md) § Applications. Users never hold any of these keys.

The algorithm is settled: `dir` with A256GCM. How keys are rotated remains open; see
[decisions.md](decisions.md) and [adapter-integration.md](adapter-integration.md).

**The `typ` header is `usher+jwt`.** Explicit typing is BCP 225 (RFC 8725) §3.11, against cross-JWT
confusion. The value is deliberately not `at+jwt`: this is not an OAuth access token, so claiming
that profile would itself be a cross-JWT confusion. A Bridge validates `typ` before
anything else it reads. See the decision and the RFC 9068 comparison behind it in
[decisions.md](decisions.md).

**The JWE protected header is authenticated but not encrypted**, being base64url plaintext used as
additional authenticated data (RFC 7516). So `typ` and, once key rotation lands, `kid` are readable by
anyone holding the token. Neither says anything about grants, which is why they can sit there. Nothing
that does may be added to the header.

### Decryption key distribution

The Controller generates the key when the application is registered and keeps it, and the
application receives it once, through its own secrets. A key is rotated by issuing a second one: an
application holds at most two live keys, so its replicas move to the new key while tokens sealed
under the old one stay readable, and the old key is revoked once every replica has restarted. Who
triggers a rotation, and how often, is tracked in the roadmap. See
[adapter-integration.md](adapter-integration.md).

---

## The token exchange

Every ushered service makes this one call to the Controller. Everything else in this document is
either what feeds it, what caches it, or what invalidates it.

**Who calls it.** The Bridge, never the adapter and never a browser. The response is encrypted to the
calling application's key, so a service without that key receives something it cannot read.

### One exchange, step by step

A researcher's first request of the day against a search service:

1. The Bridge's middleware intercepts the request and extracts the IdP bearer token.
2. The Bridge has no unexpired Usher token for this principal, so it calls the Controller's exchange
   endpoint, sending the IdP token and its own audience identifier.
3. The Controller validates the IdP token against the identity provider's public keys, and checks
   that its `aud` claim names the calling application, as rule B in
   [delegated-access.md](delegated-access.md) requires. This answers whether the token is genuine,
   current and addressed here. It answers nothing about access.
4. The Controller reads its own store: which grants reach this principal, what each one's role
   permits, which of them are live, and whether the principal has been revoked. This is the permission computation pipeline below.
5. The Controller writes an Usher token: the permissions, an `aud` naming the calling instance, an
   `exp` no later than the earliest expiry among the grants it drew on or the sign-in token's own
   `exp`, and a `generatedAt` stamp. It
   encrypts the token with the key held for that application.
6. The Bridge decrypts it with the same key, caches it for its TTL, and reads the typed
   `PermissionsPayload` to render one enforcement result per catalogue, which it hands the adapter.
7. Every later request inside the TTL window is answered from that cache, with no Controller call.

**Step 3 and step 4 are different questions asked of different systems**, which is the whole
architecture in one place: the identity provider says who, and only the Controller says what.

### The refresh, and why it is usually cheap

**A refresh is the same call as the first exchange.** On expiry the Bridge sends the current IdP token
and its audience identifier, exactly as in step 2, and receives a token back. The fast path is
entirely the Controller's own business, so the Bridge has one operation rather than two and cannot
get the second one wrong.

Inside the Controller, the refresh looks for the principal's cached payload:

- **Cache present**: reissue from the cached payload with a fresh TTL, bounded by the earliest grant
  expiry cached alongside it, with no policy query at all.
- **Cache absent**: recompute from the store and issue updated permissions.

**The test reads only the Controller's own state**, which is what makes it sound. Anything changing
what a principal holds deletes their entry, and a change to a resource's categories clears the whole
cache, so an entry still present was computed under current grants and categories. Nothing supplied
with the request decides it. See the fast-path decision in [decisions.md](decisions.md).

**What `generatedAt` is for, now that it is not part of this test.** It records when the permissions
were computed, and a reissue deliberately leaves it unchanged, so the gap between it and `iat` is
exactly how long the token has been served from cache. That is a diagnostic and an audit correlation
rather than an input to any decision. Whether anything should act on it, such as a Bridge forcing a
recomputation once the underlying computation passes some age, is open and unbuilt.

### The anonymous exchange

Identical, with no IdP token sent and `sub` null in the response. The Controller skips step 3, and
step 4 computes the open tier only. There is no second code path for unauthenticated traffic, which
is why open access is logged and governed by the same machinery as everything else.

### What the receiving service must not do with it

**The decrypted payload stays inside the service that decrypted it.** It is not forwarded, not
returned to a browser, and not written to a log. An interface that needs to show someone their own
permissions is served a rendered view built from the payload, never the payload, which is what keeps
the encryption meaningful rather than ceremonial.

---

## Session and caching

### The problem with calling Usher per request

Calling Usher on every individual request (per database write in Lyric, per GraphQL resolver
call in Arranger) creates an availability bottleneck. A prior instance of a third-party
authorization service in this role crashed under normal transactional load due to the per-request
call pattern.

### Goal

Permission changes take effect within a bounded, predictable window, without requiring users to
log out and back in, and without waiting for IdP JWT expiry (which can be hours or days).

### Mechanism

The exchange itself is above; this is what caching adds to it.

1. On first request (or on Usher token expiry), the Bridge sends the user's IdP JWT to the
   Controller.
2. The Controller validates the IdP JWT with the configured provider, resolves the user's current
   permissions, and returns an Usher token in JWE form with a short TTL (default: 5 minutes,
   configurable per instance).
3. The Bridge caches the Usher token, keyed by a SHA-256 digest of the whole sign-in token and
   indexed by the subject in the decrypted payload. All requests within the TTL window are validated
   and processed locally, with no Controller network call. The key is never a claim read from the
   sign-in token, which the Bridge does not validate: a token forged to carry a cached subject would
   otherwise be served that subject's access without ever reaching the exchange.
4. On TTL expiry, the Bridge repeats step 1. A refresh is the same call, carrying the current IdP
   JWT and the Bridge's audience identifier and nothing else, so the Bridge has one operation rather
   than two.
5. The Controller checks one thing, its own state: whether the principal's computed payload is still
   in the shared cache, cleared by any change to a resource's categories.
    - **It is:** re-issue a new JWE from the cached payload with a refreshed TTL, bounded by the
      earliest grant expiry. Fast path: no full policy query.
    - **It is not:** recompute grants from the policy store and issue a new JWE with updated
      grants.

The fast path skips the full policy computation unless something has actually changed, and
permission changes propagate within at most one TTL window for any active user. `generatedAt` is not
part of that test; it records when the permissions were computed and a reissue leaves it alone, which
is what lets it and `iat` come apart.

**Load comparison:** a user making 100 requests per minute on a 5-minute TTL triggers 1 Usher
call instead of 500. The permissions computation cost is amortized across the TTL window.

**Default value rationale.** The 5-minute TTL is consistent with short-lived access token
conventions in OAuth 2.0 instances and is the upper bound for exposure if an Usher token is
intercepted (the attacker's window is at most 5 minutes, reduced further by push revocation).
The 30-second poll interval is derived from the worst-case revocation propagation window operators
should expect in degraded (push-down) conditions. The 60-second grace period is large enough to
absorb transient network disruptions without false-positive session suspensions, while short
enough that an adversarial channel silence yields a service disruption rather than a meaningful
access window. All three are instance-configurable; instances handling higher-sensitivity data
may tighten them.

---

## Permission computation pipeline

Grants are computed additively. Every user starts with no access; the Controller adds grants
in three tiers, in order, and stops where the user's credentials no longer qualify. The result
is a `permissions` object containing every resource reachable by the user and the categories they
hold within it.

### Tiers

**1. Baseline grants, from instance configuration (computed for every principal, authenticated or not)**

An instance configures a **baseline** whose grants are the floor for every principal: the anyone
category, which the instance registered, on each resource whose base tier is open. No IdP token is
required, so an unauthenticated request produces a token carrying exactly the baseline's grants.

**The baseline grants nothing by default**, in which case a resource at base tier open is reached by
nobody through it, signed in or not. Registration gating is the signed-in rule below, not an empty
baseline. Every authenticated principal's grants are this baseline together with their own, since the
baseline is a floor rather than an alternative.

**A second rule, the signed-in rule, gives every signed-in principal both level categories**, the
anyone category and the signed-in category, on each resource whose base tier is open or registered,
which is the Registered tier: data reachable by anyone signed in without an approval. Like the
baseline it emits ordinary grants, and the Controller evaluates it here rather than any Bridge. See
"Who holds a grant can follow a rule" in [decisions.md](decisions.md), and
[Every record is placed at a level, and an unplaced one is staged](decisions.md#every-record-is-placed-at-a-level-and-an-unplaced-one-is-staged).

**No rule may name `global.unmarked`**, because staged records, those placed at no level, are shared
with nobody by rule. A rule naming a category the instance has not registered is refused, so a seed
file's rules name no category, and an instance writes its rules through
`PUT /admin/settings/grant-rules` after registering its categories. A resource's owners reach its
staged records through their accepted owner grant, and its curators through a grant naming
`global.unmarked` where the resource's `curatorsReachStagedRecords` setting is on.

**2. The principal's own grants (computed if an authenticated IdP token is present)**

For an authenticated user the Controller resolves their `grants` rows, each naming one resource, one
category within it, and the holder's role there. The baseline from step 1 is already in
hand and is a floor rather than an alternative, so this step adds whatever the principal holds
beyond it. There is no role hierarchy to climb: roles are a flat set and their capabilities union.

**3. What survives to issuance**

A grant counts only while it is live, meaning accepted by its recipient, unexpired and unrevoked,
each read from the grant rather than from any cached copy. Expired and revoked grants are omitted
silently, and a category with no live grant is simply not named.

**The three tiers are what the categories mean, not three separate computations.** One pass over one
table produces all of them, and the authority for that pass is
[token-calculation.md](token-calculation.md), which states the rule, the five steps and the cases
that force each branch. Where this section and that document differ, that document is correct.

### Why the additive model matters

- **Uniform code path.** The Bridge and adapter handle the same token structure regardless of
  whether the user is anonymous, a basic viewer, or a full-access researcher. The adapter
  translates the `permissions` map into its query format; tiers are invisible to it.
- **Universal audit log.** Because even anonymous access triggers a token exchange, every data
  access, open or controlled, appears in Usher's audit log with the token's `generatedAt`
  timestamp and computed grants. Open data access is not invisible.
- **Consistent fail-secure.** The Bridge's revocation channel and fail-secure mode apply to all
  tokens, including anonymous ones. A revocation of open access (resource taken offline,
  misconfiguration) propagates through the same path as a user-level revocation.

### Token structure

The `permissions` object in the token payload is a map keyed by resource ID. Each entry is **a map
from category to the entities reached under it, and from each entity to the actions held**:

```json
"RESOURCE_ID": { "global.anyone":       { "record": ["view", "update"] },
                 "global.controlled": { "record": ["view"] } }
```

**The entity level is load-bearing rather than decorative.** A bare `["view"]` stops saying anything
as soon as more than one entity can be acted on, since `record.view` and `field.view` are different
permissions with the same action. Nesting resolves it by structure, so an adapter that has never heard
of an entity skips one key rather than failing to recognize a string.

**`field` is the exception at the entity level**, mapping to its own categories before its actions,
because a field is the one entity further partitioned by a record category. It appears only where a
category is partitioned by field; absent, the record capabilities carry every column.

**The entries are independent, not conditions on one another.** Holding two means holding both, so
the principal reaches what either admits plus their overlap, and holding more never reaches less.

**One entry is not one grant.** Two grants on the same category union into a single entry, and a
grant scoping fields contributes to the same entry as one scoping records. The entry is what a
category resolves to after everything reaching this principal has been merged, which is why
revocation acts on the grant in the store rather than on anything visible here.

**Every permission is category-scoped, including on unrestricted data.** A resource's open portion
is a category like any other, named in a grant like any other. There is no separate resource-level
permission list, and no resource-wide default sitting outside the category system, because a
resource-wide default is what the superseded subtractive model needed and additive rendering does
not. Every record reached by a principal is reached through a grant that names why.

This is also what makes tier differences expressible: an anonymous principal may hold
`{ "global.anyone": { "record": ["view"] } }` where a registered one holds `{ "global.anyone": { "record": ["view", "update"] } }`, on the same
resource and the same category.

**A resource absent from the map is unreachable, and there is no empty-list case.** Any access to a
resource means holding at least one grant on it, so an empty list would mean the same as absence. One state to enforce rather than two that had to be told apart. The consequence accepted
deliberately is that **categories are not optional**: a resource carrying none is ungrantable,
because a grant has nothing to name.

The adapter builds its filter additively: a positive clause naming the resources whose configured
categories are covered by the entries. A resource carrying a category named by no entry contributes
no clause and is therefore invisible.

**No role name travels in the token.** A role is how access is authored, not how it is enforced: the
Controller resolves a role to the capabilities it carries at issuance, so an adapter tests whether a
capability is present and never has to learn what an instance means by `viewer`. No capability
group travels either: `read` is expanded into its members when a role is written, so an adapter never
sees it. Ownership is absent for a second reason, being a control-plane permission enforced by
Usher's own API rather than by any adapter.

**Nor does a catalogue.** The token names resources, and which of an application's catalogues hold a
resource's records, and under which field, is the adapter's to map. Usher stays agnostic of how data
is structured in the services it serves, so a token for an application with several catalogues is
one set of resources rather than one per catalogue.

The data-plane capability vocabulary on records is `count`, `view`, `export`, `create`, `update`
and `delete`, in order of increasing reach, and the first three are the capability group `read`. `export` was once held back under the name `download` and
now ships; enforcement on the export path is unbuilt, so it is declared unenforced rather than
withheld. See the export decision in [decisions.md](decisions.md).

**Anonymous token example** (no IdP bearer token; only open resources present):

```json
{
  "payloadVersion": 1,
  "sub": null,
  "iss": "https://usher.example.org",
  "aud": "arranger-prod",
  "iat": 1718611200,
  "exp": 1718611500,
  "generatedAt": 1718611200,
  "permissions": {
    "OPEN_COHORT": { "global.anyone": { "record": ["view"] } }
  }
}
```

`iss` is present in anonymous tokens: the token is still issued by the Controller and the Bridge
still validates the `iss` claim. Only `sub` is null; no other standard claims are omitted.

**Authenticated token example** (grants in two cohorts, one of them on a restricted category):

```json
{
  "payloadVersion": 1,
  "sub": "user-id",
  "iss": "https://usher.example.org",
  "aud": "arranger-prod",
  "iat": 1718611200,
  "exp": 1718611500,
  "generatedAt": 1718611200,
  "permissions": {
    "COHORT_A": { "global.anyone": { "record": ["view", "update"] },
                  "global.indigenous": { "record": ["view"] } },
    "COHORT_B": { "global.anyone": { "record": ["view", "update"] } }
  }
}
```

### The payload as a type

`PermissionsPayload` is the decrypted token: what the Bridge reads to render each catalogue's
enforcement result for an adapter, and the one artifact that must match across the Controller, the
Bridge and the conformance corpus. It lives in `modules/types`, published as
`@overture-stack/usher-types`, from which an adapter imports it; the Bridge re-exports only the
registration types.

```typescript
/** A list with at least one element. An empty list would mean what absence already means. */
export type NonEmpty<Element> = [Element, ...Element[]];

/** A resource identifier, as the instance names it. Opaque to the controller. */
export type ResourceIdentifier = string;

/**
 * A category name, prefixed by its scope: `global` for a category the whole platform shares, so a
 * name reads `global.controlled` rather than `controlled`, and `resource` for one that exists only
 * in the resource it is listed under. The part after the prefix is the name as the instance
 * configures it, opaque to the controller, and never contains the separator. The bridge enforces
 * both scopes. A key outside both forms makes the payload malformed.
 */
export type CategoryName = `global.${string}` | `resource.${string}`;

/**
 * Actions on a record, in order of increasing reach. `read` is not among them: it is a capability
 * group, expanded into `count`, `view` and `export` when a role is written.
 */
export type RecordAction = 'count' | 'view' | 'export' | 'create' | 'update' | 'delete';

/** Actions on a field. No `create` or `delete`: a field exists per schema rather than per grant. */
export type FieldAction = 'count' | 'view' | 'export' | 'update';

/** Actions on a revision, in services that keep prior states of a record. */
export type RevisionAction = 'view' | 'export';

/** Actions on an artifact: a kept collection of records carrying provenance. */
export type ArtifactAction = 'count' | 'view' | 'export' | 'create' | 'update' | 'delete';

/**
 * The entities reached under one category, and the actions held on each. Every key is optional:
 * an entity absent from an entry is one this principal does not act on under that category.
 */
export interface CategoryPermissions {
	record?: NonEmpty<RecordAction>;
	revision?: NonEmpty<RevisionAction>;
	artifact?: NonEmpty<ArtifactAction>;
	/**
	 * The field categories reached within this record category, and the actions held on each.
	 * Absent means the category is not partitioned by field at all, so the record actions carry
	 * every column. Present means only the field categories named inside are reached, which is the
	 * same rule as the record axis one level up.
	 */
	field?: Record<CategoryName, NonEmpty<FieldAction>>;
}

/** The entities a data-plane capability acts on: exactly the keys a category entry can carry. */
export type DataEntity = keyof CategoryPermissions;

/** The entities a control-plane capability acts on: rows in Usher's own store, never in a token. */
export type ControlEntity =
	| 'resource'
	| 'category'
	| 'grant'
	| 'group'
	| 'role'
	| 'ownership'
	| 'invitation'
	| 'custodianship';

/**
 * Every entity Usher's vocabulary knows. It is a list in code rather than a table, because no new
 * entity comes without code: a data-plane one changes what a token carries, and a control-plane
 * one is new API. An entity's plane is which of the two unions above it belongs to, so it is stated
 * once per entity and two capabilities of one entity cannot disagree about it.
 */
export type Entity = DataEntity | ControlEntity;


/**
 * The categories reached within one resource. Entries are independent rather than conditions on one
 * another, so holding two reaches what either admits plus their overlap, and holding more never
 * reaches less.
 */
export type ResourcePermissions = Record<CategoryName, CategoryPermissions>;

/**
 * The decrypted contents of an Usher token: the standard claims, the permissions held by the principal
 * for one audience, and the bookkeeping the controller needs to refresh it cheaply.
 */
export interface PermissionsPayload {
	/**
	 * The schema version of this payload, negotiated at the exchange from the set of versions the
	 * bridge declared. A bridge never receives a version it did not list, so it reads this to select
	 * a reader rather than to decide whether to tolerate the payload.
	 */
	payloadVersion: number;

	/**
	 * The principal this payload describes, as the identity provider's subject identifier, or `null`
	 * for anonymous access.
	 */
	sub: string | null;

	/** The controller that issued this payload. The bridge validates it on every request. */
	iss: string;

	/**
	 * The single application this payload was issued for. A bridge presented with any other audience
	 * rejects the payload rather than honouring it.
	 */
	aud: string;

	/** Issued at, in seconds since the Unix epoch. */
	iat: number;

	/**
	 * Expiry, in seconds since the Unix epoch. Never later than the earliest expiry among the grants
	 * this payload drew on, so a reissue from cache cannot extend a token past a lapsed grant.
	 */
	exp: number;

	/**
	 * When the controller computed `permissions`, in seconds since the Unix epoch. Distinct from
	 * `iat` because a reissue from the cached payload renews the token while keeping the
	 * computation, which is exactly the case the two timestamps have to tell apart.
	 */
	generatedAt: number;

	/**
	 * What the principal holds, keyed by resource identifier. A resource absent from this map is
	 * unreachable, no entry is ever a denial, and there is no empty-entry case. The map itself may
	 * be empty, which is a registered principal holding no grants at all.
	 */
	permissions: Record<ResourceIdentifier, ResourcePermissions>;

	/**
	 * Every concrete global category Usher defines, never `global.unmarked`; may be empty. A bridge
	 * compares them with each catalogue's category mapping: a global category the catalogue neither
	 * defines nor declares absent could not be excluded, so the catalogue's whole result is denied.
	 */
	globalCategories: CategoryName[];

	/**
	 * Each resource's own `resource.` categories, held or not; a list may be empty. Names exactly the
	 * resources `permissions` names. A resource category the catalogue neither defines nor declares
	 * absent withholds that resource from the catalogue.
	 */
	resourceCategories: Record<ResourceIdentifier, CategoryName[]>;
}
```

**No category version travels in the payload, or exists at all.** A change to a resource's
categories clears the Controller's payload cache, so there is nothing to compare. See the fast-path
decision in [decisions.md](decisions.md).

**Every member is read outside the Controller**, so the payload carries no bookkeeping passenger. It
holds no invariant beyond what the type states except the ones tying `resourceCategories` to
`permissions`, which `usher-types`' validator holds. Both category members are required: a payload
missing either, holding null, or carrying the earlier `offeredCategories` is refused, while empty
lists are accepted.

**The ordering is the corpus's, not alphabetical.** `payloadVersion` leads because it says how to read
the rest, the standard claims follow in the order used by every example, and the content comes last.

**Unknown keys are tolerated at the entity level and nowhere above it**, which looks like it
contradicts the payload-version decision and does not. The test is what skipping a key does: an adapter
that skips an entity it has never heard of serves nothing for that entity, which fails closed, and an
adapter that skips an unknown member of the payload root may skip a restriction, which fails open. The
same polarity argument that requires the Controller to retain what an adapter declared applies here.

**What the type refuses.** An empty action list, an action belonging to another entity, an action
outside the vocabulary, a missing `payloadVersion`, `sub` omitted rather than set to `null`, and
offerings that name a resource `permissions` does not, omit one it does, or leave out a category held
there. The last three are rules the type cannot state, so the validator holds them. That
last one matters: anonymous is an explicit `null`, so an absent `sub` is a malformed token rather than
an anonymous one. Every token example in this corpus satisfies the type, including the field-nesting
and artifact shapes in
[permissions-model.md](permissions-model.md#the-token-shape-and-what-the-nesting-gives).

---

## Emergency access revocation

### The problem with waiting for a token to expire

TTL-based caching means an Usher token remains valid for up to 5 minutes after a permission
change. For routine changes this is acceptable. For emergencies (a compromised account, an access
violation, a resource being taken offline), even 5 minutes is too long.

### Mechanism: a notice naming the principal

Revoking reaches a Bridge as a notice naming the principal, and the Bridge drops its cached Usher
token for them. That does not require tracking individual token IDs, and it does not require the
Bridge to compare timestamps: an identifier is enough to invalidate.

On the Controller's side, a grant carries its own `revoked_at`, and the principal's cached payload is
deleted by anything that changes what they hold, so a recomputation cannot serve the revoked grant
again. See the fast-path decision in [decisions.md](decisions.md).

**An anonymous visitor cannot be named, and needs no name.** They hold a shared token with a null
`sub`, so a notice naming a principal cannot reach them. A resource leaving open access is a
category change, which is announced by resource to the applications that serve it, and their Bridges
drop every token naming it, the anonymous one included. A change to the baseline drops every entry,
since every signed-in payload carries the baseline's grants too. See
[decisions.md](decisions.md#a-category-change-is-announced-to-the-applications-that-serve-the-resource).

**Revoking a principal entirely is a row of its own.** A row in `principal_revocations` stops the
person at the exchange with `401` while it stands, and a principal notice drops their entries at
every Bridge. A lift keeps the row and needs a fresh sign-in: a token issued at or before the lift is
refused, since the lift is stamped on the store's clock and the token's `iat` on the identity
provider's, so a sign-in a few seconds after a lift can be refused when the provider's clock runs
behind, and the person signs in again. See [schema.md](schema.md), decision A.

**An API-key exchange answers to the same revocation.** While a revocation of the person stands,
every exchange of an API key for them is refused. Each exchange validates the key afresh, and Usher
keeps no record of a key's validity beyond the lifetime of the Usher token it issues for it. Once
the revocation is lifted, a key issued before the lift is refused. That rule depends on the service
issuing the keys reporting each key's issue time.

### Propagation: push + poll

**One notice stream carries every kind of notice**: a principal's revocation, a category change,
the baseline change, a sign-out of everyone and a sign-out. Each notice holds a position in one
sequence the Controller issues, and push and poll serve the same stream.

**Push (primary):** the Controller pushes each notice to connected Bridges, carrying its position as
the event's id. Bridges drop the affected cached tokens at once, so a revocation takes effect on the
next request, within seconds. A Bridge whose push connection drops resumes with `Last-Event-ID`.

**Poll (always):** Bridges poll at a short interval (default: 30 seconds), whether or not the push
is connected, for the notices after the last poll answer they applied, rather than after a time.
Pushed notices never move that position, so a notice an instance's push lost is still polled. In normal operation the answer is empty and
cheap, and a Bridge that missed a pushed notice of any kind picks it up within one poll interval.
Polling by position rather than by time is what keeps a notice from being lost to clock skew
between a Bridge and the Controller, or to a write that commits after a concurrent poll has read
past it. **Positions must therefore follow commit order**: the Controller serializes notice writes,
which are rare, or serves a poll only below its oldest open transaction.

**A sign-out reaches every Bridge through the stream.** The Controller is the one receiver of the
identity provider's back-channel logout, and relays it as a notice naming the principal, so the
logout reaches every application rather than only the one the identity provider called.

Worst-case revocation propagation: poll interval (30 seconds), not token TTL (5 minutes). Push
provides speed; poll provides reliability. Against an attacker who holds the stream back, the bound
is the grace period, after which the Bridge stops honouring grants.

### Multi-instance propagation

A horizontally scaled Usher instance runs multiple Controller instances behind a load balancer.
A revocation request may reach any instance. Without coordination, only that instance would push
the revocation event to its connected Bridge subscribers; Bridges connected to other instances
would not be notified until their next poll.

To avoid this, a **Valkey pub/sub channel** wakes every instance, and the notices themselves are
read from PostgreSQL. Pub/sub delivers at most once, so a message it loses must cost a delay and
nothing more, which is why it carries a wake-up rather than the notice.

The sequence for a revocation processed by instance A, with Bridges connected to both A and B:

1. Instance A writes the revocation and its notice to PostgreSQL, in one transaction.
2. Instance A publishes a wake-up on the Valkey channel.
3. Every instance, A included, on a wake-up or on a short timer in case one was lost, reads the
   notices after the last position it pushed, and pushes them to its own connected Bridges.

The poll reads the same table. Bridges keep two positions: the push resumes from the last pushed
notice, and the poll asks after the last poll answer, which pushed notices never move, so a notice
one instance's push missed is still polled. Bridges reach the correct state regardless of which
Controller instance they poll.

Controller instances are stateless between requests beyond their Valkey channel subscription.
No direct instance-to-instance coordination is needed: Valkey is the message bus.

See [architecture.md](architecture.md) for the full component breakdown and Valkey's two distinct
roles (shared cache and revocation pub/sub).

**Two pieces of state have no home yet, and both fail the same way when instances multiply.** The
propagation design above holds because revocation state lives in PostgreSQL and travels by Valkey.
Anything held by one Controller instance alone weakens as instances are added, quietly, in
proportion to how far the platform scaled.

- **The grant rate, compared by `grant.rateExceeded` against `grantRateThreshold`.** It is the
  primary detection signal for a custodian acting at scale, so a count kept per instance would
  weaken it exactly where scale makes the misuse worth detecting: thirty operations across three
  instances would read as ten each, and a threshold of twenty would never fire. The count is kept in
  the store instead, one row in `grant_operations` for each grant write, refused and failed ones
  included, so every instance sharing the store counts alike; a transaction-scoped advisory lock per
  actor makes two counts of one actor run in turn. Each row expires once the window in force when it
  was written has passed, and the retention sweep deletes it. The cost is two statements per grant
  write, on a control-plane write path where writes are rare.
- **The fast path's one marker.** There is no per-principal timestamp and no category version; the
  payload cache is shared state by design, deleted per principal and cleared by a category change.
  Read as a scaling question this is the same question as the one above, and the answer is why it
  took this shape: a copy held per instance is shared state under another name, and a cache never
  invalidated by a write is the failure mode. Invalidating by deletion, from the write that causes
  the change, is what removes both.

The general form, worth applying to anything added later: if a Controller instance would hold it
between requests, it belongs in PostgreSQL or Valkey, and the threat model's "horizontal scaling with
no shared in-memory state" row is what catches the ones that do not.

### Revocation scope

- **Single user:** the standard case.
- **A resource's access:** when a resource is misconfigured or its data compromised.
- **Everyone:** a sign-out of everyone, not a revocation; see [glossary.md](glossary.md) § Sign-out. Every
  sign-in token issued before it is refused and every Bridge drops every Usher token it holds. The
  management UI must require explicit operator confirmation for this action.

### Interaction with the token refresh fast path

A revocation changes what the affected principals hold, so it deletes their cached payloads, as any
such write does. When a revoked user's token expires and the Bridge requests a refresh, the
Controller finds no cached entry and recomputes from the store, so the new token carries only the
grants still live. The fast path cannot reissue revoked access, and `generatedAt` plays no part,
provided a computation that began before the revocation cannot write its payload into the cache after
the revocation cleared it. That guard is not yet specified; see the payload cache item in
[to-discuss.md](to-discuss.md).

### Audit logging of revocation events

Every revocation is recorded as an audit event naming who made it, whom it applies to, when, and its
scope: `grant.revocation` for one grant, `identity.revocation` for one principal entirely,
`resource.revocation` for a resource's access, and `identity.signOutEveryone` for everyone. The
events are listed in [audit-events.md](audit-events.md). Reading the audit log through the
Management API, `GET /admin/audit`, is a planned operation.

---

## Revocation channel integrity and fail-secure behaviour

### Threat model

An adversary who can selectively block revocation traffic (push events not delivered, poll
requests timing out) while leaving application traffic intact keeps a revoked Usher token
valid for the duration of its TTL. This is an active attack on the revocation mechanism.

### Design response

**If a Bridge cannot confirm revocation status, it does not trust cached tokens.**

Each Bridge tracks the timestamp of its last successful revocation check: a poll answered within
its deadline. If this timestamp exceeds a configurable grace period (default: 60
seconds) without a new successful check, the Bridge enters **revocation-uncertain mode**.

In revocation-uncertain mode:

- Cached Usher tokens are **suspended**, not expired. Each signed-in principal's access is marked
  suspended, and a request that only a grant could answer is rejected with a "service temporarily
  unavailable" response (HTTP 503), not a "session ended" response (HTTP 401). What that means per
  operation, a search served the open tier and an export, a grant-only fetch or a write answered
  503, is in [adapter-integration.md](adapter-integration.md).
- **The open tier continues to be served.** Open access requires no grant, so a revocation has
  nothing to withdraw and the Bridge nothing to be uncertain about. Withholding it hides
  data that was never meant to be hidden.
- The distinction matters: a suspended session resumes automatically when connectivity is restored
  and revocation status is confirmed, without requiring re-authentication. An expired session
  requires a new login.
- The grace period absorbs brief, non-adversarial network interruptions. After the grace period,
  fail-secure applies regardless of cause.

**The open tier during an outage is the last anonymous payload, rendered by the Bridge.** The
Bridge fetches the anonymous payload at startup and keeps it fresh, so it holds one whenever the
Controller has answered at least once, and keeps honouring it past its own `exp` until the stream
returns. It is never rendered from an adapter's configuration alone: a resource whose base tier is
registered or by grant would then be served to everyone. A record carrying a category unmapped by
the adapter is served at whatever level it holds, without that category's restriction, as under
normal operation. The Bridge compares each resource's offered categories, carried in the payload,
with the catalogue's mapping. The anonymous payload carries them for the open tier. A category added to a resource during
an outage is not learned until the stream returns, and the trade accepted below covers it, as it
covers any narrowing an outage hides: data moves from closed to open far more often than the reverse.
Mapping a category before any record carrying it is indexed keeps those records out of `unmarked`
regardless.

**One change an outage does hide, and it is accepted.** A resource narrowed from open to closed
while the Controller is unreachable keeps being served as open until the channel returns. Data moves
from closed to open far more often than the reverse, so serving the open tier through an outage
is the right trade (developer decision, 2026-10-03).

**The exemption belongs to a Bridge that started cleanly, not to a cold start.** The offerings come
from the Controller, so a Bridge starting while the Controller is unreachable has never compared its
configuration with them and cannot know what `unmarked` leaves out. It serves nothing
until it has, which is what the startup behaviour below already requires.

**A reduced result must say so.** Serving a silently smaller set is worse than serving none, because
a researcher reads missing rows as absent data rather than as withheld data, and acts on it. The
adapter signals that the result is open-tier only, and the interface says so where the results appear.

**Only a timely poll proves the stream is live.** A check succeeds when a poll is answered within
its deadline, timed on the Bridge's own clock from request to answer. Push delivers notices sooner
but never counts as a check: a connection held open while its events are delayed looks the same as
one that is current, which is what lets an attacker who delays rather than drops sustain a revoked
session. Over TLS, an attacker cannot tell which answer carries which person's notice, and a notice
rides in every answer until applied, so holding one back means holding back every answer, and the
grace period runs out. The deadline stays below the grace period less the poll interval, so the grace
period is the worst case whatever the attack. Decided 2026-10-06.

**Startup behaviour.** At Bridge startup, no cached tokens exist and the revocation channel is
not yet established. The Bridge must not serve requests until the revocation channel is confirmed
active: doing so would create a window with no revocation coverage. In practice this means the
Bridge is cold, answering 503 before any read path, until its first check is confirmed and an
anonymous payload fetched after that check is accepted. A payload fetched earlier serves only as the
key's self-test and is never kept: the open tier is not free of revocation, since a category notice
can withdraw open access, and a payload fetched before the stream's head would miss a notice
committed in between, which is never delivered because it lies before the head. The grace period clock
starts from that point, not from process start.

**The operational trade-off.** Legitimate users are also affected when the revocation channel is
disrupted. This is a deliberate choice: the threat of an adversary exploiting a blocked revocation
channel outweighs the inconvenience of a brief service interruption. Operators should treat Usher
as a high-availability dependency with reliable network paths to all Bridges. The grace
period is the tunable knob: shorter values tighten security; longer values allow more tolerance
for transient network conditions.

---

## Identity provider abstraction

Usher validates incoming IdP tokens against a configured provider. The provider is pluggable:

- Keycloak (current Overture standard)
- Microsoft Entra ID (formerly Azure Active Directory)
- Any OpenID Connect-compatible provider

Apps forward the user's bearer token to Usher on first exchange. Usher handles IdP validation.
Subsequent requests within the TTL window use the locally cached Usher token, so IdP
connectivity is not in the hot path.

**Design against a current Keycloak, not against whatever version is running somewhere.** Usher pins no
version and should not, since validation is against whatever the provider publishes. Integration work
nonetheless has to assume something, and the assumption is a current release.

The first target environment contradicts it. iMS dev runs Keycloak
12.0.4, three majors below the Quarkus rewrite at 17, because its theme is a forked custom image that
has held the version back rather than because anything chose 12. That is debt on the iMS side
and the environment is expected to move. Nothing in Usher should accommodate 12, and an
integration built to work there would be building against an artifact that is going away.

---

## Open questions

### Grace period configurability scope

Should the grace period (default 60s) be configurable globally, per-Bridge, or per-resource? A
resource containing highly sensitive data may warrant a shorter grace period than one with
lower-sensitivity data.
