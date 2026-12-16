# Release and embargo

Release and embargo are forms of access control: whether a record is out yet, beside who may see it
once it is out. Usher handles only the second today. Release has to reach a single record, since
withdrawing one record or embargoing part of a submission cannot mean unreleasing the whole
submission.

| Idea                              | Status                                                            |
| --------------------------------- | ----------------------------------------------------------------- |
| what varies between platforms     | agreed: the six dimensions below                                  |
| where the release process lives   | open                                                              |
| Usher holding release state       | traced; open                                                      |
| where access classification lives | open                                                              |
| how a change reaches each copy    | proposed: Kafka, one message per consumer                         |
| the release screens               | a UI package of their own, unless release lives in the Controller |

## What varies between platforms

Other teams will follow other release processes, so each of these is a platform's choice:

| Dimension               | Examples                                                                 |
| ----------------------- | ------------------------------------------------------------------------ |
| what one release covers | a whole submission, a segment such as a data type, a single record       |
| where new data lands    | held first, or published on arrival                                      |
| the steps before public | held then public, or held then consortium then public                    |
| who sees each step      | owners and curators, a consortium, everyone                              |
| who moves data on       | one curator, the owner, two people, a committee, automatic on validation |
| when an embargo ends    | a fixed date, a set time after submission, lifted by hand                |

## Where the release process lives

Two placements:

- **A service between Lyric and Maestro.** Records pass from Lyric through an ushered release service
  to Maestro; the service keeps each record's release status in its own store, so rebuilding the
  index never loses a release, writes it into the index, and records every change it makes. Usher
  never modifies the data it protects, so this service cannot be part of Usher's enforcement path.
- **The Controller, with a replaceable workflow.** The steps, who sees each step and which records
  sit at which live in the Controller as per-platform configuration, as categories do. How a
  decision to move records on is reached lives in a replaceable workflow app on the Controller's
  admin API, with a simple one built in, the way the approval service decides grants while Usher
  enforces them. A first version: the simple workflow and two steps.

Held first is proposed as the default under the health-data bar, with publishing on arrival an
explicit choice per dataset.

The release screens get a UI package of their own, plugged into Stage the way Usher's management UI
package is. If release lives in the Controller, they become a section of Usher's management UI
instead.

## Usher holding release state

Usher lists released segments, a submission or any field the adapter declares, such as a data type,
plus per-record exceptions. It writes nothing into the data, needs no reindex, and records each
release in its audit trail. This extends the research in [conditions beyond the
data](conditions-beyond-the-data.md), "Embargo as a local category with a deadline", which meets the
roadmap's four embargo requirements.

- It lists released segments, never held ones, so new data is held by default and a mis-mapped
  segment field shows nothing.
- Records withheld within a released segment form a "not these records" list, so the adapter's
  startup check refuses to serve without the record ID field.
- Ruled out: a full list of released record IDs, which puts millions of values in a filter, and a
  list of held records, which releases new data by default.
- Costs: the filter grows with each released segment and exception; every Bridge must enforce
  release, and the Controller refuses one that predates it; an embargo needs Usher to act at each
  deadline or check deadlines when building a filter, and a missed deadline keeps records embargoed.

**One mechanism for both models.** Usher holds which values of an adapter-declared segment field are
released. With a submission field, Usher holds the released submissions plus per-record exceptions.
With a per-record status field written by a platform's own release process, Usher holds only that
"released" is released, and each record's state and its change log stay with that platform.

Both need each record's submission and record ID in every catalogue. Lyric's index carries
`systemId` and `organization`; a submission field is not yet verified.

## Where access classification lives

Release, embargo and categories such as Indigenous data could be managed through Usher rather than
through fields added to each catalogue's schema. Lyric's index already puts system properties beside
`data` (`entityName`, `isValid`, `organization`, `systemId`), so Usher's could sit there too.

| Place                                          | A tightening takes effect | Scale                         |
| ---------------------------------------------- | ------------------------- | ----------------------------- |
| a field in each record's schema (today)        | after a resubmission      | one field per catalogue       |
| beside `data` in the index, written by Maestro | after the reindex         | one shape for every catalogue |
| held by Usher, sent in each filter             | on the next request       | the filter grows per record   |

A combination: the field beside `data` for scale, with Usher holding a tightening, such as marking a
record Indigenous or withdrawing a release, in its filter until the reindex lands.

**Who writes it.** At submission, an ushered Lyric knows the release and controlled categories from
Usher and applies the submitter's choice beside `data`, which converges with "A submitter chooses
each record's category (Epic 5, controlled submissions)" and makes "Category dictionary
introspection" necessary rather than a convenience. A platform may have no Lyric, so Maestro writes
the field; Maestro keeps no database of its own, so on a full rebuild it needs the classification
from somewhere.

**One source of truth.** Two writers of one value let a full reindex from Lyric undo a later change
made only in the index. Proposed: Usher is the source of truth, holding classification as rules over
system properties, such as organization or submission, plus per-record exceptions, so its store grows
with exceptions rather than records. Maestro writes the field from it, a submission system gives
Usher the initial choice where there is one, and a record indexed without the field is held.

## How a change reaches each copy

When a record's release is set, Usher publishes one Kafka message to Maestro and another to Lyric,
and each updates its own copy, so Usher still modifies no data. One release, then its withdrawal:

1. A curator releases R12 in Usher's management UI, and Usher checks the curator's role.
2. Usher records the release in its store and its audit trail.
3. Usher publishes "R12 released" on a topic keyed by R12's record ID.
4. Maestro updates R12 beside `data` in the index, and Lyric updates R12's status in its own store.
5. Maestro publishes "R12 indexed as released".
6. A withdrawal repeats steps 2 to 5, and Usher's filter keeps R12 out from step 2 until Maestro's
   confirmation.

What has to hold:

- Usher records a change before publishing it, and publishes reliably, so a copy that missed a
  message can be put right from Usher.
- The topic is compacted, keeping the latest value for each record, so a rebuild replays it. That
  gives Maestro the store it lacks and covers platforms without Lyric, which becomes one more
  consumer.
- Maestro confirms each record it indexes, so Usher knows when to stop covering a withdrawal.
- Only the consumers may read the topic, since it states which records are Indigenous data.

Usher's roadmap already plans Kafka in "Security event streaming (Kafka)".

## Recorded lines this would change

Classification beside `data` reverses three recorded lines:

- [concepts.md](../../../../docs/concepts.md): "No synthetic columns are added to support access
  logic", and "Non-invasive adoption".
- [decisions.md](../../../design/decisions.md), "Usher is data-agnostic": "Usher never causes a
  field to be written".

Two hold. "Access control does not modify data" in concepts.md, since Lyric and Maestro write their
own copies and `data` stays as submitted. And onboarding's "never a field that simply says who may
see them", since a classification says which records a category covers, never who may read them.
