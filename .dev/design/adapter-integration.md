# Adapter Integration

_Status: designed, not yet a spec. The enforcement seam, the category clause, the cardinality
contract and the failure directions are settled here. What is missing is exact HTTP shapes: request
and response bodies, error codes, and the compile-time field names and types for an adapter._

---

## Concept

Each Overture application integrates with Usher via a **PEP adapter**: a library package specific
to that app, working with the shared Bridge. Their responsibilities together:

1. Intercept incoming requests and extract the user's IdP bearer token.
2. Exchange the IdP token for an Usher token in JWE form (on first request or after TTL expiry).
3. Cache the Usher token for its TTL duration; validate locally on subsequent requests.
4. Apply each catalogue's enforcement result at the app's own hook, having supplied the field
   names its mapping uses.
5. Maintain the revocation channel (push subscription + poll fallback).
6. Enter revocation-uncertain mode and suspend sessions if the revocation channel goes dark.

Items 1-3 and 5-6 are implemented by the shared Bridge library (`@overture-stack/usher-bridge--express`),
whose middleware the host application mounts, and the Bridge renders each enforcement result. Each
app-specific adapter (`@overture-stack/arranger-usher-adapter`, etc.) is handed the Bridge and
adds item 4.

---

## Decided

**JWE decryption is the Bridge's responsibility, not the adapter's.** The Bridge holds the
decryption key (provisioned at application deploy time), decrypts and validates each Usher token,
and never hands the raw JWE, any key or the payload itself to the adapter.

**The Bridge builds the filter; the adapter applies it.** The adapter hands the Bridge, for each
catalogue it serves, the field names its mapping uses, and gets back one enforcement result per
catalogue: `deny` with a reason, `narrow` with a filter, or `allow`. Its job is to apply that result
at its own service's hook. See "The adapter supplies the field name, and the Bridge builds the
predicate" in [decisions.md](decisions.md).

**Content declaring protection is withheld whenever access cannot be established (developer).** This keeps protected content from being served by a deployment that cannot establish
access, or by a build that cannot enforce it. Four requirements hold for every ushered application:

- **Protection follows the content's own declaration, never a switch.** Auth only enables access, so
  no setting turns enforcement off. Whatever the application's configuration marks as protected is
  enforced, and the rest is served as it would be without Usher. Arranger marks a catalogue protected
  with an `auth.json` beside its `base.json`, and once Usher's settings are present, a catalogue
  without one must declare `"access": "unenforced"`.
- **Without a way to establish access, protected content serves nothing.** An application without
  Usher's settings answers for protected content as for a principal holding no grants, before any
  read reaches the data store. It is a legitimate state rather than a fault, so it never answers as a
  server error.
- **Where the data store can, it refuses a reader that does not enforce.** Protected data sits behind
  the store's own permissions, readable only through an account the enforcing build alone uses, so a
  build without enforcement, an older one included, cannot read it however it is configured. A search
  engine's index permissions do this, as do a relational database's table permissions or row-level
  security, and an object store's bucket policies. Where the store cannot, the first two requirements
  are all that hold, and the application's adapter design document says so.
- **Where the data store can hold it, the content's own declaration lives with the data (developer).** An application's configuration can drift from what its data holds, so the store
  carries an `usher` value of its own, which every application reading the data or writing it sees,
  and which changes without moving the data. It holds one of three states, matched exactly, case
  included:
    - `protected`: the content needs Usher's enforcement. A reader whose configuration does not
      enforce the catalogue fails it, and so does one that enforces it while the store still admits a
      reader that does not enforce. A writer refuses a protected record for any destination not
      declared `protected`, unset included.
    - `unprotected`: the content needs none. A reader whose configuration enforces the catalogue fails
      it, since the two disagree.
    - Unset: the application's configuration decides, as without a declaration, and the application
      warns that the declaration is missing.

    Any other value, or a key differing from `usher` only in case, or stores behind one name
    declaring different values, fail the catalogue. A failure is the catalogue's alone: the
    application serves the rest. A store is declared `protected` only after it refuses the reader that
    does not enforce, so an application that has not yet read the new declaration serves nothing
    rather than serving the content openly. Arranger reads the value at startup from each index
    mapping's `_meta`, as its feature-flags reference describes. Where a store has nowhere to hold a
    declaration, the application's configuration alone decides, and its adapter design document says
    so.

**How an adapter receives the Bridge, and each request's result.**

- The adapter takes the Bridge as a parameter and depends at runtime only on
  `@overture-stack/usher-types`. It takes the Bridge's interface and the registration types from the
  Bridge package with `import type`, which is erased at build. The host application imports the real
  Bridge and mounts its middleware, so an adapter's own tests use a fake Bridge, and an application
  that never mounts Usher never loads it.
- The Bridge's middleware resolves the request's access before any read path runs, and attaches it
  to the framework's own per-request store. The host carries that store to every read path
  unchanged.
- Three failures are told apart. A catalogue with no mapping is a startup error. A configured
  catalogue missing from a request's results is a deny. A request that reaches the adapter with no
  results at all means the Bridge's middleware never ran, so the adapter throws and logs an
  error-level event instead of denying quietly.
- Past its grace period the Bridge suspends every granted permission: it serves the open tier alone,
  marked open-tier only, with each signed-in principal marked suspended. A Bridge that has not
  reached the Controller since it started serves nothing and answers 503 itself, before any read
  path runs. See [security-workflow.md](security-workflow.md), "In revocation-uncertain mode".
- An adapter answers a suspended principal by what the open tier can settle, the same in every
  application:

    | Operation                                                                      | For a suspended principal                                                |
    | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------ |
    | A search, facet or count                                                       | served, narrowed to the open tier, with the interface's notice           |
    | An export                                                                      | 503: a file holding only open records would read as complete             |
    | Fetching one object that only a grant could answer, or one that does not exist | 503 for both, so a 503 never tells a protected object from a missing one |
    | A write                                                                        | 503                                                                      |

    An anonymous principal is served the open tier as always, exports included, since nothing is
    reduced for it.

    **In GraphQL, a 503 is an error code rather than a status.** A GraphQL response's status speaks
    for the whole request, so a refused operation answers with a GraphQL error carrying a stable code
    that means temporarily unavailable, with no data, while an HTTP route such as an export answers
    503 itself. Either way the text and the retry interval are the Bridge's own for its 503, so a
    client meets one answer whichever layer refused. Such a refusal is logged as its own event, never
    as the failure that signals a misconfiguration.

    **The interface's notice comes from one header, set by the Bridge.** Every response to a suspended
    principal carries `Usher-Suspended: true`, set by the Bridge's Express layer and exposed to
    browsers through `Access-Control-Expose-Headers`, so an interface shows the notice the same way in
    every application, whatever its API. A principal presenting no credential never carries it, and
    nor does a confirmed one whose grants hold. A client compares against the header's name and value
    as `@overture-stack/usher-types` exports them; [client-integration.md](client-integration.md) has
    what it does with each answer.

