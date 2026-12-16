# Usher Roadmap

Planned work across design, implementation, integration, and infrastructure. Items are open unless
marked `[in progress]`. Completed items are removed; `.dev/sessions/` is the historical record.

---

## Design (pre-implementation)

These must be completed or sufficiently resolved before the relevant implementation phase begins.

### System context diagram

Architectural diagram showing Usher's connections to Overture services and infrastructure (portal-ui, Keycloak, Lyric, Arranger, PEP adapters). Prerequisite for the portal-ui API contract and design review sessions. See `.dev/design/architecture.md`.

### Admin model: open questions

Three items stay open: self-grant peer revocability, the break-glass procedure, and where an adapter learns that a principal is an administrator (Usher's own role, adapter-side config, or the platform access model, and whether an administrator of an ushered application is the same principal as an administrator of Usher). The last one also gates the bypass audit requirement, since a bypass cannot be logged as such until its source is defined. Lower-priority follow-ups (audit schema, multi-tenancy) can trail v1. See [admin model open questions](docs/atlas/roadmap/admin-model-open-questions.md).

**Self-grant is a real path, approved by an owner or another administrator unless nobody else
could.** A counted owner's self-grant, an administrator's included, is granted at once. An
administrator's self-grant on a resource they do not own is a request a counted owner of the
resource or another administrator decides, never the administrator who asked. The only live
administrator, on a resource with no counted owner, is granted at once, its `grant.selfCreation`
event marked `soleAdministrator: true`. Custodian approval follows community custodianship,
post-MVP. See [design/decisions.md](design/decisions.md) § An administrator's self-grant is approved
by an owner or another administrator, unless nobody else could.

### Complete permissions model

Seven open items before the core service can be implemented: role permission definitions, field-level restriction approach, overlapping cohort access, user groups design, custodian scoping, custodian notification, and category change propagation UI. See [permissions model gaps](docs/atlas/roadmap/permissions-model-gaps.md) and `.dev/design/permissions-model.md`.

Role permission definitions is now reshaped rather than open-ended: see the RABAC alignment item below, which turns it into defining the capability vocabulary and which permissions each role carries. Note also that this list and `permissions-model.md` § Open questions disagree, and that neither is complete; write versus read access appears only in the design document despite gating the database schema. Reconciling the two is itself outstanding.

### Align the permissions model with RABAC

The role and attribute hybrid is a named pattern, RABAC, which evaluates access in two stages: a role check for whether a permission is held at all, then attribute filtering for which objects it reaches. Usher built the second stage as category grants and never defined the first, so the token carries a role label with no permission set behind it and no verbs anywhere in the model. The correction is to resolve roles to permissions at issuance and carry the permission set in the token. This closes the create/read/update/delete gap, the contradiction between a single `role` field and a union of roles, and the `public` synthetic-role exception in one change. See [RABAC alignment](docs/atlas/roadmap/rabac-alignment.md).

**Partly ungated.** The identity-provider half of the build-versus-adopt question is closed: Keycloak is not the replacement and Usher is not built inside it, so nothing here would be rewritten by an adopt-the-IdP answer. What remains open is whether an engine takes the evaluation step inside a standalone Usher, which changes how permissions are computed and not what they mean.

### Re-evaluate build versus adopt

The recorded case for building rests partly on a false premise: Cerbos was rejected for producing binary allow/deny decisions, but its query planner performs partial evaluation and returns a three-way discriminated result carrying a condition AST, and this design arrived at the same mechanism independently. Keycloak Authorization Services is already deployed and covers the hybrid pattern, a management UI, and structured grants in a token; its documentation was checked on 2026-09-28. "Return what this principal can access" is now a standard feature across several open-source engines rather than a differentiator.

What survives as genuinely ours, pending assessment: delegated governance (a custodian with platform-wide authority over one category and no other admin rights), IdP independence, push revocation with fail-secure suspension, and a non-ORM enforcement path against Elasticsearch through SQON. Corrected evaluation and the wider landscape are in `.dev/design/decisions.md` § Tools reviewed before building.

**Step one is closed by decision rather than by evaluation.** Keycloak is not the replacement and Usher is not built inside it, on provider independence: the architecture refuses to be tied to Keycloak, so the policy model cannot live there. Its two open questions were answered from its documentation on 2026-09-28, without running it: it can list all of a user's permissions, but only for resources registered in it and never as a filter, and it cannot delegate part of one resource server's policies. Neither answer changed the reason. See the Keycloak decision in [design/decisions.md](design/decisions.md).

Two steps remain: spike the Cerbos query plan plus a thin grants and custodian layer against one real Arranger query, then restate the build rationale in terms of what is left over. An engine for the evaluation step is compatible with a standalone Usher, so this no longer blocks the RABAC alignment work or the database schema, as an adopt-the-identity-provider answer would have.

### Restructure the docs against the onboarding artifact's order

Reviewing the onboarding artifact with non-technical readers produced fifteen defect classes, sorting under resolvability, fidelity, presentation, and content addressed to the wrong reader, and no existing mechanical check can express any of them: density, affirmative framing and the dash rules had all been run over that same text and caught none of them. Two outputs: a convention proposal for agentics, and a restructuring pass here. See [documentation review patterns](docs/atlas/roadmap/doc-review-patterns.md), which is appended to as review continues.

The artifact's order, arrived at by a reader rather than an author: what the system is and the question it answers, the problem, the two questions and which software answers each, the access tiers as the organizing idea, the mechanism and the shape of the decision it carries, the decisions with their reasoning, what it is not, status, then vocabulary last as reference rather than prerequisite.

`docs/concepts.md` deviates most: it opens with theory and reaches the access tiers sixth, asking a reader to hold abstractions before anything attaches to them. `docs/intro.md` is problem-first but never presents the tiers as the organizing idea. Both restructures wait until review of the artifact settles, since the order is still being tested.

A second review round, run as three independent reading passes, is written up in [onboarding audit](docs/atlas/roadmap/onboarding-audit.md). Five line-level items remain, plus one whole-document single-word sweep: `application`, 60 uses where the settled word is `ushered application`. The `instance` sweep is done: the document says `platform`, and the glossary ties the two.

**Acceptance is on hold rather than missing.** The glossary says a permission counts only while its grant is accepted, and nothing in the body introduces the idea, so a reader meets the word once in a definition. Closing it means a section on the recipient's answer being its own record, which is held until the reader-facing side of the model is worth another pass. The token's payload version is a deliberate omission on the same grounds: negotiation costs a non-technical reader more than the accuracy returns.

### Reconcile the role model across the corpus

Three independent reading passes over every markdown file found the two planes conflated at scale: nine passages actively teaching that a control-plane role reaches data, one of them the published `docs/concepts.md` reader's first walkthrough of an access decision, plus ten definitional sites, a plane inversion repeated at three places, four capability and role lists left incomplete by this session's decisions, three stale claims that a token carries a role name, and no `Viewer` glossary entry, though every other entry is defined against that role. Ranked with a verified site for each in [role model sweep](docs/atlas/roadmap/role-model-sweep.md).

**Two role vocabularies are live, and the disagreement has inverted since this was written.** An
earlier rename dropped `curator`, and `rabac-alignment.md` was the lone document that never
received it. The model work of September then built on `curator` throughout: `decisions.md`,
`permissions-model.md` and `token-calculation.md` all turn on it, because the case that settles
grant-carries-the-role is one person being a curator on one category and a viewer on another. So the
dropped term is now the majority usage in the newest documents while `terminology-usage.md` still
lists it retired.

**Decide the vocabulary before sweeping.** Either September reversed the July rename and
`terminology-usage.md` is stale, or September reintroduced a retired term across three documents.
Sweeping first standardizes on whichever vocabulary the sweeper happens to hold.

**Partly applied.** The corpus pass of 2026-09-19 closed three of the nine tier-1 sites and every
stale claim that a token carries a role name, and re-anchored the survey on quoted content after its
line numbers stopped pointing at anything. The remainder is marked open in place.

### GA4GH Passport integration: three gaps

**Not required for iMS v1**, as the business requirements state directly, so this is post-v1 work rather than a launch dependency.

The Clearinghouse design is sound and the `ControlledAccessGrants` mapping is clean, with a Visa's dataset scope matching MVP's resource granularity and its `expires` feeding the existing revocation path. Three gaps remain.

**Only one of four Visa types is mapped, and the other three have obvious homes.** `AcceptedTermsAndPolicies` is what the Registered tier already requires. `ResearcherStatus` is the usual gate for registered-access datasets in GA4GH instances. `AffiliationAndRole` maps onto resource roles and bears on the write-versus-read decision, since submission access is gated on organizational affiliation.

**The signature-validation component is unconfirmed.** `docs/concepts.md` places Visa validation at the identity provider. A search found no maintained Keycloak extension providing it, and the reference work in this space (CINECA) pairs Keycloak with Rego policy code to interpret Passports instead. Confirm the component exists before scheduling Passport work: if it does not, the Clearinghouse design has a hole where its validation belongs. Not exhaustively established, so treat as unconfirmed rather than absent.

**Passport interpretation satisfies the OPA revisit condition, and the two records do not reference each other.** `decisions.md` § OPA as the decision engine says OPA becomes a better fit given "conditional policy logic that cannot be expressed as grant records". Evaluating signed claims from multiple issuers against a trusted-issuer list is exactly that, and is unlike the grant-record lookup for which that argument rejected OPA. This is the one layer where a policy engine has a clear case.

Revocation before Visa expiry and trusted-issuer governance are already tracked in `.dev/design/to-discuss.md` at HIGH and MEDIUM.

### API keys stay opaque and identify the person, and their scope narrows after the MVP

Programmatic access runs on API keys from a Keycloak plugin maintained by the team, with Score as the main consumer. **Decided: keys stay opaque strings, checked at the exchange rather than self-verifying.** A signed credential with a multi-year expiry sits outside both halves of Usher's revocation guarantee, the five-minute token life and the push channel, and withdrawing one early needs the issuer-side state removed by self-verification. An opaque key revokes as a row. The check lands in the exchange path at session-start frequency rather than per request, which is the rate that makes it affordable.

**For the MVP, a key only identifies the person (developer).** Its holder's permissions come from their grants in Usher, so a key reaches everything those grants allow, and the exchange ignores the EGO-style policy scopes keys carry today. **After the MVP, the scope field narrows a key's reach.** It is redefined to carry Usher scope, intersected at the exchange rather than validated at issue, so it can only remove access; a key with no Usher scope keeps its holder's full grants, so adding it breaks no issued key. `DENY` is refused rather than ignored, because under intersection a negative is inert and an inert restriction is a widening relative to what someone intended. The format waits on the capability vocabulary, since the parser's suffix must be a level and EGO's READ and WRITE cannot express view without download, and no EGO-style scope may parse as Usher scope. The cost of waiting: a leaked key exposes its holder's full access for the key's life.

Introspection needs Usher's first credential to Keycloak, a basic-auth one able to check anybody's key, since the endpoint requires a bearer token's subject to own the key it checks. The format must be settled before the first key is issued in it, because an unparseable scope makes the whole key unreadable rather than one entry unrecognized. See [API keys](docs/atlas/roadmap/api-keys.md).

**Keys gain a watermark the Controller checks before any lookup** ([decisions.md](design/decisions.md), "The Controller admits each application within a share of its own"), minted by the plugin. Open: how the plugin and the Controller share its MAC keys and rotate them; the date after which an unwatermarked key is refused, and how key holders are told to rotate, since keys are issued for years and junk shaped like an old key costs a lookup until then.

**The exchange's key check meets the key-exchange rules** in [security-workflow.md](design/security-workflow.md), § Emergency access revocation, including their dependency on the service issuing the keys reporting each key's issue time.

### Move ownership from a single owner to a set

The business requirements call for several owners of one resource at once, with equal rights to restrict, share and revoke, naming the real case: a principal investigator holds legal authority while submitters do the work, so all of them need it. `permissions-model.md` instead requires exactly one owner per resource and builds the ownership cascade, last-owner promotion and transfer-before-removal on that singularity.

**Decided in the requirements' favour.** The change is from exactly-one to a non-empty set; the requirements already state it from the other side, as at least one owner per dataset.

What changes: the cascade seeds a set rather than resolving to one owner; the no-owner invariant becomes non-empty-set, blocking removal of the last owner rather than any; last-owner promotion loses its purpose, since the invariant now prevents the case it repaired. The transfer-with-consent flag survives, with one sub-decision left open, whether adding an owner counts as a transfer for consent purposes, since removal plausibly does and addition plausibly does not. See `.dev/docs/brd-traceability.md`.

### Decisions from the UAC user flows: what remains

All four are answered; see
[docs/uac-flows-traceability.md](docs/uac-flows-traceability.md). Virtual-cohort sharing is out of
MVP, the flows' "Data Admin" is a system administrator rather than one who administers access to data, and the submitter-to-owner
correlation is instance policy rather than an Usher rule. The resource is the study, and "dataset"
is a looser label used at several levels beneath it.

**Decided: a system administrator grants no data access as an override.** On a resource with a
counted owner, an administrator issues only `submitter` and `owner` grants, and any other role is
refused with `403` `administratorGrantsNoConsumerAccess`; on one without, an administrator's grant
of another role is an `orphanedResource` request that another administrator or an owner the resource
gains decides. See [decisions.md](design/decisions.md) § An administrator's self-grant is approved by
an owner or another administrator, unless nobody else could, and § The admin role governs who may
reach what, and reaches data only by granting it to themselves.

**Decouple the ownership cascade from Usher.** The cascade in `design/permissions-model.md` reads as
Usher behaviour and should read as an instance-supplied policy with a default. The mechanism does
not change; who decides does.

### Notification mechanism

Recorded previously as absent from the design with nothing addressing it. The flows put email on the
critical path in four places: sharing with an existing user, sharing with an unregistered address,
declining an invitation, and the registration invitation. Revocation and owner-removal notices are
nice-to-have in both documents. A notice telling a person their own grant lapsed is one more: a refusal cannot say so, by design, so only a notice can, sent by Usher rather than by the application. A design omitting notification does not deliver these flows, so this
moves from unaddressed to specified-but-undesigned. Which component decides to send it is undesigned
too, but it is not Keycloak, which holds no grants and knows nothing of an invitation's link, so it
cannot decide to send one.

Usher sending through Keycloak's email is a candidate to evaluate for invitations and other notices,
so long as it does not tell an owner whether an address has an account (developer).

### Step-up authentication for controlled categories

A second factor for the people with controlled access, which only Usher knows, rather than for everyone. The shape follows RFC 9470, the OAuth step-up challenge: a category is marked as needing a stronger sign-in, and a principal whose token's `acr` falls short has it left out, with the Bridge answering a challenge that names the level. The portal then signs the person in again at that level, and the identity provider's level-of-authentication flow asks for the second factor. The self-grant's step-up is built on the same reading of `acr`, as [admin-model.md](design/admin-model.md) § Self-grant step-up authentication states. Until the category step-up exists, a deployment holding controlled data requires a second factor of everyone, which Overture's Keycloak standard now asks of every password sign-in in the `overture` realm, so what it adds is letting a deployment drop that realm-wide requirement for people without controlled access. Not designed: the category's marking, the challenge's form at the Bridge, and how a portal shows a request it can satisfy only after a stronger sign-in.

### Authorization for long-running operations

Submission is the only enforcement path that runs long enough for a credential to expire
underneath it, and the system being replaced solved that by lengthening a platform-wide token to
three hours. That trade is closed by decision; what replaces it needs designing.

Open, and none of it is settled: where re-authorization happens on the upload path, whether per part
or per session; whether an upload session is a first-class object that can be revoked while in
flight; how that composes with whatever short-lived delegation the transfer service issues for the
bytes themselves; and which adapter owns it, since submission spans both halves of the environmental
service. Related to the download enforcement item above, which shares the file API and not
the duration problem.

### Enforcement on the download path

The flows put constraint-token validation on every file request and block direct URL access at the
API layer, independently of the search path. Two enforcement paths rather than one. Ownership of
this was previously open; it now needs designing rather than deciding.

### Conformance case per endpoint that returns data

**Replaces the aggregation-path requirement violation, which is settled at any depth.** The search
application's nested aggregation mechanisms read only the client's filter, and the enforcement filter
reaches facets through the composed query alone, which compiles with correct nesting at any depth.
Checked on both engines with an access field nested two deep, and pinned by that application's
nested-facet parity cells. So the mechanisms' disagreement about AND and OR is facet correctness on
the client's filter, not an enforcement path. The record is the unit of access in any case, and the
adapter refuses to enforce on a nested field until a nested shape is decided.

**What is not settled by that, and needs building.** An endpoint that returns data can discard the
filter entirely, whatever the mapping depth, and no configuration reveals it. An application found
exactly that: an aggregation wrapper returning whole-index counts while the record path was
correct, caught by comparing counts rather than by reading code. So the corpus needs a case per
endpoint that returns data, comparing what an under-privileged principal sees against a
fully-privileged one, not only assertions that records are filtered. Specified in
`design/permissions-model.md`; this is the entry it previously lacked.

**Two cases gate controlled data, on every endpoint that returns data.** An instance serves
controlled data only once both pass against its own deployment: records, counts, facets and exports
alike.

- **Per endpoint:** an under-privileged principal against a fully-privileged one, as above.
- **Parity:** a principal holding every grant sees exactly what the same instance returns with
  access control off. Any difference is a defect, with one deliberate exception: a record whose
  resource value is not configured is hidden from everyone, a fully-privileged principal included,
  because an unconfigured resource fails closed.

**Parity has a precondition, checked before the comparison.** Every resource value present in the
instance's data must be configured. Otherwise the exception hides records, and parity fails for a
reason that is correct behaviour rather than a defect. So list the distinct resource values in the
data against the configuration first: a value missing from it is configured before go-live, or the
records carrying it stay hidden from everyone.

### Artifact provenance must be checked on every write, once artifacts can be written twice

**A precondition on the sets feature, not a live gap.** The search application's saved sets are
immutable today: creation is the only write path, so the provenance check that refuses a set drawn
from an unconfigured resource runs on every version of a set that exists. Confirmed on that side after
this roadmap had briefly recorded the opposite.

The reasoning survives the correction. That check runs only when both a set's sources and the
configured list are in hand, so once a set can be added to, a set created clean and later extended
from an unconfigured resource never meets it again. The full sets feature is the work that
introduces that second write path.

**Kept here rather than as a defect, deliberately.** A gap recorded as live gets checked, found
absent, and dropped, and the constraint goes with it. Attached to the feature that would introduce
it, it is waiting at the only moment when anyone could reintroduce the problem. See the artifact
entity in [design/permissions-model.md](design/permissions-model.md).

### Enforcement gaps from the first adapter integration

Eleven items surfaced by preparing the first adapter integration, none of them waiting on adapter work. Two were fail-open defects and are now resolved in the design, recorded under "The two permissive failures are closed" in [decisions.md](design/decisions.md). They were: an unconfigured resource value fails closed on records but **open** on derived artifacts, because it is absent from the complement used to build the ceiling clause; and an unauthenticated request currently renders to no filter at all, which is the allow-everything case rather than a restrictive default. The mapping format is settled by the category model, under "A category is a condition over records, and a record needs every category it matches" in [decisions.md](design/decisions.md). The three have left the blockers page. Also covers widening the enforcement seam to distinguish no-relationship from lapsed-grant, and the administrator-source decision. See [Arranger integration blockers](docs/atlas/roadmap/arranger-integration-blockers.md).

### Saved-set identity and its grants vocabulary

**The model is decided (developer)** in [decisions.md](design/decisions.md) § A saved set is reached as a record is: an owned set is reached by its owners and whoever they share it with, a set with no owner through a base grant governing reaching it by name, with listing a separate setting, and saving needs `artifact.create`. Still to design: the action that shares a set and who may hold it; where a set's sharing is recorded, since the payload cannot list every set a principal reaches; the base grant's setting and its default; and the administrator listing across users. Usher must publish the vocabulary expressing own-sets-by-default, an administrator listing across users, and no reliance on an unguessable set identifier. Recorded as a cycle deliberately: the integration lists this as a prerequisite for Usher while its central fix depends on Usher, and Usher publishing the vocabulary first is what breaks it. Bounded by the derived-artifact constraint, so per-principal set scoping cannot be an end-to-end property on its own. See [Arranger integration blockers](docs/atlas/roadmap/arranger-integration-blockers.md).

A saved set's provenance, the resources and categories it drew on, used on the server alone, is #332, built in Arranger (developer), per [decisions.md](design/decisions.md) § A saved set records the resources it drew on, used on the server alone.

### Admission control at the Controller

**Decided (developer)** in [decisions.md](design/decisions.md), "The Controller admits each application within a share of its own", and built: each instance divides its exchange connections equally among the registered applications, answers an exchange past its share `503` with `Retry-After`, and counts those refusals in `admission.shareExceededTally`; the Bridge's option for the bound is gone, and it backs off as `Retry-After` tells it. Still to do: check Fastify's load-shedding and rate-limit plugins against what was built, and measure what verifying the identity provider's signature costs. The API key watermark is designed with the API keys, under "API keys stay opaque" above. Research beyond it: keeping sign-ins served within the application a flood targets, which an admission-priority lane in the Bridge did against every measured flood shape; see [sign-in signature precheck](docs/atlas/bridge/signin-signature-precheck.md).

### Federation posture

Whether an instance holding grants should federate at all, given that a remote cannot be compelled to enforce and a remote that ignores a forwarded filter is indistinguishable from one that applied it and matched everything. Needs a decision rather than more description. Until it is made, federated search is refused under access control; see [adapter-integration.md](design/adapter-integration.md).

### Rework permissions model for resource-level MVP

Four sections of `.dev/design/permissions-model.md` describe record-level enforcement, which is now post-MVP: the visibility rule, its worked example, composition across categories, and category-to-field mapping. All four are marked in place. MVP enforces at resource level, one positive clause on the resource field, so the rework is to separate the MVP mechanism from the deferred one rather than to replace anything. Decisions recorded in `.dev/design/decisions.md`.

### Embargo needs a design, and the one on record was withdrawn

The mechanism previously in `permissions-model.md` mapped embargo to a grant on a `private` category
with `expires_at`, releasing the data when that grant expired. It could not have worked: a submitter
loses their view when the grant ends and nobody gains one, and
the deadline sat on a principal's grant rather than on the embargo state. Withdrawn in place, with
four requirements recorded where the mechanism was: embargo is a state rather than a grant, it
reaches below the resource with several segments carrying separate deadlines, the segment must be
computable by the enforcing adapter since no record says it is embargoed, and access within an
embargoed segment differs by principal.

**What this does not block.** Category grant expiry is settled and available: see
[decisions.md](design/decisions.md) § A grant's expiry is resolved before the token is written. An
instance needing time-bounded access has it today. What expiry cannot do is release data, because
it only ever subtracts.

**An approach meeting all four requirements is recorded as research, and is not in the first
release:** embargo as a local category with a deadline, which on open data needs no both-grants check
but needs every Bridge serving the study to enforce local categories before one is set. See
[conditions beyond the data](docs/atlas/roadmap/conditions-beyond-the-data.md).

### The token calculation, and the schema that should follow it

The calculation is the prerequisite for the associative tables rather than the other way round.
[token-calculation.md](design/token-calculation.md) states it: the rule, five steps, and the cases
that force each branch. The three defects in what was written before it are corrected at their
source.

Three questions remain, and each blocks part of the calculation rather than all of it:

- How the schema confines a group's grants to one resource. That they are confined is settled.
- Whether removing a category from a resource warns about the grants it makes inert.
- Where the withholding layer lives. Case 21 pins its behaviour ahead of the mechanism.

### Terminology: six open overloads, and DCAT as the outside check

`catalogue` and `dataset` are resolved. Six words remain, tracked with counts and verdicts under
"Open overloads" in [terminology usage rules](docs/atlas/roadmap/terminology-usage.md): `payload`,
`artifact`, `ceiling`, `corpus`, `plane`, `scope`, ordered by damage rather than by count. `payload`
leads because it names the system's central output and the corpus disagrees with itself
about whether the compound means the token or a field in it.

`ceiling` joined the list when a reader asked what "the ceiling clause" meant: 32 uses across nine
files, reaching published `docs/concepts.md`, and defined nowhere. It is the cheapest of the six,
needing a definition rather than a rename, and the question the definition waited on is settled: a
role's ceiling is global to the principal, per "What the source model settles" in
[token-calculation.md](design/token-calculation.md).

`dataset` went to a register rule rather than a rename: design documents say `resource`,
reader-facing prose keeps `dataset`, and the glossary entry carries the mapping. **What that pass
did not cover is `docs/`**, where `concepts.md`, `intro.md` and `README.md` use the word about a
dozen times and sit between the two registers.

DCAT now governs any word it defines, per [decisions.md](design/decisions.md). One mapping is open
and belongs to Arranger: whether an Arranger catalogue is a Dataset, a Distribution or a DataService.

### Record-level narrowing on a field an instance already supplies (post-MVP)

Renamed from "record-level category tagging". "Tagging" named the mechanism as an act of writing
labels onto records, and Usher writes no labels: enforcement filters on fields already carried by
the data, a fact or a classification as the instance chooses. See "Usher is data-agnostic" in
[decisions.md](design/decisions.md). The old name survives in several documents
and should go with the terminology pass, which now has somewhere to record its rules: see
[terminology usage rules](docs/atlas/roadmap/terminology-usage.md).

**Narrowing by category is in the first release (decided).** A category is a condition
over fields already carried by the records, and a record carries every category whose condition it
matches, so no field listing a record's categories and no `nested` mapping are needed. See "A category is a condition over records" in
[decisions.md](design/decisions.md).

**What stays post-MVP is narrowing a grant to a query**, the same permission as SQON-scoped grants:
a grant carrying its own predicate, which is how a virtual cohort would be shared. A resource field
is one existing field holding one value per record, so combining fields belongs to a category's
condition or a grant's predicate, never to the key. See [SQON-scoped
grants](docs/atlas/roadmap/sqon-scoped-grants.md). Categories over nested values also stay post-MVP,
field by field.

