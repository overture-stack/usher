# Deploying the Controller

> This page is for an operator deploying the Usher Controller: the service holding a platform's access policy, called by the Bridge inside each ushered application and by clients of the Management API. For what Usher does and why, read [Data access control](intro.md) first. To run the Controller and its services on one machine for development, see the Controller's [development notes](https://github.com/overture-stack/usher/blob/main/apps/controller/DEVELOPMENT.md).

---

## What a deployment runs

| Part                         | What it is                                                                                 |
| ---------------------------- | ------------------------------------------------------------------------------------------ |
| Controller instances         | One or more processes from the Controller's image, sharing one store                       |
| The schema migration command | The same image, run once before each rollout to bring the store's schema up to the release |
| PostgreSQL 15 or later       | The store: the policy, the audit log, and the notices read by Bridges                      |
| An identity provider         | The realm issuing the tokens trusted by the Controller                                     |

---

## First deployment

A first deployment takes these steps, in order, each one detailed in its section:

1. Create the database and its two roles: [PostgreSQL](#postgresql), [The two database roles](#the-two-database-roles).
2. Make the two keys: [Keys](#keys).
3. Set up the realm: [The identity provider](#the-identity-provider).
4. Set the variables and write the seed file, from what steps 1 to 3 made: [Variables](#variables), [The seed file](#the-seed-file).
5. Run the image once as the schema migration command: [The image](#the-image), [Schema migration before each rollout](#schema-migration-before-each-rollout).
6. Start the Controller's instances, and wait for `GET /health/ready` to answer 200: [Readiness and liveness](#readiness-and-liveness).
7. Have the first user nominate Usher's first administrator, and the nominee accept, since every other Management API operation is refused until then: [The identity provider](#the-identity-provider).
8. Register each application and its resources, then confirm with an anonymous exchange: [Registering resources](#registering-resources).

---

## The image

One image runs both commands. Its entrypoint is `/nodejs/bin/node`, and its arguments choose the command.

| Arguments                                    | Command                      |
| -------------------------------------------- | ---------------------------- |
| None, which runs the default, `dist/main.js` | The Controller               |
| `dist/migrate.js`                            | The schema migration command |

Set the arguments alone to choose a command, and leave the entrypoint as it is.

- **Its base is distroless, running Node 26.** It holds no shell, no package manager and no curl.
- **It runs as user and group 65532**, never as root.
- **It listens on the port in `USHER_PORT`**, which has no default. The image declares no port of its own.

---

## Variables

Each command reads its configuration from environment variables once, at start, and checks every one before using any. A refusal lists every rule broken, naming each variable and never its value. The process then ends with exit code 1, before it connects to anything.

| Kind     | Meaning                                                                                                            |
| -------- | ------------------------------------------------------------------------------------------------------------------ |
| Required | It has no default, so leaving it unset is refused.                                                                 |
| Optional | It takes the default shown when unset. Set to an empty value, it is refused, unless its row says what empty means. |
| Secret   | It is required, and it holds a credential.                                                                         |

**Unless its row says otherwise, a variable takes one value on every instance sharing the store.** Two kinds of row say otherwise:

- **Per instance.** `USHER_INSTANCE_NAME` differs on every instance. `USHER_HOST` and `USHER_PORT` are each instance's own listening address.
- **Both commands, alike.** The schema migration command creates the schema in `USHER_DATABASE_SCHEMA` and grants to the runtime role named in `USHER_DATABASE_URL`. The Controller relies on that schema and role, so give both commands these values from one source.

A whole number is written in digits alone, with no sign, decimal point or unit. A comma-separated list has the whitespace around each entry left out, and an empty entry between two commas is refused.

**Remove variables that settings have replaced.** Some values once read from environment variables are now settings. Either command refuses to start while one of those variables is present, even with an empty value, and the refusal names `USHER_SEED_FILE` as the replacement. The settings are under [Settings](#settings).

### Listening

The Controller serves plain HTTP. Terminate TLS in front of it, and limit request rates at that same
proxy.

| Variable                | Kind           | What it is, and its rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ----------------------- | -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `USHER_HOST`            | Required       | **Per instance.** The listening address, such as `0.0.0.0` for every IPv4 interface.                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `USHER_PORT`            | Required       | **Per instance.** The listening port: a whole number from 0 to 65535, where 0 asks for any free port.                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `USHER_TRUSTED_PROXIES` | Optional: none | The proxies trusted to report a client's address in `X-Forwarded-For`, as a comma-separated list of IP addresses and CIDR ranges of either IP version, such as `192.0.2.10, 198.51.100.0/24`. An empty value is none. A request's address is the nearest address in the chain not added by a trusted proxy. A range holding every address of an IP version is refused, since it would let any client name its own address: prefix length 0, or an IPv6 range holding every IPv4 address in its IPv6 form, such as `::ffff:0:0/96`. |

### This instance and its events

| Variable              | Kind           | What it is, and its rule                                                                                                                                                                                                                                                   |
| --------------------- | -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `USHER_INSTANCE_NAME` | Required       | **Per instance.** This instance's name, carried as `data.instance` by every event it records. Give each instance sharing the store its own, such as its host or pod name.                                                                                                  |
| `USHER_REVISION`      | Optional: none | The build the Controller runs, named as `revision` in its `controller.started` line. The image sets it from the `COMMIT` build argument, which also sets its `org.opencontainers.image.revision` label. Informational only: nothing checks it, and no response carries it. |

### The database

| Variable                                     | Kind            | What it is, and its rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| -------------------------------------------- | --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `USHER_DATABASE_URL`                         | Required        | **Both commands, alike.** A `postgres:` or `postgresql:` URL connecting as the runtime role, at the address accepting writes. It must name that role, in its user information or as a `user` parameter. It never carries a password, in either place. Unless it reaches a loopback host or a Unix socket, it must verify the server, as [Verified connections](#verified-connections) says. The schema migration command reads the role's name from it and nothing else.                                                                                                                                                                                                                                         |
| `USHER_DATABASE_PASSWORD`                    | Secret          | The runtime role's password. The Controller alone reads it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `USHER_DATABASE_SCHEMA`                      | Required        | **Both commands, alike.** The schema holding the Controller's tables.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `USHER_DATABASE_ALLOW_UNVERIFIED_CONNECTION` | Optional: false | **Both commands, alike.** `true` or `false`, in any letter case: whether a database connection that leaves the host without verifying the server it reaches is allowed. Left `false`, such a connection is refused, as [Verified connections](#verified-connections) says. Set `true`, every start of either command writes `store.unverifiedConnectionAllowed` at warning, naming this variable.                                                                                                                                                                                                                                                                                                                |
| `USHER_DATABASE_EXCHANGE_CONNECTIONS`        | Optional: 10    | The store connections each instance holds for token exchanges: their own transactions, the confirmation of each application key's first exchange, and the recording of refused channel assertions. A channel assertion is a short-lived statement presented by a Bridge to open the notice stream, signed with a key derived from the Bridge's application key; each is accepted once, across every Controller instance, so one assertion opens at most one stream. Each application's share is these connections divided by the registered applications, rounded down and never below one, so with more applications registered than connections the shares together exceed them. A whole number of at least 1. |
| `USHER_DATABASE_CONTROL_CONNECTIONS`         | Optional: 5     | The store connections each instance holds for everything but token exchanges and readiness: the Management API, the back-channel logout, the notice channel, key reloads, the counts of refusals it records, and the start. A whole number of at least 1.                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `USHER_STORE_TIMEOUT_MILLISECONDS`           | Optional: 5000  | How long the Controller waits on the store for one unit of work, such as a request's statement or transaction, a start, or a readiness probe, before giving up on it. The server also applies it to each of the Controller's sessions, as its statement and idle-in-transaction limits. The default is half a Bridge's default poll deadline, so a poll waiting on a stalled store is answered `503` before the Bridge gives up on it. A whole number from 1 to 2147483647.                                                                                                                                                                                                                                      |

### The schema migration command's own

The Controller never reads these two, so give them to the schema migration command alone.

| Variable                                   | Kind     | What it is, and its rule                                                                                                                              |
| ------------------------------------------ | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `USHER_SCHEMA_MIGRATION_DATABASE_URL`      | Required | A `postgres:` or `postgresql:` URL connecting as the schema migration role, at the address accepting writes, under the rules of `USHER_DATABASE_URL`. |
| `USHER_SCHEMA_MIGRATION_DATABASE_PASSWORD` | Secret   | The schema migration role's password.                                                                                                                 |

### The keys

| Variable                   | Kind   | What it is, and its rule                                                            |
| -------------------------- | ------ | ----------------------------------------------------------------------------------- |
| `USHER_KEY_ENCRYPTION_KEY` | Secret | The key-encryption key, encrypting every stored application key. See [Keys](#keys). |
| `USHER_CURSOR_KEY`         | Secret | The key encrypting every notice stream cursor. See [Keys](#keys).                   |

### The identity provider's configuration

| Variable                              | Kind                              | What it is, and its rule                                                                                                                                                                                                                                            |
| ------------------------------------- | --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `USHER_IDENTITY_PROVIDER_ISSUER`      | Required                          | The realm's issuer, exactly as its tokens carry it in `iss`, such as `https://idp.example.org/realms/platform`. It is an https URL, or an http URL to a loopback host alone (`localhost`, `127.0.0.1` or `[::1]`), and it never carries a password.                 |
| `USHER_SERVICE_ACCOUNT_ROLE`          | Optional: `usher-service-account` | The realm role marking a service account's token, which is refused on every Management API operation, whether or not it also carries the first user's role. It must name a role other than the `realmRole` of the `firstUser` setting, when that setting names one. |
| `USHER_MANAGEMENT_AUDIENCE`           | Required                          | The audience required in every management token's `aud`: the Management API's identifier at the identity provider, such as `usher-management`.                                                                                                                      |
| `USHER_MANAGEMENT_CLIENTS`            | Required                          | The client identifiers that sign in to the Management API, as a comma-separated list. A management token's `azp` must be one of them. An empty value is an empty list, accepting no management token.                                                               |
| `USHER_API_DOCS_CLIENT`               | Optional: none                    | The client used by the API documentation page at `/api-docs` to sign people in, which must be one of `USHER_MANAGEMENT_CLIENTS` exactly. Unset or empty means no page. Its requirements are under [The identity provider](#the-identity-provider).                  |
| `USHER_BACK_CHANNEL_LOGOUT_AUDIENCES` | Required                          | The audiences allowed in a back-channel logout token's `aud`, as a comma-separated list: the platform's client identifiers. An empty value is an empty list.                                                                                                        |

### The directory

The directory is the identity provider's admin API, which the Controller reads to look a person up by email address and to show people's names and addresses in listings. Leaving `USHER_DIRECTORY_URL` unset or empty means no directory.

| Variable                        | Kind                              | What it is, and its rule                                                                                                                                                                                                                                       |
| ------------------------------- | --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `USHER_DIRECTORY_URL`           | Optional: none                    | The identity provider's base URL, whose admin API is read at `<url>/admin/realms/<realm>`, such as `https://idp.example.org`. It is an https URL, or an http URL to a loopback host alone, and it never carries a password. Unset or empty means no directory. |
| `USHER_DIRECTORY_REALM`         | Required with a directory         | The realm people are looked up in. Its token endpoint, `<url>/realms/<realm>/protocol/openid-connect/token`, issues the directory's token.                                                                                                                     |
| `USHER_DIRECTORY_CLIENT_ID`     | Required with a directory         | The client the Controller signs in as through the client credentials grant. Its requirements are under [The identity provider](#the-identity-provider).                                                                                                        |
| `USHER_DIRECTORY_CLIENT_SECRET` | Secret, required with a directory | That client's secret. The Controller alone reads it, and no log line, event or answer shows it.                                                                                                                                                                |

**Four operations name a person by address, and resolve the address through the directory:** creating a grant whose holder is named by address, registering a resource naming an owner by address, removing a submitter, and listing a person's grants. An address resolves to the one account holding it verified, compared in any letter case; a disabled account counts, and an address several accounts hold resolves to no one.

- **With no directory**, each of the four answers `503` `directoryNotConfigured` with no `Retry-After`, since retrying changes nothing. The answer's detail names the rule that addresses cannot be resolved without a configured directory, the four variables that configure one, and what to send instead:

    | Operation                 | Send instead                           |
    | ------------------------- | -------------------------------------- |
    | Creating a grant          | The holder by subject                  |
    | Registering a resource    | The owner by subject                   |
    | Removing a submitter      | A revocation of their grant, by its id |
    | Listing a person's grants | A listing of a resource's grants       |

    Its event records `failed` at `warning`: a configuration fault, not something broken.

- **With a directory that cannot answer**, each answers `503` `directoryUnavailable`, its detail saying to try again. The instance writes a `directory.unavailable` line at error naming the cause, never a URL, a host or the secret, and the operation's event records `failed` at error. A lookup gets no answer when the directory refuses the connection, gives no answer within 5 seconds, answers with a status other than the one expected or with more than 256 KiB, or still refuses the Controller's credential after one fresh token.

**An address held by no single account receives an invitation in place of a grant.** Creating a grant by address, when no account holds the address verified, whether none does, the one that does has not verified it, or several do, writes an invitation promising the grants. A counted owner is answered `202` alike whether or not an account holds the address, and whether or not that account already holds the grant, so nothing tells an owner whether an address has an account. A platform administrator is answered `201` with the grants when an account holds the address, and `202` when none does. An account holding that address, verified, claims the invitation through `POST /admin/invitations/{invitationId}/claims` within seven days, and the invitation lapses after that. It binds to that account alone, so a person whose account holds another address gets nothing from it, and the sharer invites them again at their account's address. The invitee hears of the invitation from the person sharing until notifications exist, and finds it through `GET /admin/me/invitations`. The address is stored only on a pending invitation: the retention sweep erases it once the invitation has lapsed or been withdrawn.

**A claim trusts the identity provider's flag that an account's address is verified, so the realm must clear that flag whenever a person changes the address of their account.** Otherwise anyone could set an invited address on their own account, and claim the invitation. An administrator who changes a person's address, in the admin console or through the admin API, switches Email verified off unless the new address has been verified some other way, since claiming an invitation trusts that flag.

**Claiming an invitation and listing one's own read the signed-in person's own account through the directory**, for its address and whether it is verified, never from the access token's claims. With no directory, both answer `503` `directoryNotConfigured`. With a directory that cannot answer, both answer `503` `directoryUnavailable`.

**Keep people's email addresses out of proxy logs.** To look a person up, the Controller asks Keycloak for the account holding an email address, and Keycloak's user search takes that address in the URL, as `?email=`. A proxy or load balancer between the Controller and Keycloak that logs full URLs therefore writes people's addresses to its log. Avoid that in one of two ways:

- Point `USHER_DIRECTORY_URL` at Keycloak itself, such as its service inside your cluster, so no proxy sits in between. The URL must still be https, so Keycloak has to serve https at that address. If that certificate comes from a certificate authority of your own, give the Controller the authority's certificate through Node's `NODE_EXTRA_CA_CERTS`, which Node reads once at start, so a restart picks up a change.
- Configure that proxy's access log to leave out query strings.

**The grant and resource listings read each person they show through the directory too**, at most eight lookups at once: a holder's address, and a granter's or a revoker's given and family names where the listing names people by name. A person holding neither name, or one the directory no longer holds, is named "a data steward", and a holder the directory no longer holds is shown as holding no account.

- **With no directory**, every listing still answers: each name is "a data steward", no address is shown, and every holder counts as holding an account.
- **With a directory that cannot answer**, a listing that would show a name or an address answers `503` `directoryUnavailable`, its detail saying to try again, and the instance writes the `directory.unavailable` line. A listing showing neither, such as an empty page or an owner's listing of resources, answers as usual whether or not the directory can answer.

The Controller starts whether or not the directory answers, even if it refuses the Controller's credential, and asks it nothing until an operation naming an address, or a listing showing a person, needs it.

---

## Keys

`USHER_KEY_ENCRYPTION_KEY` and `USHER_CURSOR_KEY` are each 32 random bytes, written as 43 characters of unpadded base64url in canonical form. Whitespace around a key is left out, and any other form is refused. Either of these commands makes one:

```sh
openssl rand -base64 32 | tr '+/' '-_' | tr -d '=\n'
```

```sh
node --eval "process.stdout.write(require('node:crypto').randomBytes(32).toString('base64url'))"
```

The same commands make passwords needing no quoting in a shell or an environment file.

- **The key-encryption key encrypts every stored application key.** The store's first start records a fingerprint derived from it, and a later start under any other key is refused. Every instance uses the same key, and without it no stored application key can be read.
- **The cursor key encrypts the cursors handed to Bridges reading the notice stream.** Every instance uses the same key, since any instance may answer a Bridge's next poll.

---

## The seed file

The seed file is a JSON object that seeds an instance's settings into a store holding none. It holds no secrets: a credential stays in the Controller's environment, as [Variables](#variables) describes.

The schema migration command reads it on every run, from the path in `USHER_SEED_FILE`. The default path is `./seed.json`, relative to the command's working directory, which is `/app/seed.json` in the image. Mount the file at that path, or set the variable to the path where it is.

What a problem with the file does depends on the run:

| Problem with the file                                                                         | First run                         | Later run                                                        |
| --------------------------------------------------------------------------------------------- | --------------------------------- | ---------------------------------------------------------------- |
| No file at the path                                                                           | Refused                           | Nothing written about it                                         |
| It cannot be read                                                                             | Refused                           | Warns with the system's reason; run succeeds, settings unchanged |
| Not one JSON object, a member named twice in one object, or a `__proto__` member at any depth | Refused, naming `USHER_SEED_FILE` | Warns, naming the rule broken; run succeeds, settings unchanged  |

Neither warning shows the file's content.

| Member                         | Required                                          | What it gives                                                                                                                                 |
| ------------------------------ | ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `issuer`                       | Yes, on a first run                               | Usher's own issuer: the `iss` of every Usher token                                                                                            |
| `eventSource`                  | Yes, on a first run                               | The CloudEvents `source` carried by every event, naming the deployment, such as `https://usher.example.org/controller`                        |
| `firstUser`                    | No, default `{ "realmRole": "usher-first-user" }` | Exactly one of `realmRole`, a realm role's name, or `subject`, a person's `sub` at the identity provider. Naming both, or neither, is refused |
| Any other [setting](#settings) | No                                                | A first value for that setting. Omitted, it takes its default                                                                                 |

`issuer`, `eventSource`, `firstUser` and `stepUpLevel` are fixed after the first run, whatever the file later says.

An example for an install that relays sign-outs:

```json
{
  "backChannelLogout": true,
  "eventSource": "https://usher.example.org/controller",
  "firstUser": {
    "realmRole": "usher-first-user"
  },
  "issuer": "https://usher.example.org"
}
```

An install that cannot relay sign-outs writes `"backChannelLogout": false` in place of `true`, as [Sign-outs](#sign-outs) describes.

**The first run** validates the whole file, seeds every setting with the file's value where it gives one and the default otherwise, and records one `settings.seeding` event as the system, naming every seeded setting, `firstUser` included. It writes `settings.seedFileRead` at info, with the path. A first run with no file at the path is refused, naming `USHER_SEED_FILE`, after it writes `settings.seedFileMissing` at error, with the path and the variable. A file lacking `issuer` or `eventSource`, or breaking any other rule, is refused, naming `USHER_SEED_FILE`.

**A later run** that finds settings in the store compares the file with the members the first run seeded, and changes nothing. It writes `settings.seedFileUnchanged` at info when they match. When they differ, it writes `settings.seedFileChanged` at warning, naming each top-level key the file added, changed or removed, and never a value. A later run with no file at the path writes nothing about it. A migration of the release that adds a setting stores that setting's default, which the file's value for it never replaces, and the run records one `settings.seeding` event naming it, with `seededFrom` set to `migration`.

**Editing the file after the first run changes no setting.** Changes go through the Controller, as [Changing a setting](#changing-a-setting) describes. A wrong `firstUser` on a fresh install is fixed by rebuilding that install, since only the first run seeds it.

---

## Settings

Usher's own values are settings: the grant rules, the token and retention durations, the notice channel's limits, and whether sign-outs are relayed. Each instance keeps its settings in its store, each with a default, and reads them from there, so every instance acts on the same values. The seed file may give a first value for any of them. A value from elsewhere, such as a secret or the identity provider's identifiers, is configuration in the environment, as [Variables](#variables) describes.

The Controller reads every setting from the store at its start, and refuses to start when one is missing or invalid, naming the setting and its rule, never its value.

The notice retention floor, named by two of these settings, is how long every notice is kept at least: `tokenLifetimeSeconds` plus `retentionGraceSeconds` plus `retentionMarginSeconds`, so no notice is deleted while a Bridge may still act on it. Only a migration run or a change to one of those three settings sets it; the Controller's database role may read it but never write it.

| Setting                             | Default                                         | What it is, and its rule                                                                                                                                                                                                                                                                                                                                                                                      |
| ----------------------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `grantRules`                        | see [Grant rules](#grant-rules)                 | The record actions conferred on everyone, and on every signed-in principal, on the categories each names, by access level                                                                                                                                                                                                                                                                                     |
| `signInTokenMaximumLifetimeSeconds` | 300                                             | The longest lifetime of a sign-in or management token accepted, in seconds: a whole number of at least 1                                                                                                                                                                                                                                                                                                      |
| `tokenLifetimeSeconds`              | 300                                             | How long an Usher token lives, in seconds: a whole number of at least 1                                                                                                                                                                                                                                                                                                                                       |
| `retentionGraceSeconds`             | 60                                              | The grace period counted by the notice retention floor beyond the token lifetime, in seconds: a whole number of at least 0                                                                                                                                                                                                                                                                                    |
| `retentionMarginSeconds`            | 30                                              | The margin the notice retention floor adds beyond the token lifetime and the grace period, in seconds: a whole number of at least 0                                                                                                                                                                                                                                                                           |
| `selfGrantMaximumLifetimeSeconds`   | 86400                                           | The bound, in seconds, on three lifetimes: a self-grant's, counted from the instant it is asked for; an owner's extension or widening of a grant they hold, counted from the change; and a request on a resource with no counted owner, counted from the request. A counted owner is a person holding a live owner grant on the resource, accepted by their latest answer to it. A whole number of at least 1 |
| `stepUpLevel`                       | confirmation                                    | The `acr` carried by a sign-in at the identity provider's step-up level, compared exactly. A self-grant granted at once, and an owner extending or widening a grant they hold, need such a sign-in within `stepUpWindowSeconds`. Printable ASCII with no space, double quote or backslash, and never an ordinary sign-in's level, `0`, `1` or `signin`. Fixed after the first run                             |
| `stepUpWindowSeconds`               | 300                                             | How long a step-up counts after its sign-in, in seconds, each edge widened by 30 seconds of clock tolerance: a whole number from 1 to 3600                                                                                                                                                                                                                                                                    |
| `grantRateThreshold`                | `{ "operationCount": 10, "windowSeconds": 60 }` | When one actor's grant writes are reported as too many: a JSON object holding `operationCount`, a whole number of at least 1, and `windowSeconds`, a whole number from 1 to 2147483647, and no other member. More than `operationCount` writes by one actor within the last `windowSeconds` records `grant.rateExceeded`.                                                                                     |
| `heartbeatMilliseconds`             | 10000                                           | How long an open notice stream may stay silent before a heartbeat: a whole number from 1 to 2147483647                                                                                                                                                                                                                                                                                                        |
| `noticePageLimit`                   | 500                                             | The most notices carried by one poll answer before it names a next page: a whole number of at least 1                                                                                                                                                                                                                                                                                                         |
| `noticeRereadMilliseconds`          | 2000                                            | How often each instance reads the notice stream and the settings again when nothing has woken it: a whole number from 1 to 2147483647                                                                                                                                                                                                                                                                         |
| `streamLimitPerAudience`            | 64                                              | How many push streams one audience may hold open on one instance: a whole number of at least 1                                                                                                                                                                                                                                                                                                                |
| `streamMaximumLifetimeSeconds`      | 900                                             | How long a notice stream stays open at most, in seconds: a whole number from 60 to 2147483                                                                                                                                                                                                                                                                                                                    |
| `streamQueueLimit`                  | 1000                                            | The most notices queued for one stream before the stream is closed for a reader that stopped reading: a whole number of at least 1                                                                                                                                                                                                                                                                            |
| `grantAutoAccept`                   | `false`                                         | Whether a grant is accepted as it is created, its holder's acceptance recorded with it: `true` or `false`                                                                                                                                                                                                                                                                                                     |
| `submitterCategory`                 | none                                            | The record category a `submitter` grant naming none takes: a global category the instance has registered, never `global.unmarked`. While it is unset, a `submitter` grant names its category, and an import writing `submitter` grants is refused                                                                                                                                                             |
| `externalIdMaximumLength`           | 128                                             | The longest externalId a registration or the EGO import accepts, counting each character once: a whole number from 1 to 128. Lowering it below an externalId a resource holds, a retired one included, is refused                                                                                                                                                                                             |
| `backChannelLogout`                 | `true`                                          | Whether sign-outs are relayed, as [Sign-outs](#sign-outs) describes                                                                                                                                                                                                                                                                                                                                           |
| `issuer`                            | none                                            | Usher's own issuer, from the seed file. Fixed after the first run                                                                                                                                                                                                                                                                                                                                             |
| `eventSource`                       | none                                            | The CloudEvents `source` of every event, from the seed file. Fixed after the first run                                                                                                                                                                                                                                                                                                                        |
| `firstUser`                         | `{ "realmRole": "usher-first-user" }`           | The first user, from the seed file. Fixed after the first run                                                                                                                                                                                                                                                                                                                                                 |

A platform administrator's self-grant is a request, decided by an owner of the resource or by another platform administrator, never by the administrator who asked. A platform administrator who is an owner of the resource is granted at once, as any owner is. The only live administrator, on a resource with no counted owner, is granted at once too, since nobody else could approve it, and the audit event marks it `soleAdministrator: true`. A live administrator is one who has accepted their nomination and is neither removed nor revoked, so a pending nomination does not count as another administrator.

**On a resource with no counted owner, an administrator's grant of any role but `submitter` or `owner` is a request too**, made for the person it names.

- Another platform administrator decides it, or an owner, if the resource gains one before the request expires.
- Its expiry is required, and must fall within `selfGrantMaximumLifetimeSeconds` of the request.
- The request lapses at its expiry.

**The grant rate reports and never blocks.** Grant writes are counted per actor, a person or a service account, across every instance sharing the store.

- **What counts:** a creation, an answer, a change, a revocation, a self-grant or its request, a request's decision and a submitter's removal, refused and failed ones included. A creation naming several categories counts once for each grant or request it writes, so a call cannot hide many writes from the count. A listing never counts.
- **Crossing the threshold:** when one actor's writes within the last `windowSeconds` go above `operationCount`, the write that crosses the threshold completes as any other write does, and records `grant.rateExceeded` at warning, naming the actor, the count and the window. Later writes record nothing more until the count has fallen back to `operationCount` and crosses it again.
- **How long a count is kept:** in the database, until two spans have passed: the window in force when it was counted, then the Controller's clock tolerance of 30 seconds. The retention sweep then deletes it.
- **Changing the threshold:** `grantRateThreshold` is read live, so a change through `PATCH /admin/settings` applies to the next write counted. A raised `windowSeconds` counts only the writes still kept, so the count covers the whole new window once that much time has passed since the change.

### Changing a setting

- `PATCH /admin/settings` takes any subset of the changeable settings, validates them together, and applies them in one transaction, all or nothing. It refuses an unknown name, a fixed setting, and `grantRules`. Each change is recorded as one `settings.change`, its admin as the actor, carrying each `name`, `value` and `previousValue`. Its severity is `critical` when a change names `grantAutoAccept`, `submitterCategory`, `backChannelLogout`, `signInTokenMaximumLifetimeSeconds`, `tokenLifetimeSeconds`, `retentionGraceSeconds`, `retentionMarginSeconds`, `selfGrantMaximumLifetimeSeconds` or `stepUpWindowSeconds`, and `warning` otherwise.
- A lowered `signInTokenMaximumLifetimeSeconds` applies to tokens already issued, so a live session whose token is now older than the new maximum is refused at its next exchange or Management API call; a raised one applies only to tokens issued after the change. It refuses a `signInTokenMaximumLifetimeSeconds` that the calling admin's own token would fail under, since that would lock the admin out. It refuses `backChannelLogout: true` while `USHER_BACK_CHANNEL_LOGOUT_AUDIENCES` is empty.
- `GET /admin/settings` reads every setting, the fixed ones included. `GET /admin/settings/grant-rules` reads the grant rules, and `PUT /admin/settings/grant-rules` replaces the whole list. A replacement is recorded as `grantRules.change` at `critical`, carrying `grantRules` and `previousGrantRules`, and sends the baseline notice to every Bridge.
- Only platform administrators may call these, as with the rest of the Management API.
- A change reaches every instance within one `noticeRereadMilliseconds`. The grant rules are read by each exchange, so they apply to the next exchange on every instance.
- A lowered retention setting takes effect at once. A Bridge whose cursor is trimmed past the new floor is answered `410` and resets, so no notice is missed.

### Grant rules

The grant rules are a list of entries. Each names who it is for and what it reaches:

- `to`: `everyone`, which includes the anonymous visitor, or `signedIn`.
- `resources`: a list of items, each with an `accessLevel` (the resource's base tier), `open` or `registered`, and its `categories`.
- `categories`: a list of items, each with a `name`, a global category the instance has registered, and `actions`, a list drawn from `count`, `view` and `export`. A name is matched in any letter case and stored in its registered spelling. `global.unmarked`, the records selected by no category, is never named.

A grant rule grants its actions on the records of the category it names, on each resource at its access level, as a grant does. Every plural key holds a list, even one with a single entry or none. A duplicate entry, an unknown key, and a single value where a list belongs are refused, and a category the instance has not registered is refused with `422` `unregisteredRuleCategory`.

An instance typically uses two categories:

- one for the records it shares with everyone, which the `everyone` rule grants on open resources;
- one for the records it shares with anyone signed in, which the `signedIn` rule grants, together with the first, on open and registered resources.

The default is no rule, so a new instance shares nothing until it writes its rules. Register the categories they name first, mapped in every catalogue as [Global categories](#global-categories) describes, then write the rules with `PUT /admin/settings/grant-rules`. A seed file's grant rules may not name a category, since a first run has registered none; a first run refuses a file whose rules name one.

The API validates a change before it is stored, so only a row edited outside the API can break the rules, as the next section describes.

### A stored setting that breaks its rule

A row edited outside the API can break its rule. Each instance then keeps the last valid value of that setting, and writes `settings.storedInvalid` at error on each reread while the row stays invalid. The line names the setting and its rule, never its value. Readiness stays ready.

Grant rules are the exception. An invalid stored grant rule makes readiness unready with the cause `storedSettingsInvalid`, and each exchange is answered `503` with the problem code `storedSettingsInvalid`, issuing nothing. A start refuses an invalid or missing row. A failed read of the settings is written as `settings.readFailed` at error, by its failure's code.

To recover, correct the row to a value its rule accepts. The next reread takes it, and for the grant rules the next exchange does, and the lines stop.

### Sign-outs

`backChannelLogout` is `true` by default, so sign-outs are relayed: the identity provider posts each logout token to the Controller, and the audiences the Controller accepts in it are those in `USHER_BACK_CHANNEL_LOGOUT_AUDIENCES`, the platform's client identifiers. With relaying on and that list empty, the Controller refuses to start, naming the setting and the variable.

A logout token issued longer ago than `signInTokenMaximumLifetimeSeconds` is refused as `issuedLongAgo`. A relayed sign-out is kept only that long, since no sign-in token it concerns lives longer, so the age limit is what stops an old logout token from being replayed once its record is gone.

An install that cannot relay sets `false`. Each start then writes a warning, and the back-channel logout route refuses every logout token before verifying it, with the reason `backChannelLogoutOff`, answered `400` `logoutTokenRefused` and recorded as `logoutToken.refusal`. The audience list is then ignored.

To take access away from one person, or from everyone at once, follow the standard operating procedures (SOPs) [Revoking and lifting a person](sops/revoking-and-lifting-a-person.md) and [Signing everyone out](sops/signing-everyone-out.md). Where the identity provider's signing key may be compromised, follow [Responding to a compromised signing key](sops/identity-provider-key-compromise.md).

---

## PostgreSQL

- **PostgreSQL 15 or later.** Its schema needs 15, and the Controller is tested against 15 and 18. The schema migration command refuses an older server before writing anything, naming `USHER_SCHEMA_MIGRATION_DATABASE_URL`.
- **The address accepting writes.** Point both database URLs at the primary, never at a read replica or a standby. An instance with a role allowed to write reports itself unready, with the cause `readOnly`, while its store answers as read-only.

### Connections and poolers

1. The Controller sends `statement_timeout` and `idle_in_transaction_session_timeout` as startup parameters on every connection, each set to `USHER_STORE_TIMEOUT_MILLISECONDS`.
2. Those limits are what end a statement or transaction the Controller has given up on, since the server goes on running it after its client has gone.
3. At each start, the Controller reads both limits back from the server, on a connection of each of its pools. It refuses to start, naming `USHER_DATABASE_URL`, when either is missing or differs.
4. So connect directly, or through a pooler that keeps each of the Controller's connections on one server session carrying both limits. Two kinds of pooler do not:
    - a pooler in transaction mode, which hands each transaction whichever server session is free;
    - a pooler in any mode that refuses or drops startup parameters it does not track, which fails the check at start.

The schema migration command holds a session-level lock for its whole run, so it too needs one server session throughout: connect it directly, or through a pooler in session mode.

**Each instance holds at most as many connections as `USHER_DATABASE_EXCHANGE_CONNECTIONS` plus `USHER_DATABASE_CONTROL_CONNECTIONS` plus one**, the last for its readiness probe alone: 16 at the defaults. The connections the database must take at once are:

- that sum, times the most instances that can run at once: the replicas, plus those a rolling update starts before it stops old ones (its surge);
- plus the schema migration command's own connection while it runs.

Keep that total at most the database's `max_connections`, less the connections it keeps reserved and those its other clients hold. Through a pooler, each instance's sum counts against the pooler's limit on client connections, and the pooler's own connections to the database count against `max_connections`.

For example, 3 replicas with a surge of 1, at the defaults, hold at most 4 × 16 = 64 connections, and a schema migration run adds 1, for 65. A database whose `max_connections` is 100, with 3 reserved and 10 held by other clients, leaves 87, so it takes them.

### Verified connections

**A database connection that leaves the host verifies the server it reaches, or the command refuses to start.** Each command judges its own URL, `USHER_DATABASE_URL` for the Controller and `USHER_SCHEMA_MIGRATION_DATABASE_URL` for the schema migration command, as the driver will connect with it:

- **A loopback host or a Unix socket is exempt.** `127.0.0.1`, `::1` and `localhost` are loopback hosts, and a host written as an absolute path, such as `/var/run/postgresql`, is a Unix socket. The host judged is the one the driver connects to: a `host` parameter takes the place of the URL's hostname, so a loopback hostname beside a `host` parameter naming another host is judged as that other host.
- **Any other host needs `sslmode=verify-full`, or `sslmode=verify-ca` with `sslrootcert`.** `sslrootcert` names a file holding one or more CA certificates. Every other `sslmode` is refused, `require` included.
- **A CA file in `sslrootcert` that cannot be read refuses the start**, wherever the URL connects.

What each `sslmode` value does:

| `sslmode`                                                         | Accepted                                                    | What it checks                                                                                                                                                        |
| ----------------------------------------------------------------- | ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `verify-full`                                                     | Yes                                                         | The server's certificate chains to a trusted CA and names the host connected to. Without `sslrootcert`, it trusts the public CA certificates Node.js holds            |
| `verify-ca`                                                       | Only with `sslrootcert` naming the deployment's own CA file | The driver treats it as `verify-full` unless the URL sets `uselibpqcompat=true`; only with that setting does it check the certificate chain alone                     |
| `require`                                                         | No                                                          | The driver treats it as `verify-full` while the URL leaves `uselibpqcompat` unset, and as encryption with no verification once it is set, so it is refused as written |
| `prefer`, `allow`, `disable`, `no-verify`, or no `sslmode` at all | No                                                          |                                                                                                                                                                       |

Each refusal names the variable and the rule broken, never the URL.

**The Controller reads the CA file again as each new connection opens**, so a CA certificate reissued, or a second CA added to the file beside the first, is taken by the next connection with no restart. A connection already open is unaffected. A change to the file is written once, as `store.caFileChanged` at warning. While the file cannot be read, the Controller trusts no CA at all, so every new connection fails, and it writes `store.caFileUnreadable` at error, naming the failure's code, once each time the file becomes unreadable. Neither line names the file or its contents. The schema migration command runs once per rollout, so it reads its CA file once, at its start.

**`USHER_DATABASE_ALLOW_UNVERIFIED_CONNECTION` set to `true` lifts the requirement** for whichever command reads it, and every start of that command then writes `store.unverifiedConnectionAllowed` at warning, naming the variable. It suits a connection crossing no network but one machine's own, such as a local development stack, where the database serves no TLS.

### The two database roles

| Role                  | Holds                                                                   | Used by                            | Its password                                                            |
| --------------------- | ----------------------------------------------------------------------- | ---------------------------------- | ----------------------------------------------------------------------- |
| Schema migration role | Ownership of the database, the Controller's schema and everything in it | The schema migration command alone | `USHER_SCHEMA_MIGRATION_DATABASE_PASSWORD`, given to that command alone |
| Runtime role          | What the migrations and the schema migration command grant it           | Every Controller instance          | `USHER_DATABASE_PASSWORD`                                               |

**The runtime role is a separate login role: neither the schema migration role, nor a member of it, nor a superuser.** The schema migration command refuses a runtime role breaking that rule, or one not yet created, before writing anything. The split is what protects the store from a compromised Controller: it can read and write policy, which it must, but it cannot widen its own privileges or drop the audit log.

Create both roles and the database once, before the first run, as a role allowed to create roles and databases. The names here are examples:

```sql
CREATE ROLE usher_migration LOGIN;
CREATE ROLE usher_controller LOGIN;
CREATE DATABASE usher OWNER usher_migration;
```

Then set each password from psql, with `\password usher_migration` and `\password usher_controller`. The `\password` command hashes the password before sending it, so the server never receives it in plain text. The two URLs then name each role and the database:

```sh
USHER_SCHEMA_MIGRATION_DATABASE_URL=postgres://usher_migration@db.example.org:5432/usher?sslmode=verify-full
USHER_DATABASE_URL=postgres://usher_controller@db.example.org:5432/usher?sslmode=verify-full
```

- **The schema migration command creates the schema** in `USHER_DATABASE_SCHEMA` on its first run. A schema created beforehand must be owned by the schema migration role, or the command refuses it.
- **The runtime role connects through the `CONNECT` privilege**, which every role holds on a database by default. The migrations grant nothing on the database itself, so where that default has been revoked, grant `CONNECT` on the database to the runtime role.
- **The runtime role may not create in any schema, `public` included.** PostgreSQL 15 and later give `PUBLIC` no `CREATE` on the `public` schema, but a database upgraded from an earlier version keeps its earlier privileges. There, run `REVOKE CREATE ON SCHEMA public FROM PUBLIC;`.

### What the Controller refuses in its role

At each start, before anything listens, the Controller reads every privilege held by its role: directly, through a role it inherits from, or through `PUBLIC`. It refuses to start, naming `USHER_DATABASE_URL`, when the role holds any of these:

- a role attribute beyond logging in: `SUPERUSER`, `CREATEROLE`, `CREATEDB`, `REPLICATION` or `BYPASSRLS`;
- membership in `pg_write_all_data`, `pg_execute_server_program`, `pg_read_server_files` or `pg_write_server_files`;
- `CREATE` on the database, or on any of its schemas;
- ownership of the Controller's schema or of anything in it, or the right to grant on any of them;
- `TRUNCATE` or `TRIGGER` on any table in the schema;
- any write beyond what the migrations grant, `INSERT` included, on an append-only table: `administrator_removals`, `audit_log`, `change_records`, `grant_decisions`, `key_fingerprints`, `nomination_declines`, `nomination_revocations`, `nominations` or `notices`.

It also refuses a role allowed to write some table but not to insert into `audit_log`, since a change could then go unrecorded. A missing schema, or one unusable by the role, is refused naming `USHER_DATABASE_SCHEMA`. So is a schema holding no record of applied migrations, `schema_migrations`, or one whose record the role may not read: run the schema migration command, which creates the record and grants the runtime role reading it.

**Any other grant beyond the release's is tolerated, and logged.** Examples are membership in `pg_read_all_data`, `UPDATE` on a column never updated by the release, and `EXECUTE` on another function in the schema. Once the start commits, each one is written at warning as `store.grantBeyondUse`, with its `privilege`, its `object` and, for a grant on one column, its `column`. That tolerance lets an instance of one release keep running after the next release's migration grants more.

---

## Schema migration before each rollout

**Run the image once with the arguments `dist/migrate.js`, as a one-shot job, before each rollout of the Controller, and roll out only once it has succeeded.** It reads these variables. Give the Controller's instances neither of the first two.

| Variable                                     | What the command takes from it                                                                                                                                |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `USHER_SCHEMA_MIGRATION_DATABASE_URL`        | Its connection, as the schema migration role                                                                                                                  |
| `USHER_SCHEMA_MIGRATION_DATABASE_PASSWORD`   | That role's password                                                                                                                                          |
| `USHER_DATABASE_URL`                         | The runtime role's name alone. The command never reads `USHER_DATABASE_PASSWORD`, so leave it out of the job.                                                 |
| `USHER_DATABASE_SCHEMA`                      | The schema it creates and migrates                                                                                                                            |
| `USHER_DATABASE_ALLOW_UNVERIFIED_CONNECTION` | Whether its own connection may leave the host without verifying the server, as for the Controller                                                             |
| `USHER_SEED_FILE`                            | The seed file's path, read on every run: seeding the settings on a first run, comparing the file on a later one, as [The seed file](#the-seed-file) describes |

A run goes through these steps, and every refusal comes before anything is written:

1. It connects, and gives up after 30 seconds, refusing and naming `USHER_SCHEMA_MIGRATION_DATABASE_URL`.
2. It refuses a server older than PostgreSQL 15.
3. It takes a lock held for its whole session, so two runs at once on one database apply each migration once.
4. It refuses a runtime role that does not exist or could act as the schema's owner, and a schema owned by another role.
5. It refuses a database whose record departs from this release's migrations: a migration it does not hold, one changed since it was applied, or one missing below an applied one.
6. It creates the record of applied migrations, `schema_migrations`, when the schema has none, and grants the runtime role reading it.
7. It applies each pending migration in a transaction of its own, which records it.
8. On a first run, it seeds the settings from the seed file; on a later run, it compares the file and changes nothing, as [The seed file](#the-seed-file) and [Settings](#settings) describe.

| Outcome                          | What it writes                                                                                                                                                                                        | Exit code                           |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| Success                          | One line at info on standard output, with the message `schemaMigrations.applied`, `applied` naming each migration it applied, and `settingsSeeded`, which is true on the run that seeded the settings | 0                                   |
| Refusal or failure               | One fatal line on standard error, as [Logs](#logs) describes                                                                                                                                          | 1                                   |
| Stopped by `SIGTERM` or `SIGINT` | One fatal line on standard error, saying the run was stopped                                                                                                                                          | 143 for `SIGTERM`, 130 for `SIGINT` |

**To check a run and the rollout after it:**

1. The run exits 0 and writes one `schemaMigrations.applied` line, whose `applied` lists the release's migrations the database did not yet hold, or nothing on a database already current.
2. After the rollout, the Controller reports itself ready, which confirms its database records no migration this release does not know.
3. A Controller that does not become ready says why in its `schema.migrationUnknown` line or its readiness cause, as [Readiness and liveness](#readiness-and-liveness) describes.

- **A run on a current database applies nothing**, so `applied` is an empty list. It may change only the runtime role's reading of `schema_migrations` where that was revoked. Settings change through the Controller, so no run is needed to change one.
- **A failed migration leaves none of itself applied**, and every migration before it stays applied. Run the command again to apply the rest.
- **Connecting is bounded at 30 seconds, but statements are not**, since a migration's changes to the schema may run long. Give the job a deadline of your platform's own, such as a Kubernetes Job's `activeDeadlineSeconds`, so a run that stops making progress cannot hold a rollout indefinitely.
- **A stop rolls back the migration in flight.** The first `SIGTERM` or `SIGINT` ends the run's connection, and every migration committed before it stays applied. A second signal ends the process at once. The run's session checks every second that its client is still connected, so even a process ended outright has its session ended by the server within about a second, rolling back and releasing the lock.
- **Migrations only move forward.** Rolling back the Controller's image does not roll back the schema. A newer release may record restrictions, such as sign-outs or suspensions, in tables an older release never reads, so an older release cannot vouch for a database a newer release has migrated.
- **A rollback runs only to a release that knows every applied migration.** The Controller refuses to start, and reports itself unready, while its database records a migration its release does not know, including one changed since it was applied. A release refused this way is fixed forward: deploy a release that knows every applied migration. A rollback to a release holding the same migrations is unaffected, and its schema migration run applies nothing.
- **Upgrade to a release that first applies `0027_resource_details` by replacing every instance at once, never by a rolling update.** That migration renames the tables holding resources' details, so any earlier instance still serving after it runs fails every operation that reads a resource.
    1. Take a backup of the database.
    2. Stop every instance of the earlier release.
    3. Run the schema migration command.
    4. Start the new release's instances.

    Rolling back to a release before that migration needs the backup restored, since no earlier release reads the renamed tables.

- **A rollout applying a migration takes the previous release's instances out of rotation.** Once the schema migration run applies a migration, each instance of the previous release reports itself unready, with the cause `migrationUnknown`, until it is replaced, so no instance is ready from then until the new release's first one is. A rollout applying no migration leaves them ready.

A Controller started before any migration run is refused, naming `USHER_DATABASE_SCHEMA`. So is a Controller whose database records a migration its release does not know: the refusal names each such migration, and says of each one held by the release that its checksum differs, but never shows a checksum. Before it is refused, the start writes those migrations as `schema.migrationUnknown` at error, with `refused` set to `start`, as [Readiness and liveness](#readiness-and-liveness) describes.

---

## The identity provider

The Controller trusts one realm of one identity provider. Its requirements, in Keycloak's terms:

- **Discovery at the issuer.** The discovery document, at the issuer followed by `/.well-known/openid-configuration`, answers 200 without a redirect, since the Controller follows none. It names the issuer exactly as `USHER_IDENTITY_PROVIDER_ISSUER` does, and a `jwks_uri` over https, or over http to a loopback host.
- **Tokens signed with an asymmetric algorithm**: RS256, RS384, RS512, PS256, PS384, PS512, ES256, ES384 or ES512. The Controller accepts no symmetric algorithm.
- **Bearer access tokens from every client.** Every client sending tokens to an ushered application or to the Management API sends bearer access tokens, never a token bound to a key held by the client (DPoP), since the Controller is handed the token alone and cannot check the client's proof of possession.
- **A subject, an audience and an issue time in every access token.** Every access token sent to an ushered application is a full one carrying a subject (`sub`), an audience (`aud`) naming the application's id as registered with Usher, added as the management UI client's audience is below, and the time it was issued (`iat`), never a reduced form leaving them out (Keycloak's lightweight access token, for one), since the Controller refuses a token missing any of them.
- **Access tokens living no longer than the `signInTokenMaximumLifetimeSeconds` setting.** For every client sending tokens to an ushered application or to the Management API, the access token lifespan, the realm's or the client's own where it sets one, is at most that many seconds, since the Controller refuses a token living longer.
- **The first user.** The `firstUser` setting names either a realm role, carried in each access token's `realm_access.roles`, or one person by subject: the `sub` claim, which in Keycloak is the user's ID in the realm. The first user nominates Usher's first administrator, as [The first administrator](#the-first-administrator) describes, and confers nothing once an administrator has accepted, whoever it is. Usher keeps its own list of administrators and reads it on every Management API request, so no realm role makes an administrator. Where the first user is a realm role, whoever may assign the realm's roles can give it to anyone, themselves included, and so nominate; in Keycloak, `manage-users` is enough. Give the role to one person, or name one person's subject, and have the first administrator accept soon after the Controller first starts.
- **A client for the Management API.** Its access tokens carry the audience in `USHER_MANAGEMENT_AUDIENCE` in their `aud`, which in Keycloak takes an audience mapper. Its client id is listed in `USHER_MANAGEMENT_CLIENTS`, since the Controller checks each management token's `azp` against that list. That client signs people in through the authorization code flow with PKCE, as a public client. Every management token carries `sub`, `exp` and `iat`.
- **A client exchanging a person's token**, where a service reaches an ushered application for a person through OAuth 2.0 Token Exchange (RFC 8693), as an MCP server calling a search server does. It is a confidential client with Keycloak's Standard token exchange enabled. The person's sign-in client names it in its access tokens' `aud`, which in Keycloak takes an audience mapper, since Keycloak exchanges only a token naming the exchanging client. Each ushered application called by the exchanging client gets a client scope of its own, holding one audience mapper whose included custom audience is the application's id as registered with Usher. That scope is assigned to the exchanging client as optional, never default. Each exchange names in `scope` the scope of the application about to be called, so the exchanged token names no other ushered application; an exchange naming none gets a token refused by every ushered application. Keycloak's `audience` parameter cannot do this, since it accepts only a Keycloak client's id. The exchanged token keeps the person's session, its `sid`, so a back-channel sign-out of that session covers it. The exchanging client's "Allow refresh token in Standard Token Exchange" stays at No, so an exchange returns no refresh token. Keycloak is 26.8.2 or later, and the exchanging client's "Allow exchange token expiration after subject token expiration", under its OpenID Connect compatibility modes, stays off, so the exchanged token expires no later than the person's; `signInTokenMaximumLifetimeSeconds` bounds it too, as it does every access token sent to an ushered application.
- **A step-up level.** The realm offers a sign-in level whose `acr` is the `stepUpLevel` setting's value, and asks for it again when a client requests it outside the window. In Keycloak, that means an entry of that name in the realm's ACR to LoA mapping, and a conditional subflow in the browser flow whose level of authentication condition names that level with a Max Age of at most `stepUpWindowSeconds`. Every management token carries `acr` and `auth_time`, which in Keycloak takes the `acr` and `basic` client scopes on each client in `USHER_MANAGEMENT_CLIENTS`. Without the level, every self-grant granted at once, and every owner's extension or widening of their own grant, is refused `stepUpRequired`.
- **A client for the API documentation page**, where `USHER_API_DOCS_CLIENT` is set. It is a public client using the authorization code flow with PKCE, Keycloak's standard flow, with every other flow off. Its redirect URI is `/api-docs/oauth2-redirect.html` at the Controller's origin as browsers reach it, such as `https://usher.example.org/api-docs/oauth2-redirect.html`, and that origin is one of its web origins, so the page can fetch its tokens. Its refresh tokens stay on, as Keycloak's `Use refresh tokens` setting, under the client's OpenID Connect compatibility modes, has them by default: the page renews a sign-in before its token lapses for as long as the session at the identity provider lives, and with them off it shows the person signed out once the token lapses. Its valid post-logout redirect URI is `/api-docs` at the same origin, such as `https://usher.example.org/api-docs`: a sign-out on the page ends the session at the identity provider, which then returns the browser there. It carries the same audience mapper as the management UI's client, and its client id is listed in `USHER_MANAGEMENT_CLIENTS`. Its access tokens carry the realm role the `firstUser` setting names, where it names one, so the first user can nominate through the page, which in Keycloak takes that role in the client's scope wherever its full scope is off. The identity provider's discovery document names its authorization and token endpoints at the issuer's origin, with no user name or password in them, and its end-session endpoint there too; where it names none, a sign-out on the page only forgets the token, and the session stays open at the identity provider. The page's contract, at `/api-docs/openapi.json`, is answered `503` while the Controller cannot read these endpoints from the discovery document.
- **A client for the directory**, where `USHER_DIRECTORY_URL` is set. It is a confidential client using the client credentials grant, Keycloak's service accounts, with every other flow off, and its client id and secret are `USHER_DIRECTORY_CLIENT_ID` and `USHER_DIRECTORY_CLIENT_SECRET`. Its service account holds `realm-management`'s `query-users` and `view-users` roles and no other role, which in Keycloak let it read the realm's users. Keycloak's `kc-admin-api` client scope is assigned to it as a default client scope, which puts the admin API in its tokens' audience: from Keycloak 26.8.2 the admin API refuses a token without it, and the Controller then answers directory reads `503` `directoryUnavailable`. The Controller fetches its token and reads the admin API at the same base, `USHER_DIRECTORY_URL`, since Keycloak checks a token's issuer against the host its admin API is reached at.
- **Access tokens living 15 minutes or less.** The Controller reads the first-user role from each token, never from a cache, so removing the role takes effect only as the tokens issued before its removal expire.
- **The session in every relayed sign-out.** A client whose sign-outs reach the Controller requires the session in its back-channel logout, Keycloak's "Backchannel logout session required", so each logout token names the session that ended and the sign-out ends that session alone. Without it, Keycloak's logout token names only the person, and the Controller refuses every sign-in token that person holds.

**How long the identity provider's keys take to reach the Controller:**

- A discovery fetch gives up after 5 seconds, and a failed discovery is not retried for 30 seconds.
- The Controller trusts a fetched signing key set for up to 10 minutes, and never uses it after that.
- A token naming a key missing from the set makes the Controller fetch the set again, at most once every 30 seconds. Meanwhile, that token is refused as `signingKeyUnconfirmed`.

So a key the provider adds is picked up within 30 seconds of the first token naming it, and a key it removes may still verify tokens for up to 10 minutes on an instance that fetched it, unless the instance is restarted. [Responding to a compromised signing key](sops/identity-provider-key-compromise.md) relies on this.

**The store records the identity provider's identifiers.** The Controller reads six identifiers from its environment: the identity provider's issuer, the management audience and clients, the client of the API documentation page, the service account role and the logout audiences. At each start it compares them with the stored ones. Where any differ, the start records an `identityProvider.configurationChange` naming what changed, at `critical` when the issuer, the management audience, the management clients or the service account role changed and at `warning` otherwise, and then stores the new values. A first recording fills the record with no event. The record says what changed and when, and never who: the start acts as the system. A rolling deploy whose instances read different values records the changes back and forth, one for each start that finds a difference.

---

## The first administrator

Until an administrator has accepted, the Controller refuses every Management API operation with `403` `noAdministratorYet`, except the five used to appoint one:

- `POST /admin/nominations`
- `POST /admin/nominations/{nominationId}/decisions`
- `DELETE /admin/nominations/{nominationId}`
- `GET /admin/nominations`
- `GET /admin/me/nominations`

The health routes and the token exchange answer as usual. The steps are two SOPs: [Setting up the first administrator](sops/first-administrator.md), and [Accepting a nomination](sops/accepting-a-nomination.md) for the nominee. Every SOP is listed in [Standard operating procedures](sops/README.md).

### Further administrators

Once an administrator has accepted, the first-user role confers nothing, and any administrator makes the next one the same way:

1. **An administrator nominates** a person by subject, with the same `POST /admin/nominations`. A nominee who is already an administrator is refused `409` `nomineeAlreadyAdministrator`, and one whom a pending nomination already names `409` `nomineeAlreadyNominated`, its detail naming that nomination, which an administrator withdraws with `DELETE /admin/nominations/{nominationId}` before nominating again.
2. **The nominee answers**, following [Accepting a nomination](sops/accepting-a-nomination.md).
3. **An administrator lists the administrators** with `GET /admin/administrators`: each by subject, when they accepted, and the nomination they accepted.
4. **An administrator removes one** with `DELETE /admin/administrators/{subject}`, which may name the administrator themself. Usher never removes its last administrator, so `409` `lastAdministrator` refuses it. Removing an administrator revokes the nominations they made that are still pending, and the removed person may be nominated and accepted again.

A removal is recorded as `admin.removal`, at `critical`, and each nomination it revokes as `admin.nominationRevocation`.

### Global categories

A global category is one every resource may offer. Add one in this order, before any record carrying it is indexed:

1. **Map it.** Each catalogue's category mapping must define the category, or declare it absent. Once the category is registered, a catalogue whose mapping does neither has its whole result denied.
2. **Register it.** An administrator registers it with `POST /admin/categories`, naming it by its name alone, such as `controlled`, which Usher answers as `global.controlled`.

Until both are done, records carrying the category match no category, and are staged as `global.unmarked`, reached only by the resource's owners, and by its curators where the resource lets them. `GET /admin/categories` lists the global categories, and `PATCH /admin/categories/{scopedName}` changes a category's description.

A name keeps the letter case it is registered in, and only one global category holds a name in any letter case: once `Controlled` is registered, `controlled` is refused with `409` `alreadyExists`, the text naming `global.Controlled`. A name holding anything but letters, digits, underscores and hyphens, or the reserved `unmarked` or `__proto__` in any letter case, is refused with `422` `invalidCategoryName`. Each catalogue's category mapping names the category in its registered spelling, since the Bridge compares the mapping's names with Usher's exactly: a mapping writing it in another letter case leaves it unmapped, and the catalogue's whole result is denied.

A registration is recorded as `category.creation`, at `warning`, and a change of description as `category.descriptionChange`, at `info`.

## Registering resources

**A resource is what a catalogue's records name in their resource field, such as a study's id, and an application reaches only the resources registered as served by it.** A platform administrator registers each through the Management API, with a management token from a client in `USHER_MANAGEMENT_CLIENTS`:

1. **Register the application** with `POST /admin/applications`, sending its `displayName`. The answer holds the application's id as `id` at its root, which is also its audience, and its first key under `key`. Only that answer shows `key.value`; `key.id` names that key alone and never goes to the Bridge. The [Registering an application](sops/registering-an-application.md) SOP has the steps. Give the root `id` and `key.value` to the application's [Bridge](https://github.com/overture-stack/usher/blob/main/modules/bridge--express/README.md#usage), as its `audience` and its `key`. `POST /admin/applications/{applicationId}/keys` issues another key.
2. **Register each resource** with `POST /admin/resources`, sending its `externalId`, `displayName` and `accessLevel`, in `applications` the id of each application serving it, and in `owners` its first owners, each named by `subject` or by `email`, and in `details` its values for the resource details the instance defines, as [Resource details](#resource-details) describes. `accessLevel` is required:

    | `accessLevel` | Its records are reached by                                      |
    | ------------- | --------------------------------------------------------------- |
    | `open`        | The `everyone` grant rule, which includes the anonymous visitor |
    | `registered`  | Only the `signedIn` grant rule                                  |
    | `grant`       | Grants alone                                                    |

    Whatever the access level, the resource's owners reach its staged records. Its curators reach them only where `curatorsReachStagedRecords` is sent as `true`, each through a grant naming `global.unmarked` at the `curator` role, the only grant that may name it. Once registered, a resource's `curatorsReachStagedRecords` is turned off with `PATCH /admin/resources/{externalId}`, which refuses turning it on, since that widens access. An application serving it later is added with `PUT /admin/resources/{externalId}/applications/{applicationId}`.

3. **Confirm with an anonymous exchange.** Start the application. Its Bridge's start makes the anonymous visitor's exchange, which the Controller logs as `bio.overture.token.exchange` with `result` `succeeded` and the application's id as `audience`, and which sets the key's `confirmedAt` in `GET /admin/applications/{applicationId}`. `GET /admin/resources/{externalId}` names each application serving a resource in `applications`.

Where `USHER_API_DOCS_CLIENT` is set, these calls can also be made from a browser at `/api-docs`, signed in through that client.

**The externalId is the value carried by the records, matched exactly.** Each catalogue's records name their resource in the field named by its adapter as the catalogue's resource field. A terms aggregation on that field, over the catalogue's index, lists every value to register, given a size larger than the number of values. An externalId holds from 1 to the instance's `externalIdMaximumLength` characters (at most 128) of ASCII letters, digits, dots, underscores and hyphens, starting with a letter or a digit. Usher reads an externalId exactly as written, and no two resources may hold ids that differ only in letter case, a retired resource included. A retired resource keeps its record, so its id stays taken. Every signed-in principal can read the rules a resource's externalId, display name and description must meet with `GET /admin/resource-value-rules`, so a form can check a value before sending it.

### Resource details

A resource carries, beside its display name and description, the details an instance defines for it, such as the organization running a study. They differ from the resource field of a catalogue, which holds each record's resource. An administrator defines each with `POST /admin/resource-details`, sending its `name` and, if wanted, its `description`. Every signed-in principal lists them with `GET /admin/resource-details`, which shows each name and description and never a value.

A name is the key of the `details` object every consumer of a resource reads, so it holds from 1 to 128 characters, starts with an ASCII letter and holds ASCII letters, digits and underscores alone. A name breaking that is refused with `422` `resourceDetailNameLength` or `resourceDetailNameCharacters`. A name keeps the letter case it is defined in, and only one detail holds a name in any letter case: once `Organization` is defined, `organization` is refused with `409` `alreadyExists`, the text naming `Organization`. No operation removes or renames a definition. A definition is recorded as `resourceDetail.definition`, at `info`. A store holding two details whose names differ only in letter case must have one renamed or removed directly in the database before the migration adding this rule runs: the migration aborts at its index and changes nothing, so both details remain.

A registration gives a resource's values in `details`, each name one the instance defines and each value a string. A name not defined refuses the whole registration with `422` `unknownResourceDetail`, and nothing is written. `PATCH /admin/resources/{externalId}` sets a value later, or clears it with `null`. The registration's `resource.registration` event names the details given, as `detailNames`, and never their values.

### Serving reports

**An application serving a resource reports that it cannot serve it, and clears the report once it can.** A job creating a study in a data service that refuses it reports the study, so its owners are not left to find out when an upload fails. A platform administrator and the resource's owners see each report in `servingReports` on `GET /admin/resources/{externalId}` and on each entry of `GET /admin/resources`, as the application's id, a `code` the application chose, a `detail` in plain text or `null`, and when it was reported. The recommended codes are `resourceRefused`, the data service refused to create the resource, and `submissionsClosed`, the service accepts no submissions for it now. A report holds at most 256 code points of detail and never a record's data.

**A process that only reports holds a subkey of the application's key, never the key.** The subkey signs reports and nothing else, so it can neither exchange a credential nor read a notice nor open a token. To give one to a job, derive it from the application's key with the Bridge's helper, once, where the key is held:

```ts
import { servingReportKeyOf } from '@overture-stack/usher-bridge--express';

process.stdout.write(servingReportKeyOf(applicationKey));
```

Store the output as a secret for the job, beside the application's id. The job then reports with `createServingReporter({ applicationId, controllerUrl, reportKey })`, calling `reportServing(externalId, { code, detail })` and `clearServingReport(externalId)`. A process holding the application's whole key makes its reporter with `createServingReporterFromKey`.

- **Rotating the application's key means deriving the subkey again.** A new key gives a new subkey, so derive it from the new key and replace the job's secret. While the application holds two live keys, a subkey derived from either is accepted.
- **Revoking the application's key ends the reporting.** A report signed under the subkey of a revoked key is refused with `401`, and a job still holding that subkey can do nothing.
- **A report goes with the application's place in the resource's served set.** Removing the application from the resource removes its report. Retiring a resource keeps the reports it held, which an administrator still sees.
- **Each report request takes a place in the application's share of the exchange connections.** `USHER_DATABASE_EXCHANGE_CONNECTIONS` sets them. A request past the share while every connection is in use is refused with `503` `admissionShareExceeded` and `Retry-After`, as an exchange is. Keep the report subkey as secret as the application key: whoever holds it can report and clear reports for the application's resources, and its requests count against the application's exchange share.
- **Each report is recorded.** The audit event `resource.servingReport` has the application as its actor, and names the resource, the code and whether the report was set or cleared, and never the detail.

---

## Readiness and liveness

**Nothing listens until a start has checked the store and read the application keys**, so both probes fail to connect while an instance starts. Neither endpoint takes a credential, and neither answer carries a body.

| Endpoint            | Answers                                              | Use it for |
| ------------------- | ---------------------------------------------------- | ---------- |
| `GET /health/live`  | 200 until a log write fails, 503 from then on        | Liveness   |
| `GET /health/ready` | 200 while the instance is ready, 503 while it is not | Readiness  |

An instance is ready while all six hold, checked in this order:

1. It has started, and is not stopping.
2. Every line it has written has reached its log stream.
3. Its store answers a probe within `USHER_STORE_TIMEOUT_MILLISECONDS`.
4. Its store records no migration this release does not know, in a record its role may read.
5. Its store holds valid grant rules, as [Settings](#settings) describes.
6. Its store does not answer as read-only, for an instance with a role allowed to write.

- **The store's answer is reused for one second**, so however often readiness is asked, the store is probed at most once a second.
- **Each change of readiness is logged when readiness is next asked.** Becoming unready is `readiness.lost` at warning, with its `cause`: `stopping`, `logUnwritable`, `storeTimeout`, a SQLSTATE, `storeFailed` for a failure carrying no code, `migrationRecordUnreadable`, `migrationUnknown`, `storedSettingsInvalid`, or `readOnly`. Becoming ready again is `readiness.restored` at info. Each start writes `controller.started` at info once it listens, with `host`, `port` and `instance`, the address it bound and its instance name, and `revision` from `USHER_REVISION` unless that is empty.
- **With the cause `migrationRecordUnreadable`, the schema holds no record of applied migrations, or the role may not read it.** Run the schema migration command, which creates the record and grants the runtime role reading it.
- **With the cause `migrationUnknown`, the store records a migration this release does not know**, including one changed since it was applied. The instance writes `schema.migrationUnknown` at error once each time it becomes unready for this cause, however often readiness is asked. Its `migrations` names each such migration by its `name`, with `checksumDiffers` set to `true` for one the release holds under that name with another checksum, and its `refused` is `readiness`. A refused start writes the same line with `refused` set to `start`. A recorded name not in migration form, four digits then lower-case words joined by underscores, is written as `a name not in migration form`. The cure is to deploy a release that knows every applied migration, as [Schema migration before each rollout](#schema-migration-before-each-rollout) describes.
- **Once its log stream fails to take a line, an instance fails liveness as well as readiness, until it is restarted.** A restart is the only recovery, and no line can report the failure, since the stream it would go to is the one that failed. So the liveness probe is the signal: an instance restarting over and over points at its log stream.

The image holds no shell and no curl. Probe over HTTP on the port in `USHER_PORT`, or run Node itself as an exec probe, with 3000 replaced by that port:

```sh
/nodejs/bin/node --eval "fetch('http://127.0.0.1:3000/health/ready', { signal: AbortSignal.timeout(2000) }).then((response) => process.exit(response.ok ? 0 : 1), () => process.exit(1))"
```

That probe reaches the instance at `127.0.0.1`, so `USHER_HOST` must accept loopback connections, as `0.0.0.0` does.

**On `SIGTERM` or `SIGINT`, an instance stops in order.** It reports itself unready, ends every notice stream, then stops accepting connections and lets requests in flight finish. It then closes its store connections and exits.

---

## Logs

**Standard output carries one JSON object per line.** Each holds a numeric `level`: 30 for info, 40 for warning and 50 for error. The logger has no critical level, so an event at `critical` is written at 50, its `severity` still saying `critical`.

- **An operational line** carries `message`, its name, such as `readiness.lost`, with its fields and `time`.
- **An event** carries a CloudEvents 1.0 envelope: `id`, `source` from the `eventSource` setting, a `type` starting `bio.overture.`, `time`, `severity`, and `data` naming the actor and, as `instance`, the value of `USHER_INSTANCE_NAME`. Each event is also stored in the database's `audit_log`.

**A single `retention.sweepFailed` line, at error, means the instance's retention sweep has stopped deleting, and deletes nothing until one of its runs succeeds.** Each second, the sweep deletes:

- the records of exchanged sessions whose sign-in tokens have expired;
- sign-out records more than 30 seconds (the Controller's clock tolerance) past their expiry;
- the grant rate's counts more than 30 seconds past their expiry;
- the records of channel assertions presented to the stream more than 30 seconds past their acceptance;
- the notices past the retention floor.

It also erases, and does not delete, the address of each invitation that lapsed, seven days after it was made, or was withdrawn, more than 30 seconds ago: the row stays, since a registration that held an invitation keeps that history, and records when its address was erased.

Each run deletes at most 1000 rows from each table it sweeps, erases at most 1000 invitations' addresses and trims at most 1000 notices, so a backlog left by an outage drains at that rate. The line is written once as the runs start failing, naming the `cause`, so a fault that persists, such as a missing grant, writes that one line and nothing more.

**Standard error carries a refused start, or any failure ending the process, as one line at level 60, fatal.** The process then ends with exit code 1, except for a stopped schema migration run. The line holds codes and the Controller's own messages only, never a database's or a library's message, either of which could quote a value.

- **A refusal** carries `variables`, naming each variable at fault, and a `message` naming each one with the rule it broke:

    ```json
    {"level":60,"variables":["USHER_PORT"],"message":"the controller refuses to start: USHER_PORT is missing","time":"2026-11-09T15:01:18.421Z"}
    ```

- **Any other failure** carries `error`, the failure's class name, `code`, a SQLSTATE or a system error's code, or both, beside a message naming what failed.

---

## Break-glass access

**This release has no procedure for recovering when no platform administrator can sign in.** Usher's administrators are those its own store holds, read on every Management API request, and an administrator is made only by accepting a nomination.

- **No identity provider role restores an administrator.** The first user confers nothing once an administrator has accepted, whoever it is, and no other realm role makes one.
