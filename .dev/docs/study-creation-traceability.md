# iMS study management: what the review asks and where the design answers it

Maps iMS's review of its study-management flows, the portal's studies screens, its studies service
and the access-service calls it makes, onto this design, since Usher takes over study management.
**The review is canonical and lives outside this repository**, maintained on the iMS side; it was
read here on 2026-12-11. Its text is not reproduced, only each item, stated as a requirement, and
where this design meets it.

Companion to [uac-flows-traceability.md](uac-flows-traceability.md). The flows say what a person
does; this review says what the service behind those steps must guarantee.

## Requirements

| #   | Requirement                                                                                                                                                 | Where this design meets it                                                                                                                                                                                                                                                                 |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| R1  | Creating a study and its access rules succeeds or fails as one unit; a study left incomplete shows as incomplete, and fixing it needs no operator.          | Registration writes the resource, its owners' grants, its serving applications, their notices and its events in one transaction. A data service that cannot take a study reports it on the resource, per decisions.md § An application serving a resource reports when it cannot serve it. |
| R2  | A study has one stable identifier, held by the access service and unique ignoring case in one place; no component derives it from a prefix or suffix.       | The externalId is immutable once registered and unique ignoring case in one index, and a refusal names the one already held. Every component naming a study from a submission matches its externalId exactly (roadmap, Epic 5).                                                            |
| R3  | People are named by a stable subject; an address only looks a person up, exactly and ignoring case; a grant can wait for someone who has not signed in.     | Grants name a subject, and the directory resolves an address exactly, ignoring case. A grant for someone not yet signed in is an invitation (#233).                                                                                                                                        |
| R4  | Administration is delegated, service credentials hold least privilege, and no one grants themselves access without a second person or a recorded exception. | Owners administer their own resource. A self-grant is a request someone else decides, with one recorded exception for a sole administrator. Administration over one data domain's resources (Epic 4) and service accounts are on the roadmap.                                              |
| R5  | Revocation takes effect within a stated bound, and the admin UI says when a change takes effect.                                                            | An Usher token lasts 5 minutes, and a grant change is pushed to every Bridge, with 30 seconds as the stated worst case. The management UI's work list says it beside each change.                                                                                                          |
| R6  | There are roles beyond write access, grants that expire, periodic recertification, and archiving that ends access without deleting.                         | Seeded roles, expiring grants and retirement meet all but recertification, which the roadmap ranks second in its study-management list.                                                                                                                                                    |
| R7  | Batches report an outcome per item and are idempotent; every list is paged with a total; no identity is resolved by fuzzy search.                           | Lookup is exact. A repeated create is refused rather than replayed. Totals, and paging on the lists that have none, are third in the roadmap's study-management list.                                                                                                                      |
| R8  | An immutable audit of grants and revocations, queryable as "who can access Y" and "what can X access", and exportable for access reviews.                   | The audit log is append-only, and both grant listings exist. Reading the log, with an export of a resource's access list, is first in the roadmap's study-management list.                                                                                                                 |
| R9  | One typed error contract, with validation rules published once, enforced on the server and used by clients to build forms.                                  | Every refusal is an RFC 9457 problem with a stable code, enforced on the server.                                                                                                                                                                                                           |
| R10 | No credential or token in a URL, no address in a query string or a log, and readiness that reflects dependencies.                                           | Credentials go in headers. The directory lookup sends an address as Keycloak's user search takes it, so nothing on that route records query strings ([deployment.md](../../docs/deployment.md)). Readiness covers Usher's own store and migrations, not the identity provider.             |

## What a study admin needs to do

| Task                                     | Where this design meets it                                                                        |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Edit or archive a study                  | Updating a resource, retiring it, and deleting one never used                                     |
| See and repair a half-created study      | None can be half-created; an ownerless one is visible and repaired through an orphan request      |
| See every study a person is in           | A person's grants, listed by address                                                              |
| Remove a person from every study at once | Fourth in the roadmap's study-management list; revoking the person already blocks them everywhere |
| Force a sign-out                         | Revoking a person, or signing everyone out                                                        |
| See who changed what, and when           | A grant's history; reading the audit log is first in the roadmap's study-management list          |
| Export an access list                    | First in the roadmap's study-management list                                                      |
| Grant roles beyond write access          | Owners may grant any role                                                                         |

## What answering the review added to the design

Each is recorded where it governs; this list only points at it.

- **Usher is the record for a study's name and description**, and every application reads them from
  it (decisions.md § Usher is the record for a resource's display name and description).
- **A data service holds a resource's identifier alone** (decisions.md, same name). SONG holds a
  study id of at most 36 characters, against an externalId's 128, so an instance whose studies go to
  SONG keeps its ids within 36. A dot is safe in a SONG study id.
- **A study's existence reaches only those who may see it in every application serving it.** SONG
  and Score answer study reads only for studies the principal asking may see (#288), and no study at the
  `grant` access level is created in SONG before then (#226).
- **A study shows its name and description without a grant only once its owners opt in**
  (decisions.md, same name).
- **The EGO import takes each study's text from SONG** and holds it to registration's limits.
- **An API key's holder revokes it at will and chooses its lifetime**, within a maximum the
  deployment sets ([profile-view.md](../design/profile-view.md); #324).