The same startup-verification rule extends to mapping depth, not just mapping type: where an authorization field sits at depth two or deeper, an adapter's filtered-aggregation path does not apply and filtering falls back to a disjunctive one, which for an authorization predicate is OR where AND was intended. An adapter must establish the field's mapping shape at startup and refuse to enforce where it cannot, so a non-conforming instance is one where this narrowing is unavailable rather than one where it silently degrades.

### An open-tier marker on a suspended principal's export (possible improvement)

In the uncertain mode a suspended principal's export answers 503, since a file holding only open
records would read as complete and a browser's download never shows a response header. Serving the
open tier with a marker instead would keep exports working through an outage, and becomes worth it
once portals reliably surface the marker to the person downloading. See "A suspended principal is
answered by what the open tier can settle" in [decisions.md](design/decisions.md).

### Access that varies among one record's nested items (post-MVP, research)

Not designed, and possibly worth supporting. Field-level control withholds a field from everyone
lacking a grant on it; this would instead admit or strip each nested item by its own value, so one
record shows different items to different readers. Hard because every read path would have to strip
items inside a record, hits, facets and exports alike, where today each admits or withholds the
record whole. Where nested content needs its own governance today, it becomes its own catalogue, as
iMicroSeq's specimens are beside its files. See "The unit of access is the record an application
returns" in [decisions.md](design/decisions.md).

