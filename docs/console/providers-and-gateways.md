# Providers and gateways in the console

## Providers

A provider configuration (`provider_configs`) is what gateways use to call an
LLM provider: the provider's name, an optional base URL and a credential.
Gateways receive it in the sync (at most 30 s later); clients choose it with
`"model": "<provider>/<model>"`, or just `"model": "<model>"` when the
organization has a single provider.

- **Presets** (`lib/providers.js`): Anthropic, OpenAI, Google Gemini, Mistral,
  Groq, DeepSeek, OpenRouter, xAI, Together AI, Azure OpenAI and Ollama. The
  name sets the protocol (Anthropic Messages, Azure OpenAI, or
  OpenAI-compatible) and, unless a base URL is given, the address. A preset's
  base URL must be https (a corporate proxy, for example).
- **Catalog** (`lib/provider-catalog.js`, 75 more): OpenAI-compatible
  providers taken from [OmniRoute](https://github.com/diegosouzapw/OmniRoute)'s
  catalog (MIT; see NOTICE), grouped as labs, inference hosts, clouds,
  regional providers and routers, with a free-tier mark. The gateway does not
  know their addresses, so their configuration stores it; clearing the
  address puts the catalog's back. Only providers that a gateway can call as
  they are made it in: an OpenAI-compatible API with a Bearer key, at a fixed
  https address with a version segment. Left out, with the reason:
  - anything that signs in with a consumer subscription (Claude Code, Codex,
    Copilot, Cursor and the like), a browser session or cookies, or an
    unofficial reverse-engineered endpoint: against those services' terms,
    and not something a governance product should route through;
  - subscription "token" or "coding" plans, and duplicates of the same
    endpoint under another name;
  - most resellers: of the catalog's routers, only well-known ones are kept;
  - addresses that need a per-account host (Databricks, Snowflake), a token
    exchange (GigaChat), or no version segment (Perplexity: the gateway would
    add `v1/` to the path).
  The free-tier mark is the catalog's, and providers change it: check before
  relying on it. A router resells other providers' models, so requests also
  pass through it; the console says so.
- **Custom**: any OpenAI-compatible endpoint, named `custom-<name>`, with a
  base URL that may be an internal `http://` address. Gateways resolve it,
  not the control plane, which therefore never lists its models: gateways
  list in `GET /v1/models` the ones a policy names as
  `custom-<name>/<model>` (from 1.2).
- One active configuration per provider name and organization (gateways
  address providers by name). Adding the same provider again replaces it,
  unless you add another for other gateway groups (below) or **only for
  routes** (from 1.4, migration 077).
- **Solo para rutas**: a configuration that only the routes that choose it
  use (Modelos → Rutas): another region or account of the same provider, as
  a fallback. Requests to `<provider>/…` by name never go to it, and it does
  not count for "one configuration per provider in a group", so a group can
  have the provider's own plus as many of these as it needs. It can be set
  when adding one (*Agregar otra configuración, solo para rutas*) or in
  *Editar*. A configuration a route names cannot be revoked until the route
  stops naming it.
- Credentials are encrypted with `STRATUM_ENCRYPTION_KEY` (AES-256-GCM) and
  never returned: the console shows their last four characters, who set them
  and when.
- **Connection test**: lists the provider's models with the credential, from
  the control plane, only for presets and catalog providers at their own
  address. The control
  plane never calls an address typed into the console, since it could point
  at the control plane's own network (cloud metadata, internal services).
  Configurations with their own address are tested from a gateway.
- Revoking a configuration removes it from gateways in the next sync.
- **What the provider promises about the data** (*Editar*, migration 074):
  *Sin retención de datos (ZDR)* (the provider keeps neither requests nor
  answers, not even to review abuse) and *Sin entrenamiento* (it does not
  train on the organization's data), with *Respaldo*: the contract, date
  or link that backs them. They are what the organization's agreement
  with the provider says, declared by whoever administers it: Stratum
  cannot verify a contract. Each change is in the audit log with who made
  it, and Proveedores shows the marks. A policy can require them
  ([Teams](teams.md#what-is-enforced-and-what-is-not)); gateways from 1.4
  label the requests a marked provider answered (`zdr`, `no_training`),
  so Requests and its CSV show which went under those terms. The marks
  travel in the sync; *Respaldo* stays in the console. For ISO/IEC
  42001, the list with what backs each mark is evidence for the controls
  on suppliers.

Roles: Owner and Admin manage providers; Auditor reads them.

### Claude on Google Cloud (ADR-0032)

From 1.4, two providers serve Claude through Google Cloud, both in
Anthropic's format (Messages):

- **Claude en Google Cloud (Vertex AI)**, `vertex/<model>`: Google runs
  it. It is the fallback for Claude when Anthropic's API fails, in a
  route such as `anthropic/claude-opus-5-6` → `vertex/claude-opus-5-6`.
  **Ubicación**: `global` (recommended), `us` or `eu` to keep the data in
  that area, or a region such as `us-east5` (only Claude Sonnet 4.6 and
  earlier). Models before Claude 4.6 are named with `@` before the date,
  `claude-haiku-4-5@20251001`.
- **Claude en Google Cloud (Anthropic)**, `anthropic-gcp/<model>`: the
  Claude API that Anthropic runs, billed through Google Cloud Marketplace.
  It needs the **workspace** ID (`wrkspc_…`) from the Claude Console that
  opens from Google Cloud.

Both need the **Google Cloud project** ID. The credential is a service
account's JSON key with the role Agent Platform User
(`roles/aiplatform.user`) for Vertex AI, or Claude User
(`roles/claude.user`) for the other; Proveedores shows the account's email,
never the key. **With no key**, gateways use the service account they run
as on Google Cloud (GKE Workload Identity, Cloud Run, Compute Engine), from
the metadata server: give that account the role, and nothing secret is
stored. *Editar* → *Quitar la clave* switches a configuration to it. On
GKE, see [Claude on Vertex AI with no key](../deploy/gke.md#claude-on-vertex-ai-with-no-key).

- They take only Messages requests: `/v1/chat/completions` to them is
  `400 provider_format_mismatch`, and a route leaves them out of such a
  request. Vertex AI takes `/v1/messages` and `/v1/messages/count_tokens`.
- A gateway that cannot get a token sends nothing: `502
  provider_credential_failed`, the reason in its log (`no credential for
  the provider`). In a route, the next model answers.
- What Vertex AI does not offer (the Files API, URL sources, Batches,
  some server-side tools) fails there, with Google's error.
- Prices: the catalog's are Anthropic's list, the global endpoint's.
  Vertex AI's `us`, `eu` and regional endpoints cost about 10 % more for
  Claude 4.5 and later: set your price in Modelos.
- The base URL is only for a private endpoint (Private Service Connect);
  by default the gateway builds Google's from the location.

### Claude in Amazon Bedrock (ADR-0035)

From 1.5, **Claude en Amazon Bedrock**, `bedrock/<model>`, serves Claude
through AWS, in Anthropic's format (Messages), at the region's
bedrock-mantle endpoint. Like Vertex AI, it is a fallback for when
Anthropic's API fails, in a route such as `anthropic/claude-opus-5-5` →
`bedrock/anthropic.claude-opus-5-5`, with your AWS contract and the data
in the region you choose. Bedrock names models with a prefix,
`anthropic.claude-opus-5-5`; the catalog lists the ones bedrock-mantle
serves.

- **Región de AWS**: `us-east-1` by default, or another where Bedrock
  serves Claude (`eu-west-1`, `ap-northeast-1`, …). The models available
  depend on the region.
- **Credencial**, one of three:
  - a **Bedrock API key** (Bedrock → API keys);
  - an **IAM access key** as JSON,
    `{"access_key_id": "AKIA…", "secret_access_key": "…"}`, optionally with
    `"session_token"`; gateways sign each request with it (SigV4).
    Proveedores shows the key's ID, never the secret;
  - **nothing**: gateways sign with the AWS identity they run as: an EKS
    IAM role for their service account (`AWS_WEB_IDENTITY_TOKEN_FILE`,
    `AWS_ROLE_ARN`), EKS Pod Identity or an ECS task role, or
    `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` in their environment.
    Nothing secret is stored in Stratum. *Editar* → *Quitar la credencial*
    switches a configuration to it. On EKS, see
    [Claude in Amazon Bedrock with no keys](../deploy/eks.md#claude-in-amazon-bedrock-with-no-keys).

  The identity needs `bedrock-mantle:CreateInference` (and
  `bedrock-mantle:CallWithBearerToken` for an API key), and access to the
  models in Bedrock.
- It takes only Messages requests: `/v1/messages` and
  `/v1/messages/count_tokens`. `/v1/chat/completions` to it is `400
  provider_format_mismatch`; batches, files and the model list are `404
  unsupported_path`. What Bedrock does not offer (URL sources, the Files
  API, server-side tools, the MCP connector) fails there, with its error.
- A gateway with no credential to sign with sends nothing: `502
  provider_credential_failed`, the reason in its log. In a route, the next
  model answers.
- The gateway does not add the automatic prompt cache to Bedrock requests
  (see below): an application's own `cache_control` breakpoints pass.
- Prices: the catalog's are Anthropic's list, the global endpoint's.
  Regional endpoints cost about 10 % more: set your price in Modelos.
- The base URL is only for a private endpoint (PrivateLink); by default
  the gateway builds Bedrock's from the region.

### Prompt cache

Gateways from 1.4 ask the provider to cache the prompt when a request
does not ask for it itself (`STRATUM_PROMPT_CACHE`, on by default): agents
and chats resend their instructions, tools and history on every turn,
and a cached prefix is billed at about a tenth of the input price.

- **Anthropic and Claude on Google Cloud** (Messages API; not Claude in Amazon Bedrock, which documents breakpoints only): the top-level `cache_control`, Anthropic's
  automatic caching, which keeps the breakpoint on the conversation's last
  block as it grows. Only when the request has no `cache_control` of its
  own: an application that places its breakpoints keeps them. Writing to
  the cache costs 1.25 × the input price once; a prefix not reused within
  five minutes costs that much more. Below the model's minimum length
  nothing is cached and nothing extra is billed.
- **OpenAI and Azure OpenAI** (Chat Completions, Responses): a
  `prompt_cache_key`, the same for a key and its task (`X-Stratum-Task`)
  and different for every other, a hash that does not reveal them. It
  helps the provider send related requests to the machine with their
  prefix, and keeps one agent's cache apart from another's. A request
  with its own key keeps it.
- Not for other OpenAI-compatible providers, which may refuse a field
  they do not know, nor for requests in OpenAI's format to Anthropic.

The response says when the gateway asked (`X-Stratum-Prompt-Cache:
anthropic` or `key`), and Requests labels the request `prompt_cache_auto`.
Requests and its CSV show the cached part of the input and price it
apart, so the effect shows in Consumo.

## Gateways

A gateway (data plane instance) is registered in the console and gets an
instance id and a sync token. Only the token's SHA-256 is stored: it is shown
once, on registration or rotation.

- **Status** comes from the gateway's own sync requests: *Sincronizado*
  (within 2 min), *Atrasado* (within 10 min), *Sin contacto*, *Nunca se
  conectó*, *Dado de baja*. The control plane never connects to the gateway.
- **Versión** is the software the gateway runs, from the User-Agent of its
  syncs. The replicas of one Helm release share a registration, so during an
  upgrade it lists every version seen in the last 15 minutes. A release that
  predates something gateways enforce is shown in amber, and the page warns
  about it: before 0.2.0 a gateway ignores the models turned off in Modelos
  (Modelos shows the same warning).
- **Configuración** compares the version the gateway last fetched with the
  organization's current one.
- **Último uso reportado** is when the gateway last sent its usage records
  (ADR-0009). A gateway that syncs but has not reported usage for a while
  is either idle or cannot reach `/api/internal/usage`: check its
  `stratum_usage_records_buffered` and `stratum_usage_push_failures_total`.
- **Sobrecarga (1 h)** is what the gateway itself added to each request of
  the last hour, p50 and p99 (gateways 1.4, migration 075). See below.
- **Rotar token** replaces the token at once: the gateway keeps serving its
  last configuration until it is given the new one.
- **Dar de baja** disables the token for good.

Roles: Owner and Admin manage gateways; Auditor reads them.

### What the gateway itself adds

The target is close to nothing: **p50 under 1 ms and p99 under 3 ms** for
the gateway's own work on a request (decided 2026-12-21). Gateways from 1.4
measure it on every request that reaches a provider, as two parts:

- **checks**: from the request's arrival to it going to the provider, less
  reading the client's body (the client's network), the input guardrails
  and the decision services;
- **response**: from the provider's headers to the client's.

The provider's time (retries and a route's fallbacks included), external
services and the network are not the gateway's, and are measured apart.
It shows in three places:

- **each response**: `Server-Timing: stratum;dur=0.041;desc="gateway",
  upstream;dur=812.400;desc="provider"` (milliseconds), plus `guardrail`
  and `decision` when they ran. Browsers' developer tools and most HTTP
  tools show it, so an application can check it on its own requests;
- **Requests**: the detail of a request shows *Stratum*, *proveedor* and
  the total, and the CSV has *Gateway overhead us*;
- **Gateways**: p50 and p99 of the last hour per gateway, in amber above
  the target;
- **metrics**: `stratum_gateway_overhead_seconds` (histogram, from 50 µs)
  and `stratum_gateway_phase_seconds{phase}` with `read`, `checks`,
  `guardrail`, `decision` and `response`, for Prometheus or the
  OpenTelemetry collector.

PII and DLP run in *checks*, and scan every string of the request: the
gateway's own time grows with the prompt. A message seen before (the
history an agent or a chat resends on every turn) is not scanned again:
the gateway keeps what each scan found, by the message's SHA-256 and
never its text (`STRATUM_PII_CACHE_ENTRIES`, 8192 per generation;
`stratum_pii_cache_hits_total`). Measured (2026-12-22, PII redacting and
DLP blocking, the last turn new): a short question 0.1 ms at p50; a
conversation of 8 KB 0.38 ms at p50 and 1 ms at p99; 32 KB 0.93 ms and
4 ms, past the target at p99
([gateway/bench](../../gateway/bench/README.md#prompt-size)). A request
with guardrails on the answer has no *response* part: that time is the
guardrail's.

### Capacity, limits and minimum resources

How much a gateway can take while its own time stays under target comes
from the **capacity bench** ([gateway/bench](../../gateway/bench/README.md)):
requests per second per CPU, measured on every change in CI, which fails
when it drops more than 25 %. Each replica multiplies that number
(`STRATUM_CAPACITY_RPS_PER_CPU`) by its CPUs (its CPU limit; without one,
the pod's CPU request, which the chart passes as
`STRATUM_CPU_REQUEST_MILLICORES`; capped by `GOMAXPROCS`) and says, with
each sync (gateways 1.4, migration 076):

- **Gateways → Uso y capacidad**: requests per second of the last minute
  against the capacity, and the replicas with their CPUs. In amber above
  70 % of the capacity or with less CPU than the minimum per replica; in
  red once it turns requests away. A replica not heard from in 15 minutes
  drops out.
- **metrics**: `stratum_gateway_capacity_rps`,
  `stratum_gateway_requests_per_second`, `stratum_gateway_cpu_limit_cores`,
  `stratum_gateway_memory_limit_bytes`, `stratum_gateway_cpu_seconds_total`
  and `stratum_capacity_rejections_total`.
- **alerts** (the chart's PrometheusRule): `StratumGatewayOverheadHigh`
  (p99 of its own time over 3 ms for 10 minutes),
  `StratumGatewayNearCapacity` (over 80 % for 10 minutes) and
  `StratumGatewayTurningAway` (any request turned away for 5 minutes).

Two limits keep a replica from slowing every request when it gets more
than it can take: `STRATUM_MAX_INFLIGHT` (requests at once, on by
default) and `STRATUM_MAX_RPS` (requests per second: off by default,
`auto` for the replica's capacity), both answered 503 with `Retry-After`.
The per-second limit is off by default because the HPA should add
replicas first; turn it on where a burst must not reach the providers.

The chart refuses a gateway asking for less CPU than `minCpu` (250m)
unless `allowSingleReplica` is on, as in the demo profile.

## Gateway groups (ADR-0030)

An organization starts with one group, **General**: every gateway gets
every agent, person, policy and provider. A workload that needs its own
gateways (a network segment with stricter controls, data that must not
share infrastructure) gets a group of its own:

1. **Gateways → Nuevo grupo**, with what it is for.
2. Register its gateways in it, or **Mover** existing ones. A gateway
   moved to another group gets its next sync from scratch: what belongs to
   the old group leaves it at once.
3. In **Agentes**, put the agents of that workload in the group (Owners and
   Admins). Their keys go only to that group's gateways, with their teams'
   policies. People's keys stay in General.
4. In **Proveedores**, **Herramientas MCP** and **Guardrails**, say where
   each one is available (default: every group). A provider may have a
   second configuration for other groups, for example the same provider
   through a private endpoint, as long as no group has two of the same
   provider enabled, besides the ones *solo para rutas*.

What a gateway does not have does not exist for it: an agent of another
group gets 401, and its provider keys never reach it. Each group's card
says how many gateways it has syncing, its agents and its providers;
Requests says the gateway that served each request and its group, and
filters by group; Consumo adds it up by group (from 1.5, *Grupos de
gateways*), by the group each gateway is in now.

An agent's group can also change through the API v1 (from 1.5):
`PATCH /api/v1/agents/{id}` with `gateway_group_id` (null or the nil UUID
for General), with a service token that has `agents.group` besides
`keys.manage`. `agents.group` is apart from managing gateways, whose sync
tokens stay in the console.

## Agents: deactivated ones

An agent is never deleted: **Desactivar** turns it off (its key no longer
works once the gateways sync), and Requests, Consumo and the audit log keep
naming it. Stratum Enterprise does the same with the agent of an automation
it deletes. Agentes hides the deactivated ones until **Mostrar los
desactivados** is checked, so they do not bury the active ones. A
deactivated agent does not count toward the plan's agents.

## Agents: fixed model

An agent's **Fixed model** (Agents → Edit) is sent to the gateways with its
key (migration 021) and applied to every request of that key: the gateways
send it to that provider and model whatever model it asks for, so an
administrator can move all of an agent's traffic to another model from the
console. It still has to be allowed by the team's policy. An Anthropic
Messages request to an OpenAI-compatible model is refused
(`agent_model_mismatch`); an OpenAI-format request (`/v1/chat/completions`)
to an Anthropic model goes to Anthropic's OpenAI SDK compatibility endpoint,
which tools such as ElevenLabs' custom LLM need. Empty: the agent
chooses, within the policy. A change reaches the gateways in the next sync.

The fixed model can also be a **route** (Modelos → Rutas, below): the agent
then follows the route's models, in order, and falls back when a provider
fails.

Azure OpenAI runs the deployment named in the URL
(`/proxy/azure/deployments/<name>/...`), not the model in the body. So for
Azure the gateways treat that name as the model: the policy checks it, and
an agent's fixed model replaces it in the URL.

## Upgrading

Order and release notes: [docs/upgrading.md](../upgrading.md). What the
console's own changes mean for an organization:

- **Agent keys start working** on gateways after migration 017: until then
  gateways refused every agent key, because the sync never sent them. Before
  upgrading, review the agents of each organization and revoke the keys
  nobody should be using.
- From migration 021 an agent's model, if set, is enforced by the gateways
  (see "Agents: fixed model"). Agents that had one set for reference start
  using it on upgrade: review them first.
- Provider configurations saved before migration 018 show their credential
  as "configured" (no last-four preview) until it is replaced.

## MCP tools (ADR-0016)

*Herramientas MCP* lists the MCP servers agents use through the gateway, at
`<gateway>/mcp/<name>` (Streamable HTTP), with their own Stratum key.

- A server is a name (lowercase, it does not change: agents and policies use
  it), its address as gateways reach it in your network, and optionally one
  header with its credential (`Authorization: Bearer ...`, `X-API-Key:
  ...`), kept encrypted and shown only by its last characters. Gateways add
  it; agents never see it.
- Or the credential is a **GitHub App** ([ADR-0025](../adr/0025-mcp-server-credentials-github-app.md)),
  for GitHub's MCP server (`https://api.githubcopilot.com/mcp/`): the App's
  id, its installation's id (the number at the end of the installed App's
  settings address) and the App's private key (the `.pem` GitHub gave you),
  kept encrypted and shown by the SHA-256 of its public key; with GitHub
  Enterprise Server, its API's address. Gateways sign with the key, ask
  GitHub for the installation token and renew it before it expires; when
  GitHub does not give one, nothing reaches the server (502
  `mcp_credential_unavailable`). What agents may do there is what the App
  may: its permissions and the repositories it is installed on. Gateways
  1.1 or later.
- Or the credential is a **Google service account with domain-wide
  delegation** ([ADR-0026](../adr/0026-mcp-server-credentials-google-service-account.md)),
  for Google Workspace's MCP servers (Gmail
  `https://gmailmcp.googleapis.com/mcp/v1`, Drive, Calendar, Docs, Sheets,
  Slides, Tasks):
  - **What you configure:** the account's JSON key, kept encrypted, the
    scopes delegated to it (the console proposes the ones each Google
    server asks for), and optionally a mailbox for agents that call
    without a person.
  - **Whom it acts for:** gateways ask Google for a token for the person of
    each call: the one an application acts for, or the owner of a person's
    key. That works only for people who signed in with the organization's
    SSO, of its domains, with **Exigir SSO** on (see below).
  - **When it fails:** a call for anyone else, or Google refusing, reaches
    nothing (502 `mcp_credential_unavailable`). Gateways 1.3 or later.

  Set it up once, as a Google Workspace super administrator:
  1. In a Google Cloud project, enable the MCP services and the product
     APIs: `gmailmcp.googleapis.com gmail.googleapis.com`,
     `drivemcp.googleapis.com drive.googleapis.com`,
     `calendarmcp.googleapis.com calendar-json.googleapis.com`, and so on.
  2. Create a service account and a JSON key for it (*IAM → Service
     accounts → Keys*). Organization policies may forbid service account
     keys (`iam.disableServiceAccountKeyCreation`); allow it for that
     project.
  3. In the Google Admin console, *Security → API controls → Domain-wide
     delegation*: add the account's client ID (the console shows it once
     saved) with the same scopes, comma-separated.
  4. In Stratum: **Ingreso con SSO** with Google, the domains, and
     **Exigir SSO**; then the server here, with the key and the scopes; and
     in each team's policy, the tools it may use (`gmail/*`).
- Or the credential is **each person's own account**
  ([ADR-0027](../adr/0027-mcp-server-credentials-each-persons-own-account.md)),
  granted when they sign in with the organization's SSO, with **Pedir
  también acceso a los datos de la persona** in
  [Ingreso con SSO](sso.md#access-to-each-persons-own-data):
  - **What you configure:** the scopes the server needs (the console
    proposes the ones each Google server asks for). No secret is kept for
    the server.
  - **Whom it acts for:** the person of each call, with the token of what
    they granted. Gateways ask the console for it and keep it until it
    expires; an agent alone is refused.
  - **When it fails:** a person without a grant that covers the scopes, or
    whose grant the provider refused, gets 403 `mcp_consent_required`, and
    the portal asks them to sign in again. Gateways 1.4 or later.
- **Connectors** ([ADR-0028](../adr/0028-connectors-mcp-server-packages-per-provider.md),
  migration 069): packages of servers per provider, at the top of
  Herramientas MCP. Google Workspace for now
  ([its guide](../connectors/google-workspace.md)).
  - **Installing** (Owners): offered when the organization's SSO is the
    connector's provider. Choosing the applications and the policies that
    allow them creates the servers (each person's own account, always
    available), adds their scopes to the SSO and adds `app/*` to those
    policies. A server of the same name is taken over only if you say so.
  - **Managed servers:** their URL, credential and scopes come from the
    connector. Turning one off, always available, its policies and a
    description of your own stay yours. *Desvincular* makes it an ordinary
    server.
  - **The feed:** `catalog/connectors.json`, read once a day
    (`STRATUM_CONNECTOR_CATALOG_URL`, or `off` and `stratum-admin
    connectors-update --file`). Descriptions update by themselves; a new
    application is offered; scope and URL changes wait for an Owner's
    approval (*Aprobar* / *Rechazar*). Where a connector's servers may be
    is fixed in the console: a feed pointing elsewhere is refused whole.
  - **Without its SSO** (removed, or another provider), its servers turn
    off. Uninstalling removes them, their entries in policies and the
    data scopes no other server needs.
- The console never calls a server. Test one from an agent through a gateway.
- Turned off, gateways stop serving it with the next sync. A server that a
  policy allows cannot be deleted.
- Who may call what is in each policy (*Herramientas MCP* in the policy
  dialog): per server, none, every tool, or only the ones named. With none,
  the gateway refuses the server (403). A tool not allowed is left out of
  the tool list, and calling it gets a tool result with an error, which the
  agent's model reads; nothing reaches the server. Once a gateway has
  reported the server's tools, a name typed in *Solo estas* that the
  server does not offer is pointed out under the field, with the ones it
  offers: a typo (`push_files.`) would otherwise allow nothing, silently.
  It is not refused, since the list can be older than the server.
- Every tool call is in Requests (provider `mcp`, model `server/tool`,
  label `mcp`), refused ones too, and so is a team refused a server it may
  not use (model `server`).
- With decision services ([ADR-0017](../adr/0017-tool-calls-decision-services.md)),
  they decide on each call the policy allows: an approval, a rule on its
  arguments. Gateways 0.8 or later.
- An application lists the servers a caller may use with
  `GET /v1/stratum/mcp` (name, the description written here, and whether
  every tool is allowed), and their tools with `tools/list`: the Enterprise
  portal offers them in its chat. Gateways 0.8 or later.
- **Siempre disponible en las aplicaciones** (migration 067): the portal's
  chat offers the server without the person choosing it. The model sees
  one line about it and opens it, getting its tools, when the person asks
  for something of it, so many servers cost little on each message. Meant
  for Google Workspace's servers (Gmail, Drive, Calendar...). Each team's
  policy still decides whether it may use the server. `GET /v1/stratum/mcp`
  says `always_on`. Gateways 1.3 or later.
- MCP 2026-07-28, without sessions, as well as the versions before it
  ([ADR-0023](../adr/0023-mcp-2026-07-28.md)). A request whose
  `Mcp-Method` or `Mcp-Name` headers do not say what its body says is
  refused (400) and, for a tool call, recorded with
  `mcp_header_mismatch`. A tool list filtered by a policy is marked
  `cacheScope: "private"`. A call sent again with what the server asked
  for (`inputResponses`) is a new call, labeled `mcp_input_response`.
  Gateways 1.0 or later.
- Owners and Admins manage servers; Auditors see them. Gateways 0.7 or later.

## Guardrails (ADR-0024)

*Guardrails* lists the external services the gateway asks about what goes
to a model and what comes back
([ADR-0024](../adr/0024-external-guardrails.md)). Which ones each team
uses is in its policy.

| Kind | Checks | The text goes to |
|---|---|---|
| Azure AI Content Safety: Prompt Shields | Attacks in what a person writes and in what tools return. Requests only. | Your Azure resource |
| Azure AI Content Safety: harm categories | Hate, sexual, violence, self-harm, from a severity (2, 4 or 6) | Your Azure resource |
| Amazon Bedrock Guardrails | What the guardrail in AWS is set to check | Amazon Bedrock, in its region |
| Lakera Guard | Prompt injection, jailbreaks, and the Lakera project's policy | Lakera, or your installation of it |
| OpenAI moderation | OpenAI's moderation categories | OpenAI, or a compatible service |
| Llama Guard | Llama Guard's categories (S1 to S14) | Your own server, OpenAI-compatible (vLLM, Ollama, TGI) |

- A guardrail is a name (lowercase, digits and `_`; policies use it), its
  kind, its address and settings, and its credential, kept encrypted and
  shown only by its last characters. For Bedrock, the credential is
  `access key id:secret access key` (`:session token` after them for
  temporary credentials), with `bedrock:ApplyGuardrail`.
- How long gateways wait for it (2 s by default), and what they do when it
  does not answer: let the request go (`guardrail_skipped`) or refuse it
  (503 `guardrail_unavailable`).
- The console never calls a guardrail. Gateways do, from your network.
- Turned off, it stops applying in every policy with the next sync. One a
  policy uses cannot be deleted.
- Owners and Admins manage them; Auditors see them. Gateways 1.0 or later.

## Policies: providers and models

A team's policy decides what its keys may use, and gateways enforce it:

- **Providers:** all those configured in the organization, or only some.
- **Models:** all of them, or only the ones chosen. A policy that chooses
  none allows nothing: every request of the team is refused
  (`model_not_allowed`).

### The model catalog

The list of models comes from the catalog (`ai_models`), shared by every
organization, with list prices used to estimate costs. Migration 023 brings
it up to date and adds **aliases**: other IDs of the same model.
Anthropic models before the 4.6 generation have a dated ID and a short alias
(`claude-haiku-4-5-20251001` and `claude-haiku-4-5`); OpenAI has the reverse
(`gpt-5.5` and the snapshot `gpt-5.5-2026-04-23`).

- A policy that allows a model allows every ID of it. Allowed as
  `provider/model`, it is allowed only with that provider.
- The cost of a request is found by the model's ID or an alias.
- A model outside the catalog can still be allowed by its exact ID; its cost
  is recorded as 0.
- A change to the catalog reaches gateways in the next sync: it makes a new
  version of every policy that lists models.
- Prices are list prices for the shortest prompt-length tier. A new price
  applies to requests from then on; costs already recorded are not
  recalculated.

### Keeping the catalog current (ADR-0012)

The catalog changes more often than Stratum is released, so the control
plane reads a **feed** once a day (a minute after it starts, then every 24
hours): by default `catalog/models.json` in the Stratum repository, changed
by pull request.

- `STRATUM_MODEL_CATALOG_URL`: another https address (an internal mirror),
  or `off`. Without internet access, apply a copy by hand:
  `node scripts/stratum-admin.mjs catalog-update --file models.json`.
- A feed adds and updates models (names, aliases, prices, the date a model
  is retired) and never deletes: a model missing from the feed stays, and
  `"retired": true` stops offering it. Anything malformed rejects the whole
  feed; the catalog stays as it was and Modelos shows the error.
- New or changed IDs give the policies that name the model a new version;
  a price change does not.

### Per organization: off switch and own prices

- An Owner or Admin can **turn a model off** for the organization in
  Modelos. Gateways refuse it (`model_disabled`, 403) for every team, also
  under "all models", by its ID or any alias, only with that provider.
  Gateways before 0.2 ignore the switch (`denied_models` in the sync); the
  console warns while one of them is syncing.
- They can also set the **prices the organization pays** (negotiated
  discounts): usage is costed with them from then on.
- Models a provider lists in a connection test but the catalog does not
  have are kept for the organization: they appear in Modelos (outside the
  catalog, no price) and can be chosen in policies, turned off or priced.
  Proveedores counts them apart ("N del proveedor, sin precio"), and the
  policy dialog says "Sin precio" for them.

### Default model

A policy can have a **default model** (from 0.6): `provider/model`, or a
route, `stratum/<name>`. It must be a chat model the policy allows.

- Gateways mark it in `GET /v1/models` (`"default": true`), so a chat client
  starts with it: the Enterprise portal does, unless the person picked
  another model in that browser. A request that names no model goes to it;
  an agent's fixed model wins.
- **A route is the way to have a second model.** If the route's first
  model cannot be used (the policy stops allowing it, the organization
  turns it off, the catalog retires it, its provider is revoked) requests
  go to the next one; if its provider fails or no longer has the model
  (404), the gateway falls back (ADR-0015). A single model has no fallback,
  and the policy dialog says so.
- **Saving is refused** when the default is one the policy cannot use, or
  when a change to the policy would leave it unusable. A route that is a
  policy's default cannot be deleted.
- Políticas shows, per policy, whether the default works as set, whether
  requests go to another model and why.

**Who is told.** Every alerts round (`STRATUM_ALERTS_INTERVAL_S`) the
console checks each policy's default:

| State | When |
|---|---|
| Sin su primer modelo | The route's first model cannot be used; requests go to a later one |
| Usando su segundo modelo | In the last 15 minutes, at least 2 requests and 10 % of the route's requests went to another model because a provider failed |
| No se puede usar | Nothing of it can be used |

Owners, Admins and the team managers of the teams with that policy get an
email (`STRATUM_SMTP_URL`) when a problem starts, at most once a day while
it lasts or changes (a default that becomes unusable is told at once), and
once when it works again. Alerts of type *Modelo predeterminado* of those
teams get the same messages by their own channel (email or Slack).

### Kinds of model

Providers list chat models next to everything else (`whisper-1`, `tts-1`,
`text-embedding-3-small`, `dall-e-3`, ...). Each model has a **kind**: chat,
embeddings, images, speech to text, text to speech, moderation or other
(`lib/model-kind.js`). It is, in this order:

1. the organization's choice, in Modelos (the Tipo column; "Automático"
   goes back to the next source);
2. the catalog's (`"kind"` in `catalog/models.json`);
3. what the provider said when the connection test listed the model:
   Mistral's capabilities, Together's type, OpenRouter's output modalities;
4. its ID, for providers that say nothing (OpenAI, Groq, Gemini, xAI):
   `whisper` or `transcribe` is speech to text, `tts` text to speech,
   `embed` embeddings, and so on; anything else is chat.

Where it shows:

- The policy dialog shows one kind at a time, chat first; each kind says
  how many of its models the policy chooses.
- A route's models are all of one kind (Rutas offers the kind of its first
  model).
- An agent's fixed model is offered grouped by kind.
- Gateways get the kind with the model list and say it in `GET /v1/models`
  (gateways before 0.6 leave it out): the Enterprise portal offers only
  chat models in its chat.

The kind does not limit requests: a policy that allows a model allows it at
every endpoint, and the provider refuses one that does not fit.

### What a chat model can do

A chat model may also **read images** and **call tools**
(`lib/model-capabilities.js`). Each one, in the same order as the kind:

1. the organization's choice, in Modelos (under the Tipo of a chat model:
   *Lee imágenes* and *Usa herramientas*, "Automático" goes back to the
   next source);
2. the catalog's (`"vision"` and `"tools"` in `catalog/models.json`);
3. what the provider said when the connection test listed the model:
   OpenRouter's input modalities and supported parameters, Mistral's
   capabilities;
4. its ID, by family: GPT-4o and later, Claude 3 and later, Gemini, Llama
   4, Pixtral and the `-vl` and `vision` models read images; most current
   families call tools (`gpt-oss`, Llama 3.1 and later, Qwen, Mistral...).

Gateways say them in `GET /v1/models` (`"capabilities": ["tools",
"vision"]`, control planes 0.8 and later). A route says only what every
model it may go to can do. The Enterprise portal does not send an image to
a model that cannot read it, and offers MCP tools only with a model that
can call them. Like the kind, they do not limit requests.

### Modelos

The **Modelos** page lists the catalog with prices and aliases, retirement
dates, which policies allow each model and whether it is on for the
organization, and when the catalog was last checked. An Owner or Admin can
**verify with the provider**: the control plane lists the models of the
account with the saved credential (presets at their default address only)
and marks which catalog models the account has; the models of the account
that are not in the catalog are added to the list.
**Proveedores** shows, for each connection, how many of its catalog models
some policy allows.

### Rutas

A **route** (a model alias, ADR-0015) is a name applications and agents ask
for, `stratum/<name>`, and up to four models it goes to, in order. An Owner
or Admin makes them in Modelos → Rutas: the models of the catalog, or any
`provider/model` of a provider the organization connected.

- Each request goes to the first model of the route the team's policy
  allows. The policy does not list routes: it keeps deciding which models a
  team may use, and a route never widens that.
- When the provider of that model is paused (its breaker), cannot be
  reached, or answers 429 or 5xx after the gateway's retries, the gateway
  tries the next one, before anything reached the application.
- **A model through two configurations of its provider** (from 1.4,
  migration 077): when a provider has more than one configuration, each of
  its models in the route says which one it goes to, or *La del grupo del
  gateway* (the one that serves the provider in that gateway's group, as
  before). The same model can be in the route once per configuration: Azure
  OpenAI in Brazil, then in the US; one OpenAI account, then another. Each
  configuration has its own credential and its own breaker, and its own
  marks: a policy that requires ZDR skips the ones not marked.
- Anthropic takes another API format than the other providers and gateways
  do not translate between them. A request in OpenAI's format goes to any
  model of the route, Anthropic's through its OpenAI SDK compatibility
  endpoint; a request in Anthropic's (Messages, as Claude Code sends) goes
  only to the route's Anthropic models. Before 1.4 a route went only to
  Anthropic models or only to the others.
- Changing a route's models changes them for every application and agent
  that uses it, at the next sync. A route an agent has as its fixed model
  cannot be deleted until the agent's model changes.
- Each change is in the audit log (`model_alias.create`, `.update`,
  `.delete`). Consumo shows the model that answered; requests that went past
  the first model carry the label `routed_fallback`. Requests says which
  configuration answered (gateways from 1.4).
- Gateways before 0.5.0 refuse `stratum/<name>`; Modelos warns while some
  run.

#### Provider signals (ADR-0033)

For an incident or a maintenance window, an Owner or Admin can change the
order of the routes before requests fail: Proveedores → *Señal* on a
configuration, for all its models or one, with a reason and a duration (30
minutes to 7 days).

- **Al final de las rutas** (`avoid`): new conversations go first to the
  route's other models. One in progress (with an answer of the model in
  it) stays on its model, where its prompt cache is, unless that one
  fails.
- **Fuera de las rutas** (`out`): no request of a route goes there.
- A signal only reorders what the route and the team's policy allow: it
  never adds a provider, and with every model of a route out the route
  keeps its order. Requests to `<provider>/…` without a route do not
  change.
- Gateways take it at the next sync and drop it at its end themselves. *Terminar* ends it earlier.
- Proveedores lists the signals in force and the last ones that ended.
  The audit log has `provider_signal.create` and `.end`. Requests labels
  the requests whose order a signal changed `routed_signal`.
- **Señal automática por latencia** (on by default): each gateway replica
  puts at the end of its routes, for 10 minutes, a model that answers much
  slower than usual: its p95 over the last 5 minutes (with 20 answers or
  more) more than twice its p95 over the hour before, and at least 3
  seconds more. It measures the time to the provider's response headers,
  and compares each model of each configuration only with itself.
  Proveedores shows these signals with the gateway that set them; they end
  at their time.
- **From an outside source**: a gateway given `STRATUM_SIGNAL_URL` takes
  signals from a service the operator runs (an SLA predictor, a status
  page), every few seconds and without the console. Proveedores shows them
  too, as *fuente externa*, with the gateway that applies them. The
  contract: [provider signals from an outside source](../architecture/provider-signals.md). The checkbox turns them off for the organization;
  `STRATUM_PROVIDER_SIGNALS=false` (chart `gateway.providerSignals`) on a
  gateway.

The catalog's "aliases" are something else: other IDs of the same model
(`claude-haiku-4-5` for `claude-haiku-4-5-20251001`). That is why the
console calls these routes.