- **An export cut short by a row limit says so, and with access enforcement on, no request raises
  the limit.** A file is the read most easily taken further, so the configured limit is a ceiling: a
  request may lower it, never raise it. A cut export says so in its response headers, and in its file
  name too, since a page submitting a download as a form reads no headers. Its count covers only the
  records visible to the principal. Each application marks it its own way; Arranger's is in
  [client-integration.md](client-integration.md) § Downloads.

- **Readiness follows the Bridge only while it is cold.** An application reports itself not ready
  until its Bridge leaves cold, since a cold Bridge serves nothing, and ready in every mode after,
  uncertain included, since the open tier keeps flowing through a silence. Readiness that dropped an
  uncertain Bridge would take open data offline on every instance whenever the channel goes quiet,
  and would let anyone able to cut the channel take the service down. Liveness never depends on the
  Bridge, or a Controller outage becomes a restart loop.
- **Federated search is refused under access control until the federation posture is decided.** A
  narrowing forwarded to another instance cannot be verified there, and would tell that instance
  what the principal holds. An application whose configuration combines the two refuses to start,
  and one wired that way regardless fails each federated request as a misconfiguration. See the
  roadmap's "Federation posture".

- A refused identity, whether expired, invalid or revoked, is answered by the Bridge with one `401`
  and one fixed text before any read path runs, so a refusal never says which it was.
  Its `WWW-Authenticate` challenge, like the `400`'s, is exposed to browsers through
  `Access-Control-Expose-Headers`, so an interface calling from another origin can tell a refused
  identity from any other `401`.

**The request's access is one value, the same from every Bridge.** It is plain, JSON-shaped data,
defined with its validator in `@overture-stack/usher-types`:

    UsherRequestAccess
      version         1
      artifactCreate  one enforcement result for each key the adapter registered, for the records the
                      principal may create an artifact from; it holds exactly the keys results holds
      principal       credential: none, unconfirmed or confirmed; openTierOnly; suspended; and, once
                      confirmed, its subject: as subject while its grants hold, as
                      attributionOnlySubject while suspended
      results         one enforcement result for each key the adapter registered

- `version` lets an adapter refuse a shape it was not built for, so a later extension, such as
  field-level restrictions, fails closed in an older adapter rather than being half read.
- `credential` states what the principal presented, so no adapter infers a state from a missing
  value: `none` for no credential, `unconfirmed` for one the Bridge has not confirmed, and `confirmed`
  for one the Controller vouched for. A credential is confirmed while the Bridge holds a live entry
  for it from an exchange, or when this request's own exchange verified it. An expired entry, or one
  dropped by a notice, confirms nothing, so the principal falls back to `unconfirmed`. The Bridge only
  decodes a sign-in token and the Controller checks its signature at the exchange, so the `sub` of
  an unconfirmed credential is never trusted.
- `subject` is the trusted identity, for log events and for decisions about the principal's own
  data, such as a saved set's owner. Only a confirmed principal whose grants hold carries it. A
  suspended confirmed principal carries the same identity as `attributionOnlySubject`, for
  attribution in log events alone. The type keeps it from an ownership check: reading `subject`
  compiles only once both `credential` and `suspended` are narrowed. `subjectToLog` returns whichever
  is present, and an adapter logs `credential` beside it, so a null is never read as a state.
- `artifactCreate` says which records the principal may create an artifact from. It is rendered from
  the same payload as `results`, but each record counts only where the payload grants `create` on an
  artifact rather than `view` on the record, so a record the principal may view is not thereby one it
  may create an artifact from. The adapter checks it when it creates an artifact, such as a saved set
  in Arranger, and refuses the creation when any record selected falls outside it. It never narrows
  the selection silently to the records inside. For a catalogue open by configuration it answers
  `allow`, as `results` does: an open catalogue lies outside Usher, so the anonymous baseline's
  `artifact.create` does not govern saving there, and turning off the catalogue's saved sets does.
- `openTierOnly` says the results hold the open tier alone, and never whether anything was withheld
  from a result.
- `suspended` says a signed-in principal's grants are on hold: the Bridge is in its uncertain mode,
  or this principal's exchange failed while the notice stream is healthy. A principal presenting no
  credential is never suspended, and an unconfirmed one always is: signed in, identity unconfirmed,
  and served the open tier. It lets an adapter tell "holds only open data" from "grants on hold",
  which call for different notices and, for an export, a different answer.
- It never carries the token, the payload or the grants: the adapter receives decisions, not their
  inputs.

Being plain data, it can be published as a JSON Schema, so a Bridge written in another language
produces the same value.

**Each framework's own per-request store carries it, under the key `usher`.** `attachAccess` validates
and freezes the value and writes it to the store it is handed; `readAccess` returns it, and throws
when it is missing, invalid or of an unknown version. Adapters read only through `readAccess`, never by
the key. Each Bridge's thin framework layer uses the store its framework provides, staying idiomatic
rather than inventing one: `res.locals` in Express, a request decorator in Fastify, `ctx.state` in Koa.
Nothing about the value depends on which. The store is explicit rather than an `AsyncLocalStorage`,
so an adapter's callback depends only on what it is handed. Typing the store follows the same split: the
Bridge for a framework declares `usher` on that framework's store type, such as Express's `Locals`,
while `@overture-stack/usher-types` stays free of any framework.

**A saved set records how it was saved, as a state, and its creator's identity never leaves the
server.** A saved set is the first artifact an application keeps (see
[permissions-model.md](permissions-model.md)), reached as a record is, per
[decisions.md](decisions.md) § A saved set is reached as a record is. These rules apply where the
application is told who is asking; an application that is not told keeps its earlier sharing rules,
apart from the creator's identity, which no deployment serves.

| Saved by                               | Recorded as                                        | Reached by                                                                                     |
| -------------------------------------- | -------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| A confirmed principal, grants in force | `principal`, with its subject                      | its creator, listed, and whoever it is shared with; to anyone else it answers as a missing set |
| A principal presenting no credential   | `anonymous`                                        | whoever the base grant for unowned sets admits, by naming it; listed to no one by default      |
| A suspended principal                  | nothing: the save is refused                       | no set exists                                                                                  |
| An application not told who is asking  | `unattributed`, keeping the client's value as data | everyone, listed                                                                               |

- **Every read of a set narrows its records to the reader's own access**, under any server-side
  filter, Usher's or the application's own. Handing someone a set confers nothing.
- **The creator's identity is used on the server alone**: to list a principal's own sets, and by
  operators querying the store directly. No reader is served it, the creator included.
- **A set records the resources its records held when it was saved, and the categories they fell in,
  each paired with its resource**, used on the server alone like the creator's identity, and
  consulted by no read, per [decisions.md](decisions.md) § A saved set records the resources it drew
  on, used on the server alone.
- **A principal's set serves its saved query to its creator alone.** An anonymous or unattributed
  set serves its query only to a reader whose grants reach every record listed in the set, per
  [decisions.md](decisions.md) § An unowned set's saved query goes only to a reader reaching every
  record it lists.
- **A client filters, sorts and aggregates sets only on fields served alike to every reader of the
  set.** A field narrowed or withheld per reader is refused as a filter or sort key, and empty in an
  aggregation, since otherwise it answers guesses about the value it hides.
- **A set saved before these states existed is read as unattributed**, by a written rule rather than
  from the missing value.