### Secondary addresses on an account (post-MVP)

The MVP binds invitations through the one verified address Keycloak holds per account, and shows a
grant's sharer by name only. Secondary addresses, one per organization, would let an account claim
an invitation sent to a work address, and let a grant show the sharer's organizational address
rather than the personal one that identifies their account. Keycloak holds one address and one
verified flag per account, so a secondary address is a custom attribute it never verifies, and this
needs a verification flow of Usher's own. See "One account, several addresses, and only verified
ones bind" in [decisions.md](design/decisions.md).

### Define resource derivation for import

[admin-model.md](design/admin-model.md)'s EGO replacement steps map each EGO study group to an Usher resource one to one. That holds only where a resource corresponds to an entity with its own creation operation. Where an instance's resources instead correspond to a registered vocabulary or to an attribute of some other entity, there is no creation operation to map and the step needs its own definition.

Two rules for that step. Derive resources from the registered vocabulary, never by enumerating distinct values found in data: where an instance has both, the accumulated set drifts from the curated one, including near-duplicate spellings of the same identifier, and enumerating splits one resource in two so that a grant on either silently misses the other's records. And reconcile before creating, since the failure is fail-closed and therefore presents as missing data rather than as an error.

Per-instance specifics belong in that integration's own repository, not here.

### Cohort registration and Lyric integration

