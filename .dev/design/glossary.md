# Glossary: Usher and Integration Terminology

Quick reference for terms used across Usher's design documents and client integration guides.
One or two sentences per entry. For deeper coverage, follow the links to the relevant document.

Grouped by theme. Four groups follow a reading order rather than the alphabet: who is asking, the
architecture roles, tokens and claims, and who governs access. The borrowed-terms table is grouped by
the system each term comes from. The rest are alphabetical, because they are looked up more often
than read. Code font marks a literal field, column or table; plain text marks the concept.

Which term to reach for when writing, and which have been retired, is a separate question with a
separate home: [terminology usage rules](../docs/atlas/roadmap/terminology-usage.md).

---

## Who is asking

The terms below name entities on the asking side of a decision. The relationships between them are
the point: they are not several names for one thing.

**Principal** _(a stance at request time, not a stored type)_
A human or an application that makes requests.

Requests come in two kinds: to an ushered service for its records, and to Usher's own API to change
who may reach them. This is the default technical term throughout the design documents, and it
carries no assumption of humanity, which matters because a service is subject to exactly the same
decisions on exactly the same terms. Matches the term's use in AWS IAM, Google Cloud IAM, Kerberos
and JAAS. A request made by one principal for another involves both, and is decided by the grants of
the principal it is made for, as AWS decides a request made by a service for a user by the user's
permissions; see Delegate below, and [delegated-access.md](delegated-access.md).

**Person** _(the lay term for principal, used deliberately)_
The same thing, in reader-facing prose. Onboarding and introductory documents say "person" because
it reads more naturally, and they say so explicitly rather than leaving a reader to discover that a
pipeline is also meant. Person and principal denote the same set: both cover humans and
applications.