**User IDs (not email addresses) are the identifiers in all API interactions.** The Bridge
presents the user's Keycloak subject (`sub` claim) to the Controller's token exchange endpoint.
The `PermissionsPayload` carries the `sub` as the user identifier. Any adapter feature that needs to
display a user's name or email (for example, a "shared with me" listing showing who shared a
resource) resolves that display information by calling the Keycloak admin API at the portal/app
layer, not by reading email from Usher.

**Adapter config shape is the adapter's own concern, not an Usher pattern.** Usher's contract
with the adapter ends at the enforcement result, rendered by the Bridge from the payload and the
mapping the adapter supplies. How the adapter applies that result at its service's own hook, and how
it describes its mapping, are the adapter's design problem. Each adapter defines its own config schema
appropriate to its target service. Examples:

- The Arranger adapter: maps resources to catalogues, fieldNames, and fieldValues for SQON filter
  injection. Must be catalogue-aware to prevent a grant scoped to one index from leaking into
  a query targeting a different index, even if both indices contain the same fieldName. A catalogue
  here is the unit [glossary.md](glossary.md) defines, and an Arranger catalogue can hold more than
  one of them.
- The Lyric adapter: maps resources to whatever Lyric uses to scope write and read access (submission
  schemas, project identifiers, etc.).
- The SONG, Score and Lectern adapters: each defines its own config shape.

Usher's adapter-integration.md does not prescribe a shared config format across adapters.
Each adapter's design document (co-located in that service's repo) owns its config schema.

---

## Decided, by topic

### Decryption key distribution

Settled: the key is symmetric, one per Controller-and-application pair. The Controller generates it
when the application is registered and keeps it encrypted, and the application receives it once,
through its own secrets; see [schema.md](schema.md) § Applications. Adapters hold none. A key is
rotated by issuing a second one: an application holds at most two live keys, so its replicas move to
the new key while tokens sealed under the old one stay readable, and the old key is revoked once
every replica has restarted. Who triggers a rotation, the key-encryption key's included, how often,
and how an admin sees that an old key has stopped being used, are tracked in the roadmap.
`confirmed_at` cannot say the last of these, since it marks the first replica to use the new key,
never the last.

The application reads its key from the environment at start, as `USHER_KEY`, so a new
key reaches an application only when it restarts. A rotation keeps the old key live until every
replica has restarted, which is why an application can hold two live keys. How the key reaches that
variable belongs to each deployment: the design names the variable and leaves delivery to the
deployment's own secrets.

Options considered and not taken:

- Prescribing one delivery for every deployment, such as a variable set by hand at deploy time:
  deployments already keep secrets in their own ways, and one prescribed route would bind them all
  to it
- Issued by the Controller itself via a key-exchange endpoint requiring mutual TLS or a bootstrap
  token

### API contract

The contract is `apps/controller/openapi.json`, served with the API documentation page at
`/api-docs/openapi.json`. It defines every endpoint, request and answer shape, problem code and
authentication scheme: the Management API, the token exchange at `/exchange`, the revocation
channel's poll at `/notices` and push at `/notices/stream`, and the serving reports at
`/serving-reports/{externalId}`, where an application serving a resource reports that it cannot serve it.

### Per-app translation design

The Bridge translates the permissions payload; the adapter applies the result. For each catalogue an
adapter serves, it gives the Bridge the field names its mapping uses, and the Bridge returns one
enforcement result: `deny` with a reason, `narrow` with a filter, or `allow`. The adapter applies it
at its own service's hook, so the translation is tested once, in the Bridge, for every application.

## Writing an adapter design document

An adapter's own design document is what someone builds from, so its failure modes are enforcement
failure modes. These came out of reviewing the first one and are stated generically because the
next adapter will hit them in the same order.

**A terminology table is consulted, not read, and it wins.** Where a table defines a term one way
and prose corrects it fifty lines later, the table is what a reader takes away, because nobody
consults prose to look up a word. Fix the table first when a model changes; every other correction
reads as inconsistent while it stands.

**Attribution makes a line unquestionable, so attribute claims rather than conclusions.** "Agreed
with the authorization owner" stops a reader querying a sentence, and it stays stopped after the
agreement is superseded. Worse, it can circulate: an owner may have agreed to a claim while working
from the document's own premise, so the attribution certifies a conclusion against a source that
inherited it. Record what was agreed and when, so a reader can tell whether the agreement predates
the change.

**A finding can outlive the problem it describes.** An audit item flagged as the most consequential
open question stays flagged after a replacement resolves it, and it then argues that a fixed defect is still broken. When a section is replaced, re-check the findings that pointed at it.

**A resolved section is where a retired premise survives longest.** Open questions are honest about
being open and get re-read. Closed ones carry authority and do not. When a model changes, audit what
the document is confident about before auditing what it admits is unsettled.

**A closed defect described as open is the mirror image of a stale resolution**, and both hide in
sections that read as settled. A fix rarely updates the prose describing what it fixed,
especially when it closes something as a side effect of closing something else. The result is a
severity claim inside a section describing current behaviour, which is exactly the sentence most
often quoted unchecked. Re-check what a document says is broken as often as what it
says is settled.

**A correction has a blast radius, and editing in place hides it.** Fixing a premise in the
paragraph you are looking at feels complete there, and nothing prompts you to ask which downstream
claims depended on it. Searching for the premise's wording will not find them, because a downstream
claim is phrased in the vocabulary of the conclusion it drew, not of the premise it drew it from: a
correction to what a resource is survives four paragraphs later as an assumption about what a
container is.

So after correcting a premise, list what it licensed and search for _those_ claims. The check that
you have: name a sentence elsewhere that changed as a result. If a premise correction changes
nothing else in the document, either the premise was inert or you have not looked.

**When a structure is scheduled to change, pick the fix that is correct before and after.** A fix
chosen against the present shape can be right at review and wrong once the planned change lands,
and it will not announce the transition. The published documents here have no generated index today
and will have one when they move to the platform site, so hand-writing a list of them would be
correct now and a stale duplicate later, while a single link into the directory is correct in both
regimes. Prefer the fix that does not encode the current structure.

**When a canonical form lands, sweep the stopgaps.** A named constructor arriving does not remove
the hand-written encodings written before it, and a document holding three ways to express one condition invites an implementer to choose the one that fails open.

---

**The resolution sequence is normative, even though the translation is not.** How an adapter renders
a filter into its service's query language is its own business. The steps by which it decides _what_
to render are not, because that is where the model lives, and an adapter that gets them wrong is
wrong regardless of how well it translates.

Per protected type, per request:

1. **From config:** the field naming a record's resource, an optional list of resources, and the
   category mapping: each global category's condition, each resource category's condition under its
   resource, and the categories declared absent.
2. **From the token:** this principal's `(resource, category)` pairs, every global category Usher
   defines, and each named resource's own resource categories.
3. **Intersect.** The visible set is the pairs whose resource is configured for this type.
4. **Empty intersection denies** this type. Not the absence of an entry: absence of an _overlap_.
5. **Otherwise narrow**, with one conjunction: the resources held, a `not` around the known
   resources not held, and, for each category, a `not` excluding its records within the held
   resources lacking it, plus one for unmarked records where some held resource lacks them. Each
   category test is its condition alone, and the filter grows with categories rather than
   resources.