MVP uses pre-registration: cohorts exist in Usher before data is submitted. Three design items gate Lyric integration. See [cohort registration and Lyric integration](docs/atlas/roadmap/cohort-registration-lyric.md).

### A resource's data domain comes from its serving applications (decided)

iMicroSeq's environmental and clinical studies are told apart by the submission service serving
each, Lyric or Muse, never by a sample-type detail. See "A resource's data domain is read from the
applications serving it" in [decisions.md](design/decisions.md#a-resources-data-domain-is-read-from-the-applications-serving-it). The work: Lyric and Muse registered
as applications on the iMicroSeq instance before the job creating Usher's studies in SONG (Epic 3)
runs, ahead of their own integration; that job choosing each study's SONG from its serving
applications; and administration over every study of one domain (Epic 4) scoped by serving
application, which needs its design.

**For Epic 5: a submitter grant must be limitable to one domain** before Lyric or Muse enforces
submitter grants, as the iMicroSeq portal limits a submitter to one study and sample type. A
submitter grant names a category on the resource, and the submitter category is one per instance,
so Epic 5 designs the limit, choosing among one submission service per resource, a submitter grant
naming its application, and a submitter category per domain.

**For Epic 5: every component naming a study from a submission matches it by its externalId
exactly**, never by a file name's prefix in another letter case: Lyric, Muse, and the iMicroSeq
portal's environmental upload page alike. The portal's migration plan carries its side.

### Record levels and staging (decided)

A data manager places each record at a level (anyone, signed in, or reviewed), the baseline and the
signed-in rule grant the instance's two level categories, and `global.unmarked` becomes staging,
reached by owners and, where a resource allows it, its curators. See "Every record is placed at a
level, and an unplaced one is staged" in [decisions.md](design/decisions.md). The design documents
and the Controller's part are built. What remains: each enforced catalogue's mapping defining the
level categories, then the deployed-stack plan's fixture and its grants.

### A submitter chooses each record's category (Epic 5, controlled submissions)

Planned for iMicroSeq's MVP. In iMicroSeq's terms, a submitter chooses
whether what they submit is controlled, open, or any other category the study they submit into
offers. The submission system (Stage, and possibly Lyric) offers that choice and writes it into a
predefined column of the uploaded data. Where the submitted data already holds a value in that
column, the value is read from the data instead, so one CSV can mix records of different categories.
Whether consumers see that column is Arranger's concern.

**The submitter chooses before submitting, and nothing they submit is staged by design** (decided by the developer). The submission system asks for each record's category, from those its
study offers, before the submission is sent, and refuses one without it. The ushered submission
endpoint enforces this for every submission, sent through the screen or straight to the endpoint: it
requires the value, lowercases it, and refuses one the study does not offer (decided by the
developer). `global.unmarked`, Usher's
staging, is a fallback for a record that reaches Usher unplaced anyway: Lyric and Song never name it
or offer it.

**Where an index's `usher` value comes from is for Epic 5 to design through Lyric and Maestro.**
Until then an administrator sets it: in each index template, so an index created later carries it,
and by hand on existing indices (decided by the developer). No Maestro that reads Lyric
creates an index, so the value cannot come from Maestro today. Epic 5 designs a way for Lyric and
Maestro to settle it through their own communication.

**How a compound document takes a category is also left to Epic 5** (decided by the developer). Maestro indexes a record with its ancestors and descendants nested, so an open
record's document can nest a controlled one. The facts gathered so far, and the two approaches
weighed, are in [controlled-submissions.md](docs/controlled-submissions.md).

### Two procedures still want a standard operating procedure

Standard operating procedures (SOPs) live in `docs/sops/`, one file per procedure. Two sequences are recorded in design documents and in no SOP, which means each is a responsibility with no owner. They are not related to each other beyond that.

- **Break-glass access.** If every platform administrator is unavailable, no role assignment at the identity provider recovers access, since administrator status is Usher's own record and no identity provider role grants it. How an administrator is restored is still open; once the design settles it, its SOP names who may restore one, and how. See [admin-model.md](design/admin-model.md).
- **Establishing a category.** Define the category, appoint whoever governs it, and only then accept data carrying it. The decision to treat a custodian vacancy as a governance failure rather than a system state depends on this sequence being followed. See [decisions.md](design/decisions.md) § Granting is one function.

A design document that says an operator must do something, without an operator-facing document, has moved the responsibility rather than discharged it.

### Category dictionary introspection

Adapter configuration maps each category to a predicate over its own schema's fields, and the list of categories lives in Usher, so every instance transcribes it into each adapter's configuration by hand. The proposal is an introspection endpoint on the Controller returning the list, reachable only by a Bridge and encrypted to that application's key like an Usher token, so configuration is generated rather than copied. Post-MVP: a convenience only, since the check protecting `unmarked` from an unmapped category runs in the Bridge from the offered categories carried in the payload, from the first release. See [adapter-integration.md](design/adapter-integration.md) § Category dictionary introspection.

It carries names only, since what a category selects is defined per schema and Usher never learns it, so it does not weaken data-agnosticism, and it must not become a route to enumerate resources, grants or principals.

### How an adapter maps resources to an application's data

Being worked out with the first integration, to be documented here so other adapters can follow it.
Usher stays agnostic of how data is structured, so the mapping is the adapter's. One case it has to
answer: a study whose records sit in two catalogues under different access.

### Database schema design

**Drafted in [design/schema.md](design/schema.md), for review.** It turns the logical model into
tables, reads them against the token calculation's steps, and adds the notice stream that the
Bridge's test plan fixes for the Controller. Eight decisions await review there, among them how a
principal's revocation is stored, how a group is confined to one resource, and the data access
layer, where the recommendation is Kysely.

### JWE algorithm selection

**Settled.** `dir` with A256GCM, symmetric, one key per Controller-and-application pair, held in Vault and injected by the secrets operator. Per application is what makes `aud` a cryptographic boundary rather than a claim. See the JWE decision in [decisions.md](design/decisions.md).

### Deployment architecture

High-availability design for stateless Usher instances sharing a policy database as source of truth: replica configuration, and how many push connections a surviving instance must absorb when another fails.

**Container strategy decided (developer).** One image on distroless Node 26 with two commands: serving, and the migrate command, which runs before each rollout under the schema migration role, so the Controller's pods never hold that role's password. Local development runs on docker compose, with Keycloak importing a committed dev realm. Health endpoints exist: `/health/live` and `/health/ready`. Built in the Controller's deployability units, with an operator page, `docs/deployment.md`, and standard operating procedures in `docs/sops/`. The first deployment target is overture-dev, reached by Arranger once the exchange exists.

**The Jenkins pipeline library builds the Controller's image (`pipelineOvertureUsher`, pushing to ghcr), and overture-dev runs it with its schema migration before each rollout.** The build and runtime contract:

- **Build:** `apps/controller/Dockerfile`, with the repository's root as context, to its default final stage, `runtime`, for linux/amd64, with no build arguments. linux/arm64 is added when a deployment needs it. The build reaches the npm registry, Docker Hub and gcr.io.
- **Serving:** the Controller listens on `USHER_PORT`, which has no default, and answers `GET /health/live` and `GET /health/ready` without authentication.
- **Schema migration:** before each rollout, a Job runs the same image with `args: ["dist/migrate.js"]` and `command` unset. It receives the `USHER_SCHEMA_MIGRATION_*` variables, `USHER_DATABASE_URL` for the runtime role's name, `USHER_DATABASE_SCHEMA` and the retention durations. The Controller's pods never receive the schema migration variables.
- **Rollback:** rolling the image back one release skips the schema migration Job, since an earlier release's command refuses a database recording a later migration, and the earlier Controller runs on the later schema.
- **Store:** PostgreSQL 15 or later, reached directly, or through a pooler only where each connection keeps one server session carrying the Controller's two startup parameters. The schema migration Job needs one server session throughout.

### Keycloak realm configuration via Terraform

