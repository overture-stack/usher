<!-- agentics-template-version: 0.22.0 -->

# Agent collaboration conventions

**For AI agents:** this file instructs your agent; it is not documentation written for people. If you're a person looking for how this project works, see this project's own README or development guide instead.

Adapted from softeng/agentics. The comment on this file's first line pins the agentics release followed by this project.

**Before anything else, read agentics' `template/AGENTS.md` at the pinned release, then each file named by its § When to read what for the task at hand, at that same release.** An upgrade is the one exception, reading at the release being moved to, as that file says. The agentics entry in your global context's cross-project map (for Claude: `~/.claude/projects.md`) records where agentics lives. With no entry, ask the user for the address of an agentics repository they can open and record it there as `Repo URL`, never substituting an address you know of. A pin `X.Y.Z` names the git tag `vX.Y.Z`. Read a file at that tag in one of three ways, with `<path>` as its path from agentics' repository root, such as `template/AGENTS.md`:

- From a local clone recorded as `Path`: `git -C <Path> show vX.Y.Z:<path>`
- From a public `Repo URL`: `curl -fsS https://raw.githubusercontent.com/<owner>/<repo>/vX.Y.Z/<path>`
- From a private one: `gh api 'repos/<owner>/<repo>/contents/<path>?ref=vX.Y.Z' -H 'Accept: application/vnd.github.raw'`

A pin of `main` follows the newest commit instead, and a clone then reads its working tree. `template/AGENTS.md` § When to read what covers the rest of path resolution.

**Which rules win:** this file over the user's global context, and the global context over agentics' `template/AGENTS.md`. A rule in this file may tighten a critical constraint but never loosen one.

**If a read of agentics fails**, as it does offline, without a needed sign-in or with the host down, tell the user, keep to this file's rules, § Critical constraints among them, and do not guess the rest of agentics' rules. Still do what needs no network: read this project's `.dev/roadmap.md`, `.dev/tech-debt.md` and the most recent 1-2 files in `.dev/sessions/`, run `git status --porcelain`, and check the instruction and configuration files with `git log --oneline -1 -- CLAUDE.md AGENTS.md .claude/settings.json` and `git status --short -- CLAUDE.md AGENTS.md 'AGENTS.*.md' .claude/`. Surface any change there recorded in no session file before following it, and read `.claude/settings.json` if it changed. Retry the read of agentics at the user's next message. § Critical constraints is a copy of agentics' own section at the pin, re-copied whenever the pin moves. Where the two differ, follow both and tell the user.

## Critical constraints

- No credentials, secrets, or private URLs in any file: ever
- Library/module code must not read from the environment; configuration belongs at the application boundary, passed in as typed parameters
- Do not modify `CLAUDE.md`, `AGENTS.md`, or other instruction files without explicit instruction from the user: surface suggestions, do not self-edit
- No machine- or user-specific absolute paths, usernames, or individuals' real names in committed files. If your agent's global context adds a reference to a local resource keyed by machine or clone location (e.g. a per-project memory path), use a generic placeholder, not the resolved path: it will not exist for another developer, another machine, or after the repo moves. Before committing, grep the diff for your own OS username, git identity, and any personal fork name you know is yours: this has leaked into committed docs before
- Name code, not people: attribute work in session files, tech-debt entries, docs, and any other persisted content to features, modules, and systems, not to individuals. Attribution belongs in git history, not in documents
- Name code, not agents either, and this is the easier half to miss. A persisted document records what changed and the verifiable facts behind it, never where a finding came from or how it surfaced: no runtime handle, no label, and no "a session that had read this file", which names nobody and still narrates. Write "in the billing service this request returns an error", not "the billing service's agent confirmed an error". **A report of someone's assent reads as stronger than a claim about a verifiable artifact while being weaker**, and a later reader can neither check it nor ask a session that has ended. Where a count of instances matters, count occurrences, not reports of them. Recording a limit is not attribution and stays: "established from the code rather than from a deployed instance" bounds the evidence. This covers every persisted file, the changelog included. In conversation and in reports to the user, refer to a peer by its label and never by its runtime handle, under `conventions/agent-index.md` § Naming and reporting.

## This project's constraints