6. **For a derived artifact, the narrowing is the ceiling**: an `in` over the configured resources the
   principal holds, record `view` on every category each offers, and a `not` around an `in` over the
   complement, so an artifact passes only when its provenance is non-empty and lies wholly within
   what the principal holds.

**Step 5 carries the whole model.** The resource test is a positive match on the resource field. Each
category is a condition in the category mapping, and `unmarked` has no condition of its own: it is the
records matching none. So the filter's exclusions are negative where the resource test is positive,
which is inherent to requiring every category a record matches, and it is where the guards in
[decisions.md](decisions.md) come from: the Bridge checks the rendered filter against its payload,
and a record matches a category only when its condition holds for it.

**How the clauses compose, which is an invariant rather than an implementation note.**

    within the filter        AND   the resources held, the complement, one exclusion per category
    within an exclusion      AND   the resources lacking that category, and its condition
    against the client   AND      always, at every depth

A correct emitted filter is an AND whose enforcement side is itself an AND of the resources held and
one exclusion per category. **Any mechanism that can
produce OR between the enforcement filter and a client-supplied clause is a disclosure defect,
whatever depth it occurs at**, and it does not become acceptable because the client clause looks
harmless: a client controls its own half, so an OR there is a client-controlled bypass of
enforcement. This matters most in aggregations, where a widened filter discloses through a count
without returning a single record, and where the existence invariant is hardest to defend.

**The resource and the categories are both tested, and testing only the resource would be a
different model.** A category selects records within a resource; it does not decide whether the
resource is reachable. Narrowing on the resource field alone would make a resource of mixed
sensitivity unreachable in full until it was registered as several resources, so its public records
would not be public.

**Denial is per type because it cannot be per request.** A single query document can select several
types whose configured resources differ, so one selection may be denied while another is permitted
and the request must still run. There is no whole request to refuse, and refusing one is not even
well-formed at a layer that has not yet resolved which types were asked for. Recovering a
request-level short-circuit would mean parsing and interpreting the query document upstream, which
is a pattern that fails as soon as someone renames a variable.

This is also why a denied selection costs a round-trip rather than being rejected cheaply. That cost
is structural rather than an oversight, and it was never avoidable for a mixed request.

**Step 4 is the one to get right, and one-resource-per-type hides the error.** Where a type holds
records from exactly one resource, "no entry for this type" and "no overlap" coincide, so an
implementation can trigger on the first and appear correct. Where a type holds records from several,
they diverge: a principal holding two of five studies in a catalogue has no entry for the catalogue
and must still see two studies' records. Refusing the type is wrong; filtering is the answer.

**Step 6 has a trap, and step 5 does not.** A record whose field value matches no configured
resource is excluded by step 5, because the positive clause does not name it. The same unconfigured
value in an artifact's provenance is absent from the complement, so step 6 does not exclude the
artifact. **The same defect therefore fails closed on records and open on artifacts**, which is why
an unmapped value must deny rather than be skipped.

**Config granularity is per catalogue, and getting this wrong is silent.** An application's own
container can be coarser: Arranger lets one `catalogueId` compose additional queryable types into its
schema, and such a type is backed by a structurally unrelated index while inheriting that Arranger
catalogue's resource field name. Each body of data with its own store and schema is its own catalogue
and needs its own configuration, whatever the application calls the container.

The failure is not a missing restriction. A filter naming a field absent from that type's index is
emitted verbatim and matches nothing, so **everything of that type disappears**. Point the same
mechanism the other way and the documents disappear instead. Either way it presents as data loss
rather than as an authorization error, which is the hardest kind to attribute.

Before configuring a resource field name, enumerate every queryable type in the application's catalogue, not
just the document type it was built for. A type whose access question is answerable from the record
and the authenticated identity alone should not be receiving a permission-derived filter at all; see the
self-scoping rule below.

**The resource field name is per-catalogue config, and catalogues within one instance will differ.**
For MVP the adapter filters on a single field naming a record's resource. That field name is adapter
config chosen per catalogue, and Usher never learns it. An instance's bodies of data typically
arrive through different submission services and expose different fields for the same role, so an
adapter that assumes one field name per instance is wrong.

An adapter must establish four things about a candidate resource field before relying on it. The
values are instance facts and belong in that integration's own record; what generalizes is that
each must be checked rather than assumed:

- **It holds one value per record, which is a contract rule.** A positive `in` clause is existential
  over a multi-valued field, so a record holding two resources would satisfy either one's test. The
  rendering hides a record holding a known resource the principal does not hold, where known means
  registered or named in the payload, and excludes a record any of whose resources lacks a category
  it matches. The adapter's startup check refuses a
  catalogue holding records with more than one resource value, with a message naming how many and
  never a value; where the engine refuses the check itself, because inline scripts are disabled or
  the field has no doc values, the catalogue is refused too, naming why. Decided, replacing
  an earlier plan for report-only sampling that left the catalogue running: a reported violation is a
  live disclosure, so it fails closed. Drift after startup is what the complement test covers, and a
  second value registered nowhere is the residual, held by the contract.
- **The field's `nested` configuration is correct**, which the search layer now derives from the
  index mapping at every call site rather than from configuration, so a missing list throws instead
  of compiling a flat filter. That closes the misconfigured-nesting half of this family and leaves
  cardinality: no mapping can express it.
- **Its values were observed, not read off a label.** A field's display label can describe something
  other than what the field holds. Choose a resource field from actual values.

**Two failure modes push in opposite directions, so no clause shape is safe against both.** The obvious reading, that positive clauses are the safe ones, holds for one and
inverts for the other.

| Failure                           | Positive `in`                                              | Negated `must_not` over the complement     |
| --------------------------------- | ---------------------------------------------------------- | ------------------------------------------ |
| The field name is wrong or absent | matches nothing, **fails closed**, noticed within the hour | matches everything, **fails open**, silent |
| The field gains a second value    | matches more, **fails open**                               | excludes the record, **fails closed**      |

`terms` is existential over a multi-valued field, so a record whose resource field holds
`[HEART_STUDY, REEF_ARCHIVE]` satisfies `in(resource, [HEART_STUDY])`. That is what makes the second
row's left cell the dangerous one, and the resource clause is positive with no exclusion counterpart
to hide behind. So the exposure sits on the clause that reads as the safe one.

**A record holding two resources is outside the contract, whatever categories exist.** Each resource
has owners who decide who reaches its records, so a record in two resources could be shared by
either owner without the other's say. That is why one value per record is a contract rule rather than
a judgement that depends on the deployment.

**Evidence level, stated because this claim is load-bearing.** That a `terms` clause matches a
document when any one of the field's values is in the list is Elasticsearch's documented behaviour,
confirmed by reading the emitted query rather than by running it against a live index. Two tests
close it, and they are different tests with opposite assertions: index a document whose resource
field holds `[A, B]` and filter on `A`, then assert it **does** come back, which confirms how the
clause behaves; and assert on the same fixture that it does **not**, which states the access
requirement and fails today. Collapsing them produces a failing test that reads as a closed boundary.