Overture's own deployments configure Keycloak through Terraform's Keycloak provider, from a module that every new deployment copies as its standard. What Usher needs from a realm, its `usher-first-user` role, the Lyric service account and an audience mapper per client, can join that standard or ship as a module of Usher's own; that choice is open. Update the instance architecture doc either way.

### Usher ↔ portal-ui API contract

Portal-facing API covering user-visible flows (access request, token exchange, denied-access states) in addition to the shared Bridge protocol. Depends on the system context diagram; draft before portal-ui begins implementation against a mock.

### Researcher experience design

Three UX decisions gate researcher-facing documentation: access request workflow, denied access presentation, and category grant expiry/renewal. See [researcher experience design](docs/atlas/roadmap/researcher-experience.md).

### Resource identifier collision at creation

Nothing in the design prevents a second resource claiming an identifier already used by an existing one, and the identifier is not a label: it is the field value carried by the records, so it is the enforcement key. Two resources over one identifier are two governance surfaces over one body of records, and whoever holds the second can grant access to data governed by the first. It runs the other way too: a submitter reaching an existing identifier has their data land inside someone else's resource, under governance they cannot see. So collision is a write-side injection path as well as a read-side problem, and silently extending the existing resource is the most dangerous handling rather than the friendliest.

**Refusing the duplicate is itself a disclosure**, and the design already forbids it in principle: "Denying an oracle means every channel that distinguishes the two cases has to be closed." A uniqueness error distinguishes them precisely, at an unchecked endpoint.

The answer differs by creation path, though the corpus currently treats them as one. An administrator creating through the management UI already holds the account list, every grant and the audit log, so telling them a resource exists discloses nothing they lack. A submission-path creation runs under a service account acting for a person who holds none of that, and the error reaches that person.

Uniqueness is scoped to the instance (decided): one id names one study within one Usher, so the same value in two catalogues is the same resource, and registering a different resource under an existing name is refused. A name is accepted only from an allowed set of characters, by default letters, digits, dot, underscore and hyphen, widened per instance but never to admit a colon (decided), and a name differing from an existing one only in letter case is refused. Two things remain to settle: whether submission-path creation becomes a request whose response is identical regardless of outcome, so the channel closes by making the cases indistinguishable; and who resolves a collision, which has to be someone who can see both resources rather than the submitter or the system.

**Separate the constraint from the handling when taking these.** Whether a duplicate errors, queues or offers an extension is the handling. Whether a duplicate can exist at all is a uniqueness constraint on the identifier, and a schema shipped without one permits the split-brain rather than merely failing to handle it.

### Just-in-time access, as a frame for what the admin self-grant already does

The admin self-grant is zero standing privilege under another name: no standing access, a mandatory time limit, a logged event, recorded at `concepts.md`. The pattern matters because the people who will audit this platform already know it, and because standing grants answer "who held access to this data, when, and why" badly.

Three gaps against the full pattern, each real rather than terminological. A request approved by someone else, which an administrator's self-grant on a resource they do not own is, while an owner's self-grant, and the only live administrator's on a resource with no counted owner, stay self-service. Expiry mandatory on the sensitive path, where `expires_at` exists everywhere and is required only for the self-grant. And zero standing privilege as a stated principle, which holds for administrators and for nobody else, since a curator's grant stands until revoked.

One item points the other way and should be weighed as a departure rather than a feature: the post-MVP option letting an organization switch on administrator reads without a grant.

### Structured logging: settled, with two items owed

The platform envelope is decided and applied to [audit-events.md](design/audit-events.md): CloudEvents `specversion` `"1.0"`; `time` required here though optional in the spec; `type` as `bio.overture.<entity>.<act>` with the organization prefix and no service segment; `dataschema` left optional; one `source` per logical producer rather than per replica, with instance attribution in `data`; `actorId` carrying the `sub` claim and never a client-supplied `userId`; `actorType` with `human`, `serviceAccount`, `anonymous` and `system`, and `application` (developer), whose `actorId` is the application's id.

**The shared package is deliberately not built.** The JSON Schema is the cheaper artifact and does the load-bearing work, so a package would have to be argued for on its own merits rather than arriving attached to a naming decision. Worth knowing the platform is converging on TypeScript if that case is ever made: Maestro is 219 TS files with no Java, Lyric 258, and Arranger, Lectern, Stage and Usher are already there, leaving SONG at 309 Java files and Score at 267, both slated to migrate, with Ego retiring. Any such package is envelope construction and validation only, no transport, sinks, formatting or correlation-id propagation, and takes configuration as typed parameters rather than reading the environment.

**Two items are owed rather than deferred, and the envelope is incomplete without the first.** A `source` convention, because `source` plus `id` is the deduplication key and nothing is agreed about the attribute's shape. And a shared entity vocabulary, required only by the flat type form: two services meaning different things by one entity produce two occurrences under one name and a consumer joins them, with no registry and no owner to prevent it. Neither belongs to Usher alone.

**One field set still needs reconciling before it is built.** Arranger's per-request event carries `catalogId`, `queryType`, `sqonSize`, `hitsReturned` and `durationMs`, with `userId` absent now and populated when auth lands. Those are `data` contents and nothing conflicts, but `userId` there is a client-supplied GraphQL argument on `saveSet` persisted as a set's owner, while `actorId` is server-derived from the token. Same-looking names, opposite trust properties, and a shared name invites the mistake of reading a client-asserted value as an audit identity.

### Registered tier: a signed-in baseline

In the first release, decided: the onboarding document already promises the Registered
tier, and it adds no new mechanism. Every resource has an implicit `unmarked` category covering the
records not covered by its other categories, and a setting says who reaches them: open, through the
baseline; registered, through a rule giving every signed-in principal the `unmarked` grant; or by
grant. The Controller evaluates both rules at the exchange, so the Bridge sees ordinary grants. See
"Who holds a grant can follow a rule" and "Records not covered by any category are `unmarked`" in
[decisions.md](design/decisions.md).

Cases 28 to 35 in [token-calculation.md](design/token-calculation.md) and the conformance corpus
cover it with and without a sign-in, against a configuration of their own. An expired identity token
is refused at the exchange, and a portal then shows the anonymous view with a notice that the person
was signed out (case 34).

The rest of the design corpus now names the category `unmarked` wherever it is written as an
identifier, and plain prose still says "open" for records reachable by everyone.

### Retention policy for every store that grows

Open, to settle with the developer. Each table that grows needs a stated retention rule and the
means of applying it, the audit log included, whose rows would move to files after a period rather
than growing without bound. The retention sweep's rules are provisional until this is settled:
exchanged sessions at their expiry, sign-out records the clock tolerance past their expiry, and
notices at the retention floor.

---

## Implementation: Core service

The Controller lives in `apps/controller` in this repository as the private package
`@overture-stack/usher-controller`, since it is deployed as a service rather than published.

### Technology stack

TypeScript confirmed; HTTP framework decided (Fastify, with an explicit framework-agnostic application layer constraint). See [technology stack decisions](docs/atlas/roadmap/technology-stack.md).

### IdP integration

OIDC token validation: discovery endpoint consumption, public key caching and rotation, strict `aud`/`iss`/`exp`/scope claim validation. Fail-secure on IdP unavailability.

### Permissions computation engine

Resolve current permissions from the policy database and compute the `PermissionsPayload`. Supports the fast-path refresh, whose one test is the Controller's own: the principal's cached payload still being present, since any change to a resource's categories clears it.

### JWE token issuance

Encrypt the permissions payload with the selected algorithms; embed `generatedAt` and `exp`. Usher must refuse to start if the decryption key is unconfigured.

### Revocation system

One notice stream, in positions that follow commit order: a principal's revocation, a category change, the baseline change, a sign-out of everyone, and a sign-out relayed from the identity provider. Push channel (SSE or WebSocket) carrying positions as event ids; a poll endpoint returning the notices after a position, answered within a deadline. See [security-workflow.md](design/security-workflow.md) and [schema.md](design/schema.md).

### Audit logging

Structured JSON (Pino) for every access decision and revocation event. Dual-channel: policy database (queryable source of truth) and log stream (real-time alerting, SIEM). No token payloads, health record identifiers, or bearer tokens in output.

Two parts of this are design prerequisites rather than implementation, and their cost grows by waiting: the event shape must exist before any enforcement path emits, with the principal field present and null where there is no authenticated principal, or populating it later becomes a schema migration; and the principal identifier is a cross-system correlation key rather than a local choice, so it must match whatever an adapter emits. Denial and administrator-bypass events both need a defined destination. See `.dev/design/audit-events.md`, which carries the catalogue but neither of these.

### Policy database

Schema implementation and migration tooling. Integrity controls: transactions, foreign key constraints, audit triggers for policy changes.

### Planned operations the Controller answers `501`

The contract lists these operations, and the served documentation shows them marked planned. Each admits its principal as it will once built, then answers `501` `notImplemented` (decided by the developer).

- **Resource lifecycle:** suppressing and restoring a resource. Each waits on its unit, which carries the requirements in the next section; the `resource.*` events are already in the catalogue.
- **The audit log's read, `GET /admin/audit`:** for the management UI's viewer. It waits on that UI's design (§ Implementation: Management UI), which settles what the viewer filters and pages by.
- **A role's capabilities, `PUT /admin/roles/{roleName}/capabilities`:** waits on the open capability vocabulary (§ Complete permissions model and § Align the permissions model with RABAC), and carries the `role.define` requirement in the next section.

