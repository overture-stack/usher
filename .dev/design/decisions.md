# Design Decisions

Key architectural choices and the reasoning behind them, including tools reviewed and not adopted.
Where a reviewed tool influenced the design, that contribution is noted.

**A ruling is written down when it is made, in every place it changes**: the design document,
contract, SOP or atlas note describing what it rules on, and here when it is a design decision whose
reasons need keeping. Code and documents cite the section that states the rule, never the
conversation or round that made it. A reader can open a section; a round number means nothing to
someone who was not there. An entry written after the fact, from the
code and the contract, says so where it begins.

---

## Tools reviewed before building

### Cerbos

Recorded so that adopting Cerbos is weighed against the three requirements an engine would have to
meet. Adopted untested, it would leave Usher's maintainers writing the revocation channel and a SQON
adapter anyway, and leave a custodian with no authority scoped to one category, which is what
Indigenous data governance asks of the design.

Cerbos is a standalone PDP (Policy Decision Point) service. Applications send a request containing
user context and a resource; policies are defined in YAML or JSON files.

**Two response modes.** A check returns an allow/deny decision. `PlanResources` performs partial
evaluation and returns a query plan: a discriminated result of `KIND_ALWAYS_ALLOWED`,
`KIND_ALWAYS_DENIED` or `KIND_CONDITIONAL`, the last carrying an AST of operators, variables and
literals, with prebuilt adapters compiling that AST into ORM queries.

**It holds no grants.** Cerbos is stateless: the application passes the principal's and the
resource's attributes on every request. Policies may be stored in a database and changed through its
Admin API, but they are rules, not records of who was granted what, so the grants and who may change
them would stay in Usher whichever engine evaluates them.

**What it contributed.** The standalone PDP service pattern, rather than an embedded library, is
the right architecture for a policy decision point shared across applications, and its REST API is
a reference for Usher's decision API: a clear request schema (principal, resource, action) and a
structured, auditable response. Its query plan returns the same three-way result as Usher's
enforcement path.
`Enforcement` is the same three-way discriminated union and SQON is the same condition AST.

**Three requirements to test it against.**

1. **Enforcement against Elasticsearch through SQON.** Cerbos's query-plan adapters target ORMs in
   TypeScript, Python, Go and Java, plus a Java adapter emitting Elasticsearch Query DSL that is built
   from source, tested against Elasticsearch 8 and absent from the documentation. None targets SQON,
   and the first application's backend is reached through SQON, so this requirement asks what a SQON
   adapter costs to write.
2. **A revocation channel that pushes grant changes to adapters and suspends serving when the
   channel goes quiet past a grace period.** Usher's fail-secure behaviour depends on this. The
   open-source PDP reloads its own policies from disk or git and notifies no application of any
   change.
3. **Delegated governance:** a custodian holding grant authority over one category
   platform-wide, fully audited, holding no other administrative rights. This is what Indigenous
   data governance asks of the design, and the least likely to be satisfied off the shelf.

A management UI ships in Cerbos Hub rather than the open-source product (see below).

**Assessment status: not run.** Cerbos's query plan, described above, satisfies the
structured-output requirement. The three above are what remains to test, and they are read from
Cerbos's documentation rather than from running it, checked on 2026-09-28 against v0.55.0.

---

### OPA as the decision engine

Without this ruling, an instance's operators would keep the grants store and OPA's data store in
step and maintain Rego that only reads the grants back, adding operational work and no function.

OPA (Open Policy Agent) is a CNCF-graduated general-purpose policy engine. Policies are written in
Rego and evaluated against input data. OPA is widely adopted for Kubernetes admission control and
API gateway authorization.

**What it offers.** OPA is mature, well-maintained, and well-recognized. Teams familiar with
OPA from Kubernetes work know how to operate it, write policies, and integrate it into CI/CD. Using
OPA as Usher's evaluation engine would have offered ecosystem familiarity as an adoption benefit.

**What it contributed.** OPA's concept of partial evaluation directly influenced the Usher token
design. In partial evaluation, OPA accepts some known facts and some unknown ones, and produces a
residual: an unevaluated expression that represents the remaining grants. Usher's grants
token is the same idea in a different form: rather than returning a binary answer, Usher returns the
full set of category grants for the requesting application. The adapter applies that set as a query
filter, which is structurally a residual evaluation applied at the data layer.

OPA also reinforced the value of externalizing authorization state as explicit, queryable data
rather than encoding it implicitly in application logic. That principle is central to Usher's grant
model.

**Why not adopted.** Usher's decision logic is a grant data lookup, not policy evaluation. The
question "what can this user see or do?" is answered by querying which grant records exist for that
user. There is no Rego logic to evaluate: the policy IS the grant record. Using OPA would mean
feeding the grants database into OPA's data store and writing Rego that simply reads it back. That
adds operational complexity (data sync between the grants store and OPA, Rego maintenance) without
adding functionality. OPA's adoption benefit (ecosystem familiarity) also depends on exposing Rego
policies as a customization surface; if the Rego is internal, that benefit does not transfer. If it
is exposed, it adds significant complexity to what is currently a clean, well-defined data model.

**It now produces filters itself, which does not change the answer.** Since v1.9.0 (September
2025), open-source OPA's Compile API turns a policy's residual into SQL for PostgreSQL, MySQL, SQL
Server and SQLite, or into UCAST conditions, a feature previously confined to Enterprise OPA. It has
no Elasticsearch target, and no output format touches the objection above, which is about the
grants being the policy.

**Its maintainers moved and its status did not.** OPA's original developers moved from Styra to
Apple in August 2025. The project remains CNCF graduated, with maintainers from Apple, Google and
Microsoft voting by organization; Enterprise OPA was contributed to it and then archived in June 2026,
and releases continue (v1.21.0, September 2026).

**Conditions for revisiting.** If a future requirement introduces conditional policy logic that
cannot be expressed as grant records (e.g., "grant access only if the user has completed training
Y, as asserted by institution X"), OPA becomes a much better fit as the evaluation engine for that
layer. At that point, the grant model would feed data into OPA and Rego would express the
conditions. This is worth reconsidering before implementing any conditional evaluation feature.

**GA4GH Passport interpretation is that requirement, and it is already in scope.** Evaluating
signed Visas from multiple issuers against a trusted-issuer list, with per-Visa expiry, is
conditional policy over claims rather than a grant-record lookup, so the objection above does not
reach it. The reference work in this space pairs Keycloak with Rego for exactly this. See the
GA4GH Passport item in `.dev/roadmap.md`.

---

### OPA at the enforcement layer

Mandating OPA would put a pulled model under a pushed one, leaving a staleness window in which a
principal whose grant was withdrawn keeps reaching the data, and an application's developers would
still write the revocation handling themselves.

Separate from its role as a decision engine, OPA was considered as a component within enforcement
adapters: the per-application code that receives the Usher token and translates it into
data-layer query filters.

**What it offers.** The mapping from a category grant set to a concrete query filter (e.g.,
"category `registered` in resource `cohort-A`" maps to a specific Elasticsearch DSL fragment or SQL
predicate) is instance-variable and schema-specific. OPA is designed for precisely this kind of
externalizable, auditable policy logic. Organizations already running OPA sidecars could
potentially integrate Usher's enforcement by adding a policy bundle rather than embedding a new
library.

**What it contributed.** The sidecar instance model: the adapter does not need to be embedded in
application code. It can run as a separate process called by the application. This pattern,
well-established in OPA instances, is a valid option for Usher adapters and the adapter interface
is designed to accommodate it.

**Why not mandated.** OPA keeps its data current by pulling bundles from a bundle server, refined by
long polling and by delta bundles carrying data only. Data can also be pushed into it through its
REST API, but only by something outside it: open-source OPA has no streaming source of its own, and
third-party projects such as OPAL fill that gap. Usher's revocation channel is a push model: the
adapter must subscribe to real-time grant change notifications and invalidate its cached token
promptly. These two models do not align. Pulling, however refined, leaves a staleness window that
conflicts with Usher's revocation guarantees. The time-critical parts of enforcement (revocation subscription, fail-secure on channel
disruption) still require custom adapter code regardless of whether OPA is involved. OPA would
cover only the filter translation slice of an adapter that still needs custom revocation handling.

**Decision.** OPA is not required at the enforcement layer. The adapter SDK handles the generic
parts: JWE decryption, revocation channel subscription, TTL management, and fail-secure response.
Teams with existing OPA investments can use OPA for query filter translation within their adapter
implementation. The adapter interface is designed to accommodate this without requiring it.

---

### Cerbos Hub

Requiring it would make every instance's operators depend on a vendor and a commercial licence to
run an open, self-hosted platform. What it showed is that without a management interface, the
non-technical administrators who manage grants and answer governance inquiries cannot do so.

Cerbos Hub is a commercial product that adds a management UI and policy distribution on top of the
open-source Cerbos PDP. It began as SaaS only; since 22 January 2026 it is also available on premises
and air-gapped, at the enterprise tier. It is not open source.

**Why not adopted.** Vendor dependency and commercial licensing make it unsuitable as a required
component of an open, self-hosted platform. Not evaluated technically.

**What its interface covers.** It authors and distributes policies, including a guided editor for
role-based ones, and records nobody's grants: a custodian's half of the problem is absent from it as
much as from the open-source PDP.

**What it told us.** The existence of Cerbos Hub is informative: the Cerbos team built it because
Cerbos without a UI has significant adoption friction. Authorization services need a management
interface for non-technical administrators to manage grants, review access, and respond to
governance inquiries. This is not a nice-to-have. Usher's design includes the management UI
(PAP layer) in scope from the start rather than treating it as a later addition.

---

### Keycloak Authorization Services

Building authorization into the identity provider would tie every instance to Keycloak, make one
service a single point of failure for both accounts and grants, and hand anyone administering access
the controls for the whole identity system.

**Status: closed. Keycloak is not the replacement, and Usher is not built inside it.** It was the
candidate most likely to make part of this project redundant, and it is already deployed in the
target environment, which is why it stayed open longest. The reasoning is recorded below in full,
because a question this cheap to re-ask will be re-asked.

**Two questions were being held as one.** Adopting Keycloak Authorization Services means using its
model instead of building one. Shipping Usher as a Keycloak extension means keeping this model and
running it inside Keycloak's process. Both are closed, and the second was never written down at all,
which is how it kept coming back.

**The decisive reason is the same for both, and it is a commitment already made elsewhere.**
Authorization has to stay independent of the identity provider. Three documents state that Usher's
design does not depend on Keycloak specifically and that other providers follow the first release.
Either form of this forecloses that absolutely: the architecture deliberately refuses to be tied to
the identity provider, and the policy model would live inside it.

**Three more, in descending weight, for the extension form specifically.**

The grants live in their own database, away from the accounts, so that an identity provider owning
authorization policy does not become a single point of failure for both layers. Running inside
Keycloak invites using Keycloak's store and collapses that separation by convenience rather than by
decision.

The revocation channel holds long-lived push connections out to every Bridge, with fail-secure
suspension when it goes quiet. That is not what an identity provider's process is shaped for, and
putting it there makes Keycloak's availability into the data plane's availability by a new route.

An extension is coupled to Keycloak's version, so upgrading the identity provider gates every Usher
release, and the admin surface lands inside Keycloak's console. This design exists to keep people
out of that console: the recorded reason for the layer is that administering access through Keycloak
means handing someone the controls for the whole identity system.

**The two open questions are answered from its documentation, without running it,** checked on
2026-09-28 against Keycloak 26.7.4.

1. **A filter: no, though it can list.** A single request with `response_mode=permissions` returns
   all of a user's permissions, but as a list of resources registered in Keycloak rather than a
   filter, so every protected object would first have to be registered there as a resource.
2. **Delegated governance: no.** It has no way to hand someone part of one resource server's
   policies. The realm roles for managing authorization cover every resource server in the realm,
   and fine-grained admin permissions (version 2, supported since 26.2) grant management of a
   client's authorization settings as a whole, so a custodian over one category has no counterpart.

Neither changes the decision, which rests on provider independence. Authorization Services itself is
supported and not deprecated, and the experimental AuthZEN endpoint added in 26.7 evaluates requests
without searching resources.

**This closes Keycloak only.** The build-versus-adopt re-evaluation has two steps left, and the
Cerbos query planner is still a live candidate for the evaluation step inside a standalone Usher.
Adopting an engine for that step is compatible with everything above; adopting an identity provider
as the policy store is not.

**What it does offer, recorded so that the decision is not read as dismissal.** Keycloak
Authorization Services provides resources, scopes, permissions and policies; supports role-based,
attribute-based and context-based access control or any combination; is administered from the
Keycloak admin console; and issues a token carrying the permissions granted. That is the hybrid
pattern, a management interface, and structured grants in a token, which were three of the four
reasons recorded for building rather than adopting. The fourth is the one that decided it.

---

### The wider landscape: "what can this principal access" is now a standard feature

Without it, Usher's maintainers would keep building parts that one of these projects now supplies,
on reasons written against an older field.

Recorded because the reasons for building were written against a narrower field than currently
exists, and any of these could displace part of this design. Checked against each project's
documentation and releases on 2026-09-28; the sources are listed at the end of this section.

| Project | What it offers here                                                                         | Model                           | Status, September 2026                                                   |
| ------- | ------------------------------------------------------------------------------------------- | ------------------------------- | ------------------------------------------------------------------------ |
| Cerbos  | Query plan as a filter AST, with ORM adapters and an unpublished Java one for Elasticsearch | Policy as code, attribute-based | v0.55.0; Hub on premises at the enterprise tier                          |
| OPA     | Compile API emitting SQL or UCAST filters, since v1.9.0                                     | Policy as code (Rego)           | CNCF graduated; v1.21.0                                                  |
| OpenFGA | `ListObjects` returns identifiers, 1000 per call unless streamed; `ReadChanges` is polled   | Relationship-based (Zanzibar)   | CNCF incubating since October 2025; Auth0 FGA is its hosted form         |
| SpiceDB | `LookupResources`; a Watch API streaming relationship changes, replayable for about a day   | Relationship-based (Zanzibar)   | Apache-2.0, v1.56.2; search-index replication only in hosted Materialize |
| Permify | Data filtering and lookup; a Watch API                                                      | Relationship-based (Zanzibar)   | Acquired by FusionAuth in November 2025; AGPL-3.0, releases slowed       |

Three qualifications. Most of these implement relationship-based access control, which differs from
role-plus-attribute in how policy is expressed rather than only in vocabulary. Oso's open-source
library has been deprecated since December 2023, and what remains active is commercial, hosted or
since May 2025 a self-hosted beta, so it sits outside scope here. And SpiceDB's replay window is the
datastore's garbage-collection window, typically 24 hours, so a subscriber away longer than that
cannot catch up from the stream.

**None of them emits a filter for a search engine.** They return lists of identifiers (OpenFGA,
SpiceDB, Permify) or filters for SQL (OPA) and ORMs (Cerbos), with Cerbos's unpublished Java adapter
the one exception, and nothing above emits SQON.

**The relationship stores do not decide who may write a relationship.** OpenFGA checks no write
against its model, so any credential allowed to write tuples can write any tuple, including a
custodian granting themselves read access. The check belongs to whatever administers the store, which
here is Usher.

**Two hosted services, for completeness.** Auth0 FGA runs only as Auth0's service, in the United
States, the European Union and Australia or in a private cloud operated by Auth0, with no Canadian
region. Permit.io hosts its control plane by default and offers it on premises at its enterprise
tier.

### Comparable platforms in biomedical data sharing

Checked on 2026-09-28. These are reviewed to learn from rather than as candidates for adoption: each
is either part of another platform or answers a different part of the problem.

**Gen3.** Its authorization belongs to a platform occupying the same place as Overture, so adopting
it would mean adopting that platform. What it does is still the nearest existing match to Usher's
first release:

- Arborist, its policy engine, grants roles over resource paths arranged as a tree. It answers a yes
  or no for one request, and also returns a map of every resource reachable by a user, with the
  actions allowed on each.
- Guppy, its search service over Elasticsearch, applies that map as a filter on a field carried by
  every document, which is the Bridge's job here. Each index sits at one of three access levels:
  authorized records only; aggregations over everything, subject to a minimum count; or everything.
- Requestor, its access-request service, lets an approver act for one project's resource path without
  administrator rights.
- Fence, its authentication service, consumes GA4GH Passports issued by NIH RAS.

**What to take from it.** Guppy's minimum count is a small-cell threshold shipped as a per-index
setting, and the first integration applies none
([count-only principal](../docs/atlas/roadmap/count-only-principal.md)). Its limits against Usher's
requirements are where this design differs: access stops at program and project, so there are no
categories within a dataset; the filter is applied inside Guppy, one application; and an approver is
scoped by resource path, so authority over one kind of data across every dataset would need a policy
per project.

**Apache Ranger.** Central policy administration, enforced by plugins inside each data engine.

- Row-filter and column-masking policies exist for Hive, Trino, and Spark through Apache Kyuubi. Its
  Elasticsearch plugin controls whole indices only.
- A policy's delegated-admin flag and security zones let people manage the policies for a subset of
  resources without full administrator rights, the nearest existing form of a custodian's authority.
- Plugins pull policies on a schedule. Version 2.9.0 (August 2026) added a standalone decision
  service. Apache-2.0.

**CanDIG v2.** A Canadian federated genomics platform using OPA. A shared service works out which
programs a user may access for a given path and method, and several services filter on that, with
site administrator, program curator and team member as the roles. Access stops at program level.
LGPL-3.0, v8.0.2 (September 2026). It is the working example of building this layer on a general
policy engine.

**Upstream of enforcement: REMS, DUOS and GA4GH Passports.**

- REMS manages applications, approvals and licences, sends each entitlement to a configured endpoint,
  and can issue signed GA4GH `ControlledAccessGrants` visas. Organization owners administer only their
  own organization's items. MIT.
- DUOS runs data access committee review against GA4GH DUO codes and records approvals, leaving access
  to be provided elsewhere. It runs as a Broad Institute service.
- A GA4GH Passport (v1.2) names its holder's approved datasets or objects, never records.

All three decide or assert who is approved, and none enforces anything when data is queried, so each
is a possible source of grants for Usher rather than an alternative to it.

**No system found filters records within a dataset consistently across several applications.** Guppy
filters records inside one application, at project level; CanDIG and Terra's SAM share a user's
authorized list across services at program or workspace level. That is a search coming up empty, not
a proof.

### The case for building, stated against this landscape

Adopting any one engine leaves a custodian's authority over one kind of data across datasets
unenforced, and no engine suspends an application whose revocation channel goes quiet; this section
names what is left to Usher so that the decision to build rests on those gaps.

Four requirements carry it, and the check above sharpens each:

| Requirement                                    | What exists                                                                                                                                             | What is left to Usher                                     |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| Delegated governance                           | Relationship stores express a custodian's check but do not enforce it on writes; Ranger's zones and Gen3's Requestor bound an administrator by resource | Authority over one kind of data across datasets, enforced |
| Independence from the identity provider        | Every engine above already has it                                                                                                                       | Distinguishes Usher from Keycloak only                    |
| Push revocation with fail-secure suspension    | SpiceDB's Watch pushes relationship changes; OpenFGA is polled; Ranger and OPA pull; none suspends when its channel goes quiet                          | The push to every application, and the suspension         |
| Enforcement against Elasticsearch through SQON | Only Cerbos's unpublished Java adapter targets Elasticsearch; nothing emits SQON                                                                        | The SQON path, as an adapter whichever engine evaluates   |

Structured grants output is supplied by several of the engines above, so it belongs among the
requirements to evaluate rather than among the reasons to build. Restate this section once an
evaluation has been run.

**Sources, checked 2026-09-28.**

- Cerbos: <https://docs.cerbos.dev/cerbos/latest/api/index.html>,
  <https://github.com/cerbos/query-plan-adapters>,
  <https://www.cerbos.dev/blog/cerbos-hub-now-available-on-premise>
- OPA: <https://github.com/open-policy-agent/opa/releases/tag/v1.9.0>,
  <https://www.openpolicyagent.org/docs/management-bundles>,
  <https://github.com/open-policy-agent/opa/blob/main/MAINTAINERS.md>,
  <https://github.com/open-policy-agent/eopa>
- Oso: <https://github.com/osohq/oso>, <https://www.osohq.com/post/oso-self-hosted-beta>
- Keycloak: <https://www.keycloak.org/docs/latest/authorization_services/index.html>,
  <https://www.keycloak.org/server/features>,
  <https://www.keycloak.org/securing-apps/authzen-authorization>
- OpenFGA: <https://openfga.dev/docs/getting-started/perform-list-objects>,
  <https://openfga.dev/docs/interacting/read-tuple-changes>,
  <https://openfga.dev/docs/getting-started/setup-openfga/access-control>,
  <https://www.cncf.io/blog/2025/11/11/openfga-becomes-a-cncf-incubating-project/>
- SpiceDB: <https://authzed.com/docs/spicedb/concepts/querying-data>,
  <https://authzed.com/docs/spicedb/concepts/watch>,
  <https://authzed.com/docs/authzed/concepts/authzed-materialize>
- Permify: <https://fusionauth.io/blog/fusionauth-permify-pr>,
  <https://github.com/Permify/permify/releases>
- Auth0 FGA and Permit.io: <https://docs.fga.dev/getting-started>, <https://docs.fga.dev/private-cloud>,
  <https://docs.permit.io/how-to/deploy/on-prem/installation/>
- Gen3: <https://github.com/uc-cdis/arborist>, <https://github.com/uc-cdis/guppy/blob/master/README.md>,
  <https://github.com/uc-cdis/guppy/blob/master/doc/queries.md>,
  <https://github.com/uc-cdis/requestor/blob/master/docs/authorization.md>,
  <https://github.com/uc-cdis/fence/blob/master/docs/additional_documentation/user.yaml_guide.md>
- Apache Ranger:
  <https://cwiki.apache.org/confluence/display/RANGER/Row-level+filtering+and+column-masking+using+Apache+Ranger+policies+in+Apache+Hive>,
  <https://github.com/apache/ranger/blob/master/agents-common/src/main/resources/service-defs/ranger-servicedef-elasticsearch.json>,
  <https://ranger.apache.org/blogs/policy_model.html>
- CanDIG: <https://github.com/CanDIG/candigv2-authx>, <https://github.com/CanDIG/candig-opa>
- REMS, DUOS and GA4GH Passports: <https://github.com/CSCfi/rems/blob/master/docs/ga4gh-visas.md>,
  <https://duos.blog/help/faqs/>, <https://ga4gh.github.io/data-security/ga4gh-passport>

---

## Architectural decisions

### Usher token over binary allow/deny

Without it, a researcher permitted some of a resource's records would be served all of them or none,
since a broad allow or deny cannot express partial access, or every application would call the
decision service on every query.

A binary response from the PDP (allowed/denied) requires every application to call back to the
decision service on every data access, or to cache a broad allow/deny that cannot express partial
access. Neither fits a platform where a user may be permitted to see some records and not others.

Usher returns a structured Usher token: the full set of category grants held by the user, scoped
to the resources managed by the requesting application. The application adapter applies this as a
query-time filter. A single token fetch covers the session; the adapter uses it for every query
without a round-trip per request.

**Tradeoffs accepted.** The adapter must implement query filter logic, not just a gate check. This
is more work per integration. It is unavoidable: the filtering logic requires knowledge of each
application's query language and schema, and Usher cannot have it.

---

### Decrypted permissions never leave the service that decrypted them

Without it, the decrypted list of a principal's grants, including the categories they do not hold,
would reach browsers, logs and other services, a wider audience than the one application key that
can read the token.

**Decision.** A Bridge decrypts an Usher token inside the service it belongs to, and the payload goes
no further. It is not forwarded to another service, not returned to a browser, and not logged. Where
an interface must show someone their own permissions, it is served a view rendered from the payload
rather than the payload.

**Why.** Encryption that stops at the boundary and then hands the plaintext onward is ceremony.
JWE's property, that a token delivered to the wrong place fails to decrypt rather than being
honoured, is only worth having if the decrypted form has the same blast radius as the key.

### The fast path invalidates by deletion, and there is no per-principal timestamp

**Rejected: a per-principal last-policy-change timestamp.** The fast path was to compare a token's
`generatedAt` against a marker on the principal, and the marker had no home in the schema and no
stated list of writes that touch it. Both halves are the same defect: **the marker was per principal
while the dangerous change is per resource.** Adding a category to a resource changes nothing about
any principal's own rows, so a principal-scoped marker does not move, their cached token stays valid,
and they keep reaching a resource that should have closed to them for up to one TTL. Making that
correct means enumerating every write that must reach across to every affected principal, which is a
list that has to be remembered, and the list is exactly what was missing.

**Deletion replaces it, per principal and per resource.**

**A cached payload per principal and audience, invalidated by deletion.** The Controller writes the
computed payload to the shared cache when it issues a token. Anything that changes what that
principal holds deletes the entry. Absence means recompute, which, unlike a comparison, cannot be
subtly stale.

**A change to a resource's categories clears the whole cache.** A principal-scoped marker cannot see
it, and it can change what every principal reaches. Finding exactly the entries
naming the resource would need an index from each resource to its entries, which is a list to
maintain, so the Controller clears every cached payload instead. Category changes are rare and
computing a payload is meant to be cheap, so the cost is one wave of recomputation, and clearing
leaves the cache's retention policy, not yet defined, with nothing to reconcile.

**Rejected: a category version per resource**, stored on the resource row, bumped by any
`resource_categories` write and compared on refresh with one recorded in the cache entry. It avoided
clearing the cache at the price of a persisted counter kept only for that comparison, an
optimization ahead of any measured cost.

**What the fast path then does.** On refresh the Controller looks for the cached payload. Present
means reissue from it without recomputing; absent means a full recomputation.

Three things follow. **The cache entry holds the earliest grant expiry alongside the payload**, which
bounds every reissue. **The freshness test reads nothing supplied by the request**, which closes a
narrow substitution: presenting a valid IdP token together with some other principal's expired token
must not let the expired token decide whether a cached payload is current. It is low severity, since
forging a token needs the per-application key and a Bridge holding that key can already mint payloads
directly, but a freshness decision should not rest on an input supplied by the request. **And the
payload carries no category version**: no adapter would read it, and omitting it spares a validator
a key-set invariant to enforce against `permissions`.

**A refresh is therefore the same call as the first exchange**, since the expired token had no other
stated purpose. The Bridge sends an IdP token and its audience identifier in both cases. One
operation for the Bridge rather than two, and the fast path becomes entirely internal.

**Reissue is not renewal, and the distinction is load-bearing.** What the cache saves is the
computation, never the expiry. A token's `exp` is no later than the earliest expiry among the grants
it drew on, so that earliest expiry is cached alongside the payload and bounds every reissue. A cache
hit must never extend a token past a grant that has since lapsed.

**The resulting asymmetry is the correct one.** A revocation or a category addition takes effect
at once, because both invalidate. A newly granted resource can lag by up to one TTL, because the
token names what the principal already had and nothing about the new grant invalidates the old entry.
Losing access is immediate and gaining it waits, which is the right direction for health data.