**User** and **service account** _(the two kinds of account, following Keycloak's own split)_
A **user** is a human's account. A **service account** is an application's own account, for when it
acts as itself rather than for a person.

Usher treats them identically. Neither is a synonym for principal: a principal is whoever makes a
request, and a user or service account is the account it makes the request under. A service account
authenticates with Keycloak's client credentials, as Lyric does to create a resource at submission
time; see [admin-model.md](admin-model.md).

**Client**
An application that makes requests to a server.

The OAuth 2.0 sense (RFC 6749), where a client makes requests on behalf of the resource owner, and
Kerberos's, where it uses a network service on behalf of a user. A client is a principal and the
client of whichever server it calls: an MCP server calling a search server is that search server's
client, and every ushered service is a client of the Controller. A sign-in token's `azp` names the
client it was issued to. A client acting as itself uses a service account.

_Disambiguation:_ [client](#client)

**Delegate**
A client acting for another principal.

It holds no access of its own on that request: the grants of the principal it acts for decide, and
Usher records the delegate beside them. Acting for another is delegation, as RFC 8693 and OAuth call
it. RFC 8693 names the acting party its actor, which in Usher is the delegate; see [actor](#actor).

**Actor**
Whoever an audit event records as having acted.

In a request made by a delegate for a principal, the actor is that principal, the one for whom the
request is made. Otherwise it is the principal acting, anonymous where no identity was established,
an ushered application using its key, or the system. Audit events carry it as `actorId` and
`actorType`.

_Disambiguation:_ [actor](#actor)

**First user**
The identity-provider account that nominates Usher's first admin, possibly itself, and holds no
power in Usher once an admin accepts. Its identity provider marks it with a role, `usher-first-user`
by default. See [admin-model.md](admin-model.md) § Bootstrap.

**Base user**
A user holding no grant, who reaches only the records placed at the anyone or signed-in level, as far
as each resource's base tier allows. Anonymous visitors reach the anyone level too, but hold no
account, so they are not users.

**Identity**
What the identity provider validates and asserts _about_ a principal: the answer to who someone is,
where the principal is the one asking. Usher records each of a principal's identities as one
identity provider account, issuer and subject, on a `user_identities` row. A principal holds exactly
one in the first release.

**Subject**
The `sub` claim, and the Keycloak subject it names: the string by which one identity provider knows a
principal. Usher stores it with the provider that issued it, since a subject is unique only within
one provider, and audit events and the Usher token carry it. It is producible by every ushered
application from the token it already holds, which is what lets `actorId` on an audit event correlate
across services. Usher's own `users.id` is internal and never leaves Usher. Every column holding a
subject is named `idp_subject_id`, after OpenID Connect's "subject identifier": the one column ending
in `_id` that references no table, its `idp_` prefix marking a value from outside Usher.

_Disambiguation:_ [subject](#subject)

---

## System architecture roles

**IdP (Identity Provider)**
The system that authenticates users and issues identity tokens. In Overture instances this is
Keycloak. Usher does not authenticate users; it relies on a validated IdP token to establish who
is making a request. See [concepts.md](../../docs/concepts.md).

**PAP (Policy Administration Point)**
The component where administrators manage policy: resources, their categories, and the grants
over them. In Usher this is the management API and UI. See [admin-model.md](admin-model.md).

**PDP (Policy Decision Point)**
The component that evaluates policy and computes an access decision. In Usher this is the
permissions computation engine. External clients see only its output (the Usher token), never
the computation itself.

**PEP (Policy Enforcement Point)**
The component that intercepts requests and enforces the access decision at the point of data
access. In Overture, each application has its own PEP implemented as an adapter. The PEP does not
decide: it enforces what the PDP computed. See [adapter-integration.md](adapter-integration.md).

**Controller**
Usher's deployed service, and the one part of Usher reachable at a network address.

It holds Usher's store of applications, resources, grants and Usher's own administrators, serves
the Management API, answers each Bridge's token exchange and serves the revocation channel. It
lives in `apps/controller` in Usher's repository. See [architecture.md](architecture.md).

**Adapter** _(PEP adapter)_
An application-specific library that applies the Bridge's **enforcement result** at its
application's own hook. It supplies the field names its mapping uses, and the Bridge renders the
result from them. The first is the Arranger adapter, published as
`@overture-stack/arranger-usher-adapter`, which hands each catalogue's result to Arranger's
server-side filter; the Lyric adapter, applying it as Lyric query conditions, follows.

**Disambiguation note:** Named adapter rather than plugin, because an Usher plugin would read as
something that extends Usher itself, and nothing does yet. Unrelated to a **connector**, which
faces an identity provider rather than an application. A package's name can say more than the prose
name does: the Arranger adapter's package names both the application and Usher, and prose calls it
the Arranger adapter.

**Bridge**
The shared library that implements the Usher protocol in applications: token exchange with the
Controller, local caching, Usher token decryption and validation, revocation channel maintenance,
and fail-secure session suspension. Every adapter builds on it. Named for the drawbridge analogy:
open when the Controller connection is healthy, raised when it is not: anything needing a granted
permission then answers 503, while the open tier is still served.

Published as `@overture-stack/usher-bridge--express`, from `modules/bridge--express` in Usher's own
repository, which is created when implementation begins. The package and its directory name Express
because the first Bridge serves Express applications; prose calls it the Bridge.

**Connector**
The part of Usher that reads an identity provider's token and finds what it needs there, such as the
platform-admin signal: the Keycloak connector by default, and a generic OIDC connector for other
providers. See [admin-model.md](admin-model.md). Unrelated to an adapter, which faces an
application.

---

## Tokens and claims

**Audience**
The target service for which an Usher token is issued, for example a specific Arranger
instance. A token is scoped to one audience; Usher includes only the resources managed by that
audience in the token, keeping the token focused and the adapter's job simple. Modelled on the
`aud` claim in OAuth 2.0 Token Exchange (RFC 8693).

**Disambiguation note:** A sign-in token from the identity provider carries an `aud` claim of its
own, and it is a different thing. An Usher token's audience is one service, set by the exchange's
`audience` parameter. A sign-in token's `aud` lists every application its client is configured to
call, set by the client's registration at the identity provider, and rule B in
[delegated-access.md](delegated-access.md) checks it. Prose says "a sign-in token's `aud`" for the
second, never a bare "audience".

**Usher token** _(permissions token)_
A JWE-encrypted token issued by Usher carrying a principal's permissions for one service. Cached by
the adapter for its TTL; decrypted and validated locally on each subsequent request without a
round-trip to Usher. See [security-workflow.md](security-workflow.md).

**`generatedAt`**
A claim embedded in every Usher token recording when Usher computed the permissions payload.
A reissue from cache deliberately does not change it, so the gap between it and `iat` is exactly how
long the token has been served from cache. That makes it a diagnostic and an audit correlation rather
than an input to the fast-path refresh, whose one test is the Controller's own state: the principal's
cached payload still being present.

**`PermissionsPayload`**
The decrypted contents of an Usher token, and the single definition consumed by the Controller, the
Bridge and the conformance fixtures alike. Written member by member in
[security-workflow.md](security-workflow.md#the-payload-as-a-type). "The payload" and "the decrypted
token" name the same object. It stays inside the Bridge, which reads it to render each catalogue's
**enforcement result**; an adapter never receives it.

**`payloadVersion`**
A claim naming the schema of the rest of the payload, agreed at the exchange from the set of versions
declared by the Bridge. A Bridge never receives a version it did not list, so it reads this
to select a reader rather than to decide whether to tolerate the payload. Named for the payload
rather than as `schemaVersion`, because "schema" names Lectern's job in this ecosystem and a
`schemaVersion` inside an authorization payload reads as the version of the data's schema.

**`typ`, and its value `usher+jwt`**
A JOSE header parameter declaring what kind of JWT this is, against cross-JWT confusion (BCP 225
§3.11). Deliberately not `at+jwt`: an Usher token is not an OAuth access token, so claiming that
profile would itself be a cross-JWT confusion. See the RFC 9068 comparison in
[decisions.md](decisions.md).

**IdP token (bearer token)**
A JWT issued by the IdP identifying the authenticated user. Short-lived. Passed by the client
application to the PEP adapter, which presents it to Usher's token exchange endpoint.

**JWE (JSON Web Encryption)**
An encrypted JWT. Usher tokens use JWE, encrypted to one application's key, so that only that
application's Bridge can decrypt them and their grants stay unreadable in logs and error reports.
Contrast with JWS (signed but readable by anyone holding the token).

**JWT (JSON Web Token)**
The container format for both IdP tokens (signed JWS) and permissions payloads (encrypted JWE).
The two are structurally similar but serve different purposes and must not be confused.

**Step-up**
A sign-in at a stronger level, recent enough to count.

The Controller reads it from a management token: its `acr` equals the `stepUpLevel` setting and its
`auth_time` falls within `stepUpWindowSeconds`. A self-grant granted at once needs one, as does a
counted owner extending or widening a grant they hold; a request refused without one is answered
`401` `stepUpRequired`. See [admin-model.md](admin-model.md) § Self-grant step-up authentication,
and § Step-up and the realm's confirmation level below. Not the **Confirmed** state of a credential.

**TTL (time-to-live)**
How long a cached Usher token is considered valid before the adapter must request a fresh one
from Usher's exchange endpoint.

---

## Policy model entities

**Meeting the model for the first time**, read these in order: capability, principal, group,
permission, role, grant, resource, category. Each is defined without reaching for anything later in
that list, which is why the data governed by the model is met last: nothing before it needs it.

**Capability is read first and numbered zero, because it is the one term there that is not an
entity.** It belongs to whichever service offers it, so Usher holds a vocabulary of capabilities
rather than policy about them. The seven that follow are the model's primary entities, the ones
describing state: what exists, and who may reach it. An invitation is secondary, as an audit entry is. Both record process rather than state,
one a promise and the other a transition, and both are stored without being part of what the model is
made of. The test is whether removing it leaves the model able to say who may reach what: remove
invitations and it can, remove grants and it cannot.

Those eight open with a bare noun phrase, dropping the article, which marks them as a set to read in
order. Every other entry keeps its article.

The entries below are alphabetical, because a glossary is looked up more often than it is read.

**Access approval**
One half of the access control plane: reviewing an application for access and deciding it, in an
approval service such as DACO. Its decision is an **approval**, which Usher records as a grant.

**Access control** _(the whole: approval and enforcement together)_
Deciding who may reach what, and making those decisions hold. Overture's **access control plane**
has two halves: access approval, done in an approval service, and access enforcement, done by Usher.
Usher alone is never called access control.

**Disambiguation note:** "Control" here means deciding and enforcing together. That is close to the
sense of OCAP's principle of Control and CARE's authority to control data, both of which a community
exercises in Usher's model through custodians, and both are quoted as written. The acronyms on the
approval side are commonly misread as control: the C in DAC stands for committee, and the C in DACO
for compliance, which is why both are written out here.

**Access enforcement**
Usher's half of the access control plane: making each grant hold in every ushered application, on
every request, until it expires or is revoked. Usher enforces as a system. The Controller keeps the
grants and computes each person's permissions, the Bridge turns them into each request's
**enforcement result**, and the adapter applies that result at its application's own hook. Approval
happens elsewhere, so the term names this half and not access control as a whole.

**Approval**
A decision reached before a grant and outside Usher: an ethics approval, a data access committee's
determination, a review. Usher records the grant that follows one, with a clause saying where the
decision came from.

**Disambiguation note:** Reader-facing documents use "approval" more broadly, for the act
recorded by any grant, because "grant" doing duty as both noun and verb reads badly in lay prose. The
onboarding document states that substitution where it introduces the term, and names the federated
case as where the two senses separate.

**Artifact**
Something assembled by a person from records and kept, carrying provenance that names the resources
it drew on.

Its own entity on the data plane, because reaching an artifact is not reaching its records: every
read of one is checked against the reader's own grants, so sharing an artifact confers none of its
records. Reaching the artifact itself is governed as reaching a record is: an owned artifact by its
owners and whoever they share it with, and one with no owner through the instance's base grant. A
saved set is the first kind of one.

**Authorization**
Holding permission, created by a grant and standing whether or not anyone acts on it.
Distinct from access, which is reaching data at request time: an **access decision** resolves what a
principal may reach on this request, and enforcement carries that out. Being authorized is the
standing state; access is the result, and one does not follow from the other until a request is made.

**Auto-accept**
A configurable Usher flag that writes an accepting decision row at creation, so the recipient reaches
the grant without answering it. Off by default; the default flow requires an explicit answer from the
recipient. Enable for instances where explicit acceptance is not operationally appropriate
(machine-to-machine sharing, internal pipelines). See [permissions-model.md](permissions-model.md).

**Base tier**
A resource's property capping who its records' levels reach: everyone (open), anyone signed in
(registered), or only the holders of a grant on it (by grant).

Every resource has one, named when it is registered. The instance holds no default to fall back on.

The instance's grant rules, written per tier, carry the cap out. A resource's categories add
restrictions on top of its base tier. A staged record is reached by no tier.

The same thing is spelled differently in each layer. These spellings all mean the base tier:

| Layer                          | Spelling                    |
| ------------------------------ | --------------------------- |
| Management API and grant rules | `accessLevel`               |
| Database column                | `base_tier`, on `resources` |
| TypeScript                     | `baseTier`                  |
| A token's entries              | `tier`                      |

In the Management API, `accessLevel` takes the values `open`, `registered` and `grant`. In prose,
write "base tier" for the concept, and "open tier", "registered tier" or "by grant" for its values.

**Bucket**
One of a facet's values, as the facet lists it: `sex` is the facet, and `male` and `female` are its
buckets.

A bucket has a key, the field value naming it, and a count, the number of records holding that
value. Showing the key needs `view` and the count needs `count`, so a
bucket is not one permissioned unit: a principal holding `count` without `view` may have the number
beside `male` and not the word. A facet over a numeric field lists
ranges of values rather than single ones, and the same holds. See
[permissions-model.md](permissions-model.md#data-plane).

**Disambiguation note:** In a key-value reading the count is the bucket's value. This corpus calls
it the count, because "value" already names what a field holds, and a bucket's key is that value.
Unrelated to an object-storage bucket, such as an S3 bucket.

**Capability**
Possible action offered by a service.

Written `entity.action` and displayed as the action alone. An ushered service performs `record.view`
and `record.export` on data, and Usher's own admin API performs `grant.revoke`. A capability belongs
to whichever service offers it, so Usher ships a vocabulary of them as defaults and an instance may
add to it.

**The entity decides the plane, not the action.** `record.update` is data plane and
`resource.update` is control plane, and both are "update". The shipped vocabulary and the reasoning
behind each entry are in [permissions-model.md](permissions-model.md).

**Capability group**
A name for several capabilities of one entity together, used where roles are written. The
vocabulary ships one, `read`: `count`, `view` and `export` on a record, a field or an artifact,
`view` and `export` on a revision, and `view` alone on a control-plane entity.

Expanded into its members when a role is written, so no capability is named `read`, no token carries
it and no adapter tests for it. See [permissions-model.md](permissions-model.md#data-plane).

**Disambiguation note:** Unrelated to a **Group**, which is a set of people named together by a grant. A
capability group is a set of capabilities named together by a role, and the two never meet.

**Catalogue**
One schema, and so the scope within which a field name resolves. A resource field name is configured per
catalogue, since a field name is only meaningful inside one schema: a filter built for one catalogue
names fields another lacks, and the mismatch presents as data loss rather than as an authorization
error.

A catalogue is a configured view rather than a store. Two catalogues can be configured over one
index, and an index can be an alias spanning several, so a dedicated backing store is the common case
rather than a guarantee.

**Bare and qualified.** Bare, the word means the unit above, and every document here uses it that
way. **Arranger catalogue** means the container Arranger keys by `catalogueId`, which can hold more
than one of them: Arranger composes additional queryable types into one `catalogueId`, and such a
type is backed by an unrelated index while inheriting that Arranger catalogue's resource field name.
Where a document counts catalogues in an application's own configuration, it is counting those.

**Disambiguation note:** A catalogue's unit is the schema, and governance runs per resource. One
catalogue's records belong to many resources, since a resource is a value in a field on a record
rather than a container.

**Category**
Collection of records, defined by a condition over properties they carry.

Usher names the categories for its own instance and holds nothing else about them. Which records a
category selects is a condition in each catalogue's category mapping, written in SQON, because a
property only means something inside one schema; "this field holds this value" is the simplest
condition. A record carries every category whose condition it matches, so it may carry several or
none, and reaching it requires a grant on every one, in the resource it belongs to. A global category
applies to every resource whose records match it. See
[decisions.md](decisions.md#a-category-is-a-condition-over-records-and-a-record-needs-every-category-it-matches).

**A category name means the same thing across every resource**, which is what makes it grantable and
governable: one custodian governs one category wherever it appears, and a grant on it would otherwise
mean something different in each study. The properties placing a record in a segment are carried by
the record, so a grant reaches the segment rather than the resource holding it. Where an instance's
data carries nothing distinguishing one segment from another inside a resource, that resource has one
segment and a grant reaches all of it, which is the same rule producing a coarser result rather than
a different rule.

**Category grant**
An explicit, logged record allowing a specific user to reach a specific category within a
specific resource, with the permissions carried by the grant. Grants are additive: each renders a
positive predicate, and content selected by no grant is simply never reached rather than excluded
by a rule. A category is carried by a record, so a grant reaches the records carrying it rather than
the resource holding them. A record carrying several categories needs a grant on each. The filter
that enforces this excludes the categories a principal does not hold, which is the rendering's job
rather than the grant's. See [permissions-model.md](permissions-model.md).

**Category mapping**
The conditions defining each category for one catalogue, kept in the Usher registration beside the
catalogue's configuration and apart from the GraphQL router's merged configuration. It defines each
global category once and each resource category under its resource, and names the field holding a
record's resource. Never written as bare "mapping", which also names the index mapping.

**Cohort** _(data science sense: applied to data, not people)_
A named partition of data records sharing one or more defining characteristics, identified by a
field value or filter expression. Usher uses "cohort" exclusively in this data science sense.

The word carries three senses, and they often describe the same real-world situation from different
angles rather than naming three different things. A single genomics study produces all three at
once:

| Sense                         | "The PEDS-2024 cohort" refers to                 |
| ----------------------------- | ------------------------------------------------ |
| Colloquial                    | The team of researchers who worked on that study |
| Clinical or epidemiological   | The 500 children enrolled and followed over time |
| **Data science (this sense)** | **Records where `study_id == "PEDS-2024"`**      |

The clinical and data science senses correspond closely: the enrolled children generated the
records that now form the data science cohort. But the lenses diverge at the point of access
control. In the clinical sense, access to the cohort means access to information about those
children. In the data science sense, access means the records matching the predicate are visible
to you. If a record is later re-categorized or withdrawn, the clinical cohort is unchanged; the
data science cohort changes automatically because the predicate no longer matches.

Usher manages data records, not people or teams. What those records represent is an instance
concern, outside the model. See [concepts.md](../../docs/concepts.md) for the extended discussion
and access composition implications.

**Count**
The number of records matching a query or one bucket, and what the `count` capability governs.

A principal holding `count` without `view` receives counts and no records. What they may count by,
and whether rounding applies, is research, in [count-only principal](../docs/atlas/roadmap/count-only-principal.md).

**DACO** _(Data Access Compliance Office, a proper name)_
ICGC's office that reviews researchers' applications for controlled data against ICGC policy, and
approves or refuses them. It is on the approval side of the line: where an Usher instance honours its
approvals, each is recorded as a grant. Written out at its first use in each document, because its C
is commonly read as control.

**Data access committee**
The people who review researchers' applications for access to a dataset, and approve or refuse them.
Always written in full. The acronym DAC is retired here, because it is read as data access control,
which is Usher's side, and in security as discretionary access control. A committee's approval
arrives in Usher as a grant, possibly by way of a GA4GH Visa.

**Entity**

What a capability acts on: the first segment of its name.

`record`, `field`, `revision` and `artifact` are data-plane entities, held by the ushered
application; the first release builds `record` and `artifact`, and the other two arrive by migration.
`resource`, `category`, `grant`, `group`, `role`, `ownership`, `invitation` and `custodianship` are
control-plane ones, held by Usher. Each sits wholly in one plane, so the plane is stated once per
entity rather than on each capability.

_Disambiguation:_ this is the entity of `entity.action`, and the schema's own tables are also called
entities, in the sense of the next entry. The two coincide often and not always: `grant` is both, `record` is a capability entity and
never a table, and `users` is a table with no capability entity of its own.

**Entity, relationship, associative entity** _(how the schema is described)_
An **entity** is a thing with its own identity: a user, a group, a resource, a category. A
**relationship** is an association between entities and has no identity of its own: `group_users`
says which users are in a group, `resource_categories` says which kinds of data a resource contains.
An **associative entity** is a relationship that carries attributes and a lifecycle of its own, which
is what a grant is: it cannot exist without the user, resource and category it connects, and it also
has a period, a state and a granter.

_Disambiguation:_ [relation](#relation)

**Facet**
A field offered as a filter in a search interface, listing its buckets so that choosing one narrows
the result.

The facet panel is the part of an interface that holds them. For a principal who views records,
choosing a bucket narrows a table; for one holding only `count` it narrows a count, since there are
no records to show.

**Field**
One part of a record, and an entity on the data plane in its own right.

A field category scopes fields as a record category scopes records, so `field.view` reaches the
columns covered by that category while `record.view` reaches whole records. The entity carries no
`create` or `delete`, since a field exists per schema rather than per grant, and `field.count` is
separate from `field.view` because counting records by a column's values discloses less than
showing them.
Post-MVP.

**Governance**
Who decides about access to data, by what rules, and how those decisions are recorded. It is the
umbrella over both sides of the line: a data access committee or a compliance office approving
applications, and owners and custodians granting access directly in Usher. It never names either side
alone. Community data governance, under frameworks such as OCAP and CARE, is governance in this
sense, and Usher's model holds it through custodians.

**Grant** _(the action, and the record it leaves)_
Action of assigning permissions to a principal or a group.

Nothing is permitted except by a grant, so its record answers why someone may do something. That
record is what the store keeps and what an Usher token is written from: who assigned, when it takes
effect, when it ends, and whether it has been accepted. The permissions in a grant were decided
together, so they are accepted, expire and are revoked together.

The whole policy is built from grants. Each also carries a period and a state saying where in that
period it sits, and, on its governance side, who granted it and when. As a verb, one word covers the
act: X grants permissions to Y in Z, and the record of that act is the grant.

**Grant rules** _(the baseline and the signed-in rule)_
An instance's settings granting record actions to every principal (the baseline), or to every
signed-in principal (the signed-in rule), in the instance's level categories, written per base tier.

The baseline grants the anyone category, and the signed-in rule grants both. By default they grant
nothing, and no rule may name `global.unmarked`. A rule naming a category the instance has not
registered is refused, so a seed file's rules name no category: an instance writes its rules through
`PUT /admin/settings/grant-rules` after registering its categories.

They grant as a grant does, and the token carries what they grant as ordinary entries, but nothing
is recorded against a holder: everyone has no subject to record it against. So they are changed as
settings, through the Controller, and never revoked person by person. Written as `grantRules` in the
seed file and the Management API.

**Group**
Collection of principals.

A grant can name a group in its holder column as it names a principal, and every member of that
group reaches what the grant names, at the grant's role: a principal's effective access is
the grants held by them directly plus those held by every group they belong to. A group never makes
a request, so a grant can be recorded against it while it never asks for anything. It carries no
role of its own, and confers nothing by membership alone.

**Not yet designed:** who manages groups, and whether a group's users are synced from the identity
provider. See [permissions-model.md](permissions-model.md) § User groups design.

_Disambiguation:_ [group](#group)

**Instance**
One configured Usher: its policy store, the categories defined in it, the resources registered in
it, and the applications it serves. What differs between instances is configuration rather than
code, such as which categories exist and what the baseline grants. Narrower units own
configuration of their own: a resource field name belongs to a catalogue and an Usher token to an
application.

_Disambiguation:_ [instance](#instance-bare-and-qualified)

**Invariant**
A rule that must always be true, enforced by blocking whatever would make it false rather than by
checking afterwards. "Every resource has at least one owner" is kept by refusing to remove the last
one until ownership has been transferred, so the refusal and the rule are the same thing seen from
two sides.

Two kinds appear here and are enforced differently. A **data invariant** constrains what can be true
of stored data, such as every resource carrying at least one category, and is kept by blocking
writes. A **behavioural invariant** constrains how the system responds, such as a refusal never
confirming that data exists, and is kept by never writing the code that would break it.

**Invitation** _(an access invitation, where the context does not say what for)_
A promise of grants to an email address that has no account yet. It carries the address, the grants it
will create, and its own expiry, and it is not itself a grant: either the person registers and the
grants are created, or the invitation lapses unused. Where the person already has an account, no
invitation is needed and the grant is created directly, with a start date if it is not to begin
immediately.

**Level** _(of a record)_
Who may reach a record, as a data manager sets it: anyone, anyone signed in, or only those whose
access was reviewed.

Usher holds each level as a category. The instance registers the anyone and signed-in categories as
ordinary global categories under names of its own choosing, and the reviewed level is a concrete
category such as `global.controlled`, reached by grant. A record placed at two levels is held to the
stricter. A record placed at none is staged. See
[decisions.md](decisions.md#every-record-is-placed-at-a-level-and-an-unplaced-one-is-staged).

**Name, display name, description** _(three fields, three jobs)_
A **name** is an identifier people write and the system matches exactly, such as the resource name
a record carries. A **display name** is the label people read in place of an identifier not meant to
be read, such as an application's generated ID; nothing matches against it, so changing it changes
no behaviour. A **description** says what the thing is for, and is never shown in place of either.

**Permission**
Capability allowed to a principal or a group.

The limits are what make it a permission rather than the capability itself: who may use it, on which
records, and until when. A capability is unbounded, since the service can simply do it; a permission
is that same action bounded on every side. The permissions in one grant share their limits, which is
why the store keeps the limits on the grant rather than repeating them per permission.

This is what the policy is made of and what an Usher token carries, and a permission's capability
belongs to the service that will be asked to act.

A permission is in effect only while the grant carrying it is live: accepted where acceptance is
required, unexpired, and not revoked. So a grant can exist while the permission it would give does
not. "Uncertainty is not permission" uses the word in its ordinary English sense, being allowed,
which needs no reservation.

One vocabulary, reached two ways. A **role** bundles permissions and is how access is authored; a
**grant entry** names the ones held on one category and is how access is enforced. The Controller
resolves the first into the second at issuance, which is why no role name reaches an adapter.

**Each role Usher seeds carries a fixed set of permissions.** In the data plane, `viewer` reads
and makes sets from what it reads, `editor` also creates and updates, `curator` also deletes, and
`submitter` creates and updates, and reads nothing and makes no set. In the control plane, `owner` administers access to one resource, and `admin` holds
an owner's permissions and the platform-wide ones beside them. See
[RABAC alignment](../docs/atlas/roadmap/rabac-alignment.md).

**Policy**
The resources, their categories and the grants over them, which carry the permissions: the state in
the policy store that says who may reach what. Administrators manage it at the PAP and the PDP
evaluates it. Invitations and audit entries are stored beside it without being part of it, since
they record process rather than state.

**Disambiguation note:** in Usher's documents, "policy" always means that stored state, so a
sentence about a policy points at particular resources, categories and grants. Two other senses
reach these documents. An EGO policy is one permission object per study. Its counterpart here is
the grants on one resource, as [Terms borrowed from other systems](#terms-borrowed-from-other-systems)
maps it. An organization's policy in the everyday sense, such as iMS's rule for who stewards a new
submission, is a decision that organization makes. It reaches Usher as the grants that carry it out.

**Provenance** _(of an artifact)_
The resources an artifact drew on when it was made, recorded with it and used on the server alone: a
saved set's are the resources its records held when it was saved. A saved set's also names each
category of each resource its records fell in, paired with that resource.

**Disambiguation note:** Usher's documents also use the word for the immutable record of who
uploaded each piece of data, under **Role**. Bare, "provenance" means an artifact's; the other is
written as who uploaded the data.

**Record**
One row of data in a catalogue, which is what access is ultimately about. Records live in the
applications served by Usher; Usher's own store holds grants.

**Resource**
Collection of records, defined by an identifier they share.

Usher's generic, model-agnostic unit: it makes no assumption about what the data is, where it is
stored, or what schema it follows.

In Overture the concrete term is cohort. Instances may expose this concept under domain-specific
names in their management UI: iMS calls it a study; other instances may
use project, dataset, or program. Those names are instance vocabulary; Usher's internal model
uses "resource" throughout. See "Local vocabulary" in [concepts.md](../../docs/concepts.md).

**A resource's permission list** _(the value against each resource in an Usher token)_
A list of the grants held by a principal on that resource, each naming one category and the
permissions it carries, such as `{ "global.controlled": { "record": ["view"] } }`. Only grants held by the principal appear, so a category they lack is absent rather than named, revealing nothing about what exists.
The list never appears empty: holding no grant on a resource means what the resource being absent
already means, which is no access.

**Resource details**
What describes a resource: its display name and description, which every instance has, and the
details an instance defines for its resources, such as an organization.

An administrator defines the instance's details at `/admin/resource-details`, and a resource holds
their values in its `details` member; the display name and description sit beside that member, not
in it. No access rule reads a detail. Not a **resource field**, which names a record's resource inside
a catalogue.

**Resource-wide default**
The resource-wide permission set the superseded subtractive model subtracted from.

It is kept apart from the baseline, which is a grant rule, and additive rendering has none.

**Revision**
A prior state of a record, where the service keeps them, and an entity on the data plane.

A submission service has revisions and a search index does not, so a search token never carries
`revision.*`. It carries `view` and `export` only: a revision is produced by updating a record rather
than authored, and prior states are immutable. Deleting one is erasure, which meets the append-only
audit trail and is unresolved. Post-MVP.

**Role**
Collection of permissions.

`viewer`, `submitter` and `owner` appear throughout these documents as examples, like capability
names: which roles exist is an instance's governance decision, not a closed set shipped by Usher. A
role is named on a grant and held nowhere else: the grant says that this holder, on this category of
this resource, acts in this role. So the same person can be a curator on one category and a viewer on
another. Where the holder is a group, the role is still the grant's, and every member of that group
reaches the records named by that grant, at that role.

A role is how access is authored rather than how it is enforced, so the Controller resolves it to the
permissions it carries before writing an Usher token and no role name reaches an adapter.

**A grant's permissions are held per category** rather than across a resource, which is what lets
one grant permit changing records while another permits only reading them. A role's permissions work
the other way, applying across the whole resource as a ceiling: the acts it permits there. A grant
then names which categories, and how much of that ceiling applies to each. What stays open is whether
a grant may carry a permission beyond the role's ceiling, which decides whether the ceiling binds or
only advises.

_Disambiguation:_ [role](#role)

**Saved set**
A stored list of record identifiers drawn from one catalogue, and belonging to it: an identifier
means nothing, or means something else, against another catalogue. The identifiers are a snapshot of
what the creator could reach when the set was saved, so resolving one re-applies enforcement over the
stored list. A set records how it was saved, as `principal`, `anonymous` or `unattributed`, and its
creator's identity never leaves the server. See [adapter-integration.md](adapter-integration.md) for
who reaches which.

**Seed file**
The JSON file read by the schema migration command to seed an instance's settings into a store
holding none.

Its path is named by `USHER_SEED_FILE`, `./seed.json` by default. Only the schema migration command
reads it; the Controller never does.

It must name the issuer and the event source, which have no default. Every other setting in it is
optional.

A later run that finds settings already stored compares the file with what was seeded, and changes
nothing either way. An unchanged file is logged as unchanged; an edited one draws a warning naming
each top-level key that differs, never its value. Every later change goes through the Controller's
Management API, not the file, and a fixed setting never changes.

It holds no secrets.

**Setting**
A value held in an instance's store, which an admin changes through the Controller's Management
API.

A fixed setting is the exception: the issuer, the event source and the first user are set once, by
the seed file, and never change. The issuer and the event source have no default; every other
setting has one.

Each change is recorded in Usher's audit log, naming the admin who made it. A first value can come
from the seed file.

Settings are distinct from the Controller's environment, which holds what comes from elsewhere:
its secrets, how it reaches its store, and the identity provider's identifiers. Those are never
called settings.

**Shorthand**
A way of writing a condition, a category or a grant on one line for reading, accepted by no API.

An example is `controlled = in(consent, [controlled])`. Each form maps one-to-one to SQON JSON, which
is always the contract. The forms are listed in
[Reading a condition, a category or a grant on one line](../../docs/concepts.md#reading-a-condition-a-category-or-a-grant-on-one-line).

**Staged records**
Records placed at no level, held in the category `global.unmarked`.

A blank value, a value outside the dictionary's list, and every record of an enforced catalogue whose
mapping defines no level are all staged. No grant rule reaches them. A resource's owners reach them
with count, view and export, through their accepted owner grant. Its curators reach them through a
grant naming `global.unmarked` with the curator role, on a resource whose setting
`curatorsReachStagedRecords` is on. The setting is off by default and set at registration. Turning
it on through the update operation is a widening, which needs a second person to confirm it. Turning
it off is a narrowing, recorded at `critical` with the values before and after.

**Submitter** _(a role, and separately a record of who uploaded)_
Someone who may write to a resource.

Named on a grant like any role, so a person may submit to one study and not another, and an
instance ordinarily arranges this with a group named "submitters".

Usher also records, immutably, who uploaded each piece of data, and that record is provenance rather
than a role. It never changes, it outlives the role being revoked, and someone may hold the role
having uploaded nothing. The tell is the article: **the** submitter is one fixed person, and **a**
submitter is whoever currently holds the role.

---

**Widening**
A change letting more principals reach a resource's records: a wider access level, or its curators
reaching staged records.

It takes effect only once someone else confirms it, within 14 days, except where nobody else could.
Narrowing, the opposite, is done alone. See
[decisions.md](decisions.md#a-widening-takes-effect-only-once-someone-else-confirms-it-within-14-days).

## Who governs access

**Dataset** _(the lay term for resource, used deliberately)_
The same thing, in reader-facing prose. The onboarding document says "dataset" throughout for the
unit named by a grant, because a general reader has to be taught "resource" before the sentence
carrying it can land.

**Where the simplification has an edge, stated so it is disclosed rather than discovered.** A reader
hearing "dataset" pictures a container holding records. A resource is not a container: it is a value
in a field on a record, so one catalogue holds records belonging to many resources and a record is
not moved into or out of anything. Nothing in the onboarding depends on the difference, and any
sentence that did would have to say "resource" instead.

Design documents say **resource**. Where an instance's own word is being listed rather than used,
"dataset" sits alongside study, project and programme as instance vocabulary, which is a separate
thing from this entry: that is what one deployment calls its resources, and this is which word a
document reaches for given its readers.

_Disambiguation:_ W3C DCAT defines `dcat:Dataset` as a collection of data published or curated by a
single agent. A resource satisfies that and so does a catalogue, so the standard cannot be cited to
settle which of them "dataset" means. See "Where DCAT defines a word used by Usher" in
[decisions.md](decisions.md).

**Custodian**
A user with grant-management rights over one or more categories across all resources, without
holding full admin rights. Required for instances holding Indigenous data, where community-level
data sovereignty must be delegated to community representatives rather than held by platform staff.
Called a custodian rather than a steward because the business requirements already use
"Data Steward" for the resource owner.
See [permissions-model.md](permissions-model.md).

**Owner**
A user designated with management rights over a specific resource: granting and revoking access,
setting its base tier, suppressing and restoring it, and transferring ownership. Owner is the
control-plane role. It carries data access only to the resource's staged records, with count, view
and export, through the owner's accepted owner grant. Reading any other record takes a grant naming
a data-plane role, and the same person may hold one separately. Distinct from the submitter
role, though a single person can hold both.

**Viewer**
The data-plane role every other data-plane role is defined against: read on the records reached by
its grant, making saved sets from them (`artifact.create`), and no authority over anyone else's
access.

**Editor**
The data-plane role carrying read, create and update on the records reached by its grant, and
making saved sets from them.

**Curator**
The data-plane role carrying create, read, update and delete on the records reached by its grant,
and making saved sets from them: everything an editor carries, and delete.

_It sits beside Owner rather than under it, and the pairing is the clearest statement of the two
planes._ Both carry the same four acts and they act on different objects: a curator creates, updates
and deletes **records**, an owner creates, updates and deletes **access** to one resource. Neither is
a rung above the other, and no role is a point on a scale running from viewer to owner. A person can
hold one, the other, both, or each on a different category of the same resource.

**Admin (PAP admin)**
A user Usher records as an administrator: nominated by an existing admin, or the first one by the
first user, and accepting the nomination. Can manage all grants platform-wide. Does not have
implicit data access; must explicitly self-grant access to any resource they want to read, with a
mandatory TTL and a logged audit event. On a resource they do not own, a counted owner of it or
another admin approves the self-grant, unless they are the only live administrator and the resource
has no counted owner, since nobody else could. See [admin-model.md](admin-model.md).

---

**Grant rate**
How many grant operations one actor performs within a set period, measured as a count over a rolling
window rather than as a running total. Compared against `grantRateThreshold`, and reported by the
`grant.rateExceeded` event when it is above it. See [audit-events.md](audit-events.md).

**Rolling window**
A period measured backwards from now rather than reset on a clock boundary. Ten operations spanning
midnight fall in one rolling hour, where two fixed hours would split them into six and four.

## Integration concepts

**Application key** _(and the key-encryption key protecting it)_
The symmetric key one application shares with the Controller. It encrypts that application's Usher
tokens, and every other use derives a subkey from it. The Controller generates it when the
application is registered and shows it once, for the application's own secrets. It stores the key
encrypted under its **key-encryption key**, the one key the Controller reads from its environment,
so the database holds no application key in readable form. See [schema.md](schema.md) § Applications.

The store keeps the key-encryption key's **fingerprint**: a value derived from the key one way,
which identifies it without revealing it, and against which every start checks the key it was
given. A fingerprint is not a digest, which is a hash of a value, such as a token's in a refusal
window.

**Complement**
The resources not held by a principal, from among those configured for this instance. An adapter
computes it at startup, from its own configuration minus the resources named in the token, and tests
a derived artifact against it: an artifact survives exactly when it requires none of them. Local
rather than platform-wide, which is what spares Usher from naming the complement itself. See
[decisions.md](decisions.md) § A self-scoping predicate is not an access decision.

**Confirmed** _(a credential's state)_
A credential the Controller vouched for: the Bridge holds a live entry for it from an exchange, or
this request's own exchange verified it. Only then is its subject trusted, since the Bridge only
decodes a sign-in token and the Controller checks its signature. The state has a lifetime: an entry
that expired, or that a notice dropped, confirms nothing, and the principal falls back to
`unconfirmed`. A principal's `credential` names the state outright, as `none`, `unconfirmed` or
`confirmed`, so no adapter reads one from a missing subject.

**Enforcement result** _(`deny`, `narrow` or `allow`)_
What the Bridge returns to the adapter for one catalogue: `deny` with a reason, `narrow` with the
filter to apply, or `allow` for a catalogue open by configuration. Each arm has its own expression
at the application and none is an absent filter, so an omission never reads as consent. See
[decisions.md](decisions.md) § Holding no grants is a distinct state, never an empty filter.

**Exchange connections** and **control connections** _(two of a Controller instance's store pools)_
**Exchange connections** serve the token exchange alone: its own transactions, its key confirmations
and its recordings of refused channel assertions. Each application's admission share is them
divided by the registered applications, rounded down and never below one, so with more applications
than connections the shares together exceed them.
**Control connections** serve everything else: the Management API, the back-channel logout, the
notice channel, the key reloads, the tallies and the start. Readiness holds one connection of its own
beside both. See [deployment.md](../../docs/deployment.md) § Connections and poolers.

**Expiry** _(of a grant, and of a token)_
Two things end on their own, and neither is anyone's act. A **grant's expiry** is the end of the
period it was given, its `expires_at`, after which the Controller leaves it out of every token it
issues: the person keeps everything else and loses what that grant gave, with no refusal. A
**token's expiry** is the `exp` of a sign-in token or an Usher token. A sign-in token past its `exp`
is refused like any other refused identity, with one `401`, and a portal renews it with the identity
provider without the person seeing it. The Controller caps an Usher token's `exp` at the earliest
`expires_at` among the grants it carries and the sign-in token's own `exp`. So a grant's expiry
narrows access, while a token's expiry, once renewed, changes nothing the person can reach. See
[schema.md](schema.md).

**Fail-secure**
The design principle that uncertainty about authorization state defaults to denial of access rather
than continuation of service. Applied at multiple points: revocation channel disruption, token
decryption failure, and a resource absent from the Usher token all produce denial, not access.

**Field, field name, value**
A **field** is the whole key-and-value unit carried by a record. Its **field name** is the key, and
its **value** is what that record holds there. A filter names a field by its field name and tests
its value, which is why adapter configuration stores names: a name is what identifies the same field
across every record.

**A variable is named for what it holds, and its type supports that name rather than supplying it.**
A string holding a key is a `fieldName`; an object holding the pair is a `field`. This split exists
so that nobody has to read the type to work out which one is meant. So the resource field name
is a name, the resource name is a value, and the resource field is the pair on one record.

**Filter, predicate, clause** _(three levels of one thing)_
A **clause** is one syntactic node: `{op: 'in', content: {fieldName, value}}`. A **predicate** is the
condition expressed by a clause, the thing true or false of a given record. A **filter** is the whole
object attached to a query, which may be one clause or many composed with `and` or `or`.

**They coincide only where a principal holds exactly one grant**, which is why they blur in examples.
The emitted filter is then a single clause expressing one predicate and all three name the same
object. They come apart at the second grant: the filter becomes a union of clauses, each expressing
its own predicate, and each clause is itself a conjunction of a resource test and a category test.

**Grace period**
The configurable window after a Bridge's last successful check before it enters
revocation-uncertain mode. Exists to tolerate brief network interruptions without immediately
suspending all user sessions. A successful check is a poll answered within its deadline; a pushed
notice is applied but is not one, since nothing in it shows how long it was held.

**Offered category**
A category that can gate a resource's records: every global category, and the resource's own
resource categories. A resource **offers** categories and a record **carries** those whose
condition it matches, and the two words are kept apart because the check compares what Usher defines
with what a catalogue's category mapping defines, while enforcement tests what a record carries. A
payload names every global category Usher defines, and each named resource's own resource
categories, held or not. See [decisions.md](decisions.md), "A catalogue's category gap is found by
the Bridge".

**Open access**
The reach of records at the anyone level on a resource of the open tier: they require no
authentication. The Controller issues an anonymous grants
token (no IdP bearer required); Bridge and adapter handle it identically to an authenticated token.
See [security-workflow.md § Permission computation pipeline](security-workflow.md#permission-computation-pipeline).

**Request access** _(`UsherRequestAccess`)_
One request's access as a Bridge hands it to an adapter: the principal, with whether the results
hold the open tier alone and whether the principal is **suspended**, and two maps of **enforcement
results**, each holding one for each key the adapter registered. The first map, `results`, says what the
principal may view. The second, `artifactCreate`, says which records the principal may create an
**artifact** from, and so holds exactly the keys `results` holds. Plain data, the same from every Bridge,
carried in each framework's own per-request store under the key `usher`. See
[adapter-integration.md](adapter-integration.md).

**Resource field**
The field naming a record's resource, tested by every enforcement clause.
Not one of a resource's **resource details**, which describe it.
Its field name is per-catalogue adapter configuration, which Usher never holds; its value is the
resource's identifier. See [adapter-integration.md](adapter-integration.md) § Writing an adapter
design document.

**Revocation** _(of a grant, of a principal, and of an application key)_
Two acts withdraw a person's access early, and they reach the person differently. **Revoking a grant** sets the
grant's `revoked_at`, so it leaves every token issued from then on: like a grant's expiry, it
narrows, and a data request answers as though the grant had never been held. **Revoking a principal**
is a row in `principal_revocations`, which the exchange refuses even while the person still has
grants, so every request from them is answered `401` until the row is lifted and they sign in again, and
lifting it keeps the history.
Both are announced on the revocation channel, so each takes effect at the next request rather than
when a cached token expires. See [security-workflow.md](security-workflow.md) and
[schema.md](schema.md).
**Revoking an application key** concerns an application rather than a person. It sets the key's
`revoked_at`, and every Controller instance then refuses exchanges made with it, once Valkey wakes it
or within 30 seconds. It is not announced on the revocation channel, so Usher tokens already issued
under the key stay readable to that application's Bridges until they expire. See
[schema.md](schema.md) § Applications.
A **sign-out of everyone** is not a revocation: it withdraws no grant and names no principal. See
Sign-out.

**Disambiguation note:** A data request never says which of these happened. Every refused identity,
expired, invalid or revoked, gets one `401` and one text, and a narrowed answer says nothing of what
it withheld. An application can still separate what it observes: a `401` that persists after the
sign-in token has been renewed is a refused identity, never an expired one, and nothing refuses a
person for a grant's expiry or revocation. Telling a person which of their own grants ended, and when,
is the [profile view](profile-view.md)'s job.

**Revocation channel**
The notice stream from the Controller to each Bridge: one sequence of positions carrying every kind
of notice, a principal's revocation, a category change, the baseline change, a sign-out of everyone and
a sign-out relayed from the identity provider. Two ways to read it: push (SSE or WebSocket, positions as event ids), for speed, and a
poll for the notices after a position, which recovers what push missed and is the only liveness
check. Bridges maintain both.

**Revocation-uncertain mode**
A Bridge's state when no poll has been answered within its deadline for longer than the grace
period. Every
signed-in principal is **suspended**: requests are rendered from the last anonymous payload, so the
open tier, which needs no grant, is still served, while anything only a grant could answer returns
503 until the stream returns. This is the fail-secure default: uncertainty about revocation status
withholds what a grant would reach, never what is open to everyone.

**Server-side filter** _(Arranger-specific)_
A SQON filter Arranger's GraphQL router combines with every read before the query reaches the search
engine, whatever the client asked for. It is Arranger's general way of narrowing what it serves, not
a synonym for enforcement: the Usher adapter supplies one to enforce access, and an application
embedding Arranger may supply its own for reasons unrelated to principals, such as serving a subset
of its data. Usher's is built additively: each grant in the token renders one positive predicate,
and those compose with `or`, so a record matching no predicate is simply never returned. Nothing is
subtracted and no exclusion is computed.

**Sign-out** _(relayed from the identity provider, and of everyone)_
Usher refusing every sign-in token issued before a moment. A sign-out ends no session at the identity
provider: a session still live there gets a fresh sign-in token, issued after the moment, and Usher
accepts it.
**A sign-out relayed from the identity provider** follows the end of one session there. The
Controller receives the provider's back-channel logout, refuses the tokens issued for that session
before it, and announces it on the revocation channel as a principal notice.
**A sign-out of everyone** is recorded by a platform administrator, and refuses every sign-in token
issued before it, for every principal, keeping every grant. Its own notice makes every Bridge drop
every Usher token it holds. It answers sign-in tokens that may have leaked, and not a stolen refresh
token, a hijacked provider session or a stolen signing key. It is meant to follow an operator ending
every session at the identity provider, as the standard operating procedure (SOP)
[Signing everyone out](../../docs/sops/signing-everyone-out.md) sets out. See
[security-workflow.md](security-workflow.md) § Revocation scope.

**SOP (standard operating procedure)**
A sequence of steps an operator follows for one task on any instance of Usher, naming the identity
provider's features and the Controller's operations it uses. Each SOP is one file in `docs/sops/`;
see [Standard operating procedures](../../docs/sops/README.md).

**SQON (Structured Query Object Notation)** _(Arranger-specific)_
Arranger's filter expression format, and the wire format emitted by the Bridge. The Bridge builds the
predicate and the Arranger adapter compiles it into Arranger's query, supplying the field name for
the catalogue being queried, since which field names a resource differs between catalogues.

**Suspended** _(a principal's state)_
A signed-in principal whose grants are on hold, because the Bridge is in its revocation-uncertain
mode or this principal's exchange failed while the notice stream is healthy. Distinct from holding
only open data: a suspended principal's export, or a fetch only a grant could answer, returns 503
rather than a reduced answer. A principal presenting no credential is never suspended, and one whose
credential is unconfirmed always is. A suspended principal whose credential is **confirmed** keeps
its identity for attribution in log events alone, as `attributionOnlySubject`, never as the
`subject` read by an ownership check. Not to be confused
with a revoked identity, which is refused with 401.

**Token exchange**
A PEP adapter's call to Usher, presenting an IdP bearer token and receiving a scoped Usher token in
return. The `audience` parameter identifies the calling service; Usher returns a token containing
only the resources managed by that service. Modelled on OAuth 2.0 Token
Exchange (RFC 8693). See [adapter-integration.md](adapter-integration.md).

**`usher` value** _(a data store's declaration of its content's protection)_
What the data store itself says about whether its content needs Usher's enforcement: `protected`,
`unprotected`, or unset. It lives with the data, so every application reading the data or writing it
sees the same declaration, and it changes without moving the data. It is named `usher`, not
`controlled` or `open`, so the declaration says it relies on Usher's design and means nothing outside
it, rather than naming a sensitivity class another system might read differently. An application's own
configuration says the same thing from the application's side; where the two disagree, the
catalogue fails rather than either side winning. See "Content declaring protection is withheld
whenever access cannot be established" in [adapter-integration.md](adapter-integration.md).

---

## Terms borrowed from other systems

A term that arrives from another system keeps that system's meaning there and does not automatically
carry it here. Where the two differ, the difference is the thing worth knowing, so this table says
what each maps to rather than assuming the reader will infer it. "Nothing" is a real answer: some
borrowed terms have no Usher counterpart at all.

This table is the index. A term whose collision needs more than a row is expanded under
[Disambiguations](#disambiguations) below, and linked from wherever it is defined.

| Term                      | Comes from                | Means there                                                                       | In Usher                                                                                                                                                        |
| ------------------------- | ------------------------- | --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sub`, subject            | OIDC, Keycloak            | the identifier of the authenticated account                                       | the identifier **of** a principal, not the principal itself. Stored as `idp_subject_id`, beside its issuer, on one of the principal's identities                |
| user                      | Keycloak                  | a human account in a realm                                                        | the same: a human's account. The other kind of account is the service account                                                                                   |
| client                    | OAuth 2.0, Keycloak       | an application making requests to a server, for a resource owner or as itself     | the same: a principal, and the client of the server it calls. Acting as itself, it uses a service account                                                       |
| group                     | Keycloak                  | a collection of users in a realm                                                  | a separate entity. A Keycloak group may be mapped onto an Usher group; the two stay distinct                                                                    |
| role                      | Keycloak                  | a realm or client role, held in the IdP                                           | a separate entity. Usher's roles (`viewer`, `owner`) are named on `grants` rows in Usher's own store, and Keycloak's are coarse assignments it keeps for itself |
| scope                     | OAuth 2.0                 | a string limiting what a token permits                                            | **nothing.** What a grant permits is carried as permissions per category                                                                                        |
| authorization server      | OAuth 2.0                 | the component that authenticates a person and issues them an access token         | **Keycloak.** Usher's Controller decides what an already-authenticated principal may reach, and issues tokens to applications                                   |
| audience, `aud`           | OAuth 2.0 Token Exchange  | the service a token is issued for                                                 | the same, unchanged                                                                                                                                             |
| actor, `act`              | OAuth 2.0 Token Exchange  | the party acting for the token's subject                                          | the **delegate**, recorded as `delegationChain`. Usher's actor is whoever an audit event records as having acted                                                |
| subject, resource, action | XACML                     | three of the four request categories                                              | subject becomes principal; resource is unchanged; action becomes permission                                                                                     |
| PDP, PAP, PEP             | XACML                     | decision, administration and enforcement points                                   | the same, and used as-is                                                                                                                                        |
| group, policy             | EGO                       | study groups, and access policies attached to them                                | retired. An EGO group maps to a resource, an EGO policy to the grants on it                                                                                     |
| Visa, Passport            | GA4GH                     | signed claims about a researcher                                                  | a `ControlledAccessGrants` Visa maps to a category grant. The other three Visa types are unmapped so far                                                        |
| dataset                   | GA4GH                     | the unit a Visa is scoped to                                                      | resource                                                                                                                                                        |
| data access committee     | GA4GH, EGA                | the people who review applications for a dataset, and approve or refuse them      | **nothing in the model.** Its approval arrives as a grant. Never abbreviated to DAC here                                                                        |
| DACO                      | ICGC                      | the Data Access Compliance Office, which reviews applications against ICGC policy | **nothing in the model.** An approval service, whose approvals would arrive as grants                                                                           |
| Control                   | OCAP (FNIGC)              | a First Nations community's authority over the processes that affect its data     | **governance, held through custodians.** Not access control; quoted as the principle's name                                                                     |
| catalogue                 | Arranger                  | one index configuration, keyed by `catalogueId`                                   | coarser than a catalogue, and one Arranger catalogue can hold more than one. Always written qualified here, per the Catalogue entry                             |
| `documentType`            | Arranger                  | the GraphQL root field name                                                       | **nothing.** Several Arranger catalogues can share one, as the first instance's development search server shows: five of them, four `records`                   |
| index, mapping            | Elasticsearch, OpenSearch | storage and its field types                                                       | **nothing directly.** A catalogue's backing store, which Usher treats as opaque. Always written "index mapping", since the category mapping is something else   |
| cohort                    | Overture                  | a collection of records sharing defining characteristics                          | **resource.** Usher's generic term; cohort is what Overture calls one, in the data science sense the Cohort entry sets out                                      |
| study                     | iMS                       | the top-level collection of the data lake                                         | resource                                                                                                                                                        |
| dataset                   | iMS                       | used loosely at several levels below a study                                      | no fixed mapping; the term sits at several levels, and which one is meant is local to the document using it                                                     |
| Data Steward              | iMS flows                 | owns datasets, shares them, adds other stewards                                   | **owner.** Usher's custodian is a separate role, holding authority over one category across all resources                                                       |
| Data Admin                | iMS flows                 | the platform administration persona                                               | **administrator**, meaning system administrator rather than a data-plane role                                                                                   |
| constraint token          | iMS flows                 | the object carrying an access decision                                            | Usher token                                                                                                                                                     |

---

## Related Overture services

**EGO**
Overture's previous authorization service (managing users, groups, and policies). Usher is
EGO's full replacement, not an integration: instances that adopt Usher retire EGO and the
studies management service that orchestrated EGO. Existing EGO group data imports to Usher
resources and who belonged to them; see [architecture.md](architecture.md).

**SONG**
Overture's genomic file metadata service. SONG's scope in Usher-adopting instances is narrowed
to file-level manifest data: file checksums, donor/sample links, and file object identifiers.
Resource metadata (category assignments, ownership, grants,
and embargo state)
is Usher's responsibility. Instances that do not include SONG are unaffected; Usher does not
depend on SONG.

**Studies management service** _(iMS-specific; retiring)_
A stateless orchestration layer that maps SONG studies to EGO groups and policies. Its role is
absorbed by Usher: resource registration, writing grants, and category assignment are all
Usher admin API operations. The studies management service is retired once EGO is replaced.

---

## Disambiguations

Terms that mean different things in different places. An entry above points here rather than
carrying the explanation itself, so a definition stays a definition. A term earns a place here when
reading it with the wrong meaning produces an understanding that is plausible and wrong, rather than
merely unfamiliar.

### Actor

**In OAuth 2.0 Token Exchange (RFC 8693)**, the actor is the party acting for the token's subject,
named in its `act` claim.

**In XACML**, a subject is "an actor whose attributes may be referenced by a predicate": the actor
is whoever makes a request.

**Here:** the actor is whoever an audit event records as having acted, carried as `actorId` and
`actorType`. In a request made by a delegate for a principal, that is the principal for whom the
request is made. RFC 8693's actor is the delegate, recorded beside it: the token's `azp` as
`clientId`, and each party named in its `act` claim as `delegationChain`.

### Atomic

**In transactions and databases**, an operation is atomic when it either completes entirely or does
not happen at all, with no intermediate state observable. `permissions-model.md` defines it this way
under Atomicity, and Usher uses it in that sense.

**In everyday use**, atomic means indivisible, which is a different claim: that a thing has no parts
rather than that an operation has no halves. `decisions.md` once used it this way of a resource, and
that use has been replaced with the plain phrase, "a resource cannot be divided".

**Here:** atomic describes an operation, never a thing.

### Client

**In OAuth 2.0 and Keycloak**, a client is an application making requests to a server, for a
resource owner or as itself. Keycloak materializes a client using the client-credentials grant as a
_service account user_, so it arrives carrying a user-shaped identity.

**Here:** the same. A client is a principal, and the client of whichever server it calls, so one
application can be the client of one server and the server of other clients. Acting as itself it
uses a service account. Keycloak's shape is why `users` covers people and service accounts without
a second table, and why a service account can look like a human one without being treated
differently.

### Group

**In Keycloak**, a group is a collection of users in a realm, managed in the identity provider.

**Here:** a group is a separate entity in Usher's own store, and it holds access rather than merely
collecting people. A Keycloak group may be mapped onto an Usher group, and the two remain distinct
entities either way. Who owns that mapping is an open design question, and it decides whether an
Usher administrator can create a group at all.

### Instance, bare and qualified

**Bare, an instance is one configured Usher**: its policy store, its categories, and the applications
it serves. What differs between instances is configuration rather than code, which is why roles are
defined per instance's configuration rather than by Usher itself. In Usher's own documents this is
the default reading and needs no qualifier.

**Qualified, it names a running process.** A Controller instance can go down and take its connected
Bridges' push connections with it; a configured Usher, not being a process, cannot. So a
sentence about a process names the component it is an instance of.

**A Bridge needs no qualifier either way.** There is one per application process already, so "each
Bridge" and "per Bridge" say what "Bridge instance" was reaching for.

### Migration and import

**A migration** changes the policy store's structure. Each is one of the numbered SQL files carried
by a Controller release, applied before a rollout by the migration command, `dist/migrate.js`,
connected as the schema migration role, which owns the schema. Its settings are named for it, as
`USHER_SCHEMA_MIGRATION_DATABASE_URL` is. "Schema migration" says the same where a reader could take
the bare word in its everyday sense.

**An import** brings another system's access records into Usher while Usher runs, through the
Management API. The EGO import is the first, at `/admin/imports/ego`, and each run is recorded as an
`import.run` event. It is one step of the EGO replacement, which also retires the studies management
service and changes the host applications that called EGO.

**Here:** a migration is a schema migration, and nothing else is called one. Other moves keep words
of their own: an invitation is claimed, an instance moves to another host, and a deployment changes
identity provider. A JavaScript `import` and Keycloak's realm import are their own tools' terms, not
this one.

### Relation

**In the relational model** (Codd, and SQL theory) a relation **is a table**: a set of tuples over a
set of attributes. Every table in the entity schema is a relation by this definition, `users`
included. "Relational database" is named for this, and not for the connections between tables, which
is one of the most commonly mistaken terms in the field.

**In entity-relationship modelling** (Chen) the association between entities is a **relationship**,
and one carrying its own attributes is an **associative entity**. "Relation" is not an ER term at
all.

**Here:** the schema is described in ER terms, so an association is a relationship. Avoid "relation":
a reader arriving from SQL will take it to mean a table, so it is wrong in a way that reads as
correct.

### Role

**In Keycloak**, a realm or client role held in the identity provider. Keycloak keeps these coarse
assignments for itself, and Usher reads exactly one of them: the claim that marks a platform
administrator.

**Here:** a role is named on a `grants` row, `viewer` or `owner`, living in Usher's own store. The
Controller resolves it to permissions before writing an Usher token, so no role name ever reaches an
adapter. The two are unrelated beyond sharing a word.

### Step-up and the realm's confirmation level

**In the identity provider**, the stronger sign-in level is named `confirmation`, the `acr` its
tokens carry once a person signs in at that level, beside `signin` for the ordinary one.

**Here:** signing in again at that level is a step-up, the word RFC 9470 and NIST use, and
`confirmation` is only the value `stepUpLevel` holds by default. A step-up is unrelated to a
**Confirmed** credential, which the Bridge vouched for through an exchange, and to a signing key's
confirmation.

### Subject

**In OIDC and Keycloak**, the `sub` claim: the string by which one identity provider knows an
account. Usher reserves the word for this meaning, and stores the string with its issuer as
`idp_subject_id`, on one of the principal's identity rows.

**In XACML**, the subject is the _actor_ making a request, which is what Usher calls a principal.
A reader arriving from XACML will take "subject" to mean the asker rather than one of its
identifiers, and the two come apart as soon as a second identity provider exists: the same person
authenticating through Keycloak and through Microsoft Entra ID is one principal with two subjects.

**In CloudEvents**, `subject` is an optional attribute naming what an event concerns within its
source. Usher does not currently use it. If it ever does, it is the event vocabulary's
word and not this one, since the event model does not inherit the policy model's terms.

**Here:** subject means the `sub` claim and nothing else. Where the party itself is meant, the word
is principal.