### What the Controller's later units carry

Requirements that surfaced while earlier units were reviewed, held here so each later unit's brief starts from them.

- **Restoring and suppressing a resource.** Each unit gives its module a constant of the reasons it accepts, with a test holding it equal to the contract's enum on `RestorationRequest` or `SuppressionRequest`, as every other reason field has.
- **Every unit, for its settings (decided by the developer, replacing the earlier rule that each unit adds its settings as environment variables).** A setting lives in the store with a default, may be seeded by the seed file and is changed through the Controller, per [decisions.md](design/decisions.md) § An instance's settings live in its store, and change through the Controller. The Controller reads a setting only once code uses it, and each unit adds its setting's default, its seed entry and its operation in the commit that brings the code using it. A value from elsewhere stays in the Controller's environment: its secrets, how it reaches its store, and the identity provider's identifiers. The grants unit's rate threshold defaults to 10 operations within 60 seconds.
- **Every unit building a Management API operation.** The contract already lists each operation's `503` codes, from the design. The unit checks that list against what its code can answer, and corrects whichever is wrong.
- **A contract test, once the exchange has landed.** Every `$ref` in `openapi.json` resolves, and every code an implemented route can answer appears among its responses, so the contract and the code cannot drift apart unnoticed.
- **The Management API contract in plain language (decided by the developer).** Every endpoint group reads as the nominations now do: it addresses the principal as "you", lists its checks in the order the code makes them, and explains each term a reader without the code would not know. Each path is checked for one form, a noun where the request passes an item in its body, such as `/decisions`. A `POST` passing nothing reads as an action rather than an item, and each one found goes to the developer to decide.
- **Back-channel logout.** The identity provider calls it, so it follows OIDC Back-Channel Logout: a failed logout answers `400`, carrying `storeUnavailable`, `outcomeUnknown` or `identityProviderUnavailable` in its problem body, and a token naming an audience outside the configured list is refused.
- **`role.define`.** It refuses a role carrying any `custodianship.*` capability while the self-appointment hole stands, per [permissions-model.md](design/permissions-model.md).
- **Valkey, optional, after alpha.1 (decided by the developer).** The Controller answers correctly without it, so a deployment from scratch needs none and one can add it when it wants the speed. Once added, it carries the shared payload cache and the wake-ups that tell every Controller instance of a new notice at once, rather than at its next reread of the store. Its connection takes its password from a variable of its own, never from inside its URL, as the store's does from `USHER_DATABASE_PASSWORD`, and a URL carrying a password is refused. Its audit test checks that a reissue from the cached payload records the cached `generatedAt`, and runs only with Valkey configured, so the Controller without it stays tested as it runs.
- **A computation cache, whichever unit builds it.** Its key carries the settings generation, or a digest of the grant rules and token lifetimes in force, so a cached computation never outlives a change to the rules it was computed under.
- **Application keys.** The key ring's remaining work: waking through Valkey, the token key, and reload hooks precise to the change they follow. The channel's held refusal test for an application with no live key resumes there, since `noLiveKey` is now tallied.
- **The log stream, in whichever unit next changes it.** It holds a bounded amount for a sink that falls behind, so a slow sink cannot grow the process's memory without limit. What the stream does at that bound is decided with the unit. If it refuses further lines, that counts as a failed write and takes liveness down.
- **Service accounts, decided (developer).** A service account's permissions are held against its registered subject, which the identity provider's user lookup confirms as a service-account user at registration; where no lookup can say, the registration is recorded as unconfirmed at `warning`. Removing a registration sends a principal's revocation. No claim grants anything, and the signs of a service account only refuse, as the Management API already does. At the exchange a service account holds the baseline and its own grants; until this unit, the exchange refuses its token outright. See [admin-model.md](design/admin-model.md) § Service accounts.
- **Admin membership, its first slice (decided by the developer), built for the first release.** Per [decisions.md](design/decisions.md) § Usher keeps its own admins, and a first user only nominates the first: Usher's list of admins; the first user, marked by the realm role `usher-first-user`, recorded as a base user and nominating the first admin; the nominee's answer, an acceptance recorded at `critical`; every Management API operation answering `403` until then, but the five routes appointing the first admin; and admin status read from the list rather than the token. The realm role and the Controller's settings change with it, once.
- **Admin membership, after the first release.** Recovery when no admin can sign in, an admin owning a resource they registered, and adding grants from a list of email addresses, each a forward migration. Recovery is a command in the Controller's image, run once like the schema migration command with no particular pipeline required, and its standard procedure goes in docs/deployment.md § Break-glass access for any platform.
- **A second admin's approval, optional and off by default (decided by the developer).** An instance with more than one admin can require that a change to the grant rules takes effect only once a second admin approves it, restoring the review a deployment gave before settings moved into the store. Off by default, since many instances have one admin. One setting may also cover an owner grant made by an admin. Once on, turning it off itself needs a second admin's approval, so one admin cannot switch it off and then change the rules alone.
- **The rollback guard, before the Controller's first versioned release (decided by the developer).** Per [decisions.md](design/decisions.md) § A release that cannot honour a recorded restriction does not serve: each migration declares whether it records a restriction, with its sentence, and the runner records both; the Controller refuses to start, and stops reporting ready, on a database holding such a migration it does not know; and the forced-rollback command runs once from the image, as the migration command does, with no particular pipeline required and its procedure in docs/deployment.md for any platform, recording at `critical`. Every existing migration recording a restriction declares it, the sign-out records among them. Migration 0015 records a restriction, since a release before it reads a removed administrator as an administrator, and declares it once the declaration exists.
- **Unconfirmed service-account registrations, to tighten.** Where no user lookup can confirm a subject, an administrator's typed subject is trusted and only recorded. Find a way to confirm it without the lookup; one candidate takes the subject from a verified token issued to the client rather than from typed text.
- **Registration naming an owner by address whose account does not exist yet.** It still refuses 404 `holderNotFound`, as before, where a grant to the same address is kept as an invitation. Registering a resource with an owner nobody has met needs its own design: the invitation promises one grant, and the registration needs its owner to answer for the resource from the start.
- **An administrator's grant of a role other than `owner` or `submitter`, on a resource with no counted owner, to an address held by no account.** It cannot become a request, which an invitation could not keep, and answers 404 `holderNotFound` until it is designed.
- **Removing or renaming a resource detail (Bridge's sizing, 2026-12-07).** Looking up detail ids takes no lock today, which is safe while details are only defined and listed. A unit that removes or renames details takes `FOR KEY SHARE` on them in both the resource update and the registration, so a value is never written against a detail being removed.

### Study management: what iMicroSeq's review found uncovered (decided)

A review of iMicroSeq's studies screens, studies service and EGO calls, mapped onto this design,
found these covered nowhere; the developer put all of them here, in this order.

1. **The audit log's read and an export of a resource's access list**, for access reviews, built
   together. A review needs the list before recertification has anything to work from.
2. **Periodic recertification of grants, after MVP.** A resource's owners confirm each grant on a
   cycle, or it ends. Until then a grant's expiry is the only mechanism, and the cycle needs its
   design.
3. **Totals on paged listings**, and paging on the lists that take no cursor today: administrators,
   categories, nominations, a principal's own nominations, resource details and settings.
4. **Removing a person from every resource in one operation.** Revoking a principal blocks them
   everywhere and keeps their grants; this ends the grants themselves.
5. **A resource's name and description readable without a grant, once its owners opt in**, built when
   a public page needs it, per [decisions.md](design/decisions.md) § A resource shows its name and
   description without a grant only once its owners opt in.

---

### Who triggers an application key rotation, and how often

A key is rotated by issuing a second one while the first stays live. What is not settled is who
triggers a rotation, the key-encryption key's included, how often, and how an administrator sees that
an old key has stopped being used: `confirmed_at` marks the first replica to use a key, never the
last. The answer probably belongs in an SOP once ruled. See
[adapter-integration.md](design/adapter-integration.md) § Decryption key distribution.

### Unbuilt parts of partly built design sections

Each section here is built and tested for its main rule, and carries a part still to build:

- The two "Decide" recommendations of [delegated-access.md](design/delegated-access.md) §
  The rules.
- A runtime assertion that effective access never exceeds what a role confers:
  [decisions.md](design/decisions.md) § Effective access is a ceiling narrowed by grants.

Once Arranger's `feat/usher-adapter` is squash-merged, the `external` rows of the
[design traceability list](docs/design-traceability.md), pinned to its commit `fa6a01cd`, are
repointed to the same tests on Arranger's `main`.

### Who may read a grant's governance side

A grant's governance side, who granted it and when, is itself an access decision, and no mechanism
decides it yet; it waits on custodian scoping. See [permissions-model.md](design/permissions-model.md).

### Profile view

A researcher's own view of their access: the profile page, what is in it for the MVP, what is left out
deliberately, and its open questions. The Controller's read, `GET /admin/me/grants`, exists. See
[profile-view.md](design/profile-view.md).

## Implementation: Integration

### `@overture-stack/usher-types`

Types and runtime validators shared by the Controller, the Bridge and adapters: the permissions payload, the enforcement result, the request's access value and the notices. Lives in `modules/types`. Published on npm as `0.0.0-alpha.1`, `0.0.1-beta.1` to `0.0.1-beta.3`, with `rc` on `0.0.1-beta.3`. `latest` names `0.0.0-alpha.1` because npm sets it on a package's first publish; nothing has been released from `release`.

### `@overture-stack/usher-bridge--express`

Shared library embedded in every ushered application: the authenticated token exchange, decryption, rendering, the caches, the notice stream by poll and push, and the degraded modes. Lives in `modules/bridge--express`, with its core free of Express so a Bridge for another framework can reuse it. Published on npm as `0.0.0-alpha.1`, `0.0.1-beta.1` to `0.0.1-beta.3`, with `rc` on `0.0.1-beta.3`. `latest` names `0.0.0-alpha.1` because npm sets it on a package's first publish; nothing has been released from `release`.

**A testing entry point, before Arranger's adapter merges (decided by the developer).** A consumer's tests mount the real Express layer over a stand-in core through `createUsherMiddleware(core: LayerCore)`, and reach the core's degraded states, `uncertain` and a failed exchange, only by copying what the core computes in them, since the real core reaches them only by failing against a Controller. The package gains a testing entry point that builds those outcomes with the core's own functions, so each consumer imports them and no copy drifts from the core. Arranger's adapter tests are its first consumer.

### An Express entry for `@overture-stack/usher-bridge--bff` (after MVP, not confirmed)

OHCRN's researcher portal keeps its server side in an Express gateway, which is where a
backend-for-frontend would hold a researcher's sign-in. The package plans two entry points, `/next`
for Next.js portals and `/react` for browser bindings that never hold a token, and neither fits an
Express server. Its framework-free core leaves room for a third. Not confirmed as a requirement:
whether Usher fits OHCRN's setup is open (developer).

### First publish of the two packages

Until then, a consumer tests against tarballs from `pnpm pack`, which rewrites `workspace:` ranges and applies the publish-time exports, never against a committed local path. Publishing becomes necessary when an adapter that depends on the packages is to merge, since its CI must resolve them, and it runs through Jenkins. Arranger's adapter is built and reviewed and merges only once both packages are published, so the first publish is its last step. Also before the first publish: lifting `private: true` from both packages, the publishing-integrity choice, the packaging checks waiting for CI in `tech-debt.md`, and real versions, since the packed Bridge's peer range on `usher-types` reads `^0.0.0`, which only `0.0.0` satisfies. Pre-releases are `0.0.1-beta.N` under the `next` dist-tag, and main keeps `0.0.0-dev` (developer); the dist-tags part is superseded by the rule that dist-tags follow the branch, below.

- The first publish is `0.0.0-alpha.1` under the `rc` dist-tag, for the initial overture-dev deployment alone (developer).
- The review of both packages and the publishing-integrity choice come when the packages move off beta into `0.0.1` proper, so betas publish before that review (developer).
- Betas, `0.0.1-beta.N`, under the dist-tag their branch gives, follow once that deployment is stable. No further `0.0.0` prerelease is published: npm created a placeholder, `0.0.0-stage`, with each package's first publish, and it sorts above every `0.0.0-alpha`, so a caret range on one picks the placeholder. npm creates the same placeholder for every new package, so a package added later, such as a Bridge for another framework, publishes first at `0.0.1` or later. npm refuses its owners' deprecation of the placeholder; whether it can be removed later, or goes by itself, is open.
- Dist-tags follow the branch: `next` from main, `rc` from `release-test`, `latest` from `release` (developer). The pipeline publishes from `release-test` and `release` today. Publishing from main under `next` needs the pipeline to publish there too, with a version scheme for main's builds, since main keeps `0.0.0-dev`.

### Licence for Usher's packages

Usher and every package it publishes are licensed `AGPL-3.0-or-later`, pre-releases included, as Arranger and Lyric are (developer).

### `@overture-stack/arranger-usher-adapter`

Adapter for `arranger-graphql-router`. Applies the Bridge's enforcement results as server-side SQON filters. First integration target. Arranger-specific design in `arranger/.dev/docs/arranger-auth/usher-adapter.md`.

### Additional per-app adapters

The Lyric adapter and others, each applying the Bridge's enforcement results in the app's native query format.

---

## Implementation: Management UI

MVP (developer). The management UI lives in this repository as a module exported as a reusable package, `@overture-stack/usher-management-ui` in `modules/management-ui` (developer), imported by both Stage and the iMicroSeq portal. It starts by absorbing the iMicroSeq portal's "Manage Studies" page, in `virusseq/portal-ui`, generalized to Usher's vocabulary, with the labels it displays configured per instance; theming comes later. It is TypeScript, shadcn on Base UI (shadcn's default primitives since July 2026), Vite in library mode and TanStack Table, following the patterns of Lyric's UI package, with Arranger's components as the reference for the table's API and directory structure. It supports React 18 and 19, using TanStack Table 9, which needs React 18 or later; both consumers run React 17 and Next.js 12 today, and each moves to React 18 on its current Next.js major before mounting the package. It calls the Management API only through one host-injected function. The first slice is the Manage Studies port: studies, the people holding grants on them, and adding or removing one (developer). Stage's consumer-side requirements are in the Stage repository at `.dev/docs/usher/access-management-ui.md`, and the package's design goes in `.dev/design/management-ui.md`. High-level scope: resource, role, and category management; assigning roles and grants; emergency revocation; audit log viewer.

### The alpha and the work after it (MVP)

The first publish, `0.0.1-alpha.1`, carries the first slice on Base UI and Tailwind alone, so Stage can import it and testing can start (developer). The host passes the roles a grant may give to the package's provider. The work after the alpha:

- **shadcn's components**, the package's planned primitives, with their class-variance helper and the `cn` package merging the package's prefixed utilities.
- **TanStack Table 9** for the grant and resource tables, in place of the alpha's plain table, once they sort or choose columns.
- **An expiry field** on the grant form, sending a grant's `expiresAt`.
- **Several categories in one grant request**, as `categories` allows, where the alpha's form takes one.
- **Links through the host's router**, where the alpha's plain `href`s load a full page.
- **A step-up's explanation** fuller than the alpha's one message, such as why the change needs it.
- **`GET /admin/roles`**, listing the instance's roles, so the package reads them from the Management API rather than from its host.
- **The resource list's columns**: the description and, once resources carry it, the organization, beside the identifier and name, as the iMicroSeq portal's studies table shows them.
- **A registration screen** for platform administrators over `POST /admin/resources`, naming the first owners.
- **When a change takes effect**, said beside each grant change and revocation: within 30 seconds, the stated worst case for revocation.
- **An administrator's grant of a role other than `owner` and `submitter`, on a resource with no owner, shown as a request**: answered `202` with `requests`, it waits for another platform administrator, or an owner the resource gains, to decide it, where the alpha says every `2xx` was sent and begins once accepted.

### Accepting a grant in plain language (MVP)

Accepting a grant shows a summary, such as "<granter> invited you to join <study> as <role>, which lets you A, B and C", in place of the raw capability list. What the holder accepts is still recorded exactly, as the capability names. It needs a plain-language description for each capability, since today's are null and some display names repeat ("create" for both `grant.create` and `invitation.create`), and a short summary for each role.

The answer is grouped: one answer covers every grant a single call created, so "join <study> as <role>" is accepted once, and each grant still records exactly the capabilities accepted. A multi-category self-grant's owner notifications are grouped the same way.

### Handling a step-up refusal on every call (MVP)

The package handles `401` `stepUpRequired` on every Management API call it makes, not only on self-grants. It reads the `WWW-Authenticate` challenge, signs the person in again at the level named by the challenge, and retries the call once. Any operation can then come to require a recent step-up without a change to the package.

---

## Testing

### Finding untested code, settled before the Bridge is built

To be worked out before implementation of `@overture-stack/usher-bridge--express` begins, so the Bridge and the Controller are measured from their first commit.

A whole-suite coverage report misses the gaps that matter. A branch that one module's own test never reaches still reads as covered when another test runs it incidentally, and a file no test imports may not appear at all. Two layers find them mechanically:

- **Code a module's own test never reaches:** run each co-located test file alone, measuring only the source file beside it, so whatever stays uncovered is a gap whatever else executes it. `c8 --all` also lists files no test loads, at 0%. The built-in `node --test --experimental-test-coverage` omits them even with an include filter, and with `tsx` it misreports lines either way: 100% without source maps, and wrong lines with them. See the coverage table in [packaging-and-toolchain.md](docs/atlas/bridge/packaging-and-toolchain.md).
- **Code a test runs but never checks:** mutation testing scoped to the same pairs, which changes the code and reruns only its own test. A change no test notices is a gap. It is slower, so it is for the security-critical modules: the Bridge's rendering and validation, and the Controller's token calculation.

To decide: built-in coverage or `c8`; whether CI fails a build when a security-critical file gains uncovered branches, rather than chasing a total percentage; and whether the pairing script is proposed to the agentics testing convention.

### Linting with ESLint

The workspace formats with Prettier and checks types with `tsc`, and nothing yet reads the code for mistakes the compiler accepts. Add ESLint across every package, run by one workspace script beside `format:check` and `typecheck`, and in CI once the pipeline runs these.

The configuration starts from Arranger's, so code moving between the repositories meets the same checks, and improves on it where Usher can: typed rules, which need each package's `tsconfig.json`, and a security plugin, given the Bridge's and Controller's code paths are security-critical. An improvement worth having in both repositories goes back to Arranger too.

### Load and latency testing

Usher sits on the hot path of every authenticated request. Response latency on the token
exchange endpoint, the revocation poll endpoint, and the SSE connection handshake must be
validated under load as part of the standard test suite, not as a one-off exercise.

Include a load/performance test suite alongside the unit and integration tests. `autocannon`
is the natural choice for a Fastify service (Fastify itself uses it for benchmarks); `k6` is
the alternative if the team wants a more expressive scripting model or cross-service scenarios.

The test must cover at minimum: token exchange throughput under concurrent load, SSE connection
count at the expected Bridge-per-instance ceiling, and latency distribution (p50/p95/p99) on
the critical path. Define acceptable thresholds before implementation so regressions are caught
rather than discovered in integration testing.

---

### Tests for built sections without one

Each design section here is built and has no test yet. Each needs one, or a ruling that it states a
principle no test can check, which makes it `context` in the
[design traceability list](docs/design-traceability.md).

- [decisions.md](design/decisions.md) § Decrypted permissions never leave the service that
  decrypted them
- [decisions.md](design/decisions.md) § Usher is data-agnostic
- [decisions.md](design/decisions.md) § "Study" and other domain terms are instance vocabulary
- [security-workflow.md](design/security-workflow.md) § What the receiving service must not do with
  it
- [audit-events.md](design/audit-events.md) § Events and the permissions that produce them
- [security-threat-model.md](design/security-threat-model.md) § A03: Software Supply Chain Failures

## Documentation

### Docs-tier gaps (blocked on prior design)

- Researcher journey guide: blocked on access request workflow design
- Denied access UX documentation: blocked on denied access UX decision
- Category grant expiry and renewal guide: blocked on expiry notification design
- Usher token payload schema: unblocked. `PermissionsPayload` is written as a type in
  `security-workflow.md`, and the docs-tier version is a reader-facing rendering of it

### Integration guide

Consumer-facing companion to `adapter-integration.md` for adapter developers. Blocked on `adapter-integration.md` being completed.

### Administration guide

Consumer-facing companion to `admin-model.md` and `management-ui.md`; must cover data tier classification. Blocked on admin model open questions and management UI design.

### Improve the shorthand section (post-MVP)

Review the examples and wording of "Reading a condition, a category or a grant on one line" in [concepts.md](../docs/concepts.md), the section showing the model's shorthand beside the SQON JSON each form maps to.

---

## Future scope

### Overlay and principal-relative categories (post-MVP)

A category that overlays rather than partitions, leaving `unmarked` as it is, and a
principal-relative category such as `own`, whose records differ for each principal asking. See
[decisions.md](design/decisions.md) § A category either partitions or overlays, and only the first
decides what `unmarked` covers.

### Tamper-evident audit storage (post-MVP)

A write-once store and hash chaining for the audit log, recommended and not required for the first
release. See [admin-model.md](design/admin-model.md).

### Release and embargo (post-MVP)

Whether a record is out yet, beside who may see it once out, managed through Usher. Release reaches a single record, and each platform sets its own process along six agreed dimensions. Its screens are a UI package of their own, unless release lives in the Controller. Open:

- the usual release unit: whole submissions with single records as exceptions, or single records;
- whether every catalogue carries each record's submission and record ID;
- where the process lives: a service between Lyric and Maestro, or the Controller with a replaceable workflow app;
- where release and classifications such as Indigenous data live: a field in each catalogue's schema, a field beside `data` in the index written by Maestro, or Usher's filter;
- how a change reaches each copy: Usher publishing it on Kafka to Maestro and Lyric, and whether Maestro confirms each record it indexes;
- whether staging moves off `unmarked`;
- its name, with Curtain, Premiere and Marquee considered.

See [release and embargo](docs/atlas/roadmap/release-and-embargo.md), and "Embargo needs a design, and the one on record was withdrawn" above.

### An owner reaches staged records only in categories they are approved for (post-MVP)

An owner reaches every staged record in their dataset by owning it, the one exception to "authority over who may read something is never itself permission to read it" in [onboarding.md](../docs/onboarding.md). Recommended, not decided: an owner reaches a staged record only in the categories they are approved for, so where a community governs a category, the owner sees that category's staged records only with the community's approval, as a curator does. This reverses the owner's reach recorded in "Every record is placed at a level, and an unplaced one is staged" in [decisions.md](design/decisions.md). If staging moves into release state, the same question applies to records not yet released; see "Release and embargo (post-MVP)".

### A field left empty never widens who sees a record (post-MVP)

A dataset gets this today by writing a category's condition to include blanks, as [onboarding.md](../docs/onboarding.md) describes. Recommended, not decided: Usher tells three states apart itself.

| State         | Meaning                                                                                | Who sees the record                                                                    |
| ------------- | -------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Matches       | the values present match the category                                                  | people approved for it                                                                 |
| Unmarked      | every field read by a category holds a value, and no category matches                  | people allowed to see unmarked records                                                 |
| Cannot verify | a field read by a category is empty, so Usher cannot tell whether the category matches | only people who would be allowed to see it whatever the empty field turned out to hold |

An empty field never makes a record match a category. A field emptied by mistake and one left empty because nothing governs the record look the same to Usher, so a record gives a value in every field read by a category that needs a grant, which may become a requirement for those categories (developer). A curator sees a cannot-verify record only when none of the categories it might carry conflicts with their grants. It ships under a new `CATEGORY_TEST_SEMANTICS` value, so sets saved under `condition-holds` are refused, and the rendered filter needs a test for an empty field, used only to narrow who sees a record, as a SQON operator rather than Arranger's `__missing__` value. Usher's part is 8 points against 5 for `PATCH /admin/resources/{externalId}`; Arranger and SQON estimate their own. The alternative keeps today's rule and reports empty fields.

### DACO-style access approval workflows

Ethics-review-gated access with time-limited validity and renewal, as DACO, ICGC's Data Access Compliance Office, runs it. The `expires_at` field on category grants anticipates this; the approval workflow is not yet designed.

**Expected as an ushered application, not part of Usher.** An approval service, tentatively named
Audition, governed by Usher like any other service, storing its own applications and signed documents, and asking Usher to register a dataset and
write its grants once an application is approved. It needs resources to carry a type, DCAT's word
for the nature of a resource, so each service sees only the resources it serves, and it needs the
service-assigned ownership threat designed against. Research in
[Approval service](docs/atlas/roadmap/approval-service.md).

### Multi-tenancy

Single instance serving multiple independent organizations with full policy isolation. Not in initial scope; architecture must not preclude it.

### Additional IdP connectors

Beyond Keycloak and Microsoft Entra ID: other OIDC providers, SAML-based IdPs.

### Globus integration

Globus Auth as an OIDC identity source; Globus Groups as a potential source for group users. Integration scope TBD: IdP connector only, or deeper Globus data access and transfer integration.

### SQON-scoped grants

Optional `sqon` field on `grants` narrowing a grant to some of its category's records, enabling filtered-subset sharing, such as a virtual cohort. One community's records no longer need it: that subset is a category of its own. See [SQON-scoped grants](docs/atlas/roadmap/sqon-scoped-grants.md).

### A reachability report

For one person and one resource, how many records the person reaches and which categories gate the rest, shown to the resource's owners and a category's custodians within what they govern. Administrators see the gating categories without counts, and small counts in sensitive categories are suppressed. The counts come from the application holding the data, so Usher never reads a record. Wanted by iMS's management screens after its MVP. See [A reachability report](docs/atlas/roadmap/reachability-report.md).

### Security event streaming (Kafka)

Upgrade path from Valkey Streams for durable, replayable event fan-out to external consumers (SIEM, compliance, alerting). Not needed for v1; no architectural changes required to add it later.

### A surveyor who views a bounded number of records

`view` without `count` or `export`, held per grant between a minimum and a maximum number of records
per query, so a researcher sees what the data looks like without its size or its bulk and has a
reason to request access. Post-MVP: the first integration cannot limit one category within a
response, and a grant written before the limits are enforced serves a full viewer. See [bounded
surveyor](docs/atlas/roadmap/bounded-surveyor.md).

### Categories local to one resource

An owner creates a category that exists only in their resource, so a study divides its own records
without growing the list seen by every other study. The scope prefix on every category name ships in
the first release, so this adds a scope without renaming anything. A local category only ever adds a
restriction, and the Bridge enforces resource categories since categories became conditions. What
remains is an owner creating one: its condition lives in the category mapping, a deployed
configuration, which decides whether owners can create one themselves. See [local
categories](docs/atlas/roadmap/local-categories.md).

---

## Research on ideas and possible scenarios

Ideas worked through far enough to record what is known, and not identified as needed. Future scope,
above, is work identified as needed at some point.

### A principal who counts and does not view

Theoretical: the model permits `count` without `view` and nothing yet needs it. What such a
principal gets, what any rule for it has to survive, and a set of rules recommended and not adopted,
in [count-only principal](docs/atlas/roadmap/count-only-principal.md).