**"At once" holds end to end for a category change too, because it is announced like a revocation.**
A revocation names the principal and a category change names the resource, and on either a Bridge
drops every cached token affected, signed in or not. The cleared cache is what a Bridge that missed
the announcement meets at its next refresh, so a lost announcement costs at most one token lifetime
rather than correctness. See [the decision on announcing a category
change](#a-category-change-is-announced-to-the-applications-that-serve-the-resource).

**This is the access-and-refresh-token shape rather than a new one**, and saying so is what stops it
drifting into one. The Usher token is the access token, the exchange is the refresh, the IdP token is
the credential, and the fast path is introspection with a cache. The weakness is the familiar one, a
bearer token outliving a revocation, and the answers are the familiar two: a short TTL and a validity
check. Anything proposed here that has no counterpart in that shape is worth a second look.

**Payload versions are negotiated at the exchange and never tolerated at read time.**

The Bridge sends the set of payload versions it supports. The Controller emits the highest version in
the intersection, or refuses the exchange with a version mismatch. It never emits a version outside
the Bridge's list, including a lower one it believes compatible.

**Read-time tolerance is what this avoids, and the reason is specific to an authorization payload.**
The usual rule, reject an unknown major and ignore an unknown minor, assumes an unknown field is
additive capability. Here an added field can **narrow**: a future version carrying a withholding
marker needed by embargo would be silently ignored by an older Bridge and the failure direction is
open. Ignoring what you do not understand is safe for a document and unsafe for a
restriction.

**The directionality is asymmetric, and not in the intuitive way.** A newer Bridge with an older
Controller is benign: the payload declares its own version, the Bridge reads it as that version, and
if the newer version had a restriction, the older Controller does not know about it either, so
nothing is skipped. A newer Controller with an older Bridge is the dangerous direction, and it is
dangerous only because of the narrowing case above.

**A set rather than a single number**, because "highest common" otherwise rests on supporting version
N implying support for N minus one, which holds until someone drops an old reader. A set makes the
overlap a fact rather than an inference.

**Two consequences accepted.** The Controller supports more than one payload version during a
rollout, so retiring one is a deprecation policy rather than a field. And anonymous access negotiates
like everything else, since an unauthenticated request still triggers an exchange, so there is no
special case.

**The first release has one schema, so the negotiation has nothing to choose between. Build it
anyway.** The handshake costs almost nothing while the intersection is always a single version, and
building it later costs a coordinated change at both ends: a Bridge that never sent its supported set
cannot start being asked for one without being upgraded in step with the Controller, and this whole
decision exists to avoid that lockstep. Built now, the second version is a Controller-side
addition and nothing else.

**How a new version comes to exist is post-MVP and needs no answer yet**, because there will be one
schema until there is a reason for a second. What already governs it is the rule above: if an older
Bridge could misread a change, the change is a new version rather than an amendment, and every added
field that narrows is such a change. Whether the process borrows an existing convention or gets one
of its own is a question for whoever writes version two.

**The payload is a type, and every member has to justify the layer it sits in.**

`PermissionsPayload` is in [security-workflow.md](security-workflow.md#the-payload-as-a-type), member
by member with the reasoning attached. The Controller, the Bridge and the conformance fixtures all
consume that single definition, which stops a mock from being right in an untested way.

**A member described in prose but never placed is a member whose placement nobody has had to defend.**
Two were in that state, the payload's own version and a category version per resource, each described
across the corpus without a name, a type or a home. `payloadVersion` justified its home and kept it.
Category versions did not, and were later dropped altogether: the fast-path decision above records
why.

**Unknown keys are tolerated at the entity level and nowhere above it.** That reads as an exception to
the no-read-time-tolerance rule and is the same rule applied: what matters is the direction skipping a
key fails in. An adapter that skips an entity it does not recognize serves nothing for that entity and
fails closed; an adapter that skips an unrecognized member of the payload root may skip a restriction
and fails open. Tolerance is safe exactly where ignorance narrows.

### A category change is announced to the applications that serve the resource

Without it, a principal who lost access when an administrator added a category to a resource's
records would keep reading them for up to a token lifetime, against the decision of whoever narrowed
it.

**Their Bridges drop every cached token naming that resource**, signed in or not, and each affected
principal's next request exchanges for a token computed under the new categories. No list of
sessions is needed in Usher, since a Bridge's token cache is the set of live tokens for its
application.

    1. An administrator adds `controlled` to some of a resource's records
    2. The Controller clears its cached payloads, and the change is announced
    3. Every Bridge of an application serving the resource drops the tokens naming it
    4. Each affected principal's next request exchanges for a fresh token
    5. Nobody who lost access keeps it past the announcement

**Only the applications that serve the resource hear it.** A token names only the resources managed
by its audience, so an announcement reaching every Bridge would tell applications about resources
they do not serve, and audience separation exists to prevent that. The Controller already knows which
audiences serve which resources, so the fan-out is filtered by audience rather than broadcast.

**A change to the baseline drops every entry, not only the anonymous one.** Every signed-in payload
carries the baseline's grants as well, so dropping the anonymous entry alone would leave a narrowed
baseline reaching signed-in principals for up to a token lifetime. The Controller clears its payload
cache with it. Baseline changes are rare, and the rush of exchanges that follows is held by the
in-flight bound.

**Gaining access waits, which is the safe direction.** Someone who gains access, because a resource
opened or a category left it, holds no token naming it yet and gains it at the next refresh.

**The cleared cache is the backstop.** A Bridge that missed the announcement meets a recomputed
payload at its next refresh, so a lost announcement costs at most one token lifetime rather than
correctness.

**Rejected: accepting a token lifetime of lag.** It would have kept the channel for withdrawn grants
only and dropped the claim that losing access is immediate, trading a guarantee for a fan-out.

### The Usher token is not an OAuth access token, and three separate tests say so

This defends nothing: it records why the payload is not reshaped to a standard, since RAR's flat
form would fold the entity axis back into action strings and could not express two categories held
with different capabilities, and carrying `roles` would tell every adapter what an instance means by
`viewer`.

Each of the three has been asked as "why not just use the standard one?", and each answers the same
way, which is why they are recorded together rather than in three places.

**The registered claim for structured authorization is `authorization_details`, RFC 9396 (Rich
Authorization Requests).** It is the right family for this problem and the wrong shape for this
payload. RAR carries a flat array of objects, each with a required `type` plus optional `locations`,
`actions`, `datatypes`, `identifier` and `privileges`. Resource maps onto `identifier`, category onto
`datatypes`, and then it stops: `actions` is an array of strings, so the entity axis has nowhere to go
but back inside the action string as `record.view`. The entity level was introduced to undo precisely
that collapse, as recorded above. Field categories fare worse, since RAR is explicitly flat and
prescribes "separate objects rather than nesting", and its cross-product reading of one object, all
actions at all locations, cannot express `clinician` holding `count` and `view` beside `basic`
holding only `view`.

**RAR's own members could have carried the map** as a type-specific field, since a RAR `type` governs
what else its object may contain. That gives a registered claim name and a discriminator, at the cost
of a wrapper and an array whose length is always one. A map exists for exactly that shape, and this
payload already rejected the array once, when the resource list became a map.

**The deciding argument is what the token is for.** RAR's value is discoverability by relying
parties outside the issuer's control. This token is encrypted to one application's key, travels
Controller to Bridge, is never presented by a client and is never read by a third party.
Standardizing an interface with one implementation on each side gains nothing. **If a third party
ever reads this payload, revisit this**, since that is the argument's premise rather than its
conclusion.

**The claim set converged on RFC 9068 without anyone aiming at it, and the gaps are the interesting
part.** The JWT profile for OAuth access tokens requires seven claims. Five are already here.

| RFC 9068 §2.2              | Here                           |
| -------------------------- | ------------------------------ |
| `iss`, `exp`, `aud`, `iat` | present                        |
| `sub`                      | present, `null` when anonymous |
| `client_id`                | absent                         |
| `jti`                      | absent                         |

**`client_id` has no meaning here.** In OAuth it names the client that requested the token, distinct
from `aud`, the resource server that receives it. The Bridge requests a token for the application it
runs inside, and the token is encrypted to that application's key, so the two would always name the
same thing. A claim permanently equal to another claim is noise.

**`jti` is required there to let a resource server detect a token replayed by a client.** No client
presents this token. The Bridge receives it from the Controller and never accepts one from anywhere
else, so there is no presentation to replay, and revocation acts on the principal over the push
channel rather than on a token identifier. Absent by reason rather than by omission.

**`sub: null` has no counterpart there.** An authorization server with no end user sets `sub` to the
`client_id`. An anonymous principal here is genuinely nobody.

**`roles`, `groups` and `entitlements` (§2.2.3.1) look applicable and are not.** No role name travels
in this token, because the Controller resolves a role to capabilities at issuance so that an adapter
never learns what an instance means by `viewer`. Carrying `roles` would undo that.

### `typ` is `usher+jwt`, and deliberately not `at+jwt`

BCP 225 §3.11 asks for explicit typing against cross-JWT confusion, and RFC 9068 gives `at+jwt` for
access tokens with that same rationale. This token misses three of that profile's requirements, so
using `at+jwt` here would falsely assert conformance to it: the parameter would cause the very
confusion it exists to prevent rather than defend against it.

`usher+jwt` says what the token is: a Bridge reading it knows it is not an access token and must not
be validated as one. The `<thing>+jwt` shape follows `at+jwt` and BCP 225's own `secevent+jwt`.

**This is defence in depth rather than a hole being closed.** Usher issues one JWT kind, API keys are
opaque strings by decision, and the IdP's token is a three-part JWS under asymmetric keys against a
five-part JWE under a per-application symmetric key, so §3.12's mutual exclusivity already follows
from the key separation. The parameter is one header member and becomes load-bearing once a second
kind exists.

### `generatedAt` follows an established pattern and is not an invention

This defends nothing: reusing a registered name such as `updated_at` would tell a developer reading
the payload that it records when a person's profile changed, which is the misuse BCP 225 warns
against.

No registered claim carries its meaning, and two carry its shape: `toe`, the time of event in a
Security Event Token (RFC 8417 §2.2), and `auth_time` in OpenID Connect Core §2. Both are a second
timestamp recording when the underlying thing happened, distinct from `iat` and deliberately
unmoved by a reissue that resets it. That is exactly the relationship here.

**`updated_at` (OIDC Core §5.1) reads closest and must not be reused.** "Time the information was last
updated" describes the payload well, but it is a UserInfo claim about the end user's own profile
record, and reusing a registered name to mean something else is what BCP 225 §3.12 warns against.

### The token is encrypted with `dir` and A256GCM, under a key per application

**The algorithm is `dir` with A256GCM, and the key is symmetric and per application.**

**Per application is the part that is load-bearing.** One key shared by every Bridge would let any
Bridge decrypt any other application's tokens, which makes the `aud` claim a string comparison rather
than a boundary. Distinct keys per Controller-and-application pair make audience isolation
cryptographic: a compromised Bridge cannot read another application's tokens at all.

**An audience identifier is per deployed instance.** Two independently deployed instances of one
application cannot share one, since sharing an identifier would mean sharing a key, and audience
separation is cryptographic rather than a comparison of strings.

**Symmetric, because the Controller generates each key and asymmetry adds nothing here.** The
Controller generates an application's key when the application is registered and shows it once, for
the application's own secrets, so asymmetry would solve no provisioning problem, no key-exchange
endpoint is needed, and the Controller fetches no public key from an application. `dir` also carries no wrapped key, which is the smallest
token and the fastest decrypt on the only cryptographic operation in the request path.

**The objection to symmetric, and why it does not bite.** A Bridge holding the key can mint tokens as
well as read them. It is the enforcement point for its own application, so an attacker holding that
key is already inside the process deciding what that application's store returns, and forging a token
grants nothing that ignoring enforcement would not. It cannot forge for another application, because
that key differs.

**What is given up, stated so a later reader can weigh it.** With asymmetric keys every token that
exists was issued by the Controller and is therefore in the Controller's exchange log, which sits
outside a compromised application's control. Symmetric allows access with no exchange event, so that
detection surface is weaker. It is accepted because the audit trail is a detection surface rather
than evidence against a compromised ushered application, and because such an application can read its
own store without any token at all. **Revisit if a less-trusted application is ever ushered**, where
the argument turns on the trust assumption rather than on the cryptography.

**Consequence for user interfaces.** An interface wanting Usher state needs a server side that holds
a key, which is a backend-for-frontend holding a Bridge rather than a browser calling the Controller
directly. A browser-only application can still be served data, since enforcement happens in the data
service, but it cannot host a surface built on permissions without gaining that server side.

**Tradeoffs accepted.** A client-only application needs infrastructure it may not have, which is a
real cost where one genuinely cannot exist. It is smaller than it first appears for the interfaces in
view: both Overture portals are the same framework and can host a server side, and the one that does
not is unconfigured rather than architecturally unable, so the cost there is setup carried across
from the one already running it. The alternative trades a structural guarantee for an operational
convenience, and the design chose an encrypted token over a signed one for that guarantee.

---

### JWE (encrypted) over JWS (signed) for the Usher token

**Primary rationale: audience separation is enforced cryptographically, and fails closed.**
Usher tokens are audience-scoped per application. Encrypting each token to the target
application's own key means an application physically cannot read a payload issued for a
different one. A Controller defect that computes or routes a payload to the wrong audience
becomes a decryption failure at the receiving Bridge rather than a silent cross-application
grant leak. With a signed token, the same defect produces a readable payload and the audience
claim is enforced only by whatever code remembers to check it.

Encrypting to the audience follows the fail-secure posture of the rest of the design: an internal
fault should deny access, not widen it. See the revocation-channel decision below for the same
principle applied to connectivity loss.

**Secondary rationale: grant sets stay out of places they could be disclosed incidentally.** A signed
payload is readable wherever it happens to land: request logs, error reports, crash dumps,
tracing spans. An encrypted payload in any of those places discloses nothing. This does not
depend on the token reaching an untrusted party; it only requires that something logged it.

**The token never transits the user agent.** The Bridge is a library embedded in client data
services and obtains the Usher token from the Controller directly, so the two rationales above are
the whole of the case: neither depends on where the user sits.

**Tradeoffs accepted.** Each Bridge needs a decryption key provisioned at deploy
time, and audience scoping makes those keys per-application rather than instance-wide. Key
rotation is an operational concern that would not exist with a signed token. The cost is smaller than
it first appears: the Controller generates each application's key at registration, keeps it encrypted
in its own store, and shows it once, so onboarding an application is one secret written to that
application, with nothing in the Controller's deployment changed or restarted. For the full
mechanism, see [security-workflow.md: Usher token format](security-workflow.md#usher-token-format-jwe)
and [schema.md](schema.md) § Applications.

---

### A category is a condition over records, and a record needs every category it matches

**Decided once the adapter's and the Bridge's changes had been sized.** A category is a named
condition over a catalogue's records, written in SQON in the catalogue's **category mapping**: the
Usher registration kept beside the catalogue's configuration. "This field holds this value" is the
simplest condition. Usher holds only the names, the category mapping says which records each name
selects, and neither side reads the other's half.

A record is visible if the principal holds every category **that record** matches, for the resource
it belongs to. A resource of mixed sensitivity serves each principal the records reached by their
categories, rather than being reachable in full or not at all.

**What this means concretely**, for a resource with unmarked and controlled records:

    Ana holds unmarked    reaches the unmarked records, and nothing else in that resource
    Bo holds controlled   reaches the controlled records
    Bo holds both         reaches both sets

**A record carries every category whose condition it matches.** Overlap needs no multi-valued field:
a record that is both controlled and Indigenous matches both conditions. A record matching none is
`unmarked`.

**The word "every" applies to what the data requires, not to what the principal holds.** The wording invites
a misreading worth heading off: it does not mean a principal reaches only where all their categories
apply at once. Holding more categories always reaches more data, never less. Worked at record
granularity, for a principal holding both `controlled` and `indigenous`:

| Record carries                | Holding both | Holding `controlled` only |
| ----------------------------- | ------------ | ------------------------- |
| nothing                       | Visible      | Visible                   |
| `controlled`                  | Visible      | Visible                   |
| `indigenous`                  | Visible      | Hidden                    |
| `controlled` and `indigenous` | Visible      | Hidden                    |

So holding both yields the union of the two segments _and_ their overlap, which is the intuitive
reading. What holding only one does not yield is the overlap, because data requiring two grants
is not reachable with one. The conjunction is inside a single record's requirements and never
across a principal's grants.

**Why every category rather than any.** Categories are restrictions, and a restriction that can be
bypassed by another is not one. If holding any single category were enough, a principal holding
`controlled` would reach a record also carrying `indigenous`, without the grant required by that
second category. This is not specific to community governance: it holds for any two independent
restrictions, and community governance only makes the consequence severe.

**Adding a category to a record can only narrow access, never widen it**, which lets an instance
introduce a classification without auditing existing grants.

**A broad category is a second gate, not an umbrella.** A category such as `indigenous`, matching
every Indigenous record, reads as though it includes each community's own category. It does not:
every record it matches also matches the community's category, so granted alone it opens nothing.
It is needed only where a second body must approve, and is then named for that body. One category
per approving body is the default.

**Categories are restrictions, not partitions.** A category states a condition for reading a record;
it does not name a slice granted instead of the rest. Expressing which part of a resource someone
may reach on grounds other than sensitivity is still a different mechanism, either narrowing on a
further field or a second concept, rather than a reinterpretation of this one.

**Global categories apply wherever their condition matches.** A global category is defined once per
catalogue and gates every resource whose records match it, so Usher does not list it per resource.
A resource lists only its own resource categories, defined under it in the category mapping.
Forgetting to list a category therefore cannot leave its records less protected.

Each global category is in one of three states for each catalogue. A resource category is either
defined under its resource or missing, since only a global category can be declared absent:

| State               | What the category mapping declares     | What follows                                                                                                                                                                                                                                                                                                                           |
| ------------------- | -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Defined             | a condition selecting its records      | its test renders, and `unmarked` excludes what the condition matches                                                                                                                                                                                                                                                                   |
| Declared absent     | no record in this catalogue matches it | nothing renders for it                                                                                                                                                                                                                                                                                                                 |
| Neither, or missing | nothing                                | for a global category, the catalogue's whole result is denied; for a resource category, that resource is withheld from the catalogue. Either way an event names the catalogue and the category. A resource category defined in the mapping but not offered by Usher is never held, so its records are excluded, and a warning names it |

**A global gap denies the whole catalogue**, because a global category gates every resource whose
records match, so no resource of the catalogue can be served safely without its condition. A
declared absence is the state that can be wrong in the dangerous direction, so it is the last
resort, per the reconciliation discussion in [to-discuss.md](to-discuss.md). And a new global
category is defined or declared absent in every catalogue's mapping before it is created in Usher.

**The rendering excludes what is not held, one clause per category.** For each resource R the
principal holds, with H(R) the categories held on it and C(R) the global categories plus R's own,
lacking(c) is the held resources R with c in C(R) but not in H(R), and lacking(unmarked) the held
resources whose unmarked records are not held. The Bridge renders:

    and( in(<resource field>, [the resources held]),
         not( in(<resource field>, [the known resources not held]) ),
         not( and( in(<resource field>, lacking(c)), c ) )      for each category c with a lacking list
         not( and( not( or( every global category's test,
                            every lacking resource on the record carries one of its own ) ),
                   in(<resource field>, lacking(unmarked)) ) )
                                                               when lacking(unmarked) is not empty
    )

Each `c` stands for its condition alone: a record matches a category only when the condition holds for
it. A lacking list comes first in an exclusion and last in the unmarked clause, which is how a reader
tells the two apart. A record escapes the unmarked clause only if a global category's condition holds
for it, or every one of its resources lacking `unmarked` carries a category of its own; a resource
defining none can only be covered by a global. So no resource's unmarked records pass by matching another resource's
category, a multi-valued record included. The known resources
are the registered resource list, or else every resource named by the payload, and the known resources
not held are those minus the ones held with record view. The filter grows with the number of
categories, not with resources or with how a principal's grants divide them, which is what keeps it
inside the engines' clause limits: OpenSearch counts clauses across the whole query, and a form with
one alternative per group of resources was refused at a few resources by a few dozen categories when
measured. Holding every category on every resource reduces the filter to its resource test. Only a grant to view records earns a place in the filter: an entry carrying only
`artifact` actions, or `record` with `count` alone, contributes nothing, and is a deny where it was
the only entry.

**Usher's policy stays additive; the rendering does not.** A grant still says what someone may reach,
never what they may not. Turning the categories held into the exclusion of every category not held
is the rendering's job, since "every category a record matches is held" is a statement about the
categories not held. That brings back the hazard recorded in the decision on additive rendering
below: a lost exclusion widens access. The outcome rule, that a dropped or broken piece only narrows,
is kept three ways. The Bridge's rendering guard reads its own filter back and checks it against the
payload and registration it came from, the resources held, the complement and every lacking list,
denying the catalogue's result on any mismatch. Arranger refuses an access filter holding an empty
group. And a search engine refusing part of a query fails the request rather than answering with
records missing. Separately, the Bridge's clause guard denies a filter weighing more than the
catalogue's clause limit, weighed so that OpenSearch's own limit, which counts across the whole
query, binds no earlier.

**A record matches a category only when its condition holds.** A record whose value is blank, absent
or outside every condition matches no category, so it is unmarked: reached only by the holders of
`global.unmarked` on its resource, its owners and, where the resource allows it, its curators. It is
never counted as carrying another category. A condition on a misspelled or absent field matches
nothing, or under a `not`, everything. Its records then fall to whatever other category they match,
or are staged when they match none. Arranger's startup check, refusing a condition on a field its
mapping lacks, is the only guard against records falling to another category. No narrowing holds
`__missing__`. A category on a field other than the level's that must withhold a blank says so in
its condition:
`or(in(<field>, [the restricted values]), not(in(<field>, [the unrestricted values])))`, which holds
for a record whose field is blank, multi-valued with a restricted value, or unknown, when it holds
no unrestricted value beside it.

**What a condition may use.** Fields of keyword, date or number type: each engine's numeric types,
and `date` with no format or only the ISO and epoch-millisecond formats, so a value parses as written;
`date_nanos` waits until a catalogue needs it. A multi-field passes where its subfield's own type is
allowed, and never a field
inside a `nested` mapping, nor the resource field, which keys a record to its resource and is never
a category's condition. Operators: `in`, `not` around a condition, `and`, `or`, and `gt`, `gte`,
`lt`, `lte` and `between` on dates and numbers. Excluded: `wildcard` and its `filter` alias,
`some-not-in`, `all`, and any value holding `set_id:`, `*` or `__missing__`. Values are fixed: no
date math such as `now`, since a condition moving records between categories as time passes would
change who sees them with no grant changing and no audit event, which is an embargo and waits for a
design of its own; a `between` lists its bounds lowest first; and each value matches its field's
type, a non-empty string on a keyword, a full date or date-time on a date, a finite number on a
number. The adapter checks all of
this at startup, and the engine validates each compiled condition, date bounds included.
`@overture-stack/usher-types` holds the two grammars: one for authored conditions, with a depth cap,
and one for rendered filters, a structural parse of the shape above.

**What review enforces, because software cannot check meaning.** These are rules for whoever writes
a category mapping:

- A condition never reads a field holding a grant, such as who may read a record, and never anything
  a reader can change, such as a saved set. Which other field it reads, a fact about the record or a
  classification the instance keeps on it, is the instance's choice.
- A catch-all is written as a negation of the known values, so registering a new value only
  restricts. Otherwise an unexpected value matches no condition and is `unmarked`, which is the main
  difference in behaviour from additive rendering.
- A condition on a field many records lack moves every record lacking it behind a grant.

Two proposals were rejected: Usher approving the fields conditions read, which proves nothing a
deploy review does not, and the adapter reporting its mapping version to Usher, which the deploy
history already records.

**A catalogue's resource field holds one value per record.** This is a contract rule, and the filter
cannot check it: no SQON form says every value of a field is in a list. The rendering hides a
record holding a known resource the principal does not hold, and excludes a record any of whose
resources lacks a category the record matches, since `in` is existential. The adapter's startup check refuses a catalogue holding records
with more than one resource value, naming the count, which also covers a second value registered
nowhere.

**The unit of access is the record an application returns, never an item nested inside it.** A
record is admitted or withheld whole, so an admitted record's nested items come with it, in its hits
and in what its facets count, whatever their own values. That is what one value per record means
here: the access-relevant value belongs to the record, not to its items. Data whose access varies
among one record's nested items needs a record per unit of access, decided when it is indexed, the
same remedy as separately governed data becoming its own resource. Categories over nested values come
later, field by field, and until then the adapter refuses a condition on a nested field at startup.

**Content nested in a record is part of what a reader is admitted to; a reference to another
catalogue's record is not.** A file record listing its specimens' identifiers shows those identifiers
and nothing more: the specimens are records of their own catalogue, reached only under that
catalogue's grants. Withholding part of a record's own nested content is field-level control, a later
release, which also covers a privileged flat value such as a government identification number.
Access that varies with each nested item's own value is a different capability again, not designed,
and recorded on the roadmap. Confirmed for iMicroSeq's first release.

**The resource field name is adapter config, set per catalogue, and those fields are homologues across
data types.** One slot, filled differently for each body of data served by an instance, which is the
instance-vocabulary position stated further down applied at the enforcement layer. An application's
own container may be coarser: Arranger can compose a second type into one `catalogueId`, backed by an
unrelated index while inheriting that field, and the resulting filter names a field missing from that
index.
See [adapter-integration.md](adapter-integration.md), which records why that failure is silent. Usher
never learns any of these field names.

Two properties generalize, as expectations rather than as observations of any
one instance:

- **Catalogues within a single instance will disagree.** Different bodies of data arrive through
  different submission services and expose different fields for the same role. An adapter that
  assumes one field name per instance is wrong; the mapping is per catalogue. Confirmed in the
  first instance rather than anticipated: the clinical catalogue identifies resources by a study identifier, and
  the environmental catalogue has no such field at all, grouping instead on an organization code. A
  single global field name would compile to a clause against a field absent from one of the two
  mappings, which fails permissively.
- **A submission-level identifier can be a legitimate resource field, or a serious mistake, and the
  distinction is not visible in the field.** It is legitimate where the submitting body is the
  governance unit and the value comes from a registered vocabulary. It is wrong where it is used as
  a proxy for a property of the data. The same field name can be either, so the judgement is
  per-integration and belongs in that integration's own record.

**One id names one study within one Usher.** Where several catalogues hold the same resource value,
it is the same resource, and every catalogue's resource field holds the same kind of identifier.
Each catalogue renders that resource with its own resource field and its own conditions, so a global
category may select differently in two catalogues; a remote node's identifiers in network search are
outside this rule.

**What the first release gives up.** Narrowing within a resource on anything but its categories:
SQON-scoped grants, which narrow on other fields, and field-level narrowing.

Instance-specific resource field names, catalogue topology, and the reasoning behind a given
integration's choice of field belong in that integration's own repository, not here. See
[adapter-integration.md](adapter-integration.md) for what an adapter must establish about a candidate
field before using it.

---

### A catalogue's category gap is found by the Bridge, from the categories each resource offers

Without it, records of a category a catalogue never mapped would count as `unmarked` there and reach
everyone the resource's unmarked records reach, anonymous visitors included where the resource is
open, against the custodian who placed them in that category. Checking per resource, from the
payload, withholds only the resource with the gap, so a researcher keeps the rest of the catalogue.

**Decided, then revised when categories became conditions.** The adapter's job is
unchanged: it turns its application's configuration, whatever its shape, into the one registration
the Bridge reads, and the Bridge compares that registration with the payload, the same way for every
application.

**The Bridge checks, catalogue by catalogue, on every payload.** Every global category Usher defines
must be defined or declared absent in the catalogue's category mapping. A global in neither state
denies the catalogue's whole result, and a critical `category.unmapped` event names the catalogue and
the category. A global the catalogue defines and Usher does not is never held, so its records are
always excluded, and a warning names it, since it is likely a typo. A resource is rendered in a
catalogue only if every resource category it offers is defined there or declared absent. A resource
failing that is left out of the catalogue's filter, which is what an omitted resource already means,
and an error-level `category.unmapped` event names the catalogue, the category and the resource, once
for each of the three. Other catalogues are unaffected.

**What the check compares, and where it stops.** It compares what Usher says with what a catalogue
registered, and never reads the data. An unexpected value in the records matches no condition, so
it is `unmarked`; a catch-all negation in the mapping covers it, which is governance, and settles
case 23 that way. A catalogue registered as open by configuration is outside the check too. A
declared absence is the last resort, for a catalogue whose records cannot match the category.

**What Usher says comes in the payload, beside the grants.** `globalCategories` names every concrete
global category Usher defines, never `global.unmarked`, and may be empty. `resourceCategories` names,
for each resource named in `permissions`, the resource's own `resource.` categories, held or not, and
may hold an empty list. Both are required: a payload missing either, holding null, or carrying the
earlier `offeredCategories` is refused. The Controller reads them when it computes the payload, so
they come from the same snapshot as the grants. A change to a resource's categories already clears
the Controller's payload cache and announces the resource on the notice stream, which drops every
entry naming it, so they are refreshed by what refreshes the grants. Nothing is disclosed about a
resource not already named in the payload, but the payload names categories the principal does not
hold, so these members are enforcement input only: never rendered, never returned in any view, the
principal's own included, and logged only as `category.unmapped` names them.

**The payload stays at version 1.** No version was ever published, so its shape changed in place.
Renaming the earlier member is what makes a stale build fail closed rather than misread a payload.

**This reverses an earlier rejection, on its own terms.** Carrying categories the principal does not
hold was set aside while rendering was additive. Exclusionary rendering needs every category that can
gate a resource's records, so they are carried.

For resource categories, where the check runs was weighed this way:

| Where the check runs, and what it reads                          | Withholds from one catalogue only                                                    | What it costs                                                                                                                                        |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| the Controller, omitting the resource from the token             | no: a token covers every catalogue of its application                                | the Controller would hold adapter configuration, which Usher never holds                                                                             |
| the Bridge, against Usher's category names alone                 | no: it cannot tell which resources offer the gap, so the catalogue's `unmarked` goes | nothing new in the payload                                                                                                                           |
| the Bridge, against offerings read from an endpoint of their own | yes                                                                                  | a second cache to keep in step with the grants, and a read that fails apart from the exchange                                                        |
| **the Bridge, against offerings carried in the payload**         | yes                                                                                  | each payload grows by the categories offered by the resources it names, and outside the open tier a gap is found at first use rather than at startup |

**The open tier is checked at startup.** The Bridge fetches the anonymous payload at startup, so a
gap on a resource whose unmarked records are open to everyone, which exposes the most, is found
before any request is served. A gap on a resource only signed-in principals reach is found the first
time a payload names it.

**A resource category is enforced like a global one.** Its condition sits under its resource in the
category mapping, and records matching it are outside `unmarked` there.

**The introspection endpoint stays, for a different job.** Generating adapter configuration from
Usher's list of categories saves transcription and is post-MVP. It is not the check, which needs to
know which resources offer a category, not only that it exists. See
[adapter-integration.md](adapter-integration.md) § Category dictionary introspection.

---

### Category names carry their scope from the first release

The prefix itself defends nothing: adding it later would change every token, every adapter mapping
and every recorded audit event at once, a migration falling on every application's developers and
every operator. The scope it names is also what keeps a resource's owner from creating a category
that reaches the whole platform.

**Every category name is prefixed by its scope: `global.` for a category shared by the whole
platform, `resource.` for one that exists only in the resource it is listed under.** The first
release creates global categories only, and still names them `global.controlled` rather than
`controlled`, so the token, the adapter mappings, the audit log and the conformance corpus use from
the start the names needed by local categories. Adding the prefix later would change every token,
every mapping and every recorded event at once. Local categories themselves are future scope; see
[local categories](../docs/atlas/roadmap/local-categories.md).

**The prefix names the kind of scope, never the resource.** Every place holding a category name, a
grant, a token entry or an audit record, already names its resource, so `resource.pilot` needs no
resource identifier inside it, and no resource identifier has to be kept free of the separator. A name
itself cannot contain the separator. The schema holds the scope beside the name, a category row
carrying the resource it belongs to or none for a global one, and the prefix follows from that rather
than being stored twice.

**Only an admin creates a global category.** The scope is what lets a resource's owner create
categories of their own once local categories exist: `category.create` bounded to one resource like
every other owner capability, and never reaching the global scope.

**The Bridge enforces both scopes.** A `resource.` category's condition sits under its resource in the
category mapping, and the payload's `resourceCategories` names each resource's own, so a grant on one
renders like a grant on a global category. A bare name or an unknown prefix means the Controller
and the Bridge disagree about the format, so the payload is treated as not received, which the
application reports as unavailable rather than serving as an empty answer, and the rejection is
logged.

**Creating local categories is still future scope.** Enforcement no longer waits on anything, but an
owner creating a category of their own needs `category.create` bounded to one resource, which the
first release does not grant.

**Prose keeps everyday words.** Reader-facing documents say "platform" and name categories
without the prefix, since the prefix is a key for software rather than vocabulary for readers.

---

### Additive rendering over subtractive exclusion

> **Scope: restated.** Usher's policy and its permission computation stay additive. The
> filter does not: once categories became conditions, rendering became exclusionary, because a record
> is visible only when every category it matches is held, which is a statement about the categories
> not held. See [the category decision](#a-category-is-a-condition-over-records-and-a-record-needs-every-category-it-matches).
> The failure table below compares the two renderings as first weighed, and the table after it shows
> how the released rendering keeps the outcome rule.
>
> Two things were established while resolving it, and both are recorded here so the post-MVP work
> does not repeat them.
>
> **Additive rendering is expressible in one clause, but not via the operator suggested by its name.**
> A record is visible iff `categories(record)` is a subset of the held set, which is universally
> quantified over the categories _not_ held by a principal. Enumerating that additively costs
> `2^|held|` branches. The single-clause form is `not` of `not-in`:
>
>     { op: 'not', content: [ { op: 'not-in', content: { fieldName: <field>, value: [...held] } } ] }
>
> Read out: no nested object holds a value outside the granted list, therefore every value is
> within it. Linear in the number of grants. Verified by executing the compiler, not by reading it.
>
> **It requires the field to be mapped `nested`.** On a flat field the same expression
> double-negates to plain `in`, which on a multi-valued field matches when any element matches
> rather than requiring every element: silently the wrong test, in the permissive direction. There is no `terms_set`
> in the compiler to fall back on.
>
> Worked, with a principal holding only `controlled` and a record carrying
> `["controlled", "indigenous"]`, which should be invisible to them:
>
> | Step           | Flat field                                                                    | `nested` field                                                                                    |
> | -------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
> | Inner `not-in` | Asks whether the _field_ lacks `controlled`. It does not lack it, so no match | Asks, per element, whether _that element_ is outside the held set. `indigenous` is, so it matches |
> | Outer `not`    | Nothing matched, so the record is admitted                                    | An element matched, so the record is excluded                                                     |
> | Result         | Visible. Wrong, and permissively so                                           | Invisible. Correct                                                                                |
>
> The mechanism is per-element evaluation. A flat multi-valued field is one field with several
> values, so a negation applies to the whole field and can only say "none of the record's values is
> `controlled`". `nested` indexes each element separately, which is what makes "there exists an
> element I do not hold" expressible, and negating that yields "every element is one I hold".
>
> The alternative encoding, a stored count of a record's categories compared against how many of
> them fall in the held set, is equally a demand on how the data is shaped. Neither is reachable
> without the instance modelling for it. Usher cannot require a mapping shape from instances whose
> data models it does not know, so record-level narrowing is available only where an instance
> supplies data satisfying that precondition, verified at adapter startup rather than assumed.
>
> **The precondition was unmet on the first instance, which is what led to categories as conditions.**
> What is missing is a per-record _category_ field. Neither iMS catalogue carries one, and nothing
> may be written into the data to create one, so the subset comparison above has no field to operate
> on.
>
> **Narrowing within a resource by predicate is a different thing and is available now.** A filter
> over descriptive fields already carried by the records, a study paired with a data type for instance,
> narrows at record granularity using positive clauses on flat keywords. It needs no `nested`
> mapping and no new field, and it works on both catalogues today.
>
> The two need separating by name, because "record-level" has been carrying both. **Narrowing by
> category** is what these preconditions block. **Narrowing by predicate** is not blocked by any of
> them.

As first decided, the Bridge rendered a resolved grant set as a union of positive predicates, one
branch per grant held, composed with `or`, and computed no exclusions. The released model reverses
that for categories, for the reason in the scope note above, and the rationale below is why the
released rendering carries its guards.

This supersedes the subtractive visibility rule currently described in
[permissions-model.md](permissions-model.md); those sections are marked for rework.

**Primary rationale: which way the system fails when information is lost.** In a subtractive
model, losing a term widens access. In an additive model, losing a term narrows it.

| Failure                                                            | Subtractive                                        | Additive                          |
| ------------------------------------------------------------------ | -------------------------------------------------- | --------------------------------- |
| Category exists in Usher, unmapped in the adapter                  | No exclusion is generated for it, records **leak** | Contributes no branch, **denies** |
| Data arrives carrying a tag value not yet registered as a category | Nothing excludes it, **visible**                   | Matches no predicate, **hidden**  |
| A bug drops a clause from the composed filter                      | Access **widens**                                  | Access **narrows**                |
| A field mapping points at the wrong field                          | Fails open                                         | Fails open                        |
| Principal holds zero grants                                        | Denies                                             | Denies                            |

The unregistered tag value and the dropped clause are what decide it. The rest are ties, or fixable
under either model.

**Under the released rendering, the same failures go this way:**

| Failure                                                     | Released rendering                                                                                                |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Category exists in Usher, undefined in the category mapping | a global category denies the catalogue's whole result; a resource category withholds its resource                 |
| Data arrives carrying a value no condition expects          | `unmarked`, unless a catch-all negation covers it, which is governance                                            |
| A bug drops or shortens a clause in the composed filter     | the Bridge's guard compares the filter with its payload and denies on a mismatch; Arranger refuses an empty group |
| A condition names a field the catalogue lacks               | the adapter's startup check refuses it                                                                            |
| Principal holds zero grants                                 | denies                                                                                                            |

**This is not hypothetical in the query library being used.** Terms disappearing is a
demonstrated property of `@overture-stack/sqon`, not a speculative risk: empty combinations
validate and compile to match-all, `reduce.ts` prunes empty inner combinations, and `removeFilter`
can converge on an empty combination. Two further hazards are recorded but unverified,
`groupingOptimizer` flattening empty combinations out of the tree, and `SqonBuilder.not([...])`
inverting AND/OR when merging same-field exclusions. Under subtractive rendering each of those is
a potential over-disclosure; under additive rendering each is a potential under-disclosure.

The `not()` hazard is pointed. A subtractive model expresses every decision as a negation, so it
routes all enforcement through the one operator carrying a flagged merge defect. An additive model
uses `in` for effectively everything, which is the simplest and best-covered path in the module.

**Secondary rationale: it removes an inversion in the middle of the pipeline.** Permission computation
is already additive across the three tiers (see the additive grant pipeline decision below). A
subtractive adapter inverts that result into exclusions for no reason. Making the rendering additive
means the pipeline runs one direction end to end.

**Secondary rationale: audit answers become local.** Under additive rendering, "why can this
person see this record" always resolves to a specific grant. Under subtractive it resolves to "no
exclusion matched," which is an absence, and absences are considerably harder to review or
reproduce.

**Consequence: a role in a resource becomes an explicit positive grant.** Subtractive rendering gave
access to untagged records as a side effect, since nothing excluded them. Additive rendering has no
implicit resource-wide default, so a role must render to a predicate of its own (scoping to the
resource, for example `resource_id in [...]`), with category grants adding branches on top. This is
treated as an improvement rather than a cost: it makes that default an auditable grant like any
other instead of an unstated one.

**Consequence: the Usher token carries held grants only.** Moving the resource's full configured
category set into the token was considered, as a way to make subtractive rendering fail closed on
config drift. Additive rendering does not need it, since an unmapped category contributes nothing
rather than silently skipping an exclusion. The token therefore continues to name only positive
grants, and `permissions-model.md`'s least-information instinct is preserved for grants (the payload
now also carries `globalCategories` and `resourceCategories`, as enforcement input only), though note its
stated rationale (parity with OAuth scopes, UMA RPT permissions, and GA4GH Passport Visas) was
inherited from the superseded assumption that the user holds the token. The conclusion stands on
the absence of any remaining benefit, not on that parity.

**Relationship to GA4GH Passport: none.** Passport is inbound, an institution's
`ControlledAccessGrants` Visa validated by Keycloak and mapped to a category grant. This
decision concerns how a resolved grant set is rendered into a query filter, downstream of that.
Passport support is unaffected either way.

**Tradeoffs accepted.** The subtractive mechanism is described in detail across four sections of
`permissions-model.md` (the visibility rule, its worked example, composition across categories, and
category-to-field mapping), all of which need rework. That cost is accepted because it is
design-phase work, which is the cheapest moment it will ever be. The untagged-record default also
has to be decided explicitly rather than inherited, which is the point.

---

### A self-scoping predicate is not an access decision

Without it, an application's developers route ownership questions through Usher and wait on post-MVP
features they never needed, and a self-scoped read answered from a request parameter shows anyone's
saved sets. Its carve-out defends the people a saved cohort selects, whose shared clinical or
genomic property would otherwise be disclosed to whoever the cohort is shared with.

Some access questions are answered by the record together with the authenticated identity, with no
reference to any grant. Whether a saved query belongs to the person asking, whether a profile is
their own, whether a draft submission is theirs. **Usher is not involved in those, and routing them
through it is a mistake rather than an excess of caution.**

The test is what the predicate is over. A grant-derived predicate asks what the principal holds, and
only Usher knows the answer. A self-scoping predicate asks whether the record
names the principal, and the record already carries it.

Both produce different rows for different principals, which is the resemblance that misleads. It
misled an integrating team into reading per-principal ownership as row-level narrowing within a resource, and
therefore as blocked until post-MVP, when it was never an authorization question at all.

**Authorization begins where identity stops being sufficient.**

**Two consequences that are not obvious from the rule.**

A self-scoping question must be answered from the authenticated principal and never from a parameter
carrying an identifier. A parameter is a request; identity is a fact. The distinction is the whole
difference between "show me my sets" and "show me anyone's sets".

Sharing does not automatically move a question into the grant model. An access list stored on the
record, naming principals, is still answered by the record plus identity. What pulls a principal into the grant model is a governance decision made elsewhere about a body of data, not the fact that more
than one person can see it.

**Where the boundary actually falls.** A collection of records assembled by a user is their artifact
and stays self-scoped. A body of data with a custodian, a category, and an approval process is a
resource. Revocation still reaches the first, because a revoked principal fails at the Bridge before
any query runs, so keeping user artifacts out of the grant model costs nothing in enforcement.

**The carve-out: widening who may read an artifact is not itself a self-scoping act.**

Every read of a shared artifact is answered by the record and the principal. The decision to widen it
is not, because it depends on what the artifact was derived from, and that is a governance question
about a body of data.

The case that produced this rule is a saved cohort. Such a record can carry the materialized
identifier list and the query that selected it, and reading the record is not resolving it, so
neither passes through data enforcement. Sharing one therefore discloses which of the people the
records describe share a clinical or genomic property, and what property, to someone who cannot
retrieve a single one of those records. In this domain that is the disclosure rather than a step
toward it.

**Holding a grant is permission to see data, not permission to republish something derived from
it.** Those are different authorities, and the model already separates them: an owner sets a
resource's base tier, a viewer does not. So the check needs no new concept.

Four properties of the check, because each is easy to get wrong:

- **It gates any widening, not just publication.** Sharing with named principals discloses the same information to a smaller audience.
- **It is a question about provenance, not a permission to share.** An artifact derived only from
  open data requires no authority to widen, because it discloses nothing beyond what the reader
  could obtain directly. The check asks whether the provenance demands authority beyond the
  sharer's.
- **Multiple contributing resources conjoin.** Authority is required for every contributing
  resource, not any of them.
- **It needs no new API.** The Usher token already names the resources reached and the capabilities
  held on each category of them, so the check is evaluated where the sharing happens, against
  provenance recorded on the artifact. This is why provenance has to be stored at creation: the contributing resource's
  categories may have changed by the time anyone asks, and derivation-time state cannot be
  reconstructed afterwards.

**Superseded in mechanism, not in principle: gate the reader, not the sharer.**

The check above authorizes the act of widening. A better mechanism authorizes the read: an artifact
is visible only to a principal holding every resource that contributed to it. Provenance is on the
record, the principal's holdings are in their own token, and no lookup about any other principal is
needed, so the self-scoping property survives.

Three advantages over the share-time check:

- **Nothing can be seen more widely than what it was built from.** No one wrote that rule or has to
  enforce it. It happens because the check runs on every read, against what the reader holds.
  Something built only from open resources can genuinely be public. Something built from a
  controlled resource is invisible to anyone lacking that grant, whatever visibility was set on it.
  So a share made in error stops working rather than doing harm.
- **It cannot be bypassed by a bad decision at share time**, because it is evaluated on every read.
- **It subsumes the share-time check.** If a share cannot disclose, permitting the share is a
  presentation problem rather than a disclosure one.

**The encoding, and why it works on a flat field.** Subset containment normally needs a nested
mapping. Passing the _complement_, the reader's unheld resources, converts a subset test into a
disjointness test, and disjointness is expressible against a flat keyword array. An artifact
survives exactly when it requires none of what the reader lacks.

**The disjointness test needs a positive half beside it**, because an artifact with no recorded
provenance is disjoint from everything and would pass it for every reader. So an artifact key's
narrowing is an `and` of an `in` over the configured resources held by the reader and a `not` around
an `in` over the complement: an artifact passes when its provenance is non-empty and lies wholly
within what the reader holds. With every configured resource held, the `not` is left out and the
`in` stands alone. Decided.

**Holding a resource, for this test, means holding record `view` on every category it offers.**
Provenance records resources, not the categories drawn on, so an artifact built from a resource's
controlled records names only the resource. Counting any held category would let a reader holding
only its unmarked records see it. The closed reading also hides an artifact built from unmarked
records alone from that reader, which is the accepted cost until provenance records categories too.

**The complement is computed locally, and the token does not change.** A first reading of this
concluded the token had to carry the complement, which would have reversed the least-information
position on naming unheld resources. It does not, and the reason is worth keeping.

The complement does not need the full registry. It needs the resources _configured for this
instance_, and the adapter already enumerates those: config maps each resource to a catalogue, a
field name, and a field value, because that mapping is how a record is attributed to a resource at
all. So the left half comes from config at startup and the right half from the token, and neither
requires Usher to name anything outside the principal's holdings.

    complement = (resources this adapter is configured for) minus (resources held by the principal)

**Why computing the complement locally is enough, rather than merely convenient.** Including too
much in it is harmless: a resource that never appears in any artifact excludes nothing. Leaving one
out is not, because an artifact requiring a resource outside the reader's holdings would then pass.
So the only question is whether the local computation can leave one out, and it cannot, for one
reason: **an artifact built here can only draw on resources served by this instance.**

**That last property has one precondition, and it is the thing to guard: every resource value present
in the data must be configured.** A record carrying an unconfigured value can still enter an
artifact's provenance, and that value will be missing from the complement, so the artifact clears a
ceiling it should not have.

An unconfigured value is the unknown-resource case, and this is why an unmapped one must deny rather
than be ignored: here it is not merely a missing restriction on one record, it silently lifts the
ceiling on every artifact derived from it.

**An artifact with no recoverable provenance can never be widened.** Not as a policy choice: the
check has nothing to evaluate, and derivation-time state cannot be reconstructed after the fact. So
artifacts predating provenance recording stay private permanently, and no schema migration recovers them.
A schema migration can restore ownership, which makes an artifact readable by its owner, because that is
self-scoping and needs no provenance. It cannot make one shareable.

**A saved set is read by narrowing instead.** Its records can be narrowed to each reader, which is
exact where this gate is all or nothing, so no read of a set consults its provenance. A set still
records it, per § A saved set records the resources it drew on, used on the server alone.

Anywhere the widening operation is unavailable, it must be **absent rather than permitted**. A
instance with no authentication has no identity to narrow by, so every artifact is already visible
to everyone and there is nothing to widen. The correct implementation is that the operation does not
exist in that mode, not a check that returns true. A check that passes because its inputs are
missing looks like enforcement and is not, which is the same failure as a control named for a gate
it does not implement.

**Category changes reach existing artifacts by re-evaluation.** The read check compares the
resources an artifact was built from with the resources held by its reader. When a resource's
categories change, the artifacts built from it are re-evaluated against their readers' current
grants. It is the roadmap's category-change propagation item, and the re-evaluation belongs in the
admin API rather than in a read-path filter.

---

### Catalogue-level denial is an empty `in`, and never a negation

Without it, a denial written as a negation can be collapsed into a filter that restricts nothing,
serving a catalogue's records to a principal holding no grants on it; denying the whole request
instead would withhold catalogues a researcher may read.

Request-level denials (no valid token, revoked, Bridge unreachable) are decided in middleware before
the resolver runs, as the 503 case already is. Catalogue-level denials cannot be, because the
application's hook is supplied per catalogue and one request can span catalogues whose answers differ.
Denying the whole request because one catalogue is denied would take the permitted ones with it.

So a catalogue-level denial has to be a filter.

**Decision: express it with the query module's `matchNothing(fieldName)` constructor, and never by
hand-constructing a negation of an empty group.**

**A filter must carry at least one leaf clause.** An empty combination is not a restriction, and a
negation is not a way to make one. Only a leaf carries the restriction reliably, because the
transformations applied to a filter operate on combinations, and a leaf has nothing for them to
collapse.

**Deny is a value, not an absence, and it needs a name.** Written by hand it looks like an
omission, which invites a well-meaning rewrite into a form that does not restrict anything. The
constructor exists so the intent is visible in the call and survives that edit. It is verified for
node shape, schema acceptance, round-trip survival, and composition inside a builder chain, and it
lives in the module that owns the rule rather than in an adapter.

**The field name is required and that is structural, not an inconvenience.** Every leaf operator
takes one, so any field-free form is a combination, and a combination cannot carry the restriction
per the rule above. For Usher the resource field name is always in adapter config, so the constructor
always has one available.

**Verified end to end on 2026-08-24, and what that verification does not cover.** A principal
holding no grants returns nothing on every read path, with the enforcement clause asserted present
in the emitted query rather than inferred from the empty result, and with a positive control on the
same records in the same run.

The coverage boundary matters and is not uniform across instances:

| Condition                          | Covered |
| ---------------------------------- | ------- |
| Elasticsearch 7.17.28, flat fields | Yes     |
| OpenSearch                         | No      |
| Nested access fields               | No      |

The first integration runs Elasticsearch with a flat resource field, so it sits inside what was
verified. Another instance runs OpenSearch, and its clinical index carries the access-relevant
field nested at several depths, so both untested conditions land together there. Treat that
instance as unverified until the conformance corpus covers both, rather than reading this result
as engine-independent.

**Two constraints that follow.**

The value is produced by a named constructor, never written inline. The intent has to be visible in
the type, because a literal empty array reads as a mistake, and the natural cleanup of it is a
rewrite into a form that restricts nothing, such as a negation of an empty group.

Its pinning test must assert the **emitted Elasticsearch**, and must assert the value survives a
builder round-trip unchanged. A test on the SQON node shape alone would not have caught the failure
that ruled out a negation of an empty group.

---

### Holding no grants is a distinct state, never an empty filter

SQON carries no notion of direction, and its only identity element is the one that suits
narrowing. An empty combination is a valid, intentional, tested value in
`@overture-stack/sqon`: `SqonCombinationSchema` declares `content: zod.array(SqonSchema)` with
no minimum length, `SqonBuilder.empty()` produces `{ op: 'and', content: [] }`, and every
builder chain starts from it (`SqonBuilder.in(...)` is "empty, then add a clause").
An empty `and` compiles to `bool.must: []`, which is match-all.

**Verified against a live cluster on 2026-08-24, and it resolves to the unsafe side.** An empty
`or` returns every document, as an empty `and` does.

So every empty combination is fail-open, and an `in` with an empty value list remains the only
fail-closed encoding available. Nothing in this decision changes, but the reason is now measured
rather than assumed for one of the two operators, and the assumption would have been correct only
by luck.

The consequence is that the same literal means "everything" whether it was intended as a
narrowing filter, where that is correct, or as an accumulated set of grants, where it is
catastrophic. Intent lives entirely outside the data structure. An empty grant set composed
into a query with `and` is a no-op: it vanishes, and the emitted query is byte-identical to no
enforcement, with nothing raised and nothing logged.

**A deny encoding exists, and it turned out to be needed.** `in` with an empty value array
validates (`SqonScalarOrArrayValueSchema` has no minimum length, unlike `all` and `wildcard`) and
compiles to `terms` with an empty array, which matches nothing. It is needed because a
per-catalogue denial has nowhere else to go; see the catalogue-level denial decision below.

What survives from the original objection is narrower and still correct. The encoding must never
appear as an inline literal, because `{ value: [] }` reads like an oversight, and the obvious tidy
of it is the one form that inverts.

**Decision.** Holding no grants is represented as a distinct state that never becomes a SQON
value. The Bridge returns a discriminated result to the adapter rather than a filter:

    type Enforcement =
      | { kind: 'deny';   reason: 'no-grants' | 'unknown-resource' | 'unmapped-category'
                                | 'rendering-mismatch' | 'filter-limit' }
      | { kind: 'narrow'; sqon: SqonNode }
      | { kind: 'allow' }

**How each arm reaches the application.** All three now have a concrete expression, and
none of them is a hand-written literal:

| Arm      | What the adapter returns                                                   |
| -------- | -------------------------------------------------------------------------- |
| `deny`   | the filter `matchNothing(fieldName)` builds, from the query module         |
| `narrow` | The rendered filter                                                        |
| `allow`  | The application's exported allow-all sentinel, taken from its package root |

**The callback is total, and returning nothing is now an error rather than a permission.** The
instance has made `null` or `undefined` throw instead of granting everything. So an adapter that falls
through a branch fails loudly. This removes the last path by which an omission read as consent, and
it is why the adapter has to ask for `allow` by name rather than expressing it by declining to
answer.

The `allow` arm exists because a catalogue can be open by configuration, and such a catalogue
needs an unrestricted query. Without a named arm the only way to serve it would be emitting the
empty match-all combination prohibited by this decision. Naming it means the audit trail can
distinguish "unrestricted because this catalogue is configured open" from "unrestricted because
the filter evaporated," which are identical in an emitted query and opposite in intent. It is
consistent with the additive grant pipeline decision below, which already issues an Usher token
for anonymous requests specifically so open access stays audited.

The alternative considered was enumerating every open resource into a positive `in` clause, which
keeps a single code path but puts a catalogue's entire resource list into every token and grows
without bound.

A `revoked` reason was considered and dropped as unreachable: the Bridge drops a user's cached
token on a revocation event, so the next request re-fetches and receives a payload with no grants
for that resource, which surfaces as `no-grants`.

This adds no new rule. [adapter-integration.md](adapter-integration.md) already requires denial
to be rejected before filter construction, on the grounds that "an empty exclusion set does not
mean 'deny all'; it means 'exclude nothing from scope.'" What was missing was any mechanism
making that unskippable: given a bare `SqonNode`, the natural adapter code has no branch to
forget, because it has no branch. The discriminated return makes the deny arm a compile-time
obligation.

`kind: 'deny'` asserts only "do not query the data layer." It carries no status code, since the
existence-denial invariant means a search endpoint should likely return an empty result set
rather than a 403 that confirms the resource exists; that realization stays the adapter's
decision. The `reason` field labels the audit event and selects the message the person is told
(see "A denial is named at catalogue level, and never at record level"), and never drives control
flow. Holding no grants and a misconfiguration are different events. Whether a grant was never held
or was withdrawn is recorded by the grant's own `grant.revocation` event rather than by the deny,
so the revocation case stays countable.

The unavailable case is deliberately absent. The Bridge must return 503 upstream before the
translation callback is invoked, so this type describes only the branch where a payload
resolved.

**Tradeoffs accepted.** Adapter authors must handle two arms rather than composing one value.
That friction is the point.

**This rests on one invariant, stated so it is not rediscovered.** Denial is represented in the
result's kind and never inside the SQON. Once a deny is expressed as a SQON value, it inherits every
empty-combination hazard above. What made deny safe was deciding it outside SQON. Putting it back
inside returns it to a language with no way to say it. The `in`-with-empty-values encoding is a
fail-closed way to say "match nothing" where a filter is unavoidable; it is not a licence to
represent the deny arm as a filter.

**The underlying reason is that SQON is a general query language pressed into service as an
authorization artifact.** A language built for narrowing has no natural "match nothing" element,
because nobody writes a query that narrows from nothing. That absence is the root of the
hazard, and it is why deny has to be decided outside SQON rather than expressed within it.

**Independently corroborated by an unrelated implementation.** Cerbos's `PlanResources`, built for
the same job of turning a policy into a residual filter, returns exactly this three-way
discrimination: `KIND_ALWAYS_ALLOWED`, `KIND_ALWAYS_DENIED`, and `KIND_CONDITIONAL` carrying an
AST. Its documented rationale is the one recorded here, a discriminated union at the type level so
that principals must handle each case distinctly. Two designs reaching the same three-way split from
different starting points is the strongest available evidence that the problem forces it rather
than that anyone preferred it.

---

### The Bridge's cache is keyed by the sign-in token, never by a claim inside it

**The threat.** The Bridge never validates a sign-in token itself; the Controller does, at the
exchange. A cache looked up by the subject read from an incoming sign-in token would serve a cached
principal's access to anyone who mints a token carrying that subject, without an exchange ever
happening:

1. Ana's Usher token is cached.
2. Mallory sends a sign-in token she made herself, signed with any key, whose subject is Ana's.
3. The Bridge finds Ana's entry and attaches Ana's access.
4. Nothing ever validates Mallory's token.

**Decision.** The cache is keyed by a SHA-256 digest of the whole sign-in token, and entries are
indexed by the subject read from the decrypted Usher payload, which the Bridge can trust, so a
notice naming a principal still finds every entry of theirs. A forged token is a new digest, so it
goes to the exchange and is refused there.

**What follows from it.**

- A refusal is cached too, in its own bounded store, until the sign-in token's `exp`, capped at the
  token lifetime, so repeated junk costs no exchanges and can only ever evict other junk.
- A principal notice does not lift a cached refusal: a restored principal is refused on the
  credential refused before, until it expires, and is granted on the fresh token a renewal brings. A
  refused credential carries no subject the Bridge has verified, so no notice can name it.
- Concurrent requests carrying one sign-in token share one exchange, and the exchanges in flight are
  bounded, beyond which the Bridge answers 503.
- The Bridge refuses locally only a three-part signed token whose own `exp` has passed, by the
  Controller's clock tolerance. Every other credential goes to the exchange, since API keys are
  opaque strings checked there.
- An entry ends at the earlier of its Usher token's `exp` and its sign-in token's `exp`, and the
  Controller caps the Usher token's `exp` at the sign-in token's, so access never outlives the sign-in.

**The Bridge never refuses a credential the Controller would accept.** The local `exp` refusal keeps
to this, since the Controller refuses the same token by the same tolerance, and any later local check
has to show it keeps to it before it is built. Checking a sign-in token's signature at the Bridge
does not: a key the provider rotated in minutes ago looks the same as an invented one until the
provider is asked, API keys carry no signature at all, and every way a second validator can disagree
with the Controller refuses a person the Controller would admit. It would also put identity provider
configuration into every ushered application, which the design gives to the Controller's connector
alone. So the Bridge does not check signatures (decided; the research is the Bridge's
[sign-in signature precheck](../docs/atlas/bridge/signin-signature-precheck.md)).

**A flood of unique junk credentials is answered by the in-flight bound, and that trade is accepted
for the first release.** The bound keeps the Controller up, and cached principals keep their access
until their entries end, while new sign-ins and refreshes are answered 503 for as long as the flood
lasts. The anonymous refresh runs outside the bound, so the open tier stays fresh. Admission control
that keeps sign-ins served through a flood is on the roadmap as research. Decided, and narrowed by § The Controller admits each application within a share of its own: a
flood aimed at one application leaves every other application's sign-ins served, and a credential
failing a check that needs no database is refused before any database work on it.

**The Controller sets the bound, and tells its Bridges.** A bound each Bridge sets for itself
multiplies with the replicas: 64 exchanges per Bridge across twenty replicas is 1,280 at once against
one Controller, a number nobody chose and one that grows with every scale-out. The bound exists to
protect the Controller, so the Controller owns it. Decided; the number, and how it reaches
a Bridge, are open on the roadmap, and the Bridge's own default stands in until then.

**Superseded in mechanism, not in principle: the Controller bounds its own work.** The Controller
announces no number for Bridges to keep. It divides its own exchange connections into a share per
application and answers an exchange past its share `503` with `Retry-After`, so the bound that
protects the Controller is the Controller's own pool, and a Bridge's bound only limits the Bridge's
memory. Decided in § The Controller admits each application within a share of its own.

---

### The Controller admits each application within a share of its own

**The threat.** A bound each Bridge keeps is a bound the Controller does not have. Twenty replicas of
one application at 64 exchanges each put 1,280 against the Controller at once, and a Bridge that
ignores its bound, through a defect or a compromise, meets no limit at all. Each fix that adds a cap in
another layer leaves the same gap one layer down.

**Decision: the Controller enforces its own admission, and refuses every credential at
its cheapest failing check.**

1. **A share per application, on each instance.** The Controller knows the calling Bridge by its
   channel assertion, signed under a key every replica of an application shares, so it budgets the
   application as a whole and never tells replicas apart. Each instance holds three pools of store
   connections: exchange connections, for the exchange's own transactions, key confirmations and
   recordings of refused assertions; control connections, for everything else; and one connection
   for readiness alone. The exchange connections are divided equally among the registered
   applications, at least one each, and each instance counts its own. Within its share an
   application's exchange is admitted. Past it, the exchange borrows a connection the instance's
   exchanges in flight leave free; once those number as many as the exchange connections, it is
   answered `503 admissionShareExceeded` with `Retry-After` at once, before any work on the store.
   One anonymous exchange per application is admitted past a full share, so the open tier stays
   fresh during a flood.
2. **Checks ordered by cost.** A credential failing a check that needs no database is refused before
   any database work on it. Recording that refusal takes a place in its application's share, so a
   flood of junk through one application's Bridge fills that application's share and no other's.

    | Order | Check                                                                                                           | Cost                  |
    | ----- | --------------------------------------------------------------------------------------------------------------- | --------------------- |
    | 1     | the Bridge's channel assertion                                                                                  | one signature check   |
    | 2     | the credential's shape; for a sign-in token, its issuer, audience, expiry and key id against the cached key set | string comparisons    |
    | 3     | the credential's own mark: a sign-in token's signature                                                          | one signature, no I/O |
    | 4     | admission into the application's share                                                                          | a counter             |
    | 5     | the identity lookup, revocation and the token calculation                                                       | the database          |

3. **Bridges cooperate rather than configure.** A Bridge keeps a fixed bound only on its own memory,
   honours `Retry-After` with jitter, and offers no option for the bound.
4. **Counted, never banned.** Each instance counts the exchanges it refuses over a share, per
   application, and records one `admission.shareExceededTally` for each every 60 seconds. A rule over
   the tallies, such as a count in several intervals in a row, belongs downstream with the other rules
   over the audit stream, so the Controller sets no alert threshold of its own. Banning an
   application is revoking its key, which a person does. A ban the Controller imposed itself would
   let an attacker lock an application out by flooding its search server.

**An API key has no mark of its own**, so junk shaped like one costs a lookup. A watermark closes
that: a key minted by the platform reads `<prefix>_<version><random><mac>`, a MAC over the rest under
a key of this instance, which the Controller checks before any lookup. The MAC proves where a key was
minted, never that it is still valid, so expiry, revocation and scope stay with the lookup and keys
stay opaque. The Keycloak API key plugin mints the keys, so the watermark is designed with the API
keys, on the roadmap.

**No message broker.** An exchange runs while a person's request waits for it. A queue adds delay to
every sign-in and keeps junk ahead of real requests, and a broker's durability and replay are worth
nothing for a request that is stale in seconds. Shedding load serves this better than queueing it.

---

### A refused identity gets one 401, whatever the reason

An expired sign-in token, an invalid one and a revoked identity are all answered `401`, with
`WWW-Authenticate: Bearer error="invalid_token"` and one fixed text: "Sign in again for a new token,
or leave the token out to get the data available to everyone." Only the log records which it was.
Decided.

| Alternative                                     | Why not                                                                                                   |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `401` for expired or invalid, `403` for revoked | tells the holder of a stolen token that the account was revoked, which is an existence oracle             |
| one `401`, with the reason in its error details | the same leak, less visibly                                                                               |
| serve the request as anonymous                  | case 34 rejects it: a person who believes they are signed in silently sees less                           |
| `403` for all                                   | clients read 403 as signed in but not allowed, so no client renews an expired token and it never recovers |

A client renews its sign-in token once, and a 401 that persists after a successful renewal is final
for that token. A portal then keeps the person signed in, replaces the view with its own refusal, and
offers Log out, leaving that choice to the person. A revoked person who signs in again gets the same
answer, so the text never promises more than it gives.

---

### A suspended principal is answered by what the open tier can settle

Past the grace period, or when one principal's exchange fails while the notice stream is healthy,
the Bridge renders from the last anonymous payload and marks the signed-in principal suspended. An
application then answers each operation by whether the open tier settles it: a search is served the
open tier with a notice, while an export, a fetch only a grant could answer and a write answer 503.
A missing object answers 503 too, so a 503 never tells a protected object from a missing one.
Decided; the table is in [adapter-integration.md](adapter-integration.md).

| Alternative                                       | Why not                                                                                           |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| 503 for everything                                | hides open data that was never meant to be hidden                                                 |
| keep serving cached grants until they expire      | defeats the revocation channel, which is the threat the mode exists for                           |
| serve a suspended principal's export as open tier | a permanent file missing that person's restricted rows reads as complete                          |
| 404 for both protected and missing objects        | leaks nothing, but tells a person who normally has access that their file is gone                 |
| 404 for missing and 503 for protected             | anyone who can cause an outage maps which identifiers exist                                       |
| reuse `openTierOnly` instead of `suspended`       | an adapter cannot tell "holds only open data" from "grants on hold", which need different answers |

Serving a suspended principal's export with an open-tier marker instead of 503 is on the roadmap as a
possible improvement, since it would only help where a portal reads the marker.

---

### A principal states its credential, and a suspended one keeps a confirmed identity for attribution alone

Without it, an ownership check such as a submitter editing their own submission would act for a
principal whose grants are on hold, and anyone could pass as anyone by writing a `sub` into an
unconfirmed sign-in token. Keeping the suspended identity for attribution alone is what lets an
auditor attribute activity during an outage.

The Bridge hands an adapter one of four principals: no credential, an unconfirmed credential, a
confirmed one whose grants hold, and a confirmed one suspended by an outage. The last carries its
identity as `attributionOnlySubject`, never as `subject`, so an ownership check cannot act on a
principal whose grants are on hold. Decided; the shape is in
[adapter-integration.md](adapter-integration.md).

| Alternative                                        | Why not                                                                                                        |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| a null subject for every suspended principal       | an outage's activity cannot be attributed, and an audit by creator finds nothing for it                        |
| a suspended principal's identity kept as `subject` | a check such as "a submitter may edit their own submission" would act while the principal's grants are on hold |
| anonymous read from a null subject                 | a state read from a missing value, which is where an unconfirmed or misbuilt principal passes for anonymous    |
| an unconfirmed credential's `sub` trusted          | the Bridge only decodes a sign-in token, so anyone could write any `sub` into one                              |

---

### An application's own filtering stays its own, whatever its content declares

Without it, enforcing access over protected content could drop a filter the application applies for
its own reasons and serve records it meant to withhold, or the application's filter could displace
Usher's and serve protected content unenforced.

A filter the application applies for its own reasons, such as serving a subset of its data, applies
whether or not its content is protected. Where content is protected, an application unable to apply
both filters refuses to start. Decided.

**Superseded in mechanism, not in principle: protection follows the content's declaration.** The
decision first tied enforcement to a switch, named `ENABLE_ACCESS_ENFORCEMENT` in every application,
and the application's own filter applied with the switch off as well. Auth only enables access, so no
setting turns enforcement off: whatever the content declares protected is enforced, and the
application's own filter applies either way. Decided in
[adapter-integration.md](adapter-integration.md) § Content declaring protection is withheld whenever
access cannot be established.

| Alternative                                                    | Why not                                                                                    |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| refuse an application's filter when its content is unprotected | treats every filter as access control, so a filter scoping data for performance is refused |
| drop the application's filter when its content is protected    | serves records the application meant to withhold                                           |
| drop Usher's filter when the application has one               | serves protected content unenforced                                                        |
| a switch that turns enforcement on                             | a switch has an off position, and no setting may turn enforcement off                      |

---

### A saved set's creator is a recorded state, and its identity never leaves the server

Without it, a suspended or misattributed save would read as anonymous and become reachable by
everyone, each visitor's saved query would be shown to every reader, and a client could write
someone else's identifier in as a set's creator.

A set records how it was saved: by a confirmed principal, anonymously, or unattributed where the
application is not told who is asking. A suspended principal cannot save one. No reader is served a
set's creator, the creator included, in any deployment. An anonymous set is reached only by naming
it. Decided; who reaches which is in [adapter-integration.md](adapter-integration.md).

| Alternative                                           | Why not                                                                                                          |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| anonymous read from a missing creator                 | a suspended or misattributed save would read as anonymous and become reachable by everyone                       |
| list anonymous sets to every reader                   | anyone could write into a list shown to every reader, and each visitor's saved query would be shown to all       |
| cap anonymous saves                                   | no cap holds reliably against saves made without signing in, so anonymous sets expire and are cleaned up instead |
| serve the creator's id to the creator                 | nothing needs it, and a client-sent value would read as verified                                                 |
| serve a client-sent creator where nothing verifies it | any client can write any value there, including someone else's identifier                                        |

---

### A saved set is reached as a record is: by its owners, or through a base grant where it has none

Without it, holding a set's identifier would stand in for a grant, so an owner's set would be only
as private as its identifier is secret, and naming a set could confirm that it exists.

A saved set is an artifact, and it is reached the way a record is. An owned set, like a categorized
record, is reached by its owners and by whoever they share it with. A set with no owner, saved
anonymously or unattributed, is reached as an unmarked record is, through a base grant the instance
sets: everyone, anyone signed in, or no one. The base grant governs reaching an unowned set by naming
it. Whether unowned sets are listed is a separate setting of the instance, defaulting to what the
earlier decision set: unattributed sets listed, anonymous sets listed to no one. A set the reader
cannot reach answers exactly as a missing one, in the listing and in every filter naming it, so
naming a set never confirms that it exists. Every read still narrows a set's records to the reader's
own access, so reaching a set never reaches a record. Saving a set needs `artifact.create` on the
resources it draws on, so whether anonymous principals may save sets is whether the anonymous
baseline confers it. Decided, tightening the defaults decided in § A saved set's creator is a recorded state, and its identity never leaves the server; how a set is
shared, and where that is recorded, are open in the roadmap.

| Alternative                                                     | Why not                                                                                                                                                   |
| --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| reach an owned set by naming it                                 | holding a set's identifier would stand in for a grant, so access to it would rest on the identifier staying secret                                        |
| refuse a set in filters but serve it when named                 | the listing and the filters would disagree about the same set                                                                                             |
| one base grant governing both reaching and listing unowned sets | anyone not signed in could write into a list every grantee reads, and each visitor's saved search would be shown to all, as the creator decision rejected |
| a flag of its own for anonymous saving                          | a setting outside the capability model, when `artifact.create` in the anonymous baseline already says it                                                  |

### An unowned set's saved query goes only to a reader reaching every record it lists

Without it, a set with no owner would hold its saved query to a looser rule than the records it
lists.

A principal's set serves its saved query to its creator alone, whatever the creator's grants reach
now. A set with no owner, saved anonymously or unattributed, serves its saved query only to a reader
whose grants reach every record listed in the set, judged by the same check that narrows its records;
any other reader who reaches the set is given its records narrowed and no query. A set saved before
sets recorded how they were saved is unattributed, so this rule covers it. Decided,
tightening the rule in [adapter-integration.md](adapter-integration.md) that served an unowned set's
query to whoever reaches the set.

| Alternative                                                       | Why not                                                                                           |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| serve an unowned set's query to whoever reaches the set           | reaching a set never reaches a record, so its query is held to the records it lists               |
| withhold a set's query from its own creator when reach is partial | the query is the creator's own, and withholding it from them protects nothing                     |
| serve a partly reached reader a query rewritten to their records  | a rewritten query is one nobody saved, and the reader already reads the set narrowed to their own |

### A saved set records the resources it drew on, used on the server alone

Without it, which resources a set drew on when it was saved would be lost, since that state cannot
be reconstructed afterwards.

A saved set records the resources its records held when it was saved, and each category of each
resource that its records fell in, written as the resource's externalId, a colon and the category's
scoped name, such as `HEART_STUDY:global.controlled`, since a grant names a resource and categories
on it. The record is used on the server alone, as the creator's identity is: no reader is served it,
the creator included, and no client filters, sorts or aggregates on it. No read consults it, since
every read narrows a set's records to the reader's own access. It is kept for audit and incident
response, and so that a set feeding something that cannot be narrowed per reader carries the
provenance the ceiling asks for, per § A self-scoping predicate is not an access decision. A set
saved before the record existed has none, and no migration recovers it. Recording depends on the
application's host naming the field that holds each record's resource, not on who is asking, so an
anonymous save records too, and an application whose host names none records nothing. Decided; categories added by the developer.

| Alternative                                                       | Why not                                                                                      |
| ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| gate reading a set by its provenance, as other artifacts are read | a set's records can be narrowed per reader, which is exact where that gate is all or nothing |
| record no provenance on sets                                      | save-time state cannot be reconstructed, so audits and any later widening would lack it      |
| serve the record to the set's creator                             | nothing a reader does needs it                                                               |

### Whoever may read a category may make sets from it

Without it, a grant at any seeded role confers no `artifact.create`, so under enforcement no reader
can save a set from what their grant lets them read.

Whoever can read data in a category can, by default, create sets from it, since sets are how they
will later share access. So the seeded roles that read, `viewer`, `editor` and `curator`, carry
`artifact.create` beside `read`. `submitter` reads nothing and does not, and the control plane's
roles are unchanged. Sharing a set still reaches none of its records, since each person reaches them
through their own grants, and saving one needs `artifact.create` on everything it draws on, so a
reader saves only from what a grant lets them read; reading through a grant rule alone lets a person
read without saving. Migration 0018 adds it to the seeded roles already in a store, and a store no
start has seeded gets it with them at its first start. A grant confers only what its holder
accepted, so a holder of an existing grant takes it on by answering that grant again. Ruled by the
developer.

---

### A client compares against exported values, and no header names the layer that answered

This defends nothing: it keeps a client application's developers comparing against the values the
Bridge sends rather than a second copy of them, and a header naming the answering layer would point
them at the Bridge when the application refused a suspended principal's read.

`@overture-stack/usher-types` exports the suspended header's name and value and the challenge's
error values, so a client and the Bridge compare against one source. Statuses and `Retry-After` are
standard HTTP and are not exported. Decided; what a client does with each answer is in
[client-integration.md](client-integration.md).

| Alternative                                   | Why not                                                                                                                                 |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| a marker header naming the answering layer    | the application, not the Bridge, refuses a suspended principal's grant-only read, so the marker would mislead in the case it exists for |
| export the statuses and `Retry-After` seconds | HTTP already fixes them, and a constant would be a second source for the same value                                                     |

---

### A denial is named at catalogue level, and never at record level

Without it, a denial message or a narrowing notice becomes an existence oracle, telling someone
without access whether records with a rare attribute exist, at the expense of the people those
records describe; and a former holder would learn from an error that their grant was withdrawn
before anyone chose to tell them.

A `deny` result asserts that the data layer is not queried. What the person making the request is
told is a separate question, and the answer is whatever cannot be turned into an existence oracle:
a response that differs depending on whether something the principal may not see exists.

**Decision: each deny reason maps to one fixed message, and nothing finer than a catalogue is ever
named.**

| Reason               | What the person is told                                                                                         |
| -------------------- | --------------------------------------------------------------------------------------------------------------- |
| `no-grants`          | "You have no access to this catalogue."                                                                         |
| `unknown-resource`   | "The server could not apply its access control because of a problem in its configuration, not in this request." |
| `unmapped-category`  | "The server could not apply its access control because of a problem in its configuration, not in this request." |
| `rendering-mismatch` | "The server could not apply its access control because of a problem in its configuration, not in this request." |
| `filter-limit`       | "Your access is more than this catalogue's filter can express, so its records were not served."                 |

**Never held and withdrawn give the same text.** Whether access was never granted or has been
revoked is the audit trail's distinction, never the response's. Telling them apart in the response
would tell a former holder that their grant has been taken away, before anyone has chosen to tell
them.

**`unknown-resource`, `unmapped-category` and `rendering-mismatch` are the operator's mistake or the
system's, not the person's.** So their message says the problem is in the server's configuration and
gives no detail of it. The detail goes to the log event, where an operator can act on it.
`filter-limit` is neither the person's mistake nor a fault: their grants are more than one filter can
carry, which the message says without counting them.

**The message is safe only while the catalogue is already visible to the principal.** Today every
catalogue is listed to everyone, through discovery and introspection, so naming a denial confirms
nothing that was not already known. If catalogues are ever listed per principal, a deny on a
catalogue hidden from that principal must answer exactly as a nonexistent catalogue does, or the
message confirms that the hidden one exists. Pin this coupling with a test now, so that changing
the listings breaks something visible.

**Partial access carries no message and no count.** When a filter narrows a result, nothing says
how much was removed. A notice that access control is in effect is allowed only if it is
unconditional: shown on every catalogue where access control applies, whether or not anything was
withheld from this result.

- A notice that appears only when narrowing removed something is an existence oracle. A query on a
  rare attribute, combined with whether the notice appears, tells the person that matching records
  exist.
- A notice derived from "this catalogue holds resources you do not" reveals that those resources
  exist.

An unconditional notice carries no information, which is what makes it safe. Counts and facets are
computed within the filter, and no response anywhere says how many records were hidden.

**How it reaches the application.** The adapter hands the application the deny as a distinct
value, alongside its reason, and the application answers with the reason's text. Any path that
still has to compose a filter uses `matchNothing`, so a skipped message path still matches no
records.

---

### Adapter enforcement over gateway/proxy enforcement

Without it, enforcement at a gateway could only allow or block a whole request, so a researcher
permitted some of a resource's records would be served all of them or none.

A gateway (API proxy, sidecar) can allow or block requests. It cannot reshape queries. Usher's
enforcement model requires query shaping: the adapter must inject grant-based predicates into every
data query before it reaches the data layer. A gateway operating at the HTTP level cannot do this
for GraphQL, SQON, or other structured query formats without deep protocol awareness.

Adapter enforcement runs inside the application and has access to the query structure before it is
serialized and sent. The adapter shapes the query; the data layer receives a pre-filtered request.

**Tradeoffs accepted.** Every application that serves protected data must implement an adapter.
Enforcement is distributed rather than centralized. An application that skips the adapter has no
enforcement: there is no backstop at the network layer.

---

### Token lifetime never bounds how long an operation may take

Without it, a token lengthened so a submitter's long upload survives would give every principal, for
reads as well as writes, that long a window after revocation, as EGO's three-hour tokens did.

**The precedent is in the system being replaced.** EGO's access tokens last three hours. The reason
is that submitters run large uploads, which outlive a short token and fail partway. Lengthening the
token stopped the failures. It also handed every principal and every operation a three-hour
revocation window, not just uploads.

**The error was scope, not duration.** What got lengthened authorized everything permitted to a
principal, platform-wide, for reads as well as writes. It was lengthened so that one long write
would survive. Scope and duration trade against each other: a credential may be broad, or
long-lived, but broad and long-lived is the worst of the four. Nobody extended the narrow,
long-lived permission actually needed for upload.

**This design does not permit lengthening a credential to fit an operation.** The Usher token lifetime bounds credential exposure. It
is never adjusted for how long an operation takes. Where an operation cannot finish inside it, the
operation changes.

**Most of the exposure is absent here by accident of shape.** A principal never holds a grants
token; the Bridge fetches it and caches it. So its expiry aborts nothing. The Bridge re-exchanges,
and the Controller re-evaluates current policy when it does. Re-evaluating on every exchange is
what the whole revocation design rests on.

**One exposure does remain.** A principal's own identity token sits in a client for the duration of an
operation. Any upload step needing a valid one can still fail partway. The problem moves; it does
not vanish.

**What that requires, as a constraint rather than a design.** A long-running operation is authorized
as an operation, with a scope naming what it may touch. It is revocable in its own right, so a
withdrawal reaches work in flight rather than waiting for a credential to lapse. That is better than
parity: today an upload in progress cannot be stopped short of three hours.

**Upload is a third enforcement path, and duration is what distinguishes it.** Searching is
instantaneous. Downloading is short. Only submission runs long enough for a credential to expire
underneath it. See the long-running operation item in [../roadmap.md](../roadmap.md).

---

### Push revocation over pure TTL

A short token TTL limits the staleness window but requires frequent token refreshes and adds
round-trip latency. A long TTL reduces round-trips but widens the window where a revoked grant is
still honoured.

Usher uses a push revocation channel, Server-Sent Events beside a poll that always runs: Bridges
subscribe and receive notification when grants change. Only a poll answered within its deadline
proves the channel live, which bounds an attacker who delays notices rather than dropping them (decided; the rule is in [security-workflow.md § Revocation channel integrity and fail-secure behaviour](security-workflow.md#revocation-channel-integrity-and-fail-secure-behaviour)). Cached tokens are invalidated on notification rather than
on expiry. The TTL is a backstop, not the primary revocation mechanism. This is about revocation
specifically: a grant reaching a date it always carried is handled by the token's own `exp`, since
nothing needs announcing when both sides knew the date at issuance.

**Tradeoffs accepted.** Adapters must maintain a persistent connection to the revocation channel.
If the channel is disrupted, the adapter cannot know whether its cached grants are still valid.
For the mechanism (push + poll, multi-instance propagation), see
[security-workflow.md § Emergency access revocation](security-workflow.md#emergency-access-revocation).

---

### Fail-secure when the revocation channel is unavailable

If a revoked grant notification is never delivered, the adapter would continue honouring access that
has been withdrawn. An adversary who can silence the revocation channel would preserve stale access
indefinitely with pure TTL fallback.

When the revocation channel is unavailable beyond the configured grace period, the Bridge suspends
every granted permission until connectivity is restored: anything a grant alone could answer gets 503
(service unavailable), while the open tier, which needs no grant, is still served. An adversary who
silences the channel gains no access; they only cause a service disruption.

**Superseded in mechanism, not in principle: the open tier settles what it can.** Past the grace
period the Bridge renders each signed-in principal from the last anonymous payload, marked
suspended, and the application answers 503 only to what the open tier cannot settle: an export, a
fetch only a grant could answer, or a write. Decided in § A suspended principal is
answered by what the open tier can settle.

**Tradeoffs accepted.** A revocation channel outage becomes a data access outage. This is the
correct behaviour for a system handling sensitive or health-adjacent data, and is a deliberate
design choice rather than an oversight. For the failure behaviour and grace period design, see
[security-workflow.md § Revocation channel integrity](security-workflow.md#revocation-channel-integrity-and-fail-secure-behaviour).

---

### A release that cannot honour a recorded restriction does not serve

**The threat.** A rollback moves the Controller back to an older release and leaves the schema as the
newer release left it, since migrations go forward only. Where the newer release added a kind of
restriction, the older release never reads where it is recorded, and every restriction of that kind
is lifted with nothing to show it:

1. Release 2 adds suspensions: a table, the check that reads it, and the action that writes it.
2. An administrator suspends a compromised account, and its exchanges are refused.
3. Release 2 has an unrelated defect, and operators roll back to release 1.
4. Release 1 never reads the suspensions table, so the account's exchanges succeed again.

**Decision: a Controller holding a database with a migration it does not know, which
records a restriction, refuses to serve.**

- **A migration says whether it records a restriction.** A migration whose table or column records
  anything an older release would ignore at the cost of access, a sign-out or a suspension among
  them, declares so, with one sentence saying what an older release would stop enforcing. The
  declarations live in a list beside the migrations rather than in their files, since a released
  migration's file never changes and the first releases predate the declarations; a test holds the
  list complete. A released migration's declaration is fixed as its file is. The runner records each
  declaration with its migration's row, filling in rows applied before declarations existed, and
  refuses a list whose declaration for an applied migration differs from the one recorded. Review of
  each migration checks its declaration as it checks the rest.
- **The Controller checks at start and at readiness.** A Controller finding such a migration outside
  its own list refuses to start, and one already running stops reporting ready, so an older release
  stops taking exchanges as soon as a newer release's migration recording a restriction is applied.
  Each logs the migrations it does not know, with their sentences. An upgrade across such a
  migration leaves no instance serving from the moment the migration is applied until the newer
  instances are ready, so the deployment pipeline applies the migration and moves the Controller in
  one step to keep that short, and the downtime is scheduled and announced, through the portals'
  banners among other ways. Fail-secure accepts it.
- **A rollback across such a migration is refused, so a defective release is fixed forward.**
- **A forced rollback is the exception, for a release that must not be fixed forward**, a
  compromised release among them. An operator runs the forced-rollback command once, the way the
  schema migration command is run, from the image of the release being returned to and never from
  the release being left, naming that release by its newest migration and giving a reference to
  where the incident is recorded. It needs no particular pipeline, and docs/deployment.md gives its
  procedure for any platform. The reference is never a description of the incident, since the
  arguments a deployment passes, through a pipeline's parameters or an infrastructure repository,
  are usually readable more widely than the incident's own record. The command runs before the Controller moves, and changes only what the database records:
  the schema stays as it is, and so does the schema migration Job's version. It is recorded at
  `critical` in the audit log with each migration it sets aside and its sentence, so the trail says
  what stopped being enforced and where to read why. The Controller's own database role cannot write
  a forced rollback, so forcing one takes the same access as deploying a release. A forced rollback
  lasts until a release that knows every applied migration starts again, which ends it through a
  function able only to end the forced rollback in force, and records that.

**The check ships in the first release.** A release without it ignores every declaration, and no
check can be added to a release already shipped. A release cut before the declarations exist checks
more strictly: it refuses to start, and stops reporting ready, on a database recording any migration
it does not know, whatever that migration declares. It carries no forced-rollback command, so a
return to it is refused outright and its problems are fixed forward. Later releases narrow the check
to migrations declaring a restriction.

**What it leaves as it was.** A migration removing anything still ships one release after the code
stops reading it, per [schema.md](schema.md) § Decide G. A rollback moves the Controller alone,
without its migration step, so the runner keeps refusing a record ahead of its own release.

---

### Usher is data-agnostic

Without it, adopting Usher would mean rewriting the data it protects, and grants written into the
records would hold each decision in a second place with nothing binding the two, so the index could
disagree with a grant that had changed. That cost would fall on an instance's operators
and on whoever's access had been narrowed.

Usher does not know the schema of the data it protects. It does not query the data store, rewrite
its records, or write to any data table. It holds grants (user, resource, category) and issues
Usher tokens. What those categories mean in terms of actual records or fields is
application-specific configuration that lives in the adapter.

This allows Usher to be adopted without modifying the data being protected, and removed without
leaving data artifacts. It also keeps Usher generic across data formats (relational, document,
search index) without needing format-specific logic.

**What this forecloses, and the rule it yields.** Enforcement filters on fields already carried by the data, and Usher never causes a field to be written. Which field a category's condition reads is the instance's choice (developer): a fact about the record, such as its study or data type, or a classification the instance keeps on it, such as "controlled", whether it arrives with the data or is filled in at submission. Either way the field says which records a category covers, never who may read them.

**Enforcement never reads a field holding a grant**, such as a list of the people or groups who may
read a record. That field would hold a decision in two places at once with no invariant binding
them, outside Usher's revocation and audit, and would make the search index an unowned authorization
store. Every grant stays in Usher.

Two consequences. A grant change alters no indexed field, so the index cannot disagree with a
decision it does not hold. A record's own fields, a classification included, change only with the
data, and the index holds the old value until it is reindexed: that case is open in
[to-discuss.md](to-discuss.md) § Adapter contract. And a distinction the data does not make cannot be
enforced, which turns "does the data already distinguish this?" into a question to settle before any
new category is promised rather than after.

**Tradeoffs accepted.** Usher cannot validate that a category or resource name corresponds to
anything real in the data layer. Misconfigured grants (referencing a nonexistent category) are
silent. Validation is the responsibility of the management UI and the adapter configuration.

---

### Sharing at study level needs no snapshot machinery

This defends nothing: it spares Usher's developers point-in-time snapshot machinery that study-level
sharing never needs, since the grant already records which resource was shared and when, and covers
records added later as intended.

The unit of sharing is a study, meaning all records in it including future ones, so the "dataset
definition" captured by a share is simply the study identifier. A category grant scoped to that
resource is the snapshot: it records which resource was shared and when.

**Scope note.** Capturing a dataset definition at share time was a requirement in an earlier draft
of the iMS UAC business requirements and now sits under that document's out-of-scope list. The
decision below stands on its own terms, since study-level sharing is the model regardless, but it
is no longer answering a live requirement. See `.dev/docs/brd-traceability.md`.

No point-in-time record snapshot is needed for MVP. The grant IS the dataset definition. Future
records added to the study are automatically covered by the existing grant, which is the intended
behaviour for study-level access.

**What is deferred.** If a future requirement calls for sharing a filtered subset of records at a
point in time (a SQON-defined cohort rather than a whole study), the grant would need to carry a
SQON filter expression capturing the filter state at share time. This is the post-MVP SQON-scoped
grants extension and is explicitly out of scope for the initial implementation.

---

### Accept/decline invitation flow is the default; auto-accept is configurable

Without it, a researcher could be made to hold access to health data, with the legal and ethical
obligations it carries in many jurisdictions, without ever deciding to accept it.

When a grant is created for a registered user, the default behaviour is that it reaches nothing until
its recipient answers: they must explicitly accept data-sharing responsibility before the grant
appears in their Usher token. No decision is not an acceptance. The grant itself carries no state
saying so, because the answer is a row in `grant_decisions` rather than a column here, and its
absence is what the token calculation reads.

The reasoning: researchers may not want to hold responsibility over data they did not request, and
accepting access to health data carries legal and ethical obligations in many jurisdictions. Silent
activation removes the grantee's ability to make an informed decision.

A configurable `auto-accept` flag (name TBD) bypasses the acceptance step for instances where
it is not operationally appropriate (machine-to-machine sharing, internal pipelines, or any case
where all parties are institutional accounts rather than individual researchers). The flag is off
by default across all instances.

Access offered to an unregistered email address is an `invitations` row rather than a grant, and it
remains unclaimed until the signed-in person whose account holds that address, verified, claims it,
an explicit act through the portal and never automatic at registration. The claim turns the invitation
into a grant under their subject at the identity provider, unanswered, and it follows the ordinary
path from there. The
two are different tables rather than two states of one thing, which is what keeps an unclaimed offer
out of every query that reads grants.

**Tradeoffs accepted.** The acceptance step adds friction to the sharing workflow. This is
intentional: the friction is the point. Instances that cannot tolerate it have the auto-accept
option; instances handling PHI should leave auto-accept off.

---

### EGO is replaced, not integrated

Running both would double what can fail and leave operators keeping two grant models in step
indefinitely. The import rule defends each resource's owner: without it, an administrator, or anyone
holding their session, could grant themselves every study in one run, recorded at `info` and outside
the grant-rate alert.

Usher is the full replacement for EGO (Overture's previous authorization service). The
integration strategy considered (running Usher alongside EGO and having both manage grants)
is not adopted. EGO uses a different data model (groups and policies) that does not align cleanly with
Usher's resource/role/category-grant model; maintaining both simultaneously doubles what can
fail and creates policy synchronization risk with no long-term benefit.

The replacement strategy: enumerate EGO's `STUDY-*` groups, map each to an Usher resource, and
map EGO group memberships to Usher `grants` rows. The studies management service (which orchestrated
EGO) is retired; its operations become Usher admin API calls. Backend services in iMS that
currently call EGO's authorization endpoints are updated to use Usher's Bridge and token exchange.

**Tradeoffs accepted.** A full replacement requires an import and a coordinated cutover
for iMS backend services. This is harder than an incremental integration but avoids indefinite
operational complexity from running two authorization systems.

**An import run writes no grant naming the administrator running it, and every real run is
recorded at `warning`.** A run writes grants in bulk from an export the administrator supplies, so
without this rule an administrator, or anyone holding their session, could write themselves access
to every study in one request, recorded at `info` and outside the grant-rate alert. A membership
naming the administrator running the run is refused as the standard grant endpoint refuses
self-targeting: it is never written, the run's answer lists it, and the administrator reaches that
resource through the self-grant flow in [admin-model.md](admin-model.md). A run while the
import's settings are missing is refused, so removing them switches the run off. Decided.

---

### The identity provider's subject identifies a principal; email for access invitations only

Usher identifies a principal to other services by the identity provider's subject (the `sub` claim
from the OIDC token), stored with the provider that issued it. Audit records and all API interactions
involving registered users carry the subject. Inside Usher, `grants`, `grant_decisions` and every
other reference use Usher's own `users.id`, which never leaves Usher. Email addresses are not used as
identifiers in any active grant record.

**The subject is stored with its issuer, and the two are unique together.** A subject is unique only
within the provider that issued it. Once a second provider is supported, two people can hold the same
subject, and a table keyed by the subject alone would hand one of them the other's grants. The
issuer is stored from the first release, when there is one provider, so that the second one needs no
migration; the token and audit events gain the issuer at that point, which is a payload version
change.

The reasoning: user IDs are opaque identifiers with no intrinsic meaning. An email address
leaked in a token or log exposure reveals PII; a Keycloak UUID reveals nothing without access to
the IdP. Email addresses can also change; principal IDs are stable for the lifetime of the account.

Email is used in exactly one place: the `invitations` entity, where a grant has been sent to
an address that belongs to a user who has not yet registered. Once the user registers, the invitation
is claimed, the pending grant is tied to their account, and the email reference is discarded.

Any portal or consumer-facing feature that needs to display a user's name or email (for example,
a "shared with me" listing) resolves that information via the Keycloak admin API at the portal
layer, not by storing email in Usher's policy tables.

**Tradeoffs accepted.** The portal layer bears responsibility for email-to-ID resolution and
display. This is a deliberate separation: Usher is an access enforcement system, not a directory.

---

### The baseline is instance configuration, not a role, and it may be empty

This defends nothing: calling the baseline a role sends a developer or administrator looking for a
role row that cannot exist, since an unauthenticated request has no holder, and the synthetic role
it replaces filled tokens with a value held by nobody.

Superseded in part by [Every record is placed at a level, and an unplaced one is staged](#every-record-is-placed-at-a-level-and-an-unplaced-one-is-staged).

An instance configures a **baseline** whose grants are the floor for every principal, applied
whether or not a principal is authenticated. Open access is what the baseline ordinarily grants, and
an authenticated principal's grants are this baseline together with their own rather than an
alternative to it.

**It cannot be a role, and the reason is structural rather than stylistic.** A role attaches to a
holder, every holder is a user or a group, and an unauthenticated request has no `sub` at all. There
is no row to assign anything to. So the schema defining roles cannot hold what a name of the form
"anonymous role" describes, and a reader who goes looking for the row will not find one. The
baseline is a configuration value read by the token calculation, and what it produces looks like
grants because it emits ordinary grant entries.

**A name has now been invented for that gap twice.** The synthetic `public` role was
retired for filling a token field with a value held by nobody. `anonymous role` fills no field and is
not synthetic in that sense, so the objection to `public` does not reach it. It went wrong on the
other axis: it called the configuration a role.

**It may grant nothing.** The baseline is the rule behind a resource's open setting: it gives every
principal the `unmarked` grant on each resource whose unmarked records are open. Where it grants
nothing, a resource set to open is reached by nobody through it, signed in or not. Registration gating
is the registered setting and the signed-in rule, not an empty baseline, so an empty baseline no
longer makes open data require registration. See "Records not covered by any category are `unmarked`" below.

**By default it grants `read` on `unmarked`**, which expands to `count`, `view` and `export`, so
anyone can count, see and download an open resource's unmarked records. The signed-in rule defaults
the same way for a resource set to registered. An instance may narrow either in configuration, for
example to `count` and `view` where open should mean browsing without download.

This also removes the synthetic `public` role. It existed to label open-tier grants in anonymous
tokens, and described itself in prose as a minimum read permission because there was no field to put
one in. Under the baseline there is nothing synthetic left: an anonymous token carries ordinary
grants that happen to have come from the baseline, and holding no grants stays the distinct state it
already was.

---

### Who holds a grant can follow a rule, and the Controller evaluates it

Without it, a rule over an attribute a person can edit would let them grant themselves access, the
same rule evaluated in each Bridge would drift between applications, and an auditor could not say
who could reach what, and when, since a rule's grant has no row.

Superseded in part by [Every record is placed at a level, and an unplaced one is staged](#every-record-is-placed-at-a-level-and-an-unplaced-one-is-staged).

**Some grants are conferred by a rule rather than recorded one per holder.** The baseline is the
first: it gives every principal the `unmarked` grant on each resource whose unmarked records are
open. The second, in the first release, gives every signed-in user the `unmarked` grant on each
resource whose unmarked records are registered, which is what the Registered tier needs: data reachable by anyone signed in without an approval, beside data reachable by an anonymous visitor. Without it a signed-in user holding no grants receives the
same token as an anonymous one, and registration can gate open data only for a whole instance.

**A service account holds the baseline and its own grants, never the signed-in rule's.** The rule
confers on users alone: a service account reaches only what it is registered and granted. Decided.

**A rule decides who holds a grant, never which records a category covers.** Neither open nor
registered is a category: both are settings of a resource's `unmarked` records, and the rule is what
reaches them. A setting applies to a whole resource's unmarked records, since a field separating
tiers among them would be a category's condition, and the records it selects would no longer be
unmarked. No record
belongs to two categories through it, so the rule needs no both-grants check.

**The Controller evaluates rules at the exchange, and no Bridge does.** The Controller already
verifies the identity provider's token and computes the grants there, so a rule hands the Bridge an
ordinary grant and the Bridge needs no change. Evaluated in Bridges, the same rule would live in
every application and drift between them, and a single decision point exists to prevent exactly that.

**A rule reads only what the identity provider verifies.** "Signed in" needs nothing but a valid
token. A later rule over a person's attributes may read only claims verified by the provider or
managed by an administrator, never one editable by the person, since a rule over an editable
attribute lets the person grant themselves access. The connector declares which claims qualify.

**A rule's result is recorded at each exchange.** A grant conferred by a rule has no grant row, so the
exchange records which rules applied, or the audit trail cannot say who could reach what, and when. A
change to a person's attributes is not a grant change and is not announced, so the token's lifetime
bounds how long an old answer holds.

Rules beyond these two, and conditions bounded in time such as embargo, are recorded as research in
[conditions beyond the data](../docs/atlas/roadmap/conditions-beyond-the-data.md).

---

### Category grants are a list of independent grants, and resource names are never manufactured

Without it, separately governed data, such as an Indigenous community's, would be split off under a
manufactured resource name that no field in the data holds, so a grant on it could select nothing,
and that data would live as a label inside someone else's study rather than with a custodian of its
own.

A resource's entry in the token is a list of grants, each naming one category and the permissions
held on it. Each entry corresponds to one row in the grant store and one act of granting, and
holding several means holding several grants.

    "STUDY_A": { "global.unmarked":       { "record": ["view", "update"] },
                 "global.controlled": { "record": ["view"] } }

**Every permission is category-scoped, and open content is a category, `unmarked`.** There is no
separate resource-level permission list and no resource-wide default outside the category system,
because a resource-wide default is what the superseded subtractive model required. A detached
permission list would have reintroduced it, and was rejected for that reason rather than for shape.
It also could not express a real tier difference: an anonymous principal holding `view` on
`unmarked` where a registered one holds `view` and `download`, same resource, same category.

**No role name and no ownership travel in the token.** A role is how access is authored; the
Controller resolves it to permissions at issuance, so no adapter learns what an instance means by
`viewer`. Ownership is a management permission enforced by Usher's own API, so an enforcement
payload has no use for it. An owner's reach to its resource's staged records travels as an ordinary
`unmarked` entry, which says nothing about who owns the resource.

**There is no empty-list case, and categories are therefore not optional.** Any access to a resource
means holding at least one grant on it, so an empty list would mean what absence already means. The
accepted cost is that a resource carrying no categories is ungrantable, since a grant would have
nothing to name.

**Rejected: encoding a category into the resource name.** Manufacturing `STUDY_A_CONTROLLED` and
`STUDY_A_INDIGENOUS` as separate resource names was floated as the route to separately grantable
segments. It is wrong twice over. Role-and-attribute hybrids exist to avoid exactly this
duplication, and here it reappears on the resource axis instead of the role axis, growing
combinatorially with the number of categories. And it does not work: no field in the data holds the
value `STUDY_A_CONTROLLED`, so a positive containment on the resource field cannot select it.
Splitting a resource is only enforceable along an axis already expressed in the data, and categories
are not one.

**What the split requirement actually means.** Where data is separately governed, it becomes its own
resource with its own identifier in the instance's data, decided at registration. Two studies, not
one study with a manufactured suffix. That is enforceable, and community governance would want that
outcome anyway, since separately governed data gets its own custodian rather than
living as a label inside someone else's study.

**What the list shape does not change.** A category is a clause in the filter, paired with the
resource's, so the list shape is what the emitted filter is built from rather than metadata sitting
beside it. A record answering to two categories at once needs no per-record category field: since
categories became conditions, it matches both.

---

### The Bridge emits SQON; adapters translate it into their own enforcement

Without it, every application would construct its own predicate, and construction is where every
fail-open defect in this design has been found; the rule moves that risk off the custodians whose
records would leak and onto an application's developers as mechanical translation.

The Bridge builds the predicate, so every application must be able to receive it in one form. That
form is SQON, the shared Overture query language, and the consequence is accepted rather than avoided:
**an application whose enforcement is not SQON-shaped has to translate.**

How that cost falls:

| Application                                    | Translation                                                                                                                       |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| The search application                         | None. It consumes SQON natively                                                                                                   |
| A metadata service filtering a listing         | Real but small for the MVP predicate, a positive containment on one field, which any store expresses                              |
| A file-transfer service authorizing one object | None, because it receives no predicate. It asks whether the principal holds a grant on the object's resource and category instead |
| A schema service                               | None. It filters no records                                                                                                       |

So the burden concentrates on applications that both narrow and do not already speak SQON, and for the
MVP predicate that burden is a `WHERE ... IN (...)`. It grows only for predicates that are not
backend-neutral, and the one such predicate identified so far is specific to the search application
anyway.

**Why accept it.** The alternative distributes predicate _construction_ instead of predicate
_translation_, and construction is where every fail-open defect in this design has been found while
translation has produced none. Translating a predicate is mechanical; constructing one is not.
Pushing the mechanical work outward to keep construction central is the deliberate trade.

---

### The adapter supplies the field name, and the Bridge builds the predicate

Without it, each adapter would build its own predicate, reimplementing once per application the
class of defect behind every fail-open finding so far, and letting enforcement drift between
applications serving the same data.

**Being told a field name for one query is not holding schema knowledge.** One Bridge serves an
application, an application serves several catalogues, and the resource field name differs between
them, so it cannot be resolved once at startup. The adapter passes the Bridge a map of catalogue to
field name and receives a map of catalogue to enforcement, since catalogue-level denial already
makes the answer differ by catalogue. The Bridge is never provisioned with an instance's schema and
never kept in step with one, which is what excluding schema knowledge from it protects.

**The deciding reason is where fail-open defects concentrate.** Every enforcement defect recorded in
this design is a predicate-construction defect: denial expressed as a negation instead of
`matchNothing`, an empty `in` read as no constraint, a containment expression double-negating into a
test for any element rather than every element on a flat field, and a filter composing disjunctively
on the aggregation path. None is a compilation defect. Had each adapter built its own predicate from
resource names, that whole class would be reimplemented once per adapter, and drift between
applications is what the shared Bridge exists to prevent.

**It trusts the adapter with strictly less**, since supplying one field name is a smaller surface
than constructing a predicate, and a wrong field name is checkable at startup beside the
mapping-shape check. **And the conformance corpus tests one implementation** rather than one per
adapter. The cost is one input on the Bridge interface, and an adapter obligation to supply it
correctly.

**This governs the narrowing arm only.** The enforcement result is a union of deny, narrow and
allow, and only narrow carries a predicate:

| Application | Operation                                          | Predicate?                                           |
| ----------- | -------------------------------------------------- | ---------------------------------------------------- |
| Arranger    | Filter a search                                    | Yes, in the query language natively                  |
| SONG        | Filter a metadata listing                          | In principle, if the predicate stays backend-neutral |
| Score       | Authorize one object fetch by identifier           | No. Deny or allow only                               |
| Lectern     | Schema and dictionary service, no record filtering | No                                                   |

**A service fetching one object by identifier needs a third interface shape**: a question in Usher's
own vocabulary, whether this principal holds a grant on category C of resource R, with the adapter
resolving its identifier to that pair first. The adapter contract carries it deliberately rather
than treating every application as a filtering one.

**The post-MVP predicate is not neutral.** The MVP predicate is a single positive containment on a
field, which compiles as readily to a relational filter as to a search-engine one. Record-level
narrowing is `not` of `not-in`, whose correctness depends on the field being mapped `nested`, and on
a flat field it silently degrades to an existential match in the permissive direction. That is a
search-engine mapping concept rather than a property of the query language, so record-level
narrowing as specified belongs to the search application rather than to the platform. Where a
predicate's meaning depends on the backend, that reasoning belongs in the one component that can
vary or refuse on a declared capability.

### The Bridge's filters carry no empty group, no empty exclusion and no pivot

An empty group or an empty exclusion in an access filter matches every document searched, so a
principal entitled to nothing would be shown every record in the catalogue, and the people whose
data sits behind a restriction would carry the exposure. These rules, and the check on both sides of
the wire, keep a defect in either the Bridge or Arranger failing closed.

What a SQON means is defined once, in Arranger's reference: an empty group adds no condition and so
matches every document searched, while an empty `in` matches nothing. See
[SQONs In Detail](https://github.com/overture-stack/arranger/blob/main/docs/reference/04-sqon-in-detail.md#filters-that-restrict-access).
The Bridge produces access filters, so it follows the rules for them there, and four stricter ones
of its own.

**Zero grants is a deny before any filter is built**, as "Holding no grants is a distinct state,
never an empty filter" sets out. Three cases reach it besides holding nothing at all, and each
produces a deny rather than a filter: every grant sits in other catalogues, which only a catalogue
that registered its resource list can tell; every grant names a category unmapped in this catalogue;
and a narrowing whose predicates all fall away during rendering.

**A list that could not be loaded is a deny, never an empty list.** An empty list is a statement
about the data, and a failed load is not. So the artifact provenance ceiling is left out only when
the configured resource list is present and every resource in it is held; an empty or unavailable
configured list denies.

**A set of values is one leaf's value list**, never a group of single-value leaves, so an empty set
keeps its meaning instead of becoming a group that matches everything.

**No exclusion has an empty value list, and no filter has a pivot.** Arranger accepts an empty
`not-in` as excluding nothing, so the rule is Usher's to keep, which `unmarked`'s form above does.
Usher's filters test single-valued fields, so they need no pivot, and until pivoted groups are
covered by their own conformance cases none is emitted. If Usher ever needs a pivoted filter, its
rules are settled before it is designed.

**The Bridge's output is checked before it leaves the Bridge.** The validator in
`@overture-stack/usher-types` refuses an empty group, every exclusion operator, a pivot, a null one
included, and every shape Arranger's guard refuses, and Arranger's guard checks again on arrival. So a defect on either side
fails closed, and neither side relies on the other.

**The validator is stricter than these rules, and every reader then sees the same node.** A node
carries only `op` and `content`, and a clause only `fieldName` and `value`, since a reader that looks
members up through inheritance and one that copies own members alone would otherwise see different
filters. A record key's narrowing is checked against the rendered-filter grammar, a structural parse
of the canonical shape in [the category decision](#a-category-is-a-condition-over-records-and-a-record-needs-every-category-it-matches):
an `and` of an `in` over the resources held, an optional `not` around an `in` over the known
resources not held, one `not` per category with a lacking list, and an optional `not` for the
unmarked records. Those resource lists, and the scoping of each resource category's test inside
the unmarked clause, are the only tests on the resource field.
Each condition inside follows the authored-condition grammar, and no clause holds `__missing__`. No
clause is a wildcard or its `filter` alias, and no other value holds a marker that Arranger reads as
an instruction: a `*` pattern or a `set_id:` reference. An empty `in` never appears inside a
narrowing, since a deny is the deny arm. Artifact narrowings keep the earlier rule: a `not` sits
only directly inside an `and` that also holds an `in`.

**After MVP, a grant carrying its own SQON is checked when it is written**, against the same rules,
so a grant that could only widen is never stored. The wildcard and `not` rules may need revisiting
then, since a grant's own filter may want what the Bridge's never does.

### The enforcement component is an adapter, and the Bridge ships from Usher's repository

This defends nothing. Without it, "plugin" would read as an extension of Usher rather than of an
application, and a Bridge kept with its first application or tied to Express would leave the
developers of the next application with a rewrite rather than a thin layer.

**Adapter rather than plugin.** An Usher plugin reads as something that extends Usher itself. Usher
may genuinely have such a thing one day, but it is not what is being built: the component extends an
application, applying the Bridge's enforcement result at that application's own hook. The identity
provider side, previously also called an adapter, is a connector, so each word faces one way.

**The Bridge's code lives in Usher's repository and is published from there**, and every adapter
imports it. It belongs with the protocol it implements rather than with the first application to use
it, and the conformance fixtures it has to satisfy sit beside it.

| Component            | Package                                  | Where it lives                                   |
| -------------------- | ---------------------------------------- | ------------------------------------------------ |
| the Bridge           | `@overture-stack/usher-bridge--express`  | `modules/bridge--express` in Usher's repository  |
| the Arranger adapter | `@overture-stack/arranger-usher-adapter` | `modules/usher-adapter` in Arranger's repository |

**The Bridge's logic does not depend on Express.** Token exchange, caching, the revocation channel
and dropping tokens live in a core that knows nothing of the web framework, and the Express layer
only wires that core into middleware and routes. A Bridge for another framework is then another thin
layer over the same core rather than a rewrite, and the Controller already follows that rule with
Fastify.

**Names in prose are the simple ones.** A package and its directory say more than the prose name,
here that the first Bridge serves Express applications and that the adapter belongs to both Arranger
and Usher, and the documents call them the Bridge and the Arranger adapter.

### Usher reuses the identity provider through the connector, and every reused feature has a fallback

An operator running an identity provider other than Keycloak would otherwise meet a missing feature
as an unexplained gap, and the people whose data Usher protects could lose confidentiality to it.
Every fallback either does the work in Usher or refuses, so another provider can cost features and
never confidentiality.

**Keycloak is the first identity provider, and what Usher takes from it goes through one
component.** The connector is already the only part of Usher that knows which provider it is talking
to. Each reused feature is listed there with whether it is a standard or Keycloak's own, and
with what Usher does against a provider that lacks it.

**No fallback widens access.** Where a provider lacks a feature, Usher either does the work itself
or refuses what depended on it, so supporting another provider can cost features and never
confidentiality. The list is in [admin-model.md](admin-model.md), under the connector design.

### An administrator's self-grant is approved by an owner or another administrator, unless nobody else could

A system administrator granting themselves a resource's data would otherwise reach it with nobody
who governs that data deciding, and the community whose data it is would have no say.

**Ruled by the developer.** Who approves a self-grant, `POST /admin/grants/self`:

1. A platform administrator who is also a counted owner of the resource is granted at once, as any
   owner's self-grant is.
2. A platform administrator who is not an owner of the resource asks, as a grant request, decided by
   a counted owner of the resource or by another platform administrator, never by the administrator
   who asked.
3. A counted owner who is not an administrator is granted at once.
4. The only live administrator, on a resource with no counted owner, is granted at once, since
   nobody else could approve it. A live administrator is one who has accepted, is not removed and is
   not revoked; a pending nomination does not count. Where another live administrator exists, or the
   resource has a counted owner, it stays a request. Its `grant.selfCreation` audit event carries
   `soleAdministrator: true`, so an audit can find these.

**The approvers are those who already govern the resource, or a peer.** A system administrator is
control-plane only, so a self-grant reaching data on a resource they do not own waits for that
resource's owner, who governs it, or for another administrator, so no administrator reaches data on
their word alone. An approver may never be the grantee. Approval by a custodian of a category carried
by the data is post-MVP work, with community custodianship itself.

**Every self-grant is recorded and limited in time, whoever approves it,** with a maximum
configurable per instance and 24 hours recommended. Adding custodians as approvers needs no
restructuring: it adds an approver to the same check, and the grant and its audit record keep their
shape.

**This is the one case where nobody else could approve**, so the self-grant is granted at once and
its event is marked `soleAdministrator`; that mark, found by an audit, is the control that remains.

**A resource with no counted owner keeps its grants as they are until one is assigned.** Existing
grants are untouched, and a system administrator assigns a new owner, who accepts the ownership
grant as anyone accepts a grant. Until then an administrator's self-grant on it is decided by
another administrator, or is granted at once under the fourth case when there is none. An
administrator's grant of a data-plane role to someone else on it is a request, `orphanedResource`,
decided by another administrator or by an owner the resource gains: without it, data whose owner
left is either unreachable or open to one administrator acting alone. Ruled by the developer.

**On a resource with a counted owner, an administrator issues only `submitter` and `owner` grants.**
Any other role is refused with `403` `administratorGrantsNoConsumerAccess`, whether the grant is
created or an existing one is extended or widened.

---

### A self-grant granted at once needs a recent step-up

A self-grant granted at once takes effect with nobody else deciding, so the person making it signs in
again at the stronger level.

**Ruled by the developer.** A self-grant granted at once, an owner's or the only live
administrator's, needs a sign-in at the realm's step-up level within the instance's
window, and so does a counted owner extending or widening a grant they hold. The Controller reads the
level from the management token's `acr` and the sign-in's time from its `auth_time`. An ordinary
sign-in never counts, and within the window one step-up serves every such request. Without one
the request is refused `401` `stepUpRequired`, with RFC 9470's
`WWW-Authenticate: Bearer error="insufficient_user_authentication"` naming the level as `acr_values`
and the window as `max_age`. A self-grant asked for as a request needs none, since someone else
decides it.

- **The check is judged last and before any write**, so a person signs in again only for a request
  nothing else refuses, and a refusal leaves nothing behind.
- **The level and the window are stored settings**, so every Controller instance judges alike. The
  level is fixed after the first run, since an administrator it governs could otherwise change it,
  and refuses an ordinary sign-in's level. The window runs from 1 second to an hour, 300 by default.
- **One judgement, `judgeStepUp`, takes the principal and the settings**, so another operation
  taking effect at once can require the same step-up without rework.

The rule is stated in [admin-model.md](admin-model.md) § Self-grant step-up authentication.

---

### Granting is one function, and the data's restrictions are the last gate

An administrator's broad authority to issue grants would otherwise be a route around what the data
itself requires, and the owners, custodians and communities who set those requirements would carry
it.

An administrator may grant permissions, to themselves or to anyone else. Permissions here means more
than reading data: assigning a role, making someone an owner, giving a permission. What an
administrator cannot do is bypass what the data itself requires.

**A grant passes two stages, and who started it changes only the first.** Authority to issue comes
first, and an administrator holds it broadly. What the data requires comes second. An
administrator's self-grant on a resource they do not own needs the approval of the resource's owner
or of another administrator, as "An administrator's self-grant is approved by an owner or another
administrator, unless nobody else could" sets out, along with the one case granted at once because
nobody else could approve it. The resource's owner and a category's custodian pass no gate: each
governs their own scope, as "An owner governs the whole resource, and a custodian governs their
category" sets out below. Beyond that case there is no administrative path that skips the approval,
only a broader grant to enter it, **with one exception not yet reconciled**. The
adapter-level admin bypass in `admin-model.md` applies no filter at all and creates no grant; it is
off by default for health-data instances, and whether it may remain enabled where a category carries
a custodian is recorded as an open item in [to-discuss.md](to-discuss.md). Making oneself an owner
is not a second path, because that assignment is refused, as "An administrator may assign any owner
except themselves" records.

**A category may have no custodian assigned, and the resource's owner then governs it alone.**
Requiring every category to have one, as an invariant, was rejected as stricter than intended. The
control chosen is a warning rather than a refusal. Where a resource carries a category with no
custodian, the system must have warned that resource's owners, so the vacancy is a known state
rather than a discovered one.

**The vacancy removes the community's check, not a gate.** An owner may grant any category of their
resource whether or not it has a custodian, so a vacancy opens no path that was otherwise closed. What
it removes is the custodian's view of every grant on the category and their power to revoke one,
which is the main constraint on an owner releasing community-governed data. The warning is the
compensating control, and the owners carry the responsibility to act on it.

**Two vacancies exist in this model, and they are remedied differently.** A resource can lose its
owner, and a category can lack a custodian. The shape is the same, a governance seat is empty, and
the answers are not:

|                      | resource with no owner                                                | category with no custodian            |
| -------------------- | --------------------------------------------------------------------- | ------------------------------------- |
| prevented            | yes: removing an owner requires transferring first                    | no                                    |
| if it happens anyway | the administrator is notified                                         | the resource's owners are warned      |
| in the meantime      | grants are untouched, and the administrator may suppress the resource | the owner governs the category alone  |
| filled by            | an administrator assigning a new owner, who accepts                   | the community, appointing a custodian |

**The remedies cannot be the same, and that, rather than mere strictness, is why the invariant was
rejected.** An owner is a platform role, so an administrator filling a vacant one is ordinary
administration, and `admin.override` records it. A custodian represents a community, and an
administrator filling that seat is precisely what the role exists to prevent. The ownership remedy
is therefore unavailable here, because of how this is built. And if grants froze until a custodian
existed, with only the community able to supply one, the platform would either wait indefinitely or
press someone into a seat they are not the right person for. A warning is worse than a working gate
and better than either of those.

**Decided: the vacancy is a governance failure, and it is not engineered around.** A category exists
before any data carrying it can be submitted, since a resource cannot be registered without declaring
its categories and data cannot be submitted to a resource that has none. Appointing whoever governs a
category belongs to establishing it. A category that reaches live data with no custodian is
therefore a process that was not followed rather than a state to absorb, and the design does not try
to cover every failure of an instance to follow its own process.

One mechanism was weighed and is not built: refusing new grants on a category with no custodian,
while leaving existing ones alone. It fails closed without freezing what already works, and the
ownership case uses the same shape. It is unnecessary under the decision above, and it is recorded
so that a later reader knows it was considered rather than missed.

**What this obliges instead.** The responsibility moves to whoever runs an instance, so it has to
reach them: the sequence of establishing a category, appointing its custodian, and only then
accepting data, belongs in operational guidance rather than only here. A responsibility recorded in a
design document and nowhere else has no owner.

**Three custodian questions stay open, and all resolve after MVP**, since nothing appoints a
custodian in the first release. They are recorded so the reasoning above is not mistaken for having
settled them:

- **The reasoning covers a seat that was never filled, not one that empties later.** A custodian can
  retire or leave the community role years after the category was correctly established, and no
  process was violated when that happens.
- **A candidate answer exists and is not chosen:** while a category has no custodian, refuse to
  create new grants on it, leaving everything already running untouched.
- **Owners currently get a stronger response than custodians do.** An ownerless resource can be
  suppressed entirely; a custodian-less category stops nothing. Whether that ordering is right is
  worth revisiting alongside the two above.

And separately: whether categories are cut per community rather than as one generic label decides
whether platform-wide custodianship means a community governs its own data or one seat governs
several communities'. That question belongs to whoever the data belongs to, not to this document.

**Scope.** The ownership half is MVP and is specified in
[permissions-model.md](permissions-model.md) § No-owner invariant. The custodian half arrives with
community custodianship, which is post-MVP, and so does the audit record of a grant issued while its
category had no custodian.

Two things follow for the implementation. The warning must be delivered and recorded rather than
displayed, because a control that depends on someone reading it needs evidence it was sent. And the
access it permits needs its own audit event: reached without grant because none was configured is
a different fact from approved.

**Open: whether appointing a custodian needs a second party.** An administrator who may appoint
custodians can appoint themselves, then grant to themselves. The control's strength therefore
rests on appointment being harder than granting. Appointment must at minimum produce its own audit
event.

**On the portal flows.** Flow 5.6 says an administrator has no sharing controls. That is compatible
with this if it describes the portal's interface rather than the permission. The portal's sharing
journey is the resource owner's, exercised in the portal; the administrative permission lives at
Usher's API. Both are control-plane acts, and the flow describes which surface offers them rather
than who holds them. Worth confirming with the author.

---

### An owner governs the whole resource, and a custodian governs their category

Making either authority wait on the other would let assigning a custodian silently take authority
from an owner, while who may assign custodians is still unsettled. The one exception defends the
data: an administrator who could make themselves owner would reach data with nobody else deciding.

**Both act without the other.** An owner may grant and revoke access to every category of their own
resource, a custodian-governed one included. A custodian may grant and revoke access to their
category in every resource carrying it. Neither needs the other's approval. An administrator's
self-grant is the exception: on a resource they do not own it needs an owner's or another
administrator's approval, unless nobody else could give it, as "An administrator's self-grant is
approved by an owner or another administrator, unless nobody else could" records.

**Why not a gate on owners.** Making the custodian's grant the final gate for an owner as well was
weighed and set aside for now. Under it, assigning a custodian silently takes authority from an
owner, and who may assign custodians is not settled. A custodian allowing an owner to act one dataset
at a time was weighed as a middle course and set aside with it. Either can be adopted later without
restructuring, since the grant and its audit record have the same shape under all three.

**What this accepts.** An owner can release community-governed data without the community's
approval. Three things constrain it without preventing it: the custodian sees every grant made on
their category and can revoke it, grants are watched per actor for unusual rates, and each is
audited. The Indigenous data governance frameworks put decisions about a community's collective
information with the community, so this is the position most in need of testing in the consultation
with the communities concerned, and a gate on owners is the first alternative to take to it.

**An administrator may assign any owner except themselves.** Assigning a new owner is ordinary
administration, recorded as `admin.override`, and the new owner accepts the ownership grant as usual.
Assigning ownership to oneself is refused at the endpoint, as a self-grant's rules are enforced
there, because an owner needs no approval to grant themselves data and the assignment would reach
data with nobody else deciding. It follows from a system administrator being control-plane only.

### One account, several addresses, and only verified ones bind

An unverified address would let anyone who claims it collect grants meant for whoever really holds
it, and the person a steward meant to share with, and the data shared, would carry that theft.
Showing the contact address also keeps a sharer's personal address, the one identifying their
account, from every recipient.

A principal's account has a single identity in the identity provider and may be reachable at more
than one address: a personal one serving as the username, and one for each of the principal's
organizations, which may repeat where the same work address serves several. The motivation is that a
contact address is what other people use to reach someone, and it should not be the address that
identifies their account, particularly for an administrator.

Two consequences for grants:

- **An access invitation matches on any of the account's verified addresses, not only the username.**
  An invitation binds only to an account holding the invited address, verified (the decision below),
  so a secondary address is how an account claims an invitation sent to a work address.
- **An address may bind a grant only once verified.** Otherwise claiming an address is enough to
  collect grants intended for whoever really holds it, which turns address entry into a grant-theft
  path. Verification is what makes a secondary address usable, not mere assertion.

**Where the grant is displayed, the contact address is the one to show.** Requirements ask that a
recipient see who shared data with them. Showing the sharer's name and organizational address
satisfies that without exposing the personal address identifying their account.

**Keycloak holds one address per account, so a secondary address is this design's to verify.** Its
user model carries a single email and a single verified flag, read from Keycloak 26.8.0's source
rather than tested. A secondary address would therefore be a custom attribute, which Keycloak never
verifies. This design has to specify the verification flow for a secondary address rather than
inherit it, and the security property above depends on that flow existing.

**The MVP uses the one address Keycloak holds.** An account binds invitations through its single
verified address, and secondary addresses, with the verification flow they need, come after the MVP.
Until then a grant shows its sharer by name only, since the one address is the personal one that
identifies their account.

---

### An invitation binds only to an account holding the invited address, verified

Binding to whichever account follows the link would make the link a bearer credential, so a
forwarded message would hand access to controlled data to someone the data steward never chose.

An invitation is held against an email address until an account holding that address, verified,
claims it. The link in the invitation brings the recipient to sign in or register, and the grant
attaches to their account only if the invited address is one of its verified addresses. The claim
happens after account creation for a new account, or after signing in for an existing one, and the
grant then waits for the recipient's acceptance like any other.

**The data steward chose a person, and the invited mailbox stands in for that person only as far as
they control it.** Binding instead to whichever account confirms with the link would make the link a
bearer credential for the grant: a forwarded message would transfer access to controlled data, and
whoever held the email would decide who received it. Requiring the invited address, verified, keeps
the grant with an account that has proved control of that address.

**Rejected: binding to whichever account confirms with the link.** It let a recipient whose account
uses a different address claim an invitation without help, which is the cost below.

**What this costs: an account under a different address gets nothing from the invitation.** The
steward invites the recipient again at their account's address. Once accounts can hold
secondary addresses, adding and verifying the invited address also works.

**What this does not stop: whoever controls the invited mailbox can verify the address and claim
the invitation.** That is the limit of inviting anyone by email. A forwarded link gives its holder
nothing, so the link's single use and seven-day lapse are hygiene rather than the safeguard.

This matches the iMS portal flows, which hold a grant pending when the recipient registers under a
different address than the one invited.

---

### An instance designates which of its existing fields identifies a resource

This defends nothing. If Usher recognized a resource field of its own, an instance changing the
shape of its catalogue would change what Usher needs from it, where under the designation only the
adapter's configured field name has to follow.

Confirmed for the first instance and generalized: a catalogue's resource field is chosen from fields
already carried by the data, and which field plays that role is the instance's designation rather
than a property recognized by Usher. The environmental catalogue's shape is taken as given for MVP
purposes; if it changes, MVP is unaffected, because what matters is only that _some_ existing field
carries the instance's collection and that the adapter is configured with its name.

---

### The admin role governs who may reach what, and reaches data only by granting it to themselves

A standing administrator view of the data would produce no grant record, so administrative access to
data would escape an audit trail built on grants, and the owners, custodians and communities relying
on that trail would not see it.

"Admin" is short for **system administrator**. The authorities that administer access _to data_ are
the Owner and the Custodian, and calling those data administrators is the clearer reading of the
role set: one administers the system, the others administer access.

A system administrator sees everything held by Usher and none of the data it governs:

| Sees                                            | Does not see                                  |
| ----------------------------------------------- | --------------------------------------------- |
| Users and the grants they hold                  | The records inside a resource                 |
| Resource metadata: what a study is, who owns it | Anything a normal user would need a grant for |
| Audit logs                                      |                                               |

Open data is the one exception, and it is not really an exception: a system administrator reads it
because everyone does, not because of the role.

**Why this is stronger than the alternative.** A platform-level view that is not grant-based
produces no grant record, and the audit trail around administrative data access assumes one exists.
Confining the administrator's authority to what Usher holds means there is nothing to audit rather than an
unaudited permission, which is a better position than logging a power that need not exist.

**Self-grant exists, and it carries an approval requirement.** A system administrator holds no
standing data access and may grant it to themselves explicitly. On a resource they do not own, that
self-grant is a request an owner of the resource or another administrator decides, unless nobody
else could, as "An administrator's self-grant is approved by an owner or another administrator,
unless nobody else could" records.

**So it is an authority check carrying an exception, not a bare write.** A self-grant is a grant
like any other, and a grant is issued by a grant authority: a resource's owner for the resource, a
category's custodian for the category. An administrator who holds neither authority asks for the
grant rather than issuing it, and the one exception lets the only live administrator, on a resource
with no counted owner, issue it at once and marked. Adding custodians as approvers then adds an
authority to the check rather than introducing an approval workflow where none existed. That is the
difference between a configuration change and a redesign.

**Whose approval: a counted owner of the resource, or another administrator.** Permission from the
resource's owners and approval from a peer administrator are the approvers; either one suffices.
Approval from the custodian of a category carried by the data, which community custodianship makes
necessary, is post-MVP work with custodianship itself, and the grant-authority framing above admits
it without restructuring, since which authorities apply follows from what the resource carries
rather than from a separate rule.

**Granting to others is a separate question and is unchanged.** The portal flows say sharing belongs
exclusively to the data-plane roles. Nothing here contradicts that: self-grant is about an
administrator reaching data, not about them distributing it.

**The compensating controls matter again.** With self-grant restored as a real path, the open items
around it, what bounds it, whether a peer can revoke it, and how it is surfaced, are live rather
than moot.

---

### Usher keeps its own admins, and a first user only nominates the first

**The threat.** Where an identity provider's role makes an admin, every act of making or removing an
admin happens in the identity provider and is recorded, if at all, only in its own log. Usher's
audit log cannot answer who made a person an admin, or when, and launching without that
accountability would leave the most powerful act on the platform outside the trail.

**Decision: Usher keeps its own list of admins, and the identity provider's role only
names a first user, who nominates the first admin.** The first user is recorded as a base user,
nominates the first admin, possibly themself, and holds no power in Usher once that admin accepts.
Until an admin has accepted, every Management API operation answers `403` but the nomination and its
acceptance. From then on the role confers nothing, whoever holds it. The trace is in
[admin-model.md](admin-model.md) § Bootstrap.

**The first slice ships before the first release (decided)**: the list, the first user's
nomination and its acceptance, and the `403` before an admin exists. Those decide the identity
provider's role and the Controller's settings, so building them first leaves a deployment's
configuration unchanged by everything after: admins nominating and removing admins, recovery when no
admin can sign in, an admin owning a resource they registered, and adding grants from a list of
email addresses. Each of those is a forward migration.

**The seed file names the first user (decided)**, as exactly one of a realm role's
name or a person's subject at the identity provider, in place of a Controller variable. It is used
once, until an admin accepts, so it belongs with the other values read once. A person named by
subject needs nothing configured in the identity provider; a realm role still works where an
instance prefers one. Naming both, or neither, is refused.

**Rejected: an identity-provider role that makes admins**, the design before this one, for the
threat above.

---

### An instance's settings live in its store, and change through the Controller

A setting changed by deployment reaches Usher's audit trail at best at the next start and with no
actor, so a change to policy, such as who reaches what through the grant rules, escapes the alerts
the administrators and reviewers of an instance rely on. Keeping the identity provider's identifiers
out of the store keeps a change made through the Controller from locking every admin out.

**The need: live traceability.** Each change to a setting is recorded in Usher's own audit log at
the moment it happens, naming the admin who made it, so an alert can act on it as on any other
change to policy. A setting changed by a deployment could at best be noticed at the next start, with
no actor: who changed it is in git and the pipeline, outside Usher's trail. Every Controller instance
also acts on the same settings.

**Decision: an instance's settings live in its store, with defaults, and an admin
changes them through the Controller.** A seed file seeds them once, into a store holding none,
together with the values read once or never changed after: the first user, Usher's own token
issuer and its event source. The store keeps what it seeded, with a digest of it. A later run
compares the file with that and changes nothing either way: an unchanged file is logged as
unchanged, and an edited one draws a warning naming each top-level key that differs, never its value.
So none of those can be changed by editing the file. Every Controller instance reads the settings
from the store.

**The test for where a value lives: does it come from elsewhere, or is it Usher's own?** A value
from elsewhere stays in the Controller's environment: its secrets, how it reaches its store, where
it listens and behind which proxies, the instance's name, and the identity provider's identifiers,
such as its issuer, the management audience and clients, the client of the API documentation page,
the realm role marking service accounts and the audiences of its logout tokens. A value Usher
decides for itself is a setting, such as the grant rules, token lifetimes and retention, the notice
channel's limits, and whether sign-outs are relayed.

**Two conditions come with it:**

- A change to the [grant rules](glossary.md) is recorded at `critical` and sent to every Bridge as
  the baseline notice, since it changes what every principal reaches.
- The identity provider's identifiers an admin's own sign-in depends on, its issuer, the management
  audience and the management clients, come from elsewhere and so stay in the Controller's
  environment: no change made through the Controller can lock every admin out, and a redeploy can
  still change them when the identity provider moves.

**The grant rules are written as `grantRules`**: each names who it is for (`to`, either `everyone`
or `signedIn`), the resources it reaches by their `accessLevel`, the categories by scoped name, such
as `global.unmarked`, and the record `actions` it grants. A signed-in principal holds the signed-in
rule's actions on open resources as well as registered ones, so an open resource is never less
reachable than a registered one. Every plural key holds a collection, however many members.

**Replaces** the Controller configuration that changed only with a release or a deployment
([schema.md](schema.md) § What is stored where), the baseline's place in the Controller's runtime
configuration ([permissions-model.md](permissions-model.md)), and the roadmap's earlier rule
that each unit adds its settings as environment variables.

**Rejected: settings in the Controller's environment**, the design before this one: each instance
read its own copy, a change took a deployment, and Usher's audit log recorded none of them.

---

### Ownership assignment is instance policy, not Usher behaviour

This defends nothing. Built into Usher, the first instance's rule that a submitter owns what they
submit would be imposed on every other instance, whose own organizational rules may differ.

A submitter becoming the owner of what they submit is a **rule chosen by the instance**, not
Usher's own behaviour. It is true of the first instance and should not be hardcoded from
that.

Usher provides the mechanism: a resource is created with owners assigned. Which principal that is,
and whether submitting is what qualifies someone, belongs to the submission flow that calls Usher.
This keeps the ownership cascade configurable rather than built in, and it is the same reasoning as
data-agnosticism applied to Usher's own model: Usher should not encode one instance's
organizational rule as a property of the model.

**What this changes.** The cascade described in `permissions-model.md` reads as Usher behaviour and
should read as an instance-supplied policy with a default. Nothing about the mechanism changes;
what changes is who decides.

---

### Usher is the resource lifecycle management layer

This defends nothing. Without it, each instance's operators run a separate studies management
service to orchestrate resources, and downstream services keep resource registries of their own.

Usher's scope extends beyond access decisions to owning the full lifecycle of the resources it
protects: registration, metadata management, assigning roles, category association, base tier,
suppression, and retirement.

Previously, a separate "studies management service" handled this orchestration on top of EGO.
Absorbing those responsibilities into Usher eliminates the orchestration layer and makes Usher the
single source of truth for resource metadata. Downstream services (Arranger, Lyric) reference
Usher resource IDs; they do not maintain their own resource registries.

This scope is intentionally generic: Usher manages "resources," not "studies." What a resource
represents (a study, a dataset, a project, a programme) is an instance concern expressed through
the management UI's labelling and the adapter's field mapping config. The core model is the same
regardless.

**Tradeoffs accepted.** Usher must provide a resource management API in addition to its
authorization API. This expands the implementation scope but removes an entire service from the
instance topology.

---

### SONG is file metadata only; Usher owns resource metadata

This defends nothing. With SONG as the record of which resources exist, access decisions depended on
SONG, and an instance that does not run SONG could not adopt Usher.

SONG's role in Usher-adopting instances is narrowed to file-level manifest data: file
checksums, donor/sample links, and file object identifiers. SONG is not a source of truth for
resource metadata (cohort names, category assignments, ownership, or who holds roles).

Previously, the studies management service used SONG as the authoritative record of which studies
existed. This created a dependency on SONG for access decisions, and excluded instances
that do not run SONG. Usher owns resource metadata instead: when a resource is registered (either by
an admin or by the Lyric service account at submission time), Usher is the record of that
resource's existence, name, and category assignments.

Instances that include SONG use it for its original purpose (file manifests and genomic
metadata) and Usher for access enforcement. Instances without SONG are fully supported; Usher has
no SONG dependency.

---

### "Study" and other domain terms are instance vocabulary

This defends nothing. A domain term in the model would make serving an instance with different
vocabulary a code change for Usher's developers, and one instance's field name stated here would be
read as every instance's default.

Usher's model uses generic terms: resource, role, category grant. Domain-specific vocabulary
(study, cohort, dataset, project, program) appears only in instance configuration and management
UI labelling.

An instance's own term for a resource ("study", "programme", or whatever its users say) appears in
its portal UI and in its adapter configuration, where a field name identifies which records belong to
a resource. Neither the term nor the field name appears in Usher's entity schema or API responses.
A single instance may use different terms and different fields for different bodies of data; the
mapping is per catalogue, and it belongs in that integration's own record rather than here. Stating
one instance's field name here invites reading it as a default for every instance.

Keeping domain terms out of the model is a deliberate inversion of the EGO and
studies-management-service arrangement, where "study" was a
first-class concept embedded in group names (`STUDY-<id>`) and service logic. Making the model
generic means Usher can serve instances with different domain vocabulary without code changes.

---

### A refusal carries no exception, and expiry is announced rather than inferred

A marker for a lapsed grant in the token would let an application that misreads it as a grant admit
access to data the researcher no longer holds. Announcing expiry instead spares a researcher whose
grant lapses a refusal that tells them nothing.

**No application can implement what the onboarding document promised, and this resolves it.**
It said the existence-denying refusal could be relaxed "for someone already known to hold a lapsed
or access invitation", on the reasoning that being precise costs nothing for someone who already
knows the resource exists. The reasoning is sound and the mechanism does not exist.

**Why it cannot be implemented where it was specified.** The refusal is produced by the enforcing
application. To relax it, that application has to know the principal holds a lapsed grant. A
grant that is not live puts nothing in the token, so absence is the application's only signal, and
absence means both "your grant expired" and "you have never had any relationship with this
resource". The two are indistinguishable where the refusal is written. This is not a gap in the
adapter contract, and no adapter could close it by being more careful: no amount of diligence
recovers information never carried by the token.

**Two adapter designs reached the same conclusion independently**, which is what surfaced it. The
Arranger adapter types its deny arm as `reason: 'no-grants' | 'unknown-resource'` on the reasoning
that one behaviour "is correct for a principal with no relationship to the resource and wrong for
one who holds a lapsed or insufficient grant". Both documents concluded the lapsed case needs
different treatment; neither could carry it.

**Rejected: put the lapsed state in the token.** A marker distinguishing "grant on record but not
live" from "no grant" was available and is bounded by what the principal applied for, so it
discloses nothing they do not already know. It was rejected because it reintroduces a second state
into a model whose denial is absence, which is the same reasoning that removed the empty-grant-list
case: one state to enforce rather than two that have to be told apart. A consumer misreading the
marker as a grant admits access, and this design refuses to fail in that direction.

**Decided: neither the application nor its adapter does anything about a missing grant.** Gating
expiry and revocation is Usher's responsibility, so telling the affected person is too. The channel
is the one already carrying the grant lifecycle, the same email path by which a grant is offered and
accepted: your access to this category in this resource is about to expire, has expired, or has been
revoked.

**This is better than the exception it replaces, not merely cheaper.** A relaxed refusal tells
someone after they have hit a wall. A notice sent before expiry means they never hit it, which
removes the support burden outright, where the exception would only have softened it. Usher can also
say what an application cannot: which grant, on which resource, and when.

**The notices themselves are post-MVP, and this is what that costs.**
MVP delivers the minimum functional requirement, which is that access actually ends when a grant
lapses. Until the notices ship, a researcher whose approval expires gets a refusal that tells them
nothing and no message either, so the first release accepts in full the support burden described
above. What MVP must not do is close the door on the fix: nothing here should make the notices
harder to add, and the decision above is what keeps that true, since the notice lands in Usher's
own notification path rather than in a token field, where every consumer would then have to keep
handling it.

**Consequence for the flows, once the notices are in scope.** The portal flows mark revocation
notices as nice-to-have. They are not, under this decision: notification becomes the only thing
that tells a researcher their access ended. That reclassification applies when the notices are
built, not to the MVP cut. See the notification finding in
[../docs/uac-flows-traceability.md](../docs/uac-flows-traceability.md), and FR-09 in
[../docs/brd-traceability.md](../docs/brd-traceability.md), which records that no mechanism is
designed yet.

---

### A grant's expiry is resolved before the token is written, and enforced by the token's own lifetime

A token outliving a grant's expiry would let access continue past a date that may be a legal
boundary, such as a lapsed ethics approval, where access recorded after it is a finding whatever its
duration; the researcher holding the grant and whoever governs the data would carry that finding.

A category grant carries an expiry. The Controller applies it when computing a permissions payload, so a
grant past its date is absent from the next token. No per-grant expiry travels on the wire, the
grants structure is unchanged, and an adapter never learns the concept exists: it sees a shorter list
of categories than it saw before.

**A token never outlives the first grant on it to expire.** Its `exp` is set to whichever comes
sooner, the ordinary TTL or that grant's date, so a token holding a grant that lapses in ninety
seconds is issued with ninety seconds to live. When it dies the adapter exchanges for a new one, as
it already does at every `exp`, and the new token no longer names that grant.

**The token already resolves every other lifecycle state this way.** A pending
grant, an unaccepted grant and a revoked grant are all absent rather than marked:
[permissions-model.md](permissions-model.md) § What each condition means for Usher token issuance
records that `pending`, `declined` and `revoked` never appear in any token and only `active` is
included. Expiry joins that set rather than introducing a fourth case, and it is the same reasoning
that rejected a lapsed-state marker in the decision above: denial is absence, and one state is
enforced rather than two that have to be told apart.

**Nothing has to watch the clock, which is the point.** An expiry date is known when the token is
issued, so the token can be made to stop being honoured at that moment instead of something noticing
later and pushing a message. The clock is already being read on every request, by each adapter's
`exp` validation, and that is the whole mechanism. No background job, no scheduled
sweep, and no new channel.

**Which gives one rule covering both ways of narrowing access.**

| Narrowing  | Known when the token is issued? | Mechanism                                                                |
| ---------- | ------------------------------- | ------------------------------------------------------------------------ |
| revocation | no                              | the push channel, because nothing in the token could have anticipated it |
| expiry     | yes                             | `exp`, because the token is issued already knowing when to die           |

**What it costs.** One extra token exchange per expiry per principal: the shortened token is exchanged
at the deadline, and its replacement carries a full TTL again because the lapsed grant is gone. A
principal with several grants expiring in sequence gets one short token per deadline, which is bounded
by the number of grants and is not a load consideration.

**What it does not close.** The deadline is enforced against each side's own clock, so skew between
the Controller and an adapter shifts the moment by that skew. That is the ordinary JWT concern rather
than anything specific here, and it wants a stated tolerance during implementation rather than a
mechanism.

**Superseded: the Bridge reads an Usher token's expiry on the Controller's clock.** It takes the
Controller's time at receipt as the latest it can be, so skew between the Controller and a Bridge
can only shorten a token's life, never stretch it, and the Bridge's wall clock decides no Usher
token's expiry. Changed by the commit "fix: read an Usher token's expiry on the Controller's clock".

**Rejected: accepting a window instead.** Leaving the shortened lifetime available and unbuilt is
defensible where a few minutes past a scheduled date harms nobody. It is not where the date is a
legal boundary: an ethics approval lapsing is not a preference,
and access recorded after it lapsed is a finding whatever its duration. Shortening the token costs
one exchange, so there is nothing to trade against.

**An expiring grant writes nothing and announces nothing.** It sets no `revoked_at` and fires no
event: the Controller leaves it out of the next payload it computes, so the person's other grants
and roles are untouched and nothing per person is invalidated.

**A person inactive past an expiry needs nothing either.** A token is issued to expire with the
first grant on it to lapse, so one issued before the deadline is already invalid when presented
after it, and the Bridge rejects it on the `exp` check it makes anyway. An inactive Bridge misses no
event.

**Expiring a grant narrows access and never widens it.** A principal or group loses permissions when
a grant ends, so expiry cannot be the mechanism by which data becomes visible to anyone else. That
constraint is what the embargo design in `permissions-model.md` violated, and the mistake is easy to repeat: a date on a grant looks like a general-purpose scheduler and
is only ever a scheduled subtraction.

---

### Additive grant pipeline with anonymous Usher token for open data

Handling anonymous requests outside the authorization system leaves open access unlogged and puts
two code paths in every application, so the operators and reviewers of an instance cannot see what
anonymous visitors reached.

A common alternative for open data is to handle unauthenticated requests outside the
authorization system: the adapter applies an exclusion filter for all sensitive categories, no
token exchange occurs, and open access is unlogged. This creates two code paths (authenticated
vs. anonymous) and leaves open access invisible to the audit trail.

Usher issues an Usher token for every request, including unauthenticated ones. For anonymous
users the Controller computes only the open-data tier (no IdP token validation, no role
lookup): the result is an Usher token containing only open-resource grants. The Bridge and
adapter handle this token identically to an authenticated one.

Permission computation is additive across three tiers, always in order:

1. **Open**: computed for all users, including anonymous; no IdP token required
2. **Registered**: computed for authenticated users, from the grants they hold
3. **Controlled**: the same pass, where the category granted is a restricted one

Standards consulted: GA4GH Data Access Framework (open/registered/controlled tier model),
NIST SP 800-162 (ABAC), NIST SP 800-207 (Zero Trust).

**Every anonymous principal receives the same token, one per application.** Each receives exactly
the baseline's grants, and a token is wrapped to one application's key, so anonymous principals of
the search service and of the submission service cannot share one. Dropping it needs no version on
the baseline: a notice telling each Bridge to drop the entry it holds for principals with no `sub`
evicts exactly one thing and carries no payload, since a Bridge that exchanges again receives
whatever is correct now.

**A category change is announced by resource instead**, and only to the applications that serve that
resource, so no application learns of a resource it does not serve. See [the decision on announcing
a category change](#a-category-change-is-announced-to-the-applications-that-serve-the-resource).

**Tradeoffs accepted.** Every unauthenticated request triggers a token exchange call to the
Controller. For high-traffic open-access instances this is additional load compared to a
static exclusion filter. The cost is mitigated by the fast-path refresh and by the Valkey-backed
payload cache shared across Controller instances; it is accepted in exchange for audit
completeness and a single code path across all access tiers.

---

### Where DCAT defines a word used by Usher, DCAT's meaning governs

**Status: direction set, one mapping open.**

The terminology work to this point tested words against each other inside this corpus, which is
exactly the condition under which a group agrees on a word that means something else everywhere
else. W3C DCAT is the standing vocabulary for describing data on the web, it defines several of the
words already load-bearing here, and checking against it costs nothing that guessing does not.

**The class definitions, quoted from the specification rather than from a summary.** Retrieved from
the DCAT 3 recommendation and confirmed against the raw document, because a summarizing fetch of the
same page rendered "representations" as "serializations or formats", which would have been quoted
here as normative text.

| Class               | Definition                                                                                                                                |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `dcat:Resource`     | Resource published or curated by a single agent                                                                                           |
| `dcat:Dataset`      | A collection of data, published or curated by a single agent, and available for access or download in one or more representations         |
| `dcat:Distribution` | A specific representation of a dataset                                                                                                    |
| `dcat:DataService`  | a collection of operations accessible through an interface (API) that provide access to one or more datasets or data processing functions |
| `dcat:Catalog`      | A curated collection of metadata about resources. Sub-class of `dcat:Dataset`                                                             |

The American spelling of `dcat:Catalog` is theirs and is part of the identifier. It is not a Canadian
spelling defect and must survive any bulk pass over this file.

**What already agrees.** `resource` is used here as the generic unit that makes no assumption about
what the data is, which is what DCAT uses it for: the superclass above Dataset, Catalog and
DataService. That choice needs no defence it did not already have.

**The hierarchy is what makes the mapping work, and reading the definitions without it misleads.**
`dcat:Catalog` is a sub-class of `dcat:Dataset`, which is a sub-class of `dcat:Resource`. So "this is
metadata about data" and "this is a body of data" are not competing answers: in DCAT a catalog _is_ a
dataset, and calling something a catalog says more about it rather than something else.

**Which is why Arranger's word survives contact with the standard.** What an Arranger catalogue
indexes is largely metadata about sequencing files, joined with clinical data about the donors of
those sequences, so it is a curated collection of metadata about resources in DCAT's sense. The
bio-research shape of the platform is what makes this true rather than a coincidence: the
indexed records describe lab materials that live elsewhere. The clinical half is data in its own
right rather than metadata about a `dcat:Resource`, which is the part that keeps the fit from being
exact, and the sub-class relation absorbs it, since whatever is not Catalog is still Dataset.

**The resulting reading:**

| Thing                                                     | DCAT class                                   |
| --------------------------------------------------------- | -------------------------------------------- |
| Arranger, Lyric, Score, Song: the API a principal queries | `dcat:DataService`                           |
| one Arranger catalogue                                    | `dcat:Catalog`, and so also a `dcat:Dataset` |
| the body of records a catalogue indexes                   | `dcat:Dataset`                               |

The service and the catalogue are different things. They were competing for one slot only because
they had not been told apart, and separating them is what resolves the mapping.

**The three facts it rests on, established against Arranger's code and published documents.** Two
catalogues may be configured over one index: `catalogueId` is the only identity enforced by the
server, `documentType` is explicitly not unique, each catalogue names its index in its own
`base.json`, and nothing compares those names across catalogues. Deleting a catalogue removes
configuration and no data, since Arranger has no code path that deletes a data index; the one
`indices.delete` on anything resembling one targets the deprecated project metadata index. And a
catalogue is configuration rather than storage, as Arranger's published documents state directly.
One limit: the absence of the constraint is established from Arranger's code rather than from a
deployed instance of two catalogues sharing an index, so the claim is that nothing prevents it.

**Arranger reached the same shape independently, which is the stronger half of the evidence.**
Arranger's published concepts document opens "A **catalogue** is one searchable dataset in Arranger.
It maps to a single Elasticsearch index and carries its own set of JSON configuration files". That
sentence was written with no knowledge of DCAT, by people describing their own system in plain
language, and it lands on something made true by the sub-class relation rather than on a rival
claim. An outside reference confirming a word is worth less than an outside reference arriving at
the same shape from the other direction.

**What DCAT cannot do, recorded before anyone cites it for more than it says.** `dcat:Dataset` spans
granularities by design: a study is a collection of data published by a single agent, and so is a
catalogue, and both are Datasets. So the standard legitimizes `dataset` as a word for a body of data
and settles nothing about _which_ body. Arranger's published glossary uses it at catalogue
granularity and Usher's onboarding document uses it at resource granularity, and DCAT makes both true
at once. Anything deciding between them has to come from this model rather than from the standard.

**Scope, stated so it is not assumed wider.** The commitment is terminological: where DCAT defines a
word used here, the usage should not contradict DCAT. It is not a commitment to publish DCAT
metadata, expose a catalog endpoint, or model anything in RDF. Whether Overture should do that is a
real question with real discoverability value, and it is a separate one.

---

### The two permissive failures are closed, and neither needed a new mechanism

Left open, an unauthenticated request could render to an absent filter that matches every record,
and a derived record whose provenance names an unconfigured resource could escape the ceiling,
either way exposing restricted data to anyone.

Both were recorded as blocking items rather than resolved, on the reasoning that they were
enforcement defects found while preparing the first integration. Both close from facts already in
this file, and leaving them open cost more than deciding them: a design document that discloses
two ways of failing open teaches a reviewer that the fail-secure property is aspirational.

**An unauthenticated request never renders to an absent filter.** The measured behaviour above is
that an empty `and` and an empty `or` both compile to match-all, and an `in` with an empty value
list is the only fail-closed encoding available. So the rule is mechanical: **the only encoding of
what a principal may reach is a positive `in`, and the only encoding of "nothing" is that same `in`
with an empty list.** An unauthenticated request renders to an `in` naming the resources open to
everyone, which is empty where none are, and a request against a resource carrying no restriction
renders to an `in` naming that resource. Two states that previously produced the same absent filter
now produce different value lists, and neither can produce match-all.

The adapter returning nothing is therefore a defect rather than a shorthand. Where an adapter has no
filter to apply it has failed to compute one, and the correct behaviour is the 503 path rather than
an unfiltered query.

**An unconfigured resource value is closed at creation, because query time cannot close it.** The
asymmetry was that the record path tests positively, listing only configured resources so an
unknown value falls outside, while the ceiling tests negatively, excluding provenance that names a
resource in the complement so an unknown value is never excluded. The obvious repair is to make the
ceiling positive too, and it is not available: a subset test over a multi-valued field needs a
`nested` mapping or `terms_set`, and the compiler offers neither, which is why the complement
encoding was chosen.

What follows is that an unbounded value cannot be bounded at query time, so it must not exist by
then. **A derived record whose provenance names an unconfigured resource is not created.** The
service creating it validates provenance against the configured set at that moment, which is the
only moment with both the full provenance and the full configured set in hand, and refuses
otherwise. This sits naturally beside the existing requirement that provenance is stored at
creation, since derivation-time state cannot be reconstructed afterwards.

**Why a second query-time check is not specified.** A filter cannot ask whether a value is absent
from a list it was never given, so there is no expression that detects the case it is meant to
catch. Specifying one would produce a check that looks like a safeguard and tests nothing, which is
worse than the gap it covers. The compensating control is that the creation path refuses, and that
refusal is where the conformance case belongs.

---

### Records not covered by any category are `unmarked`, and open is who reaches them

This defends nothing. Without a grantable name for the records not covered by any category, a
resource taken off open held records no grant named, so no researcher, not even an administrator
through a self-grant, could reach them.

Superseded in part by [Every record is placed at a level, and an unplaced one is staged](#every-record-is-placed-at-a-level-and-an-unplaced-one-is-staged).

**Every resource has one implicit category, `global.unmarked`, covering the records not covered by
its other categories.** Every other category is concrete: it is defined by a condition in the
category mapping. `unmarked` has no condition of its own. It is what is left once the concrete
categories have selected theirs, the records matching none of them, and no resource lists it because
every resource has it.

**Open is not a category.** It names who reaches a resource's unmarked records. The earlier framing
made `open` a category, so one word named both which records and who reaches them, and reading the
baseline as evidence that `open` was an ordinary category conflated who holds a grant with what the
grant selects. Separating the two is what "Who holds a grant can follow a rule" requires: `unmarked`
is what a grant selects, and open is one answer to who holds it.

**A resource's unmarked records are reached in one of three ways**, a setting on the resource:

| Setting    | Who reaches the unmarked records                      | Through            |
| ---------- | ----------------------------------------------------- | ------------------ |
| open       | everyone                                              | the baseline       |
| registered | anyone signed in                                      | the signed-in rule |
| by grant   | holders of a grant naming `unmarked` on that resource | ordinary grants    |

**By grant is what makes the leftover reachable when it is not open.** Under the earlier framing,
removing `open` from a resource left its uncategorized records covered by no category, so no grant
could name them and not even an administrator's self-grant reached them. `unmarked` gives them a
grantable name, and an owner can grant it like any other category.

### Where the settings come from, both in MVP

**Per resource.** Any resource takes any of the three settings, independently of the concrete
categories it carries. A resource may be set to registered and still carry `controlled`: the
registered setting reaches its unmarked records, and its controlled records need their own grant.

**Per registration.** Each registration names a new resource's starting setting, stored on the
resource as `base_tier`, the least access to its records; the instance holds no default. A submitter
choosing open is shown a warning at submission time, so that nobody publishes openly without being
aware of it. A resource registered by grant has records reached by nobody until someone is granted
`unmarked` or a concrete category on it.

**The submission-time warning is not yet designed**, and its wording matters more than most: it is
the only thing standing between a submitter's choice of open and an accidental publication.

---

### The shipped capability vocabulary is CRUD, and nothing else ships

Splitting `create` from `update` keeps a submitter from altering other submitters' records, which
`edit` could not express. Seeding `export` with the viewing roles keeps a viewer grant from implying
a restriction nothing applies.

**`create`, `read`, `update`, `delete`.** Four names, taken from a convention already familiar to
every implementer, rather than invented here. `view` becomes `read` and `edit` is retired: it
straddled creation and modification, and its single appearance in this corpus argued for a read and
write split rather than for that particular word.

**`view` came back, as one member of `read`.** Seeing a record is `view` again, and `read` is the
capability group of the read-shaped capabilities; see the decision that follows this one. The four
names above are still the four acts, and `read` among them now means the group.

**They are granted independently, and no role is a rung above another.** A grant may carry any subset.
Not every ushered service offers all four, and one that serves no writes offers none of the last
three, which is the same rule that already governs a service offering `download` it cannot perform.

| Group or role        | Carries                                                         |
| -------------------- | --------------------------------------------------------------- |
| viewer               | `read`                                                          |
| submitter            | `create`, `read`, `update`                                      |
| owner                | all four, alongside the authority to manage who else holds them |
| system administrator | none by default                                                 |

**Separating `create` from `update` achieves what the provenance work could not.** A submitter
holding `create` without `update` can add records and cannot alter anyone else's. That is the
destructive half of "a submitter reaches only what they submitted", and it closes at the capability
layer with no per-record provenance, no two-level resource relationship and no record-level
enforcement. It does not close the other half: such a submitter still reads everything in the
resource they hold a grant on.

**`download` became `export`, and it ships.** The earlier position held it back as an example of a
capability added by an instance beyond the CRUD four, on the reasoning that how an instance tells an
adapter what `download` means was not worked out. The rename settled half of that: `download` names a
transport and varies, while `export` names the act and does not. The rest is now a seeding decision
rather than a vocabulary one, so `record` carries six actions and `export` is among them.

**It is seeded into `viewer`, `editor` and `curator`**, which is more honest than withholding it. The
split between viewing and exporting was never a confidentiality boundary: anyone who can view a
column through ordinary results can page through and assemble the same extract by hand. What the
split gives is rate and auditability, and those are worth having without pretending they withhold the
value. The role that genuinely should not export is the one that views no records, `submitter`, and
for it the absence means something.

**Seeding it that way also shrinks an exposure rather than creating one.** Enforcement on the export
path is unbuilt, so an adapter serving exports ungated is the state of the world either way. With
`export` held back, every `viewer` grant would have implied an unapplied restriction, which is the
severe direction of the unimplemented-capability rule. Seeded, the only role whose absence of
`export` means anything is one that views nothing either, so there is almost nothing left to fail
open. It stays declared-unenforced until the export path is gated, and the reconciliation check can
report that as a fact rather than a silence.

### `read` is a group of three, `count` counts only, and aggregation is not a capability

Without narrowing `count`, an owner granting a counting role would also give away a sensitive
numeric field's extreme values, and an `aggregate` group would let a role meant for summary
statistics see every record; the data's owners and community would carry either.

**`read` became a capability group, and `view` came back to name seeing a record.** On a record, a
field or an artifact the group is `count`, `view` and `export`; on a revision it is `view` and
`export`; on a control-plane entity it is `view` alone. It is expanded when a role is written, so no
token carries it and no adapter tests for it. The vocabulary is in
[permissions-model.md](permissions-model.md#data-plane).

**What it fixes is one word doing two jobs.** `read` was the R in create, read, update and delete
and also the specific act of seeing a record, so "the two planes are the same four acts" held only
at the coarse grain while the seeded matrix showed six capabilities. With the group both grains hold
at once: `curator` carries four acts and six capabilities, and neither statement contradicts the
other.

**`aggregate` became `count`, and the name is made true by narrowing what it permits.** `aggregate`
governed whether records or a field contributed to aggregations of any kind, and not every
aggregation is a count: `min` and `max` return a field's extreme values and `top_hits` returns
records. Renamed without narrowing, `count` would have granted the extremes of a sensitive numeric
field to a role described as counting. So `count` permits counts only, and anything returning a
value or a record needs `view`.

| Option     | On records | On fields                          | Why not                                                    |
| ---------- | ---------- | ---------------------------------- | ---------------------------------------------------------- |
| A          | `count`    | `count`, meaning every aggregation | the name misleads, which is what the rename existed to fix |
| B          | `count`    | `aggregate`, kept                  | one concept with two names across entities                 |
| C, adopted | `count`    | `count`, meaning counts only       |                                                            |

**Aggregation is the operation, and it consults whichever capability fits what each aggregation
returns.** Making `aggregate` a group of `count` and `view` was rejected: a role meant for summary
statistics would hold `view` and so see every record, the name promising less than it grants. As the
operation, nothing named `aggregate` is ever granted, so nothing is granted by it by accident.

**No seeded role holds `count` alone, and the name `surveyor` moves to a later role.** The discovery
role expected to be needed first views a bounded number of records and counts nothing, and it is
post-MVP. Seeding `surveyor` now as a count-only role and redefining it later would widen every
grant naming it, since a grant confers what its role carries at issuance, so the name waits for the
role it will mean.

**One consequence follows.** A principal holding `count` alone sees totals and no facets, since a facet lists its buckets and each bucket's key is a value. What serving such a principal would take is research, in [count-only principal](../docs/atlas/roadmap/count-only-principal.md).

---

### Every record is placed at a level, and an unplaced one is staged

Without it, records open to everyone and records for signed-in users alone could not sit in one
resource, since the tier belonged to the whole resource, and no record could be held back from its
resource's tier. So every record is placed at a level the instance chose, and a record whose value
is blank or outside the dictionary's list is staged rather than served at the tier. Decided by the
developer.

**A data manager places each record at one of three levels, and Usher holds each level as a
category.** The catalogue's category mapping defines each level's condition over the record's own
fields, typically one column whose values are listed in the dictionary:

| Level     | Category                                        | Who reaches the records       |
| --------- | ----------------------------------------------- | ----------------------------- |
| anyone    | the category granted by both rules              | everyone, signed out included |
| signed in | the category granted by the signed-in rule      | anyone signed in              |
| reviewed  | a concrete category such as `global.controlled` | holders of a grant naming it  |

The instance registers the first two as ordinary global categories, under names of its own choosing,
and its grant rules name them. Usher fixes no name.

**`global.unmarked` is staging: the records selected by no level, shared with nobody.** A blank value, a
value outside the list, and every record of an enforced catalogue whose mapping defines no level are
unmarked. Its resource's owners reach it with count, view and export, and so do its curators where the resource allows it, a
setting on the resource that is off by default and changes under the update operation's rules for
widening and narrowing. No grant rule names `unmarked`, and a grant naming it is refused unless its
role is curator on a resource allowing it. An owner reaching staged records departs from "an owner
is not a wider viewer": reviewing records before they are released is the steward's work, so an
owner reads staged records, and no others, by owning the resource.

**A resource's tier stays, as a cap on what its records' levels reach.** The grant rules already
grant per tier, so the rules as written are the cap, and no new mechanism is needed:

| Tier       | The anyone level reaches | The signed-in level reaches |
| ---------- | ------------------------ | --------------------------- |
| open       | everyone                 | anyone signed in            |
| registered | anyone signed in         | anyone signed in            |
| grant      | holders of a grant       | holders of a grant          |

So a resource its owners have closed stays closed, whatever its records' levels.

**A record matching two levels is held to the stricter.** The rendering already excludes, one clause
per category, every record matching a category the principal lacks, so a record selected by both the
anyone level and `global.controlled` is withheld from everyone not granted `global.controlled`.
Overlapping conditions need no check of their own.

**The signed-in rule grants both level categories, on open and registered resources.** So an
instance turning its baseline off withholds the anyone level from signed-out principals alone, and a
signed-in principal still reaches it. Decided by the developer.

**Staging is Usher's own fallback, never an application's choice.** No ushered application names or
offers `global.unmarked`: a submission system asks each submitter for a record's category, from those
its study offers, before a submission is sent, and refuses one without it. Which category a
submitter's records take is the submission system's to define, so the instance's submitter category
has no default and is never `global.unmarked`. Decided by the developer.

**What this changes:**

- the baseline and the signed-in rule grant the instance's two level categories, and never
  `global.unmarked`; the default rules grant nothing, and a seed file's rules name no category, since a
  first run has registered none, so an instance writes its rules through the Management API after
  registering its categories;
- the token calculation gives a resource's owners, and its curators where the resource allows it,
  the `unmarked` grant;
- a grant naming `unmarked` for any other role confers nothing from then on, and a new one is
  refused;
- a resource gains the setting allowing its curators to reach staged records;
- an enforced catalogue's mapping defines the level categories' conditions, or declares them absent
  and so stages every record.

**Superseded by this decision:** in "Records not covered by any category are `unmarked`, and open is
who reaches them", the three settings as who reaches the unmarked records, and an owner granting
`unmarked` like any other category; in "The baseline is instance configuration, not a role, and it
may be empty" and "Who holds a grant can follow a rule, and the Controller evaluates it", each rule's
grant of `global.unmarked`, and the latter's statement that an empty baseline reaches nobody on an
open resource, signed in or not.

### A category either partitions or overlays, and only the first decides what `unmarked` covers

A partitioning category configured as an overlay leaves its records inside `unmarked`, so every
principal holding the open grant reaches controlled data and nothing downstream can notice; the
community whose controlled data it is carries the exposure.

**A fixed category selects the same records for everyone.** `controlled` names records marked
as controlled in an instance, and the set is the same whoever asks.

**A principal-relative category selects different records for each asker.** `own` names the records
whose submitter field holds the identity of whoever is asking. The adapter already maps a category to
a field, and it already holds the asking principal's identity, so it can render this without Usher
learning the field name or any value in it. It fails closed in the ordinary way, since a record
missing that field matches nothing.

**The axis that decides the residual is partitioning against overlay, and fixedness is not it.**
A **partitioning** category carves up the record set, and `unmarked` is what the partitioning categories
leave. An **overlay** selects within that set and changes nothing about what `unmarked` covers, so a
record can carry an overlay and still be unmarked. The test is one question: does this category take part
in the residual calculation?

**Principal-relative implies overlay, and the converse does not hold**, which is why stating the rule
as "only fixed categories decide what `unmarked` covers" is true and incomplete. `own` must be an overlay
because every record has a submitter, so as a partitioning category it would empty the residual
entirely. But a category can be perfectly fixed and still have no business narrowing `unmarked`: a
`high_quality` marker is the same for everyone, and partitioning on it would mean an unmarked-only grant
sees exactly the records that failed quality control. `own` is an instance of the rule rather than
the reason for it.

**The same distinction runs on the field axis.** `basic` is whatever the partitioning field
categories do not cover, so a field category that classifies without partitioning leaves `basic`
untouched and a column can be both basic and flagged.

**It lives in adapter configuration and has no counterpart in Usher**, for the same reason as `kind`:
what a category selects is the adapter's mapping, and Usher can neither know nor verify it. It differs
from `kind` in one way that matters. A grant's column says which axis a category scopes, so position
encoded that one; nothing about a grant distinguishes a partitioning category from an overlay, since
both sit in `record_category_id`. So this is one more field in the mapping that already says what
each category selects, and there is nowhere else it could go.

**The failure directions are asymmetric, and the dangerous one is silent.** Mark an overlay as
partitioning and `unmarked` empties: loud, immediate, and impossible to miss. Mark a partitioning
category as an overlay and the complement no longer excludes it, so `unmarked` now covers the records it was
meant to remove, and every principal holding the open grant reaches controlled data. Under
[Every record is placed at a level, and an unplaced one is staged](#every-record-is-placed-at-a-level-and-an-unplaced-one-is-staged), a record left in `unmarked` is staged, so this mistake now withholds those records from everyone but their owners instead of exposing them. Nothing
downstream can notice, because the clause is well-formed and the token is correct; only the adapter's
own configuration holds the mistake. **That makes it a sixth condition for the reconciliation check,
and an unusual one: not a mismatch between two declarations, but a single declaration that is wrong.**

**`own` is post-MVP.** The mechanism is understood and it is not in the first release.

**What that settles for a submitter, and what it leaves.** The corpus records three times that a
submitter reaching only their own submissions is not expressible. The reason is not the enforcement
level: it is that the submitter's identity is not a category, so no category clause selects on it.
That is now narrower on both sides. The half where it matters most is already closed by the
capability split, since a submitter holding `create` without `update` cannot alter anyone else's
records. The half that remains is reading: in the first release a submitter reads everything in a
resource covered by their grant, their colleagues' submissions included. `own` is how that closes
later, which makes it deferred rather than unbuildable.

**One decision to revisit when `own` is built.** "A self-scoping predicate is not an access decision"
says Usher is not involved in questions the record and the identity answer between them, and that
routing them through Usher is a mistake. `own` routes one through Usher deliberately, with the work
split: Usher decides whether someone may reach their own records here, and the adapter resolves which
records are theirs. That split is compatible with the reasoning and not with the sentence, so the
sentence needs narrowing at that point rather than now.

---

### Schema naming, and the three rules behind it

This defends nothing. Unwritten naming rules made the schema read as inconsistent, so developers
reading it misread entities as relations and were invited to rename and resort tables that were
already right.

**Three renames, each from a defect rather than a preference.**

| Was               | Is                             | Why                                                                                                                                                                                                                                                    |
| ----------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `user_groups`     | `groups`                       | Every other entity table is a plain plural. The qualifier disambiguated nothing, and it made `user_groups` and `group_users` the same two words reversed, one an entity and one a relation                                                             |
| `resource_groups` | dropped                        | Groups hold nothing in the first release, so the group half of the role assignment has no row. It returns with groups                                                                                                                                  |
| `category_grants` | `grants` and `grant_decisions` | One name covered two things. What was granted, by whom, until when, and what revocation acts on, is a grant. What one person answered about it is a decision, append-only, and naming it "grants" claimed the row was the thing it is a decision about |

**Where a site says `category_grants`, the sentence says which is meant.** A site mentioning
`granted_by`, `expires_at`, revocation, or what a token is built from means `grants`. A site
mentioning acceptance, a state, or what one person answered means `grant_decisions`.

**`grants` carries no holder qualifier**, because there is one holder. A qualifier marks a holder only
where two shapes need keeping apart, and the group-held shape is a v2 stub.

**Three rules, none previously written down, which is why the list read as inconsistent.** The first
two govern what a table is called; the third governs a set of tables rather than any one of them.

**Name a relation for what the row is, where the model has a word for it. Otherwise name it
container then entity.** A row in `role_permissions` is a permission, so it takes the first. A row in
`group_users` has no name in the model, so it takes the second. Both rules were already in use
and the list looked arbitrary because nobody had said there were two.

**A table named container then entity must actually contain those entities.** `resource_categories`
does. `resource_groups` did not: it promised groups made of resources and delivered a role
assignment. Where the row records a relationship rather than containment, the first rule applies.

**And where a set of tables is split by holder, say the holder on every one of them.** Marking one
side and not the other makes the unmarked one look like the general case. The example that motivated
this rule has since gone: grants are no longer split by holder at all, `holder_type` carries it on one
table, and the reason given at the time, that a user grant carries acceptance state where a group has
nobody to accept, was wrong twice over. Acceptance is a row in `grant_decisions` rather than a state
on the grant, and a group grant produces one decision row per member rather than skipping the step.
The naming rule stands on its own; the example does not.

**The Kind column moves into the schema block.** The block lists the tables and the classification
that makes sense of them sits twenty lines below, so a reader meets thirteen names with no way to
tell an entity from a relation from a grant. That is why the list invites resorting.

### Effective access is a ceiling narrowed by grants, and the invariant is asserted rather than documented

A role's capability is held over every `(resource, category)` pair that exists, and the grant set names
the pairs to keep. Effective access is what remains. This is the shape of the source model, whose
second stage removes from a maximum and can never add to it, and where two filters on one object
combine deny-override.

**It describes the result and not the computation.** Grants are stored and unioned as rows, which
produces the same set; nothing enumerates the universe. RABAC states the same caution about its own
definition, that the description specifies the net result and any optimization is permitted that
reaches it.

**`effective ⊆ ceiling` is asserted where the token is issued.** A property that lives only in prose
is re-derived by whoever reads it next, and this one has to hold at every site that builds a permission
set. As an assertion, a path that forgets to intersect with the ceiling fails; as a sentence, it
passes.

**Four behaviours stop being separate stipulations.** No grants means nothing reachable; a resource
carrying no categories is reachable by nobody; an empty category does not satisfy its own condition;
a category can only ever restrict. Each was asserted on its own, and the third was found as a shipped
hole rather than designed. All four are the same consequence of one rule, so they can no longer drift
apart.

**Fail-closed is structural here rather than a matter of appetite.** An object with no applicable
filter keeps its permissions in RABAC, because a NIST RBAC permission is an `(operation, object)` pair
whose object the role has already named. Usher's ceiling carries verbs only, so the same default would
confer everything.

**Union survives unchanged, and the rule that replaces it is known.** A union of pairs kept is still a
subtraction from the maximum, and two grants cannot contradict because neither can deny. Once a
withholding rule exists, filters combine deny-override and it beats any number of grants.

**The reader-facing prose states the true subset.** Nothing is reachable by default, a grant opens a
path, and a category is a condition of entry. The edge is named where the others are named:
withholding takes access away and no grant restores it, and the additive telling can express
everything except that.

### A known-future item stays in the design, because its shape constrains the present one

This is a design rule, not a control. Without it, the present model drifts into a shape the
known-future item cannot fit, and the item arrives as a migration of an access-control schema, where
access is silently widened or dropped for the people it governs.

Scope decides what gets built. It does not decide what gets designed. Where something is already
known to be coming, its design stays in the corpus with enough shape to be checked against, marked as
not in the release rather than removed.

**Removing it is not neutral, which is the part that is easy to miss.** A model with the future item
deleted is free to drift into a shape incompatible with that item, and nothing objects, because the
thing that would have objected is gone. The item then arrives as a migration rather than as an
addition, and a migration of an access-control schema is where access is silently widened or dropped.

**This happened here, inside an hour.** With groups removed, nothing held a role per resource, so the
role ceiling was rewritten as global to the person. That is coherent on its own and incompatible with
groups: restoring them required putting the resource back on the role assignment. Had the global form
shipped, adding groups would have meant migrating every role row rather than adding a table.

**What counts as enough shape.** A roadmap line saying a feature is coming constrains nothing. Columns
and relations do. The test is whether someone changing the present model would notice they had broken
the future one, and a named table with its keys is the cheapest thing that makes them notice.

**What to delete, and it is a narrow class.** Statements that are false: a mechanism described as
shipping when it is not, a claim contradicted by the requirements, a rule superseded by a decision.
Incompleteness is not falsehood, and "not yet" is not "not".

### An unimplemented capability fails closed only where the action has no path

Where a capability exists only to withhold, an application that has not implemented it withholds
nothing, so an owner's or custodian's restriction reads as applied while every column, or for
`unmarked` every principal, still reaches the data.

The vocabulary is deliberately wider than any one service implements, on the reasoning that an
adapter never tests a capability it does not understand, and so nothing opens. That is true of most of
them and false of a specific class, and the class matters because the wide vocabulary is
otherwise a good decision resting on a rule with an unmarked exception.

**The rule holds where a capability permits.** `record.delete` in the vocabulary and no delete path
in the service means there is nothing to reach. Absence of the path is the enforcement.

**It inverts where a capability's _absence_ restricts a path already served by the service.** The
service is answering already; the capability exists to narrow that answer; an adapter that does not
check it narrows nothing. Holding the capability is not what opens the door, so not checking it does
not close one.

| Capability                                                                       | Absent and unimplemented                                                                                                      | Direction                                                           |
| -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `record.delete`                                                                  | no delete path exists                                                                                                         | closed                                                              |
| `record.count`, held without it but with `view`                                  | counts are served anyway                                                                                                      | open, and mild: a count over records the principal may already view |
| `record.count`, held without `view`                                              | the discovery tier is simply not served                                                                                       | closed                                                              |
| `view`, on an aggregation returning values, for a principal holding only `count` | unreachable while the discovery tier is unserved; once served, an adapter checking `count` alone returns extremes and buckets | closed today, and **open** if the tier ships without the check      |
| `field.view` on a restricted column                                              | every column is served                                                                                                        | **open, and severe**                                                |

**The severe row is why field restriction carries the weight it does.** A field capability exists
only to withhold, so a service that has not implemented it withholds nothing, and the grant reads as
a restriction that never happened. Two things already in this design answer it: a missing `field` key
means no partition rather than no columns, so the absence is honest rather than silently permissive,
and field restriction is a seam change rather than a configuration one, so a service cannot be
half-way to having it.

**And it is the strongest argument for the Controller retaining what each adapter declared.**
Without retention, a grant naming a capability unimplemented by its audience is writable, and the
mistake surfaces at query time as an unenforced restriction rather than at authoring time as a
refusal. The same holds one level down for a grant naming a field absent from every catalogue: the
clause built from it matches nothing, and whether that is safe depends on its polarity, since a
positive clause matching nothing denies while a negated one matching nothing negates to match-all.
The `unmarked` category is rendered as exactly that negation. So non-retention does not defer an
error, it converts an authoring mistake into a silent change of level: the category's records are
served at any other level they match, and staged otherwise, where its stewards reach records they hold
no grant for.

### Every defect found in the model has been one axis collapsed into another

This defends nothing; it is a test for Usher's designers. Without it, each collapse reads as a
simplification when made and is found only afterwards as a defect.

Recorded as a test rather than as history, because it predicts where the next one is.

| What was collapsed                 | How it showed up                                                                         |
| ---------------------------------- | ---------------------------------------------------------------------------------------- |
| Scope into the role                | A role held per resource, separate from the grant that scoped it                         |
| Records into the resource          | A category gating a whole resource instead of selecting records within it                |
| Two planes into a ladder           | `curator` retired by resolving it to "an owner or a viewer"                              |
| Meaning into the name              | A `kind` on the category, asserting in Usher what only an adapter decides                |
| Scope into the role, again         | Field restriction as a role-by-column matrix                                             |
| The adapter's knowledge into Usher | A `field_categories` table holding field names Usher never learns                        |
| The entity out of the capability   | Bare actions in the token, unreadable once two entities share one                        |
| Two things into one borrowed word  | `set` meaning both a saved set and whatever else a reader brought                        |
| Two acts into one word             | `read` meaning both the R in CRUD and seeing a record, so four acts met six capabilities |

**The test.** Does this put two independent questions in one slot? Each row above reads as a
simplification at the time and as a conflation afterwards, and the tell is always the same: one field
answering a question that belongs to something else. Roles answer what acts are possible; categories
answer which data; adapters answer what a category means; entities answer what an action acts on.
A design where any of those four answers another is the shape to look for.

**It also explains why the corrections cluster.** Undoing one collapse tends to expose the next,
because the conflated field was hiding the question underneath it. The plane split surfaced the role
vocabulary, the role vocabulary surfaced the capability vocabulary, and the capability vocabulary
surfaced three entities that had been folded into `record`.

### The entity decides the plane, and a relation earns a segment by having a lifecycle

Handing someone an artifact confers no reach, because every read is checked against the reader's own
grants; otherwise a person given an artifact could read records not covered by their own grants.
Keeping the entity list in code also keeps the type and a table from drifting apart for Usher's
developers.

A capability is `entity.action`. The plane is a property of the entity, not of the action:
`record.update` is data plane and `resource.update` is control plane, and both are "update". So the
plane is fixed per entity, and every entity sits wholly in one plane.

**The entities are a fixed list in code rather than a table.** A table of them was the first form, to
store the plane once rather than on each capability. It was replaced because a row can never add an
entity, since a new data-plane one changes the payload type and so the wire format and a new
control-plane one is new API, and a list held both in the type and in a table can drift. Holding it
in code keeps the plane stated once per entity, which was the table's reason for existing. An entity
needs no stored label either: an instance's word for one is instance vocabulary, and the decision on
domain terms keeps instance vocabulary out of Usher's schema.

**The artifact is what tests that rule, and it survives by moving the authorization.** An artifact is
a collection of records assembled and kept by someone, so it is data plane. But handing one to another
person decides who may read something, which is a control-plane shape. Had `artifact.share` existed,
a data-plane entity would confer reach and "granting is the control plane" would be false. It does
not exist, because the authorization moved to the read: every read of an artifact is checked against
that reader's own grants, so handing one over confers nothing and needs no capability. Resolving it
the other way, by calling the artifact control plane, would have made reading one a control-plane
act, which is worse.

**A relation earns its own entity segment when it has an identity and a lifecycle.** `grants` has a
surrogate id, an expiry and a revocation, so `grant.*` is right. `group_users`, `role_permissions`
and `grant_decisions` are links: acting on one is an action on an entity it joins, or on nothing.

**For a link, the entity segment names where the authority sits, which makes it a governance
decision rather than a naming one.** `resource_categories` is the live case. `category.associate`
says whoever governs the category chooses which resources carry it; `resource.associateCategory`
says the resource's owner chooses. Picking a name picks an answer, so this one is held until
custodian scoping is settled. The audit event it owes is not held: that write changes what every
principal reaches and clears the Controller's payload cache, and nothing records it today.

**Answering a grant is an action with no capability**, deliberately. The authority to accept or
decline is inherent in being the person reached by the grant, so `grant_decisions` has no segment and
the empty cell is a statement rather than an omission.

### A resource is registered, not created

This defends nothing. Calling it creation would suggest Usher makes the resource, and would leave
every reader of a role or an audit record, an administrator or an auditor, to tell `resource.create`
from `record.create` by their entity alone.

The capability is `resource.register`, and the word is chosen for three reasons.

**A resource is pointed at, not made.** It is a field and a value already carried by the platform's
records, so nobody draws its boundary: registering tells Usher about a grouping defined by the data.
The word "create" would suggest that Usher makes it.

**It keeps one verb to one act.** `record.create` is the data-plane act of putting records into a
resource, and naming the control-plane act that establishes the resource with the same verb would
ask every reader of a role or an audit record to tell the two apart by their entity alone.

**It still fits a resource registered before its data exists.** A resource must declare its
categories before anything can be submitted to it, so it is often registered first; registering a
study before its records arrive reads as naturally as registering a company before it trades.

The reader-facing documents use the same word: an administrator registers a dataset.

### A resource's data domain is read from the applications serving it

Without it, a submission service could reach the studies of another data domain, and a job writing
Usher's studies into a data store would have nothing in Usher saying which store a study belongs
in. Decided by the developer.

**The applications serving a resource say which domain it belongs to.** iMicroSeq holds two:
environmental data, wastewater, submitted through Lyric into one SONG, and clinical data, viral RNA
sequences, submitted through Muse into another. A study belongs to one domain in practice. A
registration already names every application serving the resource, and an application reaches only
the resources registered as served by it:

1. A steward registers a wastewater study, naming Arranger and Lyric as serving it.
2. Lyric reaches the study; Muse does not.
3. A job creating Usher's studies in SONG finds Lyric among the serving applications and writes the
   study to the environmental SONG.

A resource whose records span both domains names both applications.

**No sample-type detail.** The serving applications already say which domain a resource belongs to,
and a detail repeating them could come to disagree with them.

**Each submission service is registered as an application before anything reads it.** Registering
needs nothing from the application: the key it issues is held in the instance's secret store until
the application's Bridge uses it.

### Usher is the record for a resource's display name and description

Without it, each application would show a resource's text from wherever it found it, and two
applications could show one resource differently. iMicroSeq's portal checked a study against EGO and
then showed SONG's copy of its text, while EGO's copy differed and not every deployment runs SONG.

Every application showing a resource's display name or description reads it from Usher, never from a
data service or an access service Usher replaces, such as EGO, SONG or Lyric. A data service is told
a resource's identifier alone, per § A data service holds a resource's identifier alone. The EGO
import fills each study's display name and description from SONG, the copy people saw, since EGO's
copy can differ from it. Decided by the developer.

| Alternative                                                   | Why not                                                                                     |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| read the text from the data service holding the records       | not every deployment runs the same data service, and its copy goes stale after an edit here |
| keep the access service's copy and the data service's in step | two copies of one text come to disagree, as EGO's and SONG's did                            |

### A data service holds a resource's identifier alone

Without it, a data service would hold a copy of a resource's display name, description or
organization that goes stale after the first edit in Usher, and that nothing reads.

Where Usher's resources are created in a data service, as iMicroSeq's job creating its studies in
SONG does, the data service is given only what it needs to work, the resource's identifier: no
display name, description or organization. SONG accepts a study holding its id alone. A study
created in SONG before this keeps whatever text it held, which nothing shows, since applications read
a resource's text from Usher. Decided by the developer.

| Alternative                                    | Why not                                                                    |
| ---------------------------------------------- | -------------------------------------------------------------------------- |
| copy the text at creation, declared a snapshot | a copy nothing reads discloses more and drifts from the record             |
| keep the data service's copy current           | it needs an update operation SONG lacks, and a second copy to keep in step |

### An application serving a resource reports when it cannot serve it

Without it, a resource a data service failed to take would sit in Usher with grants while the data
service lacked it, and its submitters' uploads would fail with nothing saying why: iMicroSeq's
study-creation failure in reverse.

Each application serving a resource can report that it cannot serve it, and clear the report once it
can. A resource's owners and the platform administrators see the report on the resource in the
management UI. iMicroSeq's job creating its studies in SONG reports a study SONG refuses, and Lyric
and Muse report the same way for a resource they cannot take submissions for.

**An application reports with a subkey of its own key, which a process that only reports holds
alone.** The report-only subkey is derived from the application key as the key's other subkeys are,
so iMicroSeq's study-creation job for SONG holds that subkey and nothing else: it can report and
clear a report, and can neither exchange a credential, read a notice nor open a token. A report holds
a code the application chooses and at most 256 code points of detail, never a record's data. The
resource's owners and the platform administrators see it. Decided by the developer.

| Alternative                | Why not                                                             |
| -------------------------- | ------------------------------------------------------------------- |
| operator alerts alone      | owners and submitters stay uninformed, and the resource looks ready |
| the job's own output alone | nobody who can act on it sees it                                    |

### A resource shows its name and description without a grant only once its owners opt in

Without it, a public page about a resource, such as a study's page in a data explorer, could show a
`grant`-level resource's name only by disclosing it to everyone, with nobody having chosen to.

A `grant`-level resource answers anyone without a live grant as one that does not exist, so its
existence is not disclosed. Its owners may opt in to its display name and description being readable
by anyone, signed in or not. It is off by default. Turning it on is a widening, so it takes effect
only once someone else confirms it, per § A widening takes effect only once someone else confirms it,
within 14 days; turning it off is a narrowing, done alone. Where a data explorer shows resources'
display names as labels, a label reaches a viewer only for a resource that has opted in or that the
viewer holds a grant on. For Indigenous data, whether a study's existence and description are public
can be the community's decision, which is why it is chosen per resource rather than following the
access level. Built when a public page needs it. Decided by the developer.

| Alternative                                       | Why not                                                                       |
| ------------------------------------------------- | ----------------------------------------------------------------------------- |
| make every resource's name and description public | a `grant`-level resource's existence can itself need protecting               |
| make them public at the `open` access level       | the access level governs records, not whether a resource's existence is known |

### A widening takes effect only once someone else confirms it, within 14 days

Without it, one person could open a resource's records to more people alone: an owner or an
administrator widening its access level, or letting its curators reach staged records, exposes
records nobody else agreed to expose. Decided by the developer.

**Narrowing is done alone, and a widening is asked.** An owner or a platform administrator narrows a
resource's access level alone. A widening is recorded as a widening request and changes nothing until
someone else confirms it:

| Asker                                                             | Who confirms                                                     |
| ----------------------------------------------------------------- | ---------------------------------------------------------------- |
| An owner, an administrator who is also an owner included          | a fellow owner, or a platform administrator other than the asker |
| An administrator who is not an owner, on a resource with an owner | an owner                                                         |
| An administrator, on a resource with no owner                     | another platform administrator                                   |

Who may confirm is judged at the decision, against the resource as it then stands. Where nobody else
could confirm, counted when the widening is asked, the asker widens alone, and the record names the
exception.

**A widening request lapses after 14 days.** It is asked for a present need, and one confirmed weeks
later would act on reasoning that may no longer hold. Its asker may withdraw it while it waits, and a
second widening of the same resource is refused while one waits. A later change to the same setting,
by any path, closes it, and so does its asker losing the standing to ask, since two people agreeing
must still hold when the change applies. A request mixing a widening with other changes is refused,
so a confirmer never confirms half of one. A retired resource holds no open widening request: retiring one closes
any it has, and widening
one is refused, since a retired resource's access is never widened. Confirming needs a recent step-up, because it is the act
that exposes records. Confirmers find waiting requests in a list, as with grant requests; notifying
them belongs to Usher's notification mechanism.

### A pending grant lapses after 14 days unaccepted

Without it, a grant offered and never answered waits indefinitely, so a person can accept access long
after whoever granted it had a reason to. Decided by the developer.

A pending grant confers nothing until its holder accepts it. Fourteen days after it was created it
lapses: it can no longer be accepted or changed, it no longer shows its holder the resource, and it
does not stop a new grant to the same holder. An invitation keeps its 7 days. A grant recorded with
its holder's acceptance, as the EGO import's grants are, is never pending.

### The two planes are the same four acts on different objects, which is why `curator` came back

This defends nothing; it is vocabulary. Without a name for the data-plane write role, documents
reached for `owner` instead, crossing the plane boundary and leaving readers to take a records role
for an access role.

`curator` is the data-plane role: create, read, update and delete on **records**. `owner` is the
control-plane role: create, read, update and delete on **access** to one resource. Both carry the
same four acts, and what separates them is the object, not the breadth.

        curator   CRUD on the records reached by a grant
    owner     CRUD on who may reach one resource

**Exact at both grains, because `read` is a capability group.** On records it is `count`, `view` and
`export`, so `curator` holds six capabilities under four acts; on access it is `view` alone. The
asymmetry between the planes is real, and it lies in the members rather than in the acts.

**No role is a point on a scale.** Viewer to curator to owner reads as a ladder and is not one: an
owner reads nothing by being an owner, and a curator grants nothing by being a curator. Documents
that present "owner vs viewer" as coarse and fine permission have collapsed two axes into one, and
every plane inversion in this corpus traces back to that reading.

**The July 2026 rename retired `curator` and September reinstated it.** The retirement resolved it to
"an owner or a viewer, whichever the sentence means", which is the conflation above stated as a
rule. The reinstatement is what the grant-carries-the-role work forced: the case that settles that
decision is one person being a curator on one category of a resource and a viewer on another, and
with only `viewer` and `owner` in the vocabulary there is no name for the data-plane write role, so a
document reaching for one reaches for `owner`. A missing word does not stay missing; it gets
substituted, and the substitute here is the one that crosses the plane boundary.

**Consequence for the corpus.** `rabac-alignment.md` kept `curator` through the July pass and is
correct in retrospect. `terminology-usage.md` records the reversal rather than the retirement. The
glossary carries `Viewer` and `Curator` entries, the second stating the pairing above, because the
role against which every other role was defined had no entry at all.

### The grant carries the role, and nothing states separately what a person is trusted with

Resolving a grant to its holder's whole ceiling would land every grant at their widest role, so
someone an owner meant only to view open records would reach them at curator. A role held per
resource or per group would also leave an owner unable to make one person a curator on one category
and a viewer on another.

A grant says: in this resource, on this category, this holder acts in this role. Being trusted as a
curator is a decision made about a resource and a category rather than a standing property of a
person, so there is no second table asserting it and no two answers that can disagree.

    grants:  HEART_STUDY | controlled | user Ana | curator
             HEART_STUDY | open       | user Ana | viewer

    Ana reaches HEART_STUDY's controlled records at curator and its open records at viewer.

**Rejected: a separate role assignment per holder.** Two relations, one naming a user and one naming a
group, each saying which role is held where. They are one relation split by holder, and splitting it
produced two names for one thing. It also fixes a holder's role per resource, which cannot say that
Ana is a curator on one category and a viewer on another, and that case is real.

**Rejected: a group carrying its own role.** It looks tidier and it is less expressive: a set of
people would then be curators everywhere or viewers everywhere, so a team needing both would be two
groups whose membership has to be kept in step. With the role on the grant, a group is a plain named
set and the same set can be granted differently in different places.

**Rejected: resolving a grant to the holder's whole ceiling.** Someone trusted broadly would have
every grant land at their widest role. What a role permits and what a grant confers are different
questions, and collapsing them answers the second with the first.

**Differing capabilities per category within one resource is the case that settles it**, and it is
not expressible while a role is per resource rather than per grant:

    grants:  HEART_STUDY | controlled | group G1 | curator
             HEART_STUDY | open       | group G1 | viewer

    Every member of G1 reaches HEART_STUDY's controlled records at curator
    and its open records at viewer.

The same holds with a user in the holder column, the only kind written by the first release. A
group is a plain named set either way: it supplies who the grant reaches and never what they may do,
because the grant already says.

### Roles resolve at issuance, so no role travels in the token

Without it, every application would have to know the instance's roles, and changing a role would
mean changing every application. Ruled by the developer.

**Once enforcement holds no policy, a role is an authoring convenience.** In the source model a role
does two jobs: a compact way to assign many permissions, and the first stage of a check evaluated
when access is attempted. This design moves the second job to issuance so that adapters hold no
policy, which leaves roles only the first, and an authoring convenience has no reason to travel in
an enforcement payload. Several roles on one resource become a union of capabilities computed before
the token is written, so there is nothing to collapse into a single field.

| Place                         | What a role does there                                                                       |
| ----------------------------- | -------------------------------------------------------------------------------------------- |
| The management interface      | granting by role rather than by enumerating capabilities                                     |
| The grant store               | which role was assigned, for provenance and for recomputing when a role's definition changes |
| Usher's own API authorization | whether a principal may perform a grant operation at all                                     |

**Ownership is absent from the token for a second, independent reason.** An owner's powers are
management operations, granting, revoking and setting visibility, performed against Usher's own API,
which checks them directly. No adapter enforces them, so the enforcement payload never has to say
who is an owner, and an owner's `unmarked` entry, its reach to staged records, does not say so either.

**The same move retired the detached permission list and the empty list.** With open content a
category like any other, a resource maps to the categories held on it, every reachable record is
reached through a grant naming it, and holding nothing is absence from the map. The additive
rendering and `unmarked` decisions carry the detail. Every resource has `unmarked`, so none is
ungrantable: a resource carrying no concrete category holds all its records there.

### Acceptance is the recipient's decision and is recorded apart from the grant

Folding acceptance into the grant would let a grant to a group take every member past acceptance,
binding them to what for controlled data is usually an obligation they never agreed to, and would
leave a steward unable to see who declined.

A grant is the granter's act. Whether the recipient takes it up is theirs, and it is a separate row:

    Ana | HEART_STUDY | controlled | as curator | CRUD | accepted | 2026-09-18T14:32:07Z
    Bo  | REEF_ARCHIVE | controlled | as viewer | read | declined | 2026-09-18T15:04:51Z

    Ana's token carries HEART_STUDY/controlled. Bo's carries nothing for REEF_ARCHIVE.
    Neither grant is changed by the answer to it.

**The user flows require both halves separately.** A steward shares a dataset and the recipient is
prompted to accept or decline, a declined share notifies the steward, and the recipient's dashboard
shows who shared the data, when, and when they accepted it. A single row carrying a granter's
lifecycle and a recipient's history cannot answer all of that, and revocation acts on one half while
the other is a record of what was agreed.

**The separation is what lets a group hold a grant later**, which is the reason to keep it even
though one holder needs it less. A grant made to a group produces one decision row per affected
member, and they answer independently:

    a grant to G1 on HEART_STUDY / controlled, G1 holding curator

    Ana | through G1 | as curator | CRUD | accepted | 2026-09-18T14:32:07Z
    Bo  | through G1 | as curator | CRUD | declined | 2026-09-18T15:04:51Z

    Ana's token carries it, Bo's does not, and the group's grant is unchanged by either.

So a group grant does not bypass acceptance, which was the objection to groups holding grants at all.
Acceptance was never a property of the grant; it was in the wrong place. A group cannot take on an
obligation, and what a member accepts is what it confers on them.

**The row is an event and the table is append-only.** A decision is a past act, so a later decision
about the same grant is another row rather than an edit, and the current answer is the latest row for
that member and grant. Nothing about a member's access is revised in place, which means no widening
can be introduced by an update.

**The decision time is a UTC instant, never a date.** The rule that selects the latest row needs a
total ordering, and two decisions about one grant can land in the same day, the same hour, or the
same minute. A date-typed column makes the authorization answer depend on row order or on an
unspecified tiebreak. UTC rather than a local zone because the people deciding, the instance, and
whoever later reads the record are not reliably in the same one, and because an offset that shifts
twice a year can put a later decision before an earlier one.

**Nothing stores effective permissions anywhere.** They are computed at issuance from the decision
and what the grant's role confers at that moment. So the table is `grant_decisions`: a name
saying "grants" would claim the row holds the access rather than one person's answer about it.
`user_grants_history` was the alternative and was rejected for implying a current-state twin that
does not exist in this design.

**Revocation and expiry never touch these rows.** Both are the granter's act or the grant's own
lifecycle, so they belong to the group's grant. This table holds one person's decisions and nothing
else, so `expired` and `revoked` are not states on it.

**What is accepted is the outcome, stated per category.** Not membership of a group, but the
capabilities held on one category of one resource. The grantee can act only on that form, because
it is the only form that says what they are taking on, and for controlled data what they are
taking on is usually an obligation rather than a privilege.

**A granter and a grantee decide different things**, which is why these were never one field. The
grant records the granter's decision. The acceptance row records the grantee's.

Four consequences:

1. **A group grant does not bypass acceptance.** It was not a route around a control; acceptance was
   in the wrong place.
2. **The user rows and the group grant cannot contradict each other.** There is one grant and a record
   of each member's decision about it. A record of a decision is not a copy of the thing decided.
3. **The permissions stored on the row are a snapshot rather than a cache.** They are what the member
   was told when they agreed, which is what makes them worth storing and what makes later divergence
   visible. A cache would be refreshed; this is never rewritten.
4. **Divergence has a safe rule: keep what was accepted intersected with what the role now confers.**
   A grant's role narrowing from curator to viewer needs no re-asking, since the member agreed to
   more than they now hold. A widening leaves the added capability unaccepted until accepted.
   Narrowing is silent, widening asks.

**A grant conferred by a rule on `unmarked` requires no acceptance, for two reasons that cover both
settings.** An anonymous request has nobody to accept, and for the registered setting, accepting the
platform's terms of access at registration is the acceptance. So acceptance attaches to grants held
one per holder, and never to what a rule confers.

The `Auto-accept` flag is unaffected and remains the instance-level exception, for machine-to-machine
sharing and internal pipelines where an acknowledgment has no one to come from.

---

### The Controller's clock is configuration, and every duration it measures runs on it

_Reconstructed on 2026-11-25 from the code and the contract; the ruling that made it is not on
record._

The Controller reads time from a clock it is given, never from the environment and never from the
system directly. The durations it measures run on that clock, among them a token's lifetime and its
clock tolerance, and the identity provider's key set, trusted for 10 minutes and fetched at most
once in 30 seconds. Without it, a test needing a known instant could not be written, and a
production instance whose durations ran on different clocks could judge one token by two times.
Production passes the system clock. Tests run on real time, with margins, wherever a margin works,
and pass a fixed or an adjustable clock only where an expiry needs a known instant: expiry at the
instant of issuance, rounding to the second, and a grant lapsing within the second.

### An Usher token carries about a thousand held resources within its 1 MiB cap

This is a limit, not a control. Without the cap, a researcher holding grants on more resources than
the Bridge can read would be issued a token the Bridge cannot read, where the cap refuses them at
issuance instead, though without saying which grants put them over.

_Reconstructed on 2026-11-25 from the tests and the contract; the ruling that made it is not on
record._

The Controller refuses to issue a token over 1 MiB, as `tokenOverResponseCap`, the Bridge's default
response cap. iMicroSeq's public portal held about 23 studies on 2026-11-25, 14 clinical and 9
environmental. Version 1 of the payload holds about 1,000 held resources where an application
serves 1,000, and 200 held where it serves 10,000, well past a tenfold margin over that scale. Past that, the principal is refused
rather than given a token the Bridge cannot read, and a principal holding grants on that many
resources is told nothing about which. A more compact payload, carrying more, is after the first
release. The token size bound in [to-discuss.md](to-discuss.md) is the open question of what to do
before a principal reaches it.

### Revoking a resource's access spares its owners, and retiring it ends theirs

A resource with an owner keeps one until it is retired, and the store checks this at commit.
Without separating the two operations, revoking a resource's access would either be refused at
commit whenever the resource has an owner, or end the owners' grants without retiring the resource
and leave it owned by no one.

_Decided._

**Revoking a resource's access ends every live grant except the owner grants.** It revokes each live
grant on the resource whose role is not `owner`, for the reason given, and withdraws each invitation
to it still pending. The owners keep their grants, so someone stays answerable for the resource while
its access is reviewed.

**Retiring a resource is what ends its owners' grants.** It is refused while any other live grant
or a pending invitation remains, so revoking its access and then retiring is the way to cut a
resource off entirely, owners included. Retiring also takes the resource out of every application's
served set, so each application that served it hears of the change once.

**Cutting the owners off without retiring the resource is suppression's job.** This decision leaves
that path open.