- **The term is not overloaded elsewhere in the instance.** A single word can name several
  unrelated concepts across services in one platform: a submission scope, an entity attribute, and a
  connector-level constant. Conflating two yields a filter that is syntactically valid and
  semantically wrong.

**Establish what a query-language operator does by running it, never from reference documentation.**
Every enforcement dependency gets confirmed by running the compiler and reading the emitted query.
This is not a general caution. Published operator documentation for the query language used by the
first adapter target was found to describe two operators in terms of each other, in exactly
the case where they differ, and a design that took the documented meaning to express subset
containment would have emitted an existential predicate where a universal one was required: the
permissive direction. The idiom that is actually correct was documented nowhere.

The general form is worth recognizing, because it appeared twice on this path from different
directions: **a safety property attributed to the wrong layer.** Operator documentation attributed
a behaviour to a name. Separately, a finding that a submission service "fails secure on empty query
combinations" attributed that guarantee to the query language when it belonged to a particular
library pairing, so it inverts silently when that pairing changes. Neither misattribution produces an error when
what it depends on changes, which is why the check has to be execution and not reading.

**Enforcement must be installed at every layer that serves protected data.** An instance where
only one service layer has an Usher adapter enforcing grants is incompletely protected: the unguarded
layer leaks. For a platform where data enters via a submission service (Lyric) and is queried via a
search service (Arranger), both must enforce grants independently. Read enforcement in Arranger does
not prevent unauthorized data entry through Lyric, and write enforcement in Lyric does not prevent
unauthorized reads through Arranger. The grant model is the same across both, since the same grants
token issued for a resource covers both layers, but each layer must have an adapter that verifies
and enforces it. Omitting an adapter at any layer is a deliberate architectural decision that leaves
that path open, not an acceptable default.

**Platform admin bypass is an adapter-layer decision.** A PEP adapter may learn that the principal
is on Usher's list of admins, never from a role in the IdP token, and skip SQON filter injection for that request,
allowing platform admins to query without category restrictions. This bypass does not produce
an Usher token entry; the adapter must log each bypass event with user ID, timestamp, and reason
(`platform_admin_bypass`). The bypass is optional per adapter and per instance; see
[admin-model.md](admin-model.md) for the full design and the tradeoff between adapter bypass and
the self-grant flow. Do not implement bypass as injecting an empty filter: an empty filter may produce the
correct result but silently drops the audit requirement. The bypass path and the audit emission
must be explicit.

**Absent resource: reject at the router, never attempt filter construction.** When an Usher token
is valid but contains no entry for the adapter's protected resource, the adapter rejects the request
before filter construction begins.

The response shape is a choice **among indistinguishable shapes**, not an open one. An earlier
version of this line said the choice was the adapter's own, which was too loose:
the adapter picks which shape suits its service, and does not get to pick whether "does not exist"
and "you lack access" are distinguishable. A 403 confirms existence, which for a search endpoint is
itself a disclosure.

Indistinguishable covers more than the wording. Response time, body structure, side effects such as
an audit event or a rate-limit counter, and cache or retry behaviour must not differ between the two
cases either, or the message is theatre and the endpoint is still an enumeration oracle. Timing is
the one most often missed.

The refusal says the same thing to every principal, with no exception. An earlier calibration
relaxed it for someone holding a lapsed or unaccepted grant, and it was dropped because an adapter
cannot identify such a person: a grant that is not live puts nothing in the token, so a lapsed grant
and a stranger arrive looking identical. The calibration existed to prevent a support load, and Usher
now carries that load instead by telling the person directly. See the existence-denial invariant in
[permissions-model.md](permissions-model.md), and "A refusal carries no exception, and expiry is
announced rather than inferred" in [decisions.md](decisions.md).

Expressing denial as an empty filter is wrong for any target service. An empty exclusion set does
not mean "deny all"; it means "exclude nothing from scope." The existence-denial invariant
(unauthorized users must not learn that records exist, even through aggregate counts) survives only
if the rejection happens before any result is computed.

**Fail-secure when the Bridge cannot deliver a resolved permissions payload.** If the Bridge cannot
complete the token exchange (Usher unreachable since the Bridge started, or decryption failed), the
upstream middleware layer must return 503 before the translation callback is invoked. Past the grace
period, a Bridge that started cleanly serves the open tier alone instead, as above. The callback must never be called with a null or absent
permissions payload; the fail-secure principle extends to the grants-not-yet-loaded case: the Bridge
yields 503, not an empty-access token.

**Say whether the data store can refuse a reader that does not enforce, and how.** The contract's
third requirement under "Content declaring protection is withheld whenever access cannot be
established" holds only where the store has permissions to give. Name the account each build reads
with and the permission that keeps protected data from the other. Where the store has none, say that
the requirement does not hold there, so nobody assumes a guard that is not in place.

## Known requirements

The full responsibility split between Bridge and adapter is in [architecture.md](architecture.md).
The lists below summarize the requirements relevant to implementation, including specifics not
captured in the component description.

**Bridge (`@overture-stack/usher-bridge--express`), shared by all adapters:**

- Hold its own application's JWE key. The key is symmetric: the Controller generates it when the
  application is registered, and the application receives it once, through its own secrets.
  Rotation is the part still open
- Exchange the user's IdP bearer token for an Usher token in JWE form with the Controller; for
  unauthenticated requests, perform the exchange with no bearer token to receive an
  anonymous Usher token containing only open-tier grants
- Decrypt and validate the Usher token, and render one enforcement result per catalogue from it
  and the adapter's mapping, following the producer rules in [decisions.md](decisions.md) ("The
  Bridge's filters carry no empty group, no empty exclusion and no pivot")
- Cache the Usher token; validate locally within the TTL window
- Maintain the revocation channel: SSE or WebSocket push with reconnection logic, and poll
  fallback at a configurable interval
- Enter revocation-uncertain mode after the grace period: render each signed-in principal from the
  last anonymous payload, marked suspended, so the open tier, which needs no grant and so has nothing
  to be uncertain about, is still served; the application answers 503 to what the open tier cannot
  settle
