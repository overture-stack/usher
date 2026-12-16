# Concepts and Vocabulary

This document explains the security and authorization concepts used throughout Usher's design.
Security concepts are framed around the threat they address. Model concepts are framed around the
problem they solve.

The sections below cover what Usher decides, how a decision is expressed, and the security properties underlying both. Two facts shape everything after this opening: every record belongs to exactly one resource, and a grant reaches the records of one category within it, so a person granted some of a resource's categories reaches those records and not the rest. No grant narrows below the record, down to individual fields.

---

## Access control does not modify data

Usher controls who may reach data and what they may do with it, reading included and not only
reading: creating records, changing them and removing them are governed the same way. What it never
does is modify the underlying records in order to enforce any of that.

This is a hard design boundary. A decision is computed from the policy alone, then expressed as a
filter returned to the requesting application, which is where it meets the data. That covers
content-based rules such as "access if fieldA equals X": the rule names a field and a value, and
the application resolves it. The data itself is never modified as a side effect of a policy
decision. There are no permission-driven data rewrites and no field redactions written back to
the source. No synthetic columns are added to support access logic.

This matters for two reasons:

**Provenance integrity.** The data that was submitted is the data that exists. Usher cannot
corrupt, alter, or annotate source records. Any system that reads the underlying store directly
(outside Usher's control) sees exactly what was submitted.

**Non-invasive adoption.** Usher can be applied to an existing dataset without any rewrite or
transformation of the stored records. The access policy layer is additive and external. The data
layer is untouched.

Usher does not narrow access to individual fields. A person who reaches a record reaches all of its fields, and the stored record stays complete and unchanged.

---

## Authentication vs authorization

These two words are often used interchangeably but they describe distinct steps.

**Authentication** answers: _who are you?_ It is the process of verifying an identity claim,
typically by checking a credential (password, hardware key, biometric). The output is a confirmed
identity: "this is user alice@example.com".

**Authorization** answers: _what are you allowed to do?_ Given a confirmed identity, it determines
what that identity is permitted to access, read, or modify. The output is a decision. In Usher's
case it also carries a structured set of grants. For example: "alice is a viewer of
indigenous_data in cohort A, and a viewer of the signed-in records in cohort B".

Usher does authorization. Authentication is delegated to the identity provider (IdP).
Conflating the two is a common design error. An IdP that also owns authorization policy becomes a
single point of failure for both security layers. Changing access rules then requires touching
identity infrastructure.

---

## RBAC vs ABAC

**RBAC (Role-Based Access Control)** grants access based on roles assigned to a user. A user is an
"admin" or a "viewer". The role determines what they can do. This is simple and works well when
access rules are uniform: all admins can do X, all viewers can do Y.

RBAC breaks down when access rules become contextual. Say different users with the "researcher"
role should see different studies. You now need two separate roles: "study-A-researcher" and
"study-B-researcher". Add a data sensitivity dimension (some researchers can see restricted data,
others cannot) and the number of roles explodes. Every combination of scope and permission requires
its own role. This is the role proliferation problem.

**ABAC (Attribute-Based Access Control)** makes access decisions based on attributes of the user,
the resource, and the context, evaluated against policies. Instead of asking "is this user an
admin?", ABAC asks a compound question. Does cohort A carry indigenous_data? Does this user hold a
grant naming that category in that cohort? And what does the role on that grant permit them to do
with the records it reaches?

ABAC handles contextual access rules without proliferating roles. The cost is a more complex
policy model and a more complex enforcement mechanism. Usher uses a hybrid: a role for what acts a
grant permits, attributes for scope (which resource, which category). The roles are not a scale from
narrow to wide. `viewer` and `curator` act on records, `owner` acts on who may reach them, and a
person can hold one, the other, or both.

**This hybrid is a recognized pattern rather than a local invention.** It follows RABAC,
role-centric attribute-based access control
([Jin, Sandhu and Krishnan, MMM-ACNS 2012](https://www.profsandhu.com/confrnc/misconf/mmm-acns12-rabac-paper.pdf)),
which extends RBAC with an attribute-based filter applied after the role check rather than in place
of it. The role decides which actions are available at all; the attributes decide which data those
actions reach. Both must permit an access for it to proceed.

---

## The four ABAC components

Using the venue/concert analogy (fitting given the service name):

### PDP: Policy Decision Point

The PDP receives a question: "can this person access this?" It returns one of three answers: no,
yes without restriction, or yes narrowed by a filter. Keeping the middle and the last apart is
deliberate: an unrestricted yes and a yes that happens to exclude nothing look identical in a query
and mean opposite things.

Analogy: the usher checking your ticket. They don't make the rules; they apply them. They tell you
which section you're allowed into and what you're not allowed to bring in.

In Usher: the Controller, the central service. It receives a user identity and validates it with
the IdP, then looks up that user's grants in the database and returns an encrypted Usher token.

### PAP: Policy Administration Point

The PAP is where policies are defined and managed. Administrators use it to configure who can
access what.

Analogy: the box office and event management system. This is where seat allocations are configured,
VIP lists are maintained, and access tiers are defined.

In Usher: the Controller's Management API. Owners and administrators
grant and revoke access, each grant naming a resource, a category and its holder's role, and
administrators register the resources and the platform's global categories. None of that requires
access to Keycloak or any IdP admin panel.

The platform-wide authorization administrator role is **Admin** (architecture shorthand: **PAP
admin**). See [Privileged roles](#privileged-roles) below for the description, and
[admin-model.md](https://github.com/overture-stack/usher/blob/main/.dev/design/admin-model.md) for
the implementation design.

### PEP: Policy Enforcement Point

The PEP is where the policy decision is actually enforced. It intercepts a request and asks the PDP
for a decision. It then allows or blocks the request, applying any constraints.

Analogy: the physical door and the staff member checking tickets. The PDP (usher) made the decision.
The PEP (door + staff) is what physically stops you from entering.

In Usher: two pieces working together inside the application that serves the data.

The **Bridge** (`@overture-stack/usher-bridge--express`) is a shared library. It obtains the Usher token
from Usher, decrypts it, and works out one of three answers: deny the request, narrow it with a
filter, or allow it unrestricted.

The **adapter** (`@overture-stack/arranger-usher-adapter`, and one per application after it) takes that
answer and acts on it. When the answer is "narrow", the adapter translates the filter into whatever
query language its own data store speaks.

Neither runs in the browser. Both live in the service that holds the data.

### PIP: Policy Information Point

The PIP provides attribute data used to make policy decisions: information about the user, the
resource, or the environment. The PDP cannot resolve these on its own.

Analogy: the usher's ticket database. It tells them whether a ticket is genuine and
what access level it represents.

In Usher: the identity provider (Keycloak, Microsoft Entra ID). It validates the user's bearer token and
provides identity attributes (email, IdP roles, group memberships). Usher's own policy database
is also a PIP for authorization-specific attributes.

---

## The permissions model entities

Usher's permissions model is built from a small set of composable entities. Knowing what each one
represents, and why they are separate, makes the rest of the model easier to reason about.

### Resources

A **resource** is whatever Usher is protecting. The term is deliberately generic. Usher's core
model does not know or care what kind of thing it is protecting. Domain-specific names appear only
in an instance's own presentation layer, which is configured per instance.

**In the Overture context, a resource is a cohort.** This is a deliberate departure from the
"study" or "project" vocabulary used in other platforms. Those terms carry a silo implication:
data belongs to one study, and studies do not overlap. Cohorts are a different model.

**What "cohort" means here.** The word carries three common senses. They are not three separate
things: they often describe the same real-world situation from different angles. A single genomics
study produces all three at once:

| Sense                         | "The PEDS-2024 cohort" refers to                 |
| ----------------------------- | ------------------------------------------------ |
| Colloquial                    | The team of researchers who worked on that study |
| Clinical or epidemiological   | The 500 children enrolled and followed over time |
| **Data science (this sense)** | **Records where `study_id == "PEDS-2024"`**      |

The clinical and data science senses correspond closely: the enrolled children generated the
records that now form the data science cohort. Usher uses "cohort" in the data science sense
because it manages data records, not people or teams.

The two senses diverge precisely at the point of access control. In the clinical sense, access to
a cohort implies access to information about those people: the principals are the unit. In the data
science sense, access means the records matching the predicate are visible to you. If a record is
later re-categorized or withdrawn, the clinical cohort is unchanged. The data science cohort changes
automatically, because the predicate no longer matches. What those records represent is your
instance's concern, outside Usher's model.

A cohort in Usher is not a fixed list of enrolled principals. It is a named slice of your dataset.
Which records belong to it is determined by their own field values, not by a separate enrolment
step. So if a record is re-categorized, the cohort changes with it.

**One resource per record.** Every record belongs to exactly one resource, and enforcement filters on a single field that names it; the instance says which field. Within a resource, records are narrowed by the categories they carry, each a condition over their fields, and a record carrying two categories needs a grant for both.

Resources are the unit of scope for all other entities. Every grant is resource-scoped. Usher does
not think "a user can see record X". It thinks "a user holds a grant on category Z of resource Y,
and acts there in role R".

### Roles

A **role** is a coarse-grained permission label: `owner`, `viewer`, `curator`. It describes what kind
of actions a user can perform. Roles are defined at the platform level, and the exact set is an
instance decision.

A role is held only on a grant, never on the person, so the same person can be a curator on one
category of a resource and a viewer on another, and being trusted broadly somewhere confers nothing
anywhere else.

Two things have to line up for a grant to reach anything, and they answer different questions. The
role sets the ceiling: the acts permitted to its holder. The category decides which records
those acts reach.

| Grants held on a resource | What the principal reaches                                                 |
| ------------------------- | -------------------------------------------------------------------------- |
| None                      | Only what the instance's grant rules grant                                 |
| Some of its categories    | The records carrying those categories, at each grant's role, and no others |
| All of its categories     | Every record in the resource                                               |

A record carrying a category you hold no grant on stays out of reach whatever else you hold, and no
grant reaches further than its own role permits.

### Categories and category grants

A **category** is a named label marking a resource's records as needing their own grant.
Examples: `indigenous_data`, `controlled_access`, `restricted_clinical`. One resource can carry
several.

A **category grant** is the entry saying a specific user is granted a specific category in a
specific resource. A viewer sees the records in that resource carrying that category. Where a record
carries several categories, the viewer needs a grant for every one of them, so missing one is enough
to see none of that record. One request may name several categories, and writes one grant per category.
Each of those grants then expires, is revoked and is answered separately from the others.

**A note on granularity, because it changes what you can express.** A category selects records
within a resource, so a resource holding a mix of sensitivities does not have to be split: a viewer
granted one of its categories reaches those records and not the rest. A single record carrying two
categories needs a grant for both.

No grant narrows below the record, to individual fields.

Categories and category grants are how the reviewed level (see Data access levels below) is
implemented in practice.
The category names the protected dimension; the category grant says who is granted to see it.
Two users with the same role in the same resource can have meaningfully different views of the data
depending on their category grants.

### Reading a condition, a category or a grant on one line

A condition, a category or a grant can be read on one line, such as `controlled = in(consent, [controlled])`. This **shorthand** is a reading aid for this model, accepted by no API: the JSON is always the contract, and each form maps one-to-one to it. A condition is SQON, Arranger's JSON filter format: a tree of leaves, each testing one field, and groups combining them.

| Part                   | Shorthand                                                       | What it says                                                                                                                        |
| ---------------------- | --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| SQON leaf              | `in(consent, [controlled])`                                     | a field name, an operator and values                                                                                                |
| SQON group             | `and(in(access_level, [restricted]), not(in(consent, [open])))` | `and`, `or` or `not` around other nodes                                                                                             |
| Category               | `controlled = in(consent, [controlled])`                        | a name for a condition                                                                                                              |
| Resource               | `HEART_STUDY = in(study_id, [HEART_STUDY])`                     | a field name and one value                                                                                                          |
| Grant                  | `grant(HEART_STUDY, controlled, viewer, until 2027-06-30)`      | the resource, the category, the role and the expiry                                                                                 |
| What one grant reaches | `and(in(study_id, [HEART_STUDY]), in(consent, [controlled]))`   | a record matching both the resource and the category                                                                                |
| A category not held    | `not(indigenous_data)`                                          | joined to the row above with `and`, so a record carrying a category not granted to the person is withheld, whatever else it carries |

The leaf `in(consent, [controlled])` is this node:

```json
{
  "op": "in",
  "content": { "fieldName": "consent", "value": ["controlled"] }
}
```

The group `and(in(access_level, [restricted]), not(in(consent, [open])))` nests leaves in the same way:

```json
{
  "op": "and",
  "content": [
    { "op": "in", "content": { "fieldName": "access_level", "value": ["restricted"] } },
    {
      "op": "not",
      "content": [{ "op": "in", "content": { "fieldName": "consent", "value": ["open"] } }]
    }
  ]
}
```

The last two rows show one grant at a time. The filter Usher sends an application combines all of the person's grants, on this resource and on others.

### Privileged roles

Beyond the resource-level roles (`owner`, `viewer`), Usher defines one role with broader scope, and actions taken in it are always logged as auditable events. Usher has no custodian role, so no one can be appointed to govern a category across datasets.

For First Nations data the governing framework is OCAP, the principles of Ownership, Control,
Access and Possession administered by the First Nations Information Governance Centre. Inuit and
Métis data have frameworks of their own, the National Inuit Strategy on Research and the Métis data
governance principles, and the CARE principles apply internationally. Those principles concern who
holds authority over data, not only who may read it, so a permissions model is at most a mechanism
for honouring them and never evidence of having done so. Usher has not been studied against any of
them, and that study belongs with the communities concerned rather than in a design document.

**Admin** holds platform-wide authorization management rights: registering resources, granting the
`submitter` and `owner` roles, revoking any grant, revoking a person outright, and signing out
everyone. An Admin does not have implicit data access. To read a resource, an Admin must ask for a
self-grant, with a mandatory time limit. An owner of the resource or another Admin decides the
request, never the Admin who asked, and the request and the decision are logged. An Admin who owns
the resource is granted at once, as any owner is. So is the only live administrator, on a resource
with no counted owner, since nobody else could approve it, and its audit event marks it as such. A
live administrator is one who has accepted their nomination and is neither removed nor revoked. A
counted owner is a person holding a live owner grant on the resource, accepted by their latest
answer to it. The
full Admin model, covering bootstrap, self-grant flow, and audit integrity design, is in
[admin-model.md](https://github.com/overture-stack/usher/blob/main/.dev/design/admin-model.md).

---

## Data access levels

Not all data requires the same level of protection. Not all users require the same level of
verification before access is granted. A data manager expresses this by placing each record at one of
three levels. It is the organizing principle for how Usher's permissions model is applied in
practice.

**Anyone:** no authentication required. Records at this level are publicly accessible to any user,
including anonymous requests. Aggregated statistics, counts without record-level detail, and
published datasets with no privacy risk belong here. The Bridge requests an anonymous Usher token
from the Controller, with no IdP bearer needed. The Controller returns a token containing only what
the grant rules give everyone. This keeps all access, including anonymous requests, audited and
fail-secure.

**Signed in:** any signed-in person reaches records at this level, and no further approval is
required. This level is appropriate when accountability matters but a full approval process would be
disproportionate. Examples: summarized clinical data, or non-sensitive genomic aggregates where
knowing who accessed the data is sufficient protection.

In Usher terms: the user authenticates and Usher issues an Usher token. The signed-in rule grants the
signed-in category, so a signed-in person reaches these records with no grant of their own.

**Reviewed:** access requires an explicit, per-dataset grant. In simpler instances, an
owner of the resource grants access directly through the Management API. In larger or federated
instances, a data access committee reviews researcher applications. It approves or denies
access based on research purpose and institution.

In Usher terms: a reviewed level is a concrete category such as `global.controlled`, and its records
are reached only by a grant naming it, held in that resource. The resource's other records answer to
their own categories, so the level applies to the records rather than to the resource as a whole.
This is deny-by-default at the level.

| Level     | Usher mechanism                                                                                                             |
| --------- | --------------------------------------------------------------------------------------------------------------------------- |
| Anyone    | The anyone category, granted by the baseline (the `everyone` grant rule) and the signed-in rule; reached with no IdP bearer |
| Signed in | The signed-in category, granted by the signed-in rule; Usher token issued on authentication                                 |
| Reviewed  | Reaching a categorized record requires a grant naming that category in the policy store                                     |

The category and category grant concepts in the permissions model exist specifically to
implement the reviewed level. The anyone and signed-in levels come out of that same model rather than
sitting beside it: each is an ordinary global category, granted by a grant rule instead of by a grant
recorded against a holder.

**An instance registers the anyone and signed-in categories under names of its own choosing**,
as the token example below shows. Usher fixes no names. Its grant rules name them: the
baseline grants the anyone category on open resources, and the signed-in rule grants both
categories, on open and registered resources. By default the rules grant nothing, so a new instance
shares nothing until it registers those categories and writes its rules.

**A record placed at no level is staged.** A blank or unrecognized level value leaves a record
unplaced, and so does a catalogue whose mapping defines no level. Staged records are held in the
category `global.unmarked`, which no grant rule names, so nobody reaches them but the resource's
owners, with count, view and export. Its curators reach them too where the resource's
`curatorsReachStagedRecords` setting is on. The setting is off by default, and turning it on needs a
second person to confirm it.

**A record placed at two levels is held to the stricter.** The adapter withholds every record
matching a category the principal lacks, so a record at both the anyone level and the
`global.controlled` level reaches only holders of a grant naming `global.controlled`.

**Usher puts no submitted record in a category by default.** The submission system asks for each
record's category before sending it. Staging is Usher's own fallback for a record that arrives in no
category; no ushered application sends a record there on purpose.

**A resource's base tier caps what its records' levels reach.** The tier is named when the resource
is registered, and the grant rules are written per tier. The Management API calls it `accessLevel`,
with the values `open`, `registered` and `grant`.

| Base tier  | The anyone level reaches | The signed-in level reaches |
| ---------- | ------------------------ | --------------------------- |
| open       | everyone                 | anyone signed in            |
| registered | anyone signed in         | anyone signed in            |
| grant      | holders of a grant       | holders of a grant          |

On a `grant` resource, the grant rules reach nothing, so a resource closed to all but its grant
holders stays closed whatever its records' levels.

The Controller computes grants across all three levels in a single additive pipeline. For how, see
[security-workflow.md: Permission computation pipeline](https://github.com/overture-stack/usher/blob/main/.dev/design/security-workflow.md#permission-computation-pipeline).

---

## GA4GH Passports

Usher reads no GA4GH Passport or Visa claim. Access is decided by Usher's own grants, grant rules and
data access levels alone.

---

## JWTs: signed (JWS) vs encrypted (JWE)

A JWT (JSON Web Token) is a compact, self-contained token that encodes claims about a principal
(typically a user). There are two important variants with very different security properties.

### JWS: JSON Web Signature (signed JWT)

A JWS encodes claims as base64url and appends a cryptographic signature. The signature proves the
token was issued by a trusted party. It also proves the token has not been tampered with. But the
claims themselves are not secret. Anyone who intercepts or inspects the token can decode and read
them.

Analogy: a signed cheque. The account holder's signature proves it is genuine. But the amount,
payee, and account number are printed on the front. Anyone who handles it can see them.

A standard Keycloak access token is a JWS. You can paste it into [jwt.io](https://jwt.io) and
read every claim.

### JWE: JSON Web Encryption (encrypted JWT)

A JWE encrypts the claims. The payload is ciphertext, unreadable to anyone who does not hold
the decryption key. JWE is also tamper-evident: the encryption carries an authentication tag, so
any modification makes decryption fail rather than yield altered claims. That is not a signature.
A JWE proves the content is intact and came from someone holding the key. It does not prove who
that was. Adding that requires nesting a signed token inside the encrypted one. Usher does not
currently do this and does not need to, because there is exactly one issuer.

Analogy: a sealed, tamper-evident envelope. Only the recipient with the right key can open and
read the contents. The seal proves it was not already opened and resealed.

Usher issues Usher tokens as JWE. The token never reaches a browser. It travels from Usher to the
ushered service that holds the Bridge. The Bridge decrypts it there.

**Why encrypt a token that never reaches a browser?** Two reasons.

**Each application gets its own key.** An Usher token is issued for one application. Encrypting it
under a key derived from that application's own key means no other application can read it. If
Usher ever computed a token for the wrong recipient, that recipient would fail to decrypt it rather
than quietly honour it. The mistake becomes a visible error instead of a silent leak.

**Grant contents stay out of places they might otherwise land.** Logs, error reports, crash dumps
and tracing spans all collect whatever passes through them. An encrypted payload in any of those
reveals nothing.

---

## Usher token TTL

An Usher token's TTL is how long it is valid after issuance. After the TTL expires, the token is
rejected regardless of its content.

TTL is a security control, not a convenience feature. The threat it mitigates: a token can be
compromised, whether intercepted, stolen, or leaked. The attacker can then use it to impersonate
the user. A short TTL limits the window of exposure: a stolen token is useless after a few minutes.

The tradeoff runs the other way too. A shorter TTL means more re-issuance. More re-issuance means
more calls to Usher, and so more load and latency.

Usher combines a short TTL with local validation. The Bridge validates and caches the token, so no
call to Usher happens on each request. That gives a short exposure window without per-request
overhead.

The lifetime is at most five minutes by default, and the bound is configurable. A token ends sooner
when the sign-in token it was exchanged for ends sooner, or when a grant it draws on expires sooner,
so no token outlives either. For comparison, the EGO access token replaced by Usher on the iMS
platform lives three hours, so this closes a large window.

---

## Revocation: the self-contained token problem

A self-contained token (one that can be validated locally without contacting the issuer) cannot be
"unissued". Once issued, it remains valid until its TTL expires, regardless of what happens in the
meantime.

Analogy: a paper concert ticket. Once printed, you cannot remotely invalidate it. If you need to
stop someone from entering, your only options are:

1. Wait for the ticket to expire naturally.
2. Check a blocklist at the door.
3. Use a signal that marks a class of tickets invalid, for example "all tickets printed before 3pm
   are invalid".

Usher uses approach (3). The signal is attached to whatever changed, such as a resource, rather than to the person. The Controller computes each principal's payload on every exchange, from the grants and categories as they stand, and sets `generatedAt` to the instant of issue. Meanwhile the revocation signal reaches Bridges by push (immediate, best effort) and poll (configurable interval, reliable fallback).

A marker on the principal is the obvious alternative, and it does not work: adding a category to a resource can close the resource to a principal while nothing in the principal's own entry changes, so a marker on the principal never moves. Each change that can affect access writes its own signal in the same transaction as the change, so nobody has to keep a list of which changes need one.

A per-token blocklist (approach 2) is more precise. But it requires the issuer to track every token
ID ever issued, and adapters to check the blocklist on each request. That reintroduces the
per-request network call, at much greater cost than either marker.

---

## Fail-secure vs fail-open

A security system can meet an unexpected condition: a network failure, a timeout, an ambiguous
state. It must then choose: allow the request (fail-open) or deny it (fail-secure).

**Fail-open** prioritizes availability. If the authorization check fails, the request is allowed
through. Services remain available during outages. But a deliberate attack on the authorization
system, blocking the revocation channel for instance, allows unauthorized access to continue.

**Fail-secure** prioritizes safety. If the authorization check fails, the request is denied.
Legitimate users are affected by outages. But an attacker who blocks the authorization channel
gains nothing. They cannot keep a revoked session alive by disrupting the revocation mechanism.

Analogy: a fire door.

- Fail-secure: the door locks when power fails. People cannot exit freely, but unauthorized
  parties cannot enter. Prioritizes containment over egress.
- Fail-open: the door opens when power fails. People can exit, but so can unauthorized parties.
  Prioritizes egress over containment.

Usher's revocation channel is fail-secure. If the Bridge cannot confirm revocation status within a
configurable grace period, it suspends active sessions until connectivity is restored. Suspended
sessions resume when Usher is reachable again, without requiring re-authentication, since the grants
are still valid and only the channel confirming them is down.

**Suspending rather than continuing to serve is the deliberate part**, and the reason is
adversarial: someone able to block the revocation channel could otherwise keep a compromised session
alive indefinitely.
That threat is more serious than the inconvenience of a brief service interruption for legitimate
users, so silence denies rather than preserves.

---

## Local vocabulary vs Usher model vocabulary

Usher's model uses generic terms throughout: resource, role, category grant. This is
deliberate. The same authorization model applies to any domain, whatever that domain calls the
things it protects.

In practice, every instance will have its own name for what Usher calls a "resource":

| Instance                  | What they call it | Usher model term |
| ------------------------- | ----------------- | ---------------- |
| iMS (iMicroSeq)           | study             | resource         |
| OHCRN                     | project           | resource         |
| A clinical trial registry | cohort            | resource         |
| A biobank                 | collection        | resource         |

These domain-specific names appear in:

- The labels of an instance's presentation layer (configured per instance)
- The adapter's field mapping config, which names the field identifying which records belong to a
  given resource
- User-facing documentation for that instance

They do not appear in Usher's API responses, entity schema, audit records, or internal logic.
Usher always uses "resource". Domain terms are a presentation layer concern.

**A worked example.** Suppose an instance calls its resources "studies". A study is the set of
records sharing a value in some field. A researcher is "in" a study if they hold a grant in the
corresponding Usher resource. If that instance's search adapter is configured with
`fieldName: "study_id"`, then a resource named `PEDS-2024` corresponds to records where
`study_id == "PEDS-2024"`. Usher never learns the field name. That mapping lives entirely in the
adapter config.

The field name is chosen per catalogue, meaning per body of data with its own store and schema,
not once per instance. A single
instance routinely uses different fields for different bodies of data, since data arriving
through different submission services exposes different identifiers. Treat the example above as illustrative, not as a default. An instance's actual field
mappings are recorded with that instance, not here.

This is why Usher's replacement of the studies management service introduces no "study" concept
into Usher's model. The studies management service used `STUDY-<id>` as a naming convention to
encode domain vocabulary in EGO group names. Usher does not replicate that. Resources have IDs and
names, and what those names mean is up to the instance.

---

## SONG's narrowed role

SONG is Overture's submission and file-management service. It tracks submitted genomic files, their
metadata, and the biological entities (donors, samples, specimens) they describe.

In Overture instances that include both Usher and SONG:

- **Usher** owns resource metadata: which resources exist, their names and descriptions, which
  categories they list, and who holds a grant on each of those categories, in which role.
- **SONG** owns file metadata: file checksums, donor/sample identifiers, file object paths, and
  the links between files and the biological entities they describe.

Prior to Usher, SONG's study records were the authoritative source of what resources existed.
The studies management service read SONG to discover studies, then created corresponding EGO
groups. Usher inverts this: Usher is the authoritative source. SONG file records reference Usher
resource IDs, not the other way around.

Instances without SONG are fully supported. Usher has no SONG dependency and does not call
SONG's API.

---

## Usher tokens

A standard authorization decision is binary: allowed or denied. An **Usher token** extends this. It
carries structured data describing the specific conditions under which access is allowed.

A binary decision says "this user may query the dataset". An Usher token says something more
specific: which datasets, which classes of data within them, and what may be done with each.

Here is one, for a researcher who reaches two studies:

```json
{
  "payloadVersion": 1,
  "sub":         "8f14e45f-ceea-467a-9c1a-1b0e4d9c6f2b",
  "iss":         "https://usher.example.org",
  "aud":         "arranger-prod",
  "iat":         1718611200,
  "exp":         1718611500,
  "generatedAt": 1718611200,

  "permissions": {
    "HEART_STUDY": { "global.anyone":     { "record": ["view"] },
                     "global.signed_in":  { "record": ["view"] },
                     "global.controlled": { "record": ["view", "update"] } },

    "LUNG_COHORT": { "global.anyone":     { "record": ["view"] },
                     "global.signed_in":  { "record": ["view"] } }
  }
}
```

Read out: in `HEART_STUDY` this user may read the records placed at the anyone and signed-in levels,
and may read and update the controlled ones. In `LUNG_COHORT` they may view the records at those two
levels and nothing else. Every other resource on the platform is absent, and absence means no access rather
than a denial recorded somewhere.

`payloadVersion` is the one member shown that is not about this user at all. It names the schema followed by the
rest of the token. Usher writes each token only in a version the application says it reads, the
highest one both support, or refuses the exchange, so a member added by a later version never
reaches an application that would ignore it.

Three things about the shape are decisions rather than details.

**A record's level is a category like any other.** The anyone and signed-in levels appear in a token
as ordinary global categories, as `controlled` does, and the grant rules grant them as a grant would.
Staged records are held in `global.unmarked`, which appears only for a resource's owners, and for its
curators where the resource allows it. No record is reachable merely because no grant excluded it;
every reachable record is reached through a category in the token. So no resource has a default
outside the category system, and a reader of the token has nothing to infer.

**Permissions attach to a category, not to the resource.** That is what lets this user update controlled
records while only reading the others. Two independent grants, and holding both reaches what
either covers.

**Role and ownership both resolve before the token is written, which is why neither appears in it.**
A role is how access is granted rather than how it is enforced: the Controller resolves a role to
permissions first, so an adapter tests permissions and never has to learn what an instance means by
"viewer". Ownership is a power over how access is managed, used through Usher itself rather than
on the data, so nothing that enforces a query needs it.

A real token also carries three members left out above: `servedResources`, `globalCategories` and
`resourceCategories`. They list every resource served by the application and every category defined,
whether or not this user holds it. They let the Bridge withhold a record naming a served resource
in which the user holds nothing, and work out which records are staged.

There is also no empty list. Holding no grant on a resource means the same as the resource being
absent from `permissions`, so that member has one state to enforce rather than two that had to be told apart. For the
authoritative schema, written as the `PermissionsPayload` type received by the adapter, see
[security-workflow.md: The payload as a
type](https://github.com/overture-stack/usher/blob/main/.dev/design/security-workflow.md#the-payload-as-a-type).

The app's Bridge reads the permissions payload and turns it into a filter for each catalogue, and the
app adapter (PEP) applies that filter to the outgoing query, before the query reaches the data layer. The payload is enforced server-side, not client-side. The client never
receives data it was not supposed to see. It cannot bypass the payload by modifying the query.

Usher tokens are the core mechanism by which Usher delegates enforcement to per-app adapters,
without requiring those adapters to understand the full policy model. The adapter does not need to
know why a user is excluded from certain data. It only needs to apply the filter the Bridge gives it, in
its app's native query format.

Each Usher token is scoped to a specific **audience**: the application service that requested it.
Usher includes only the resources managed by that service, and of those `permissions` lists only the
ones where this person holds a grant. That keeps the payload focused
and prevents one service from reading another service's grants. A platform running multiple data
applications issues a separate token for each. The user's effective access is the same across them,
but each service sees only its own slice. An application must verify that a presented token names it
as the intended audience before trusting its contents.

For Usher's own Usher tokens the check is stronger than that. Each application has its own
encryption key. A token issued for another application does not decrypt at all. It fails before any
claim is read. The audience claim is a second layer rather than the mechanism.