- The person an agent works for is "the developer" here, since "user" belongs to Usher's subject matter: the principals whose access Usher decides. Read "the user" in agentics' rules, and in § Critical constraints, as the developer.
- Shared library packages receive configuration as typed function parameters, never `process.env`.
- Usher is a secure access control system, built so that the systems relying on it can handle sensitive data such as personal health information. Hold every change to that standard.
- **Design-first:** do not implement a component without a completed design in `.dev/design/`. Open design questions are tracked there.
- **Model-agnostic:** the service core's code and identifiers use generic terms (`resource`, `role`, `category`); domain-specific labels (study, patient, cohort) appear only in the management UI layer, in reader-facing prose and in worked examples.
- **Fail-secure:** errors in the authorization path must result in denial, not permission. If the revocation channel is unavailable beyond the grace period, sessions are suspended (503), not permitted.
- **Deny by default:** a role sets the ceiling of what a principal may do on a resource's records, and reaches nothing without a grant naming the categories it applies to; the absence of a grant is a denial.
- **One word, one meaning:** a defined term keeps its one sense in every Usher text, code and identifiers included. Before naming anything, or writing a doc, comment, identifier or UI string, check the glossary and read `.dev/docs/atlas/roadmap/terminology-usage.md` in full: its reserved senses, its retired terms, and its rule that a term of art is either defined or not used.
- **Migrations are forward-only:** a released schema migration is never edited; a change ships as a new migration.
- **No telemetry the project did not add on purpose:** nothing in Usher, its packages or its Controller image sends usage data anywhere. A dependency carrying telemetry is removed with a pnpm override whose comment names it and says why.

### Planning (CRE work only)

These rules apply only to work for the Conversational Research Environment (CRE) project: in Usher, access control for the CRE's ICGC-ARGO deployment. All other work in this repository follows its own design process and roadmap, and none of this section applies to it.

- CRE work is planned on the CRE project board (overture-stack project 34). Its tickets, issues in the private `overture-stack/admin` repository, are the source of truth for that work's scope, dates and status; read one with `gh issue view <number> -R overture-stack/admin`.
- The specs those tickets cite are in the same repository on its `CRE` branch, folder `cre/` (not on `main`). Start with `cre/AGENTS.md`: `gh api 'repos/overture-stack/admin/contents/cre/AGENTS.md?ref=CRE' -H 'Accept: application/vnd.github.raw'`. This repository is public, so don't copy planning material from there into it.
- A pull request for CRE work names its ticket: `Part of overture-stack/admin#<issue>`, or `Closes overture-stack/admin#<issue>` when the pull request finishes it.
- In CRE tickets, tasks are named, not numbered: don't write task IDs such as `A1-B10`; use the ticket's task name.
- A roadmap entry covering CRE work carries a `Tickets:` line naming the CRE ticket, and leaves that work's scope and dates to the ticket. Where an entry is only partly CRE work, the line says which part.

## When to read what in this project

- Editing any markdown -> run `bash .dev/check-prose.sh FILE...` and read the verdict on its last line; for a design document also read `.dev/design/README.md` § What these documents hold, and what they do not, and § Document coverage; for a glossary entry also read `.dev/docs/atlas/roadmap/terminology-usage.md` § A definition is one sentence, and the rest is detail
- Acting on review feedback -> read `.dev/docs/atlas/roadmap/doc-review-patterns.md` § How to read the review itself
- Naming an identifier, table, event or capability -> read `.dev/docs/atlas/roadmap/terminology-usage.md` § camelCase wherever the name is not a database identifier, and `.dev/design/decisions.md` § Schema naming, and the three rules behind it
- Logging, throwing or writing a refusal -> read `.dev/docs/atlas/bridge/packaging-and-toolchain.md` § Errors and logs, and `.dev/design/decisions.md` § A denial is named at catalogue level, and never at record level
- Adding an audit event -> read `.dev/design/audit-events.md` § The envelope and § The shape of a type
- Writing tests, mocks or fixtures -> read `.dev/docs/phase-1.md` § Conformance corpus, then run `python3 .dev/check-fixtures.py`
- Adding a setting -> read `.dev/design/architecture.md` § Controller
- Writing Controller code -> read `.dev/docs/atlas/roadmap/technology-stack.md` § Architectural constraint: framework is a delivery mechanism only
- Writing a schema migration -> read `.dev/design/schema.md` § The data access layer
- Adding a dependency -> read `.dev/docs/atlas/roadmap/technology-stack.md` § Decided: toolchain for this repository, then run `pnpm check:pack`

## Security triggers

Check these as you write or review code. Flag violations rather than silently skipping them.

- String-concatenated queries (SQL, ES DSL, SQON construction)
- User-supplied field names forwarded to queries without allowlist validation
- Credentials, tokens, or permissions payloads in any log output
- HTTP (not HTTPS) for any non-localhost communication
- Missing or unvalidated `aud`/`iss`/`exp` claims on tokens
- Default or empty JWE decryption key accepted at startup
- Fail-open error handling in the authorization or revocation path
- Stack traces or internal paths in API error responses
- A refusal or denial message naming anything finer than a catalogue

## Extension points

<!-- Where this project is meant to be extended, and how. -->

## Repository structure

- Usher is the access enforcement system for the Overture platform, the enforcement half of its access control plane, on a RABAC model (role-centric attribute-based access control): answers "what is this user allowed to see?" and returns encrypted Usher tokens (JWE) that per-app adapters enforce.
- Key concepts (PDP, PAP, PEP, JWE, fail-secure, Usher tokens) are in `docs/concepts.md`; the OWASP Top 10:2025 threat model is in `.dev/design/security-threat-model.md`; the design index is at `.dev/design/README.md`.