- Signal to the adapter that a result is open-tier only, so the interface can say so rather than
  showing a silently reduced set. The signal describes the principal (anonymous, or holding nothing
  beyond the open tier), never whether anything was withheld from a result, since a signal that
  depends on what was withheld is an existence oracle (see "A denial is named at catalogue level,
  and never at record level" in [decisions.md](decisions.md))

**Adapter (per-app, e.g. The Arranger adapter), specific to each integration:**

- Supply the Bridge, for each catalogue it serves, the field names its mapping uses
- Refuse, at startup, a category condition on a field the index lacks
- Read each request's enforcement results from the request context, and apply each catalogue's
  result at the app's own hook: deny, narrow and allow, each by its own expression
- TTL, grace period, and poll interval must be configurable per Bridge

Arranger-specific design (enforcement results to SQON server-side filters, the two-layer
request/callback contract, Phase 0 audit consequences, and the mock-first implementation
approach) is in the Arranger repo under
[`.dev/docs/arranger-auth/`](https://github.com/overture-stack/arranger/tree/main/.dev/docs/arranger-auth/),
with [`usher-adapter.md`](https://github.com/overture-stack/arranger/blob/main/.dev/docs/arranger-auth/usher-adapter.md)
as the entry point for the adapter design proper. The Phase 0 audit that identified three bypass
paths on the current enforcement seam is in
[`phase-0-audit.md`](https://github.com/overture-stack/arranger/blob/main/.dev/docs/arranger-auth/phase-0-audit.md).

**Logging (shared responsibility between Bridge and adapter):**

Usher logs who holds what grants and when that changes. It has no visibility
into whether a token was used or what data was returned. Access decisions happen at the adapter
layer and are that application's audit responsibility.

Each adapter emits one structured event each time it applies a result or refuses a request, from
its filter callback, since only the callback knows a result was applied:

| Event                            | Level | Fields                                                                                   |
| -------------------------------- | ----- | ---------------------------------------------------------------------------------------- |
| `access_enforcement.denied`      | info  | `catalogue`, `credential`, `readPath`, `reason`, `requestId`, `suspended`, `userId`      |
| `access_enforcement.permitted`   | info  | `catalogue`, `credential`, `enforcement`, `readPath`, `requestId`, `suspended`, `userId` |
| `access_enforcement.unavailable` | warn  | `catalogue`, `credential`, `readPath`, `requestId`, `suspended`, `userId`                |

`enforcement` is the arm the Bridge returned, `narrow` or `allow`, recorded whenever the adapter ran.
A boolean saying only whether a filter was applied cannot tell a catalogue open by configuration
from a narrowed request, and a missing entry is what enforcement not running looks like. `reason` is
the deny's own, `no-grants` or `unknown-resource`, or `no-result` for a configured catalogue missing
from the request's results. `userId` is what `subjectToLog` returns: the subject of a confirmed
principal, suspended or not, and null for any other. `credential` beside it says which state a null
stands for.
`requestId` is generated by the application for each request, never taken from a client header, and
the same on every event one request causes. The time is the log envelope's. The names are camelCase,
as the audit envelope's are. See the enforcement result in [decisions.md](decisions.md) § Holding no
grants is a distinct state, never an empty filter.

An adapter records the catalogue a result applied to, never the resources or categories inside it:
it receives a filter, not the payload, and Usher's own trail records what each token granted. The
two join on `userId` and the time of the exchange.

These events must never contain the Usher token payload, raw bearer tokens, or health record
identifiers.

A complete audit trail for a health data access event requires correlating Usher's policy logs
(permission in place) with the adapter's access logs (permission exercised). Consuming applications
must ensure their adapter logs are shipped to the same log aggregation infrastructure as Usher's
logs, with a shared `userId` field suitable for cross-system correlation.

**Protection follows the content's declaration, and an application's own filtering stays its own.**
Enforcement applies to principals, people and service accounts alike, to whatever the content
declares protected, as "Content declaring protection is withheld whenever access cannot be
established" above rules. An application may also narrow what it serves for reasons unrelated to
principals, such as serving a subset of its data, and that filter applies whether or not its content
is protected. Where content is protected, an application unable to apply its own filter beside
Usher's refuses to start, naming both, rather than drop either. Dropping its own would serve what it
meant to withhold, and dropping Usher's would serve protected content unenforced.

**Every application reads the Bridge's configuration under the same names**, whenever any of them is
set. A missing or malformed value then refuses startup, naming the variable and never its value.
Whitespace around the key's value is ignored, since it is never part of a key and a
pasted value often carries it. The Bridge's tuning options keep their defaults, with no variable
until one is needed.

| Variable                 | Feeds                                           | Rule                                                                       |
| ------------------------ | ----------------------------------------------- | -------------------------------------------------------------------------- |
| `USHER_KEY`              | the application's key                           | a secret, shown once when the key is issued; never committed, never logged |
| `USHER_AUDIENCE`         | the application's audience identifier           | the identifier Usher generated when the application was registered         |
| `USHER_CONTROLLER_URL`   | where the Controller answers                    | `https`, or `http` to a loopback address only                              |
| `USHER_EVENT_SOURCE`     | the CloudEvents `source` of the Bridge's events | the same on every replica of the application                               |
| `USHER_ISSUER`           | the issuer Usher's tokens carry                 | the Controller's own                                                       |
| `USHER_PAYLOAD_VERSIONS` | the payload versions the application reads      | optional: a comma-separated list, `1` by default                           |

---

## Open questions

### Category dictionary introspection

**The problem.** An adapter's configuration maps each category to a predicate over its own schema's
fields, and an instance may also add capabilities beyond Usher's own, so this endpoint's dictionary
covers both vocabularies rather than categories alone. The list of categories lives in Usher. Today
nothing connects the two, so every instance transcribes Usher's dictionary into each adapter's
configuration by hand, once per schema, and keeps it in step by remembering to.

**The proposal.** An introspection endpoint on the Controller returning the category dictionary,
reachable only by a Bridge and encrypted under a subkey derived from that application's key.
Adapter configuration is then generated against it rather than copied.

**What it carries, and what it must not.** Usher has only category names, so that is all it carries:
what a category selects is defined per schema and Usher never learns it. So this does not weaken
data-agnosticism, and it must not become a route to enumerate resources, grants or principals, which
would make it a second and unaudited read of the policy store.

**Why it is encrypted rather than open.** The dictionary is disclosive on its own: it names what
kinds of governed data exist on the platform. A subkey derived from the requesting application's key
reuses the key material already provisioned for Usher tokens, adds no new distribution problem, and
keeps the list unreadable to anything that is not a Bridge. The application key itself is only ever
the HKDF input for every subkey, and every use, Usher tokens included, has its own subkey, so no key
serves two purposes.

**The check it was first proposed for runs on the payload instead.** Computing `unmarked` by
complement needs a compensating control: where `unmarked` means "carrying none of the mapped
categories", an unmapped category is not in the set being subtracted, so a record carrying it and a
level is served at that level without the category's restriction. The failure is silent and points the wrong way: an unmapped
category does not hide its records, it exposes them. A list of category names cannot close that, since
it does not say which resources offer the gap, so the check reads the categories each resource offers,
which the payload carries. See the three states, and where the check runs, in
[decisions.md](decisions.md), under "The `unmarked` complement is where an unrecognized category
fails the other way" and the section after it. What remains for this endpoint is generating
configuration, a convenience, and post-MVP.

**A category appears for one of three reasons, and only the third is urgent.**

| Why a category appears                          | Risk while the adapter does not know it                 |
| ----------------------------------------------- | ------------------------------------------------------- |
| segmentation planned ahead of an upload         | none; no records carry it yet                           |
| data is being or has just been uploaded         | the adapter cannot select the arriving records          |
| data already present is being further segmented | **records currently served as open are no longer open** |

The third is a tightening, which makes it the same shape as revocation: it has to reach the adapter
promptly or the adapter keeps serving as open what has just stopped being open. The first two are
harmless if they arrive late.

**So the dictionary follows the revocation channel rather than a polling interval**, for the same
reason as revocation: the cases that can wait are the ones that widen, and the case that cannot is
the one that narrows.

**Mapping is configured application-side first, then in the Controller, and both before any record
carrying the category's value is indexed**, because the check compares registrations with what Usher
declares and never reads the data, and because the two orders fail differently. Map the category in the adapter before defining it in Usher, and the adapter's
predicate subtracts from `unmarked` while nothing yet grants the category: matching records are hidden
until Usher catches up. Define it in Usher first, and once a resource offers it, the Bridge withholds
that resource from every catalogue not yet mapping it: closed as well, but the whole resource rather
than its matching records, until the adapter catches up. Without the check below, that order served
the matching records to everyone.

**Which makes the two mismatches different faults, not one.**

| Mismatch                                                   | What it means                                               | Response                                                         |
| ---------------------------------------------------------- | ----------------------------------------------------------- | ---------------------------------------------------------------- |
| the Controller knows categories the adapter does not       | the adapter cannot select records it is supposed to exclude | refuse: this is the leak                                         |
| the adapter maps categories the Controller does not define | predicates nobody grants against, hiding records needlessly | warn, once this endpoint gives the full list: nothing is exposed |

**What a registration carries**, for each catalogue: the resource field name, the category mapping
(each global category's condition, and each resource category's condition under its resource), the
categories declared absent, an optional resource list, and whether the catalogue is open by
configuration. An adapter registers at startup, so a corrected
mapping takes effect when the application starts again.

**The check runs in the Bridge, catalogue by catalogue, and withholds resources rather than blocking
an application.** A mapping belongs to one catalogue and a token covers the whole application, so
the Controller cannot withhold a resource from one catalogue alone. The Bridge holds both halves: each
catalogue's mapping and declared absences from the adapter's registration, and what Usher defines
from the payload's `globalCategories` and `resourceCategories`. A resource category the catalogue
does not define withholds the resource offering it:

    catalogue maps       controlled, indigenous
    STUDY_A offers       unmarked, controlled             -> rendered
    STUDY_B offers       unmarked, controlled, nation_a   -> withheld from this catalogue

An omitted resource already means no access, so this needs no new enforcement path and no new
failure mode. It also contains the fault: an unmapped category takes out the resources offering it,
from that catalogue alone, not all of the application's catalogues. A global category is different:
it gates every resource whose records match, so a catalogue that does not define it cannot serve any
resource safely, and its whole result is denied. That is why a new global category is defined or
declared absent in every catalogue's mapping before it is created in Usher.

**Timing.** All of this applies from the first release. The filter excludes every category not
held, so a category the mapping does not define is one it cannot exclude, and its records would be
served. That is what makes the check load-bearing rather than tidy, and the table above calls that
fault "the leak".

### Permissions payload schema

**Closed.** The payload is written as a type, member by member, in
[security-workflow.md: The payload as a type](security-workflow.md#the-payload-as-a-type). It is
keyed by resource identifier, then by category, then by the entity acted on, then the actions held.
No role name travels in it, because the Controller resolves a role to capabilities before writing the
token, so an adapter tests capabilities and never has to learn what an instance means by `viewer`. The
entity level exists because bare action names stop being readable once more than one entity can be
acted on: `view` alone does not say whether it is `record.view` or `field.view`. Versions are
negotiated at the exchange rather than carried for a reader to tolerate; see the payload-version
decision in [decisions.md](decisions.md).

What remains open is not the schema but where the type lives, which follows the package layout and
blocks nothing.

### Field-level restriction is a contract change, not a configuration one

**The payload can carry it and this seam cannot.** Field categories nest under a record category in
the token, so the wire format is settled. What is not is the boundary: an enforcement hook returns a
filter, a filter selects records, and which fields of a returned record are visible is a projection.
A predicate and a projection are different things, and the callback returns only the first.

**Established against the first integration's own interface rather than inferred**, where the hook's
type is a function from context to a query node with no vocabulary for field visibility. So field
restriction needs a second return channel from the Bridge, or a widened one, carrying what to project
alongside what to select. It is the first requirement in this design outside the seam's vocabulary,
and it is why field restriction is post-MVP for reasons beyond scope.

**Three properties reported by the enforcing side, kept here because they generalize.**

A projection applied to the record path does not reach the aggregation path. Buckets are built from
field values, so a column excluded from returned records stays enumerable through its own facet, and
the restriction has to be applied at both points or it is not applied at all. A bucket's key is a
field value, so the capability withheld at both points is the same one, `field.view`.

The restriction is most likely to be silently absent on a bulk export path, because nothing about
that path looks like a query: it may take explicit column descriptors from whoever invoked it rather
than deriving them, which makes the restriction an intersection with what was asked for rather than a
filter over what would otherwise be returned.

**The discovery tier needs a second widening, independent of the first, and they should be costed
separately.** `count` without `view`, counts without rows, requires the enforcement hook to
answer one surface permissively and another not. It cannot: the hook is handed a request context and
no indication of which surface is asking, so one filter serves the record path, the aggregation path
and set materialization alike. Established on the enforcing side rather than inferred.

So there are two distinct changes at this boundary, not one field-level change. **Projection** lets an
adapter say which fields come back. **Resolver identity** lets it know which surface is asking. Field
restriction needs the first; the discovery tier needs the second; neither implies the other.

**The check has to run on what a request selects, not only on which surface is asking.** What an
aggregation returns decides the capability it needs, and one aggregation can return both kinds: a
bucket's count is safe for a principal holding `count` and its key is not, and a statistics object's
count is safe where its minimum is not. Knowing only that the aggregation path is asking would hand
the extremes of a field to a principal granted counts.

**Established on the enforcing side: the first integration already expresses this granularity for
what to return.** A GraphQL request's field selection distinguishes a bucket's count from its key,
and a statistic's count from its minimum, in the same structure and at the same moment that would
drive projection. So deciding which parts of a result a principal holding `count` receives is
pruning, met through the field set rather than through a flag naming the resolver, which could not
express it.

**It does not decide what the result is computed over, and that is a third widening.** A principal
viewing a resource's open records and counting its controlled ones needs two sets in one response: a
total beside the records, over the records they view, and a discovery count over the records they
count. The first integration resolves one filter per request and every path uses it, so both numbers
come from one set and the rule that a total beside records is over exactly those records cannot be
honoured. Serving that principal needs the hook evaluated once per capability within one request,
which is neither pruning nor surface identity.

**That principal is the discovery tier's main case rather than an edge of it**: someone who reads a
resource's open data and wants to know how much of its controlled data would match their criteria.
Nothing reaches it in the first release, since a grant of `count` without `view` is denied
everywhere until the tier is served. Costed, not scheduled.

It does fail closed while unimplemented, which is the one piece of good news: a single filter serving
all three surfaces either permits them all or denies them all, and a principal granted
count-without-view resolves to denied everywhere rather than to rows they should not have.

Removing a restricted field from a generated schema is an oracle and pruning it silently is not.
A client querying a field that has been removed fails validation with a message naming the field,
which discloses both that it exists and that they may not have it, and makes introspection differ per
principal. Returning nothing for it discloses neither. **That is only representable while the field is
nullable**, so a generator that marks a field non-nullable turns a prune into an error and the error
into an oracle. Whoever owns schema generation owns that constraint.

### Per-adapter filter shape

Each adapter's translation algorithm (how it converts a permissions payload into its target service's
native filter format) is the adapter's own design concern, documented in that service's repo. The
Usher-level constraint is the fail-closed invariant: an adapter must not produce a result that
grants access when the correct result is denial.

One cross-cutting principle that applies regardless of algorithm choice: **adapter config formats
should be startup-validatable against the target service's schema.** A misconfiguration that is
detectable at startup and fails the resource closed is always preferable to one that silently
produces the wrong filter at request time. Each adapter's design doc should specify how its config
is validated at startup and what happens when validation fails.

A second consideration in choosing a filter shape: **how the filter degrades under
misconfiguration.** An exclusion filter built from a condition on a field that is misspelled or
absent from the target schema may match everything (since `NOT(matches nothing)` compiles to
match-all), degrading toward full access. A condition on a misspelled or absent field matches
nothing, or under a `not`, everything. Its records then fall to whatever other category they match,
or are staged when they match none. Arranger's startup check, refusing a condition on a field its
mapping lacks, is the only guard against records falling to another category. An inclusion filter
under the same conditions degrades toward no access. Where a target service's type system allows it,
prefer the shape that degrades toward denial, and supplement it with startup validation that catches
the misconfiguration before any request is served. The adapter-specific design doc (in that
service's repo) records which shape was chosen and why. See the Arranger adapter design for a
concrete worked example of this tradeoff:
[`arranger-auth/usher-adapter.md`](https://github.com/overture-stack/arranger/blob/main/.dev/docs/arranger-auth/usher-adapter.md).

### Authorization unit chain

Usher's resource ID must be traceable through the full serving pipeline to the indexed field in the
enforcement adapter's filter. This chain typically has four steps in Overture
instances:

1. **Submission unit.** The submission service's write-access boundary (an organization
   identifier, a programme code, a project ID). The submitter's `context.scope` is checked against
   this unit.
2. **Data service unit.** The cohort or collection identifier used by Lyric or SONG as a record
   attribute (the value that distinguishes which resource a record belongs to). This maps to the
   submission unit, but the mapping is instance-specific and may involve a transformation.
3. **Indexed field.** The field name and value Maestro emits into the search index from the data
   service unit.
4. **Adapter filter field.** The `fieldName` (and its expected values) the enforcement adapter uses
   to construct query filters from the Usher token's resource ID.

If any link is broken (the submission unit does not map to the data service unit, the data
service unit is not indexed, or the indexed field name differs from the adapter config) enforcement
is silently misconfigured. The adapter runs but produces incorrect filters with no error signal.

Each instance must verify this chain explicitly at adapter configuration time. Usher cannot
validate it: it has no visibility into submission schemas, data service models, or index mappings.
Startup validation (see Per-adapter filter shape above) can verify that named fields exist in the
index; it cannot verify that the chain is semantically correct end-to-end.

The authorization unit is also not guaranteed to be the same across all services in the pipeline.
A submission boundary of "organization" does not imply that the indexed field is an organization
identifier; it may have been transformed into a study or cohort identifier by the data service
layer. Instances must trace this explicitly rather than assuming the unit is preserved. See
[permissions-model.md § Write vs read access](permissions-model.md) for the related question
of whether organizational write access implies read access at the resource level.

The iMicroSeq submission service current-state writeup documents this chain for the iMS platform
and confirms the unit changes shape at every hop. That document is the reference for what the
chain looks like in practice:
[`imicroseq/submission-service: .dev/docs/auth/ego-integration-current-state.md`](https://github.com/imicroseq/submission-service/blob/main/.dev/docs/auth/ego-integration-current-state.md).
The per-hop analysis is also recorded in the Arranger adapter design:
[`arranger-auth/usher-adapter.md § The authorization unit is not stable across the pipeline`](https://github.com/overture-stack/arranger/blob/main/.dev/docs/arranger-auth/usher-adapter.md).

The indexing-side question remains open and its shape has been clarified: the relevant question is
not whether an organization identifier survives to the index, but **whether the per-submission
access level survives onto every indexed document: under what field name, at what nesting depth,
and whether it attaches per submission or per record**. The last clause is the design-invalidating
one: if access level is a property of a submission-shaped parent and the indexed unit is a record
child, SQON filter injection on that field does not produce correct per-document access control.
This question is already tracked as an existing open item in the Arranger repo at
[`.dev/docs/atlas/lyric-maestro-indexing-gap.md`](https://github.com/overture-stack/arranger/blob/main/.dev/docs/atlas/lyric-maestro-indexing-gap.md);
it now has a second reason to matter beyond the ES mapping question it was originally tracking.

**Live for the first release, because conditions read the records' fields.** The question is whether
the field a condition reads attaches to each indexed record or to a submission-shaped parent of the
records, and at what nesting depth. A clause written against a field that
actually lives on a parent does not produce correct per-record access control, which is what makes
this design-invalidating rather than an indexing detail.

Two things sharpen it. A condition may not read a field inside a `nested` mapping, and the adapter
refuses one at startup, since an excluded condition compiled flat over nested data would fail open.
So the nesting-depth question decides whether a category can be written at all for that data, until
categories over nested values arrive field by field.

### Access level changes and index freshness

**Superseded, and not only for MVP.** The premise is that a grant change alters an indexed field.
Enforcement never reads a field holding a grant, so no indexed field changes when a grant changes and
the two layers have nothing to disagree about. The three open questions below are recorded as
answered: no reindex is triggered by a grant change, no coordination owner is needed, and the adapter
has no degradation window. They return only if an instance filters on a field holding grants, which
this design excludes.

**What this supersedes is a grant changing, and not the data changing.** Read on its own the
paragraph above retires the whole class, and it does not: a field on the record, a classification
such as "controlled" included, is precisely what changes when the record changes, and the index carries the old value until it is reindexed. That
second case is open and is filed in [to-discuss.md](to-discuss.md) § Adapter contract, along with the
requirement raising it, consent withdrawal, which currently has no home in the model.

When the enforcement adapter filters on a field in a search index that encodes the access level
(for example, a field marking whether a document belongs to an open or restricted resource),
a change to that access level in Usher does not automatically propagate to the index. The
revocation channel propagates grant revocations to the Bridge and adapter, but the indexed field
reflects the state at the last reindex. Between an access-level change and the completion of a
reindex, the two layers may disagree.

The dangerous direction is open to restricted: during that window, Usher has withdrawn the
grant but the index still returns the record, and the enforcement adapter's filter, built from
the now-withdrawn grant, does not exclude it. The size of the window is the indexing
pipeline's reindex latency.

Open questions:

- Does an access-level change in Usher need to trigger a synchronous reindex or an explicit
  invalidation, rather than relying on the normal indexing cadence?
- Who owns this coordination: Usher (as the source of the change), Lyric (as the submission
  service), or Maestro (as the indexing service)?
- What should the adapter do during the reindex window: serve with the stale filter, suspend
  access to the resource entirely, or surface a degraded state to the principal?
