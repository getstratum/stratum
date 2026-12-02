# Compatibility

From 1.0, Stratum's versions follow [Semantic Versioning](https://semver.org/):
what this page lists as stable does not break within 1.x. This is what you
can build on, and what you should not.

## What each kind of release may do

| Release | May | Never |
|---|---|---|
| Patch (1.0.1) | fix bugs and security problems; update dependencies | add a migration that changes existing data, require a new setting, change what a request does when nothing failed (unless that closes a security problem, said so in the CHANGELOG) |
| Minor (1.1.0) | add functions, settings, API operations and fields, metrics and events; add migrations that only add (tables, columns, indexes); mark something deprecated | remove or rename anything stable; turn on, by default, something that refuses requests that passed before (the same exception) |
| Major (2.0.0) | remove what was deprecated in a minor release before it | remove something that was never deprecated |

A default that changes what is refused (a new limit, a stricter check) comes
off and is turned on by whoever runs the installation, as external
guardrails, budgets and plan limits did.

## What is stable

- **The gateway's API for clients**: the routes in the README's
  [Calling the gateway](../README.md#calling-the-gateway) (`/v1/...`,
  `/proxy/{provider}/...`, `/v1/models`, `/v1/stratum/...`,
  `/mcp/{server}`), model names (`provider/model`, `stratum/<route>`), the
  `X-Stratum-*` headers it reads and sends, and the `code` of its errors
  (`quota_exceeded`, `guardrail_blocked`, ...): a code keeps its meaning and
  its HTTP status. New headers and new codes may come in a minor release.
- **The console's API v1** (`/api/v1`), by its own rules
  ([console/api-v1.md](console/api-v1.md#versions-and-compatibility)),
  including its MCP server: a tool is named by its operation and takes the
  operation's parameters, so it changes only as the operation does.
- **The platform API** (`/api/platform`,
  [console/platform-api.md](console/platform-api.md)).
- **The console as an OpenID Connect provider**: discovery, scopes, claims
  and the endpoints it lists ([console/applications.md](console/applications.md)).
- **Webhooks**: event types and their payloads
  ([console/webhooks.md](console/webhooks.md)). New event types and new
  fields may come in a minor release.
- **Exports**: the FOCUS file's columns ([console/focus.md](console/focus.md);
  a new FOCUS version adds columns, as FOCUS itself does) and the CSV of
  Requests (new columns go at the end).
- **Metrics**: names and labels of `stratum_*` and `gen_ai_*` on the
  gateway's `/metrics` and OTLP, of `GET /api/v1/metrics`, and the alerting
  rules shipped with the charts.
- **Configuration**: the `STRATUM_*` variables, the documented values of the
  charts (`values.yaml`), `stratum-admin`'s commands and flags, and the
  standalone configuration file.
- **Between the planes**: the sync contract (`api/sync/v2`) keeps a console
  of release N serving gateways of N-1, and gateways of N understanding a
  console of N-1 ([ADR-0003](adr/0003-config-distribution.md)).

## What is not

- The console's own routes under `/api` other than `/api/v1`,
  `/api/platform` and `/api/oidc`: they change with its screens.
- The console's screens, their texts and their paths, and the texts of
  emails and messages (an error's `code` is stable, its `message` is not).
- The database's tables and columns. Read Stratum through the API v1, not
  through PostgreSQL; a migration may move what you would read there.
- Log lines, and what is in Valkey and in the snapshot file.
- The demo (`deploy/demo`, the demo organization, `mock-llm`) and the GCP
  reference deployment (`deploy/gcp`): examples, not interfaces.

## Deprecation

Something stable that will go is marked deprecated in a minor release: in
the CHANGELOG, in [upgrading.md](upgrading.md), and where it is used (a
`Deprecation` header on the API, a warning in the log). It keeps working at
least two minor releases after that, and until the next major.

## Upgrading

Upgrade one minor release at a time, the console first, then the gateways
([upgrading.md](upgrading.md)): that is the path tested for each release,
and it needs no downtime. Migrations only go forward; to go back, restore
the backup you made before upgrading.

Stratum Enterprise X.Y runs on Stratum X.Y.
