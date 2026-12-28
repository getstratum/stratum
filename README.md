# Stratum

*[Leer en español](README.es.md)*

**An open-source AI gateway that enforces your organization's AI policies
inside your own network, and shows what AI costs you: in money, and in
energy, water and emissions.**

![Consumo: cost, tokens and estimated emissions by team](docs/images/consumo.png)

Stratum sits between your applications and LLM providers (OpenAI, Anthropic,
Gemini, Mistral, Groq, Azure OpenAI, Claude on Google Cloud, Ollama and
other OpenAI-compatible APIs). It authenticates every developer, agent and application, applies each
team's policy, quota and budget, keeps personal data and secrets from
reaching the provider, and forwards the request with your organization's own
provider credentials. Prompts and responses never leave your network except
toward the provider you chose.

## Try it in one command

```sh
git clone https://github.com/getstratum/stratum && cd stratum
make demo
```

Docker is all it needs. You get the console on <http://localhost:3000>, a
gateway, a mock LLM instead of real providers (no keys, nothing is paid) and
a demo organization with four weeks of usage. `make demo-down` removes it.
Details and the demo accounts: [deploy/demo](deploy/demo/README.md).

## What it does

**Control**

- Teams, people, agents and keys; a policy per team with the providers and
  models it may use, a monthly token quota and a budget in US$ that can cut
  requests once it is spent, and a maximum of tokens per request.
- Personal data and secrets found in a prompt are redacted before it reaches
  the provider, or the request is refused, as the policy says.
- An agent can have a fixed model; models can be turned off for the whole
  organization.
- Applications built on the gateway (a chat portal, an internal assistant)
  act **on behalf of people** (`X-Stratum-User`): each person's team policy,
  quota and budget apply, and the usage is theirs. Those applications can
  sign people in with their console account (OpenID Connect).
- **Instructions for people**: a text in the team's policy that the gateway
  puts first in the system instruction of those requests, and the
  application can show.

**Visibility**

- *Consumo*: cost, tokens, errors, requests refused and latency, by team,
  agent, application (on behalf of people), person, model, provider or label (`X-Stratum-Labels`), with a daily
  series.
- **Estimated environmental impact** of every request: energy, water and
  CO2e, as a range, with the method and data of
  [EcoLogits](https://github.com/mlco2/ecologits). Shown in Consumo, per 1,000 tokens in
  Modelos, and on the home page. Models without an estimate are counted as
  missing, never as zero.
- Request logs (metadata only, never prompts) with CSV export, an audit log of every change
  in the console, alerts by email or Slack webhook, a live model catalog
  with prices, and Prometheus metrics and OpenTelemetry traces with the GenAI
  semantic conventions; each organization's month per team and model for
  Prometheus, Grafana or Datadog, with dashboards and alerting rules
  ([docs/console/metrics.md](docs/console/metrics.md)); and signed
  webhooks (Standard Webhooks, CloudEvents) of alerts, limits, refusals by
  policy, gateways, models, people and the audit log, with retries, also to
  PagerDuty, Opsgenie and Microsoft Teams
  ([docs/console/webhooks.md](docs/console/webhooks.md)).

**Operations**

- The gateway is one Go binary (standard library only). It keeps serving
  when everything but the LLM provider is down: configuration is an
  in-memory snapshot, persisted encrypted, and neither the control plane,
  a database nor Valkey is called on the request path.
- Helm charts for both planes, highly available by default; SLO burn-rate
  alerting rules; a Google Cloud reference deployment with failure tests
  (Stratum: 0 errors in 52,805 requests across a rolling restart, the loss
  of a zone, a database failover and outages of Valkey and the control
  plane, [report](docs/testing/gcp-2026-10-18.md)).
- Signed multi-arch images, SBOM and SLSA provenance on every release.
- Five console roles checked on the server, sessions on the server,
  required second factor for Owner and Admin; sign-in with the
  organization's identity provider (Google Workspace, Entra ID or any
  OpenID Connect provider), to the console and to its applications
  ([docs/console/sso.md](docs/console/sso.md)).
- The organization's brand: its colors (kept legible in both themes), logos
  and a few messages of its own, in versions
  ([docs/console/brand.md](docs/console/brand.md)).
- A versioned API for integrations, `/api/v1` with its OpenAPI 3.1
  contract: everything a service token may manage or read, with problem
  details, cursors, entity tags, idempotency keys and rate limit fields;
  with a service token or OAuth 2.0 client credentials (a secret or
  private_key_jwt, 15-minute tokens)
  ([docs/console/api-v1.md](docs/console/api-v1.md)); and the same
  operations as an MCP server at `/api/v1/mcp`, for agents that administer
  Stratum, with the token's permissions and none of its secrets
  ([docs/console/mcp.md](docs/console/mcp.md)).
- The AI cost in FOCUS 1.4, the FinOps format of the cloud bills, for
  Vantage, CloudZero, Cloudability, Finout or a data warehouse: from
  Consumo or `GET /api/v1/usage/focus`
  ([docs/console/focus.md](docs/console/focus.md)).

The console speaks English and Spanish (each person chooses); the API, the
docs and the code are in English.

<table>
<tr>
<td><img src="docs/images/inicio.png" alt="Inicio: the organization at a glance"></td>
<td><img src="docs/images/modelos.png" alt="Modelos: the catalog, with prices and emissions per 1,000 tokens"></td>
</tr>
</table>

## How it is built

Two planes:

- **Gateway (data plane)**, which runs in your network, next to your
  applications.
- **Control plane**, where you manage teams, keys, policies and providers,
  and see usage. It can run anywhere; gateways only pull configuration from
  it and report usage (metadata only) to it.

See [docs/architecture](docs/architecture/overview.md).

> **Stable from 1.0.** What does not break within 1.x, and what is not
> promised, is in [docs/compatibility.md](docs/compatibility.md). Upgrading
> from an earlier release: [docs/upgrading.md](docs/upgrading.md).

## Quick start: standalone gateway

No control plane needed: describe teams, keys and providers in a file.

```sh
# 1. Hash a developer key (the raw key is never stored)
echo -n "my-team-key" | docker run --rm -i ghcr.io/getstratum/stratum-gateway hash-key

# 2. Put the hash in a copy of deploy/standalone/stratum.example.json
cp deploy/standalone/stratum.example.json stratum.json

# 3. Run the gateway
docker run --rm -p 20128:20128 \
  -v "$PWD/stratum.json:/etc/stratum/stratum.json:ro" \
  -e STRATUM_CONFIG_FILE=/etc/stratum/stratum.json \
  -e OPENAI_API_KEY -e ANTHROPIC_API_KEY \
  ghcr.io/getstratum/stratum-gateway

# 4. Point any OpenAI SDK at it
curl http://localhost:20128/v1/chat/completions \
  -H "Authorization: Bearer my-team-key" \
  -d '{"model": "openai/gpt-4o-mini", "messages": [{"role": "user", "content": "Hello"}]}'
```

Send `SIGHUP` to reload the file. A broken file is rejected and the previous
configuration keeps serving.

## Quick start: with the control plane

```sh
cp deploy/compose/.env.example deploy/compose/.env   # fill in the secrets
make up                                              # PostgreSQL + control plane on :3000
```

Then follow the comments in `deploy/compose/docker-compose.yml` to register a
gateway and start it.

## Quick start: Kubernetes

One chart for a demo, a non-production environment or production, by
profile ([deploy/helm/stratum](deploy/helm/stratum/README.md),
[docs/deploy](docs/deploy/README.md) for on-premise, OpenShift, EKS, GKE
and AKS):

```sh
# A demo in minutes: the demo organization and a mock LLM (DEMO ONLY)
helm install stratum oci://ghcr.io/getstratum/charts/stratum -n stratum-demo --create-namespace \
  -f values-demo.yaml

# Non-production: its own secrets, the organization and its Owner made for you
helm install stratum oci://ghcr.io/getstratum/charts/stratum -n stratum-test --create-namespace \
  -f values-nonprod.yaml --set global.domain=test.example.com \
  --set bootstrap.orgName="Acme (pruebas)" --set bootstrap.ownerEmail=ana@acme.com
```

The same with Docker Compose: [deploy/demo](deploy/demo/README.md) and
[deploy/nonprod](deploy/nonprod/README.md).

### The component charts (highly available)

```sh
# Control plane: two stateless replicas on your PostgreSQL
helm install stratum-control-plane oci://ghcr.io/getstratum/charts/stratum-control-plane -n stratum \
  --set existingSecret=stratum-control-plane

# Gateways
helm install stratum oci://ghcr.io/getstratum/charts/stratum-gateway -n stratum \
  --set controlPlane.url=https://stratum-cp.example.com \
  --set existingSecret=stratum-gateway
```

Replicas across zones, disruption budgets and zero-capacity-loss rollouts by
default; the gateway drains streams on shutdown and the control plane applies
its database migrations itself. See
[deploy/helm/stratum-control-plane](deploy/helm/stratum-control-plane/README.md)
and [deploy/helm](deploy/helm/README.md) for the gateway.

To try the whole highly available topology on Google Cloud (Terraform, GKE
Autopilot, global load balancer, Cloud SQL HA, Memorystore) and run failure
tests against it, see [deploy/gcp](deploy/gcp/README.md).

## Calling the gateway

| Route | Use |
|---|---|
| `POST /v1/...` | OpenAI-compatible. The provider comes from `"model": "provider/model"`, or from the team policy when it allows a single provider. A request without `"model"` goes to the policy's default model, when it has one. |
| `POST /proxy/{provider}/...` | Explicit provider, e.g. `/proxy/anthropic/v1/messages` for the Anthropic SDK. |
| `GET /v1/models` | The models the caller may use, in the OpenAI format: first the organization's routes (`stratum/<name>`) with at least one model the policy allows, then the organization's models (from the console's catalog, of the providers it configured, not turned off) that the policy allows. Each `id` is `provider/model`, which `/v1/...` accepts as is, and `kind` says what the model is for (`chat`, `embedding`, `image`, `transcription`, `speech`, `moderation`, `other`; a route, its first model's), so a chat client can offer only chat models; `capabilities` says what a chat model can do besides text, `tools` and `vision` (it reads images; a route, only what all its models can do). The policy's default model or route says `"default": true`. An agent with a fixed model sees only that one. |
| `GET /v1/stratum/mcp` | The MCP servers the caller's policy lets it use (ADR-0016): `{ "servers": [{ "name", "description", "all_tools", "always_on" }] }` (`always_on`: applications offer it without the person choosing it). Which tools of each one it may call is what `tools/list` at `/mcp/<name>` answers, already filtered. |
| `GET /v1/stratum/instructions` | The instructions for people the gateway adds to the caller's requests (`{"instructions": "...", "id": "..."}`, or nulls): only a key acting for a person, with `X-Stratum-User`, gets any. An application shows them to the person. |
| `GET`, `POST`, `DELETE /mcp/{server}` | The organization's MCP servers, for agents ([ADR-0016](docs/adr/0016-mcp-proxy.md)): Streamable HTTP, with the agent's Stratum key; the server's credential is added by the gateway: a header, a GitHub App's installation token that the gateway asks GitHub for and renews ([ADR-0025](docs/adr/0025-mcp-server-credentials-github-app.md)), or a Google service account's token for the person of each call ([ADR-0026](docs/adr/0026-mcp-server-credentials-google-service-account.md)). Only the tools the caller's policy allows are listed and can be called. MCP 2025-06-18 with sessions and 2026-07-28 without them; from 2026-07-28, `Mcp-Method` and `Mcp-Name` must say what the body says ([ADR-0023](docs/adr/0023-mcp-2026-07-28.md)). |
| `GET /livez`, `GET /readyz` | Probes. Readiness depends only on having a configuration and not draining. |
| `GET /metrics` (admin port `:9090`) | Prometheus metrics. Keep the admin port private. |

Developers authenticate with `Authorization: Bearer <key>` or `x-api-key: <key>`.

Any request may carry `X-Stratum-Labels: topic_legal, feature_summaries`: up
to 8 labels of lowercase letters, digits and `_`, which travel with its usage
record and group it in the console's Consumo. A malformed label is refused
with `invalid_labels` rather than dropped, so a typo does not quietly skew
the reports.

An agent can have a **fixed model**, set in the console: every request of
its key goes to that provider and model, whatever model it asks for (it
need not send one), still within the team's policy. The response carries
`X-Stratum-Routed-To: provider/model`. An Anthropic Messages request
against an OpenAI-compatible model is refused with `agent_model_mismatch`;
an OpenAI-format request against an Anthropic model goes to Anthropic's
OpenAI SDK compatibility endpoint, and is measured like any other.

**Routes** (model aliases, [ADR-0015](docs/adr/0015-model-aliases.md)): an
organization defines in Modelos → Rutas a name and up to four models in
order. A request for `"model": "stratum/rapido"`, or an agent whose fixed
model is the route, goes to the first of them the team's policy allows. If
its provider is paused, cannot be reached, or answers 429 or 5xx after the
gateway's retries, the gateway tries the next one, always before anything
reached the client; never after a timeout or a connection that broke once
the request was sent, since the provider may have run it. The response says
which model answered in `X-Stratum-Routed-To`, the usage record is that
model's, and a request that went past the first carries the label
`routed_fallback` (`stratum_alias_fallbacks_total` counts them). A policy
can do the same for requests that name a model directly: with *Respaldo en
otro proveedor con el mismo modelo*, the same model and version at another
provider, as the catalog's `same_model` says, waits behind it
([ADR-0034](docs/adr/0034-same-model-fallback.md)). Changing
the models of a route changes them for every application at the next sync.
A route's model can name one configuration of its provider, so a route
can go from one Azure OpenAI region or OpenAI account to another; a
configuration can be only for routes. Gateways do not translate between
API formats: an OpenAI-format request goes to any model of a route,
Anthropic's through its OpenAI-compatible endpoint, and a Messages request
only to its Anthropic models. A standalone config file can carry the same
list (`model_aliases`).

An application built on the gateway (a chat portal, an internal assistant)
can act **on behalf of people**. Its agent is marked in the console as one
that acts for people, and each request names the person with
`X-Stratum-User: <person id>`: the gateway then applies that person's team
policy, quota and budget, and reports the usage as theirs. The ids come from
the people directory each gateway gets in its sync, so the header resolves
without calling the control plane. A key that does not delegate and sends the
header is refused with `delegation_not_allowed`; a person who is not in the
directory, is deactivated, has no team or had access to applications taken
away gets `unknown_user`. Keep such a key on a server, never in a browser:
it can act for anyone in the organization.

The team's policy can carry **instructions for people**: a text the gateway
puts first in the system instruction of those requests (`X-Stratum-Instructions`
in the response names the version), never in an agent's or a key's own. The
application can read them from `GET /v1/stratum/instructions` and show them.
See [Teams, limits and alerts](docs/console/teams.md).

**External decision services** (`STRATUM_DECISION_URLS`) let other services
decide on each request after the gateway's own checks and before it goes to
the provider, for rules that do not belong in the gateway: an agent repeating
the same request, a budget per task, an agent paused by hand. They get
metadata and a SHA-256 of the content, never the text; they answer allow
(optionally adding labels and `X-Stratum-*` response headers) or deny with a
status and a code, and later get how each request ended. A request may name
its task with `X-Stratum-Task: <1 to 100 letters, digits and . _ : ->`.
They are also asked about each MCP tool call the policy allows, with the
server and the tool, and the arguments if the operator turns that on: an
approval before a sensitive tool, rules on what it may be called with.
Protocol: [Decision services](docs/architecture/decision-services.md);
why: [ADR-0014](docs/adr/0014-decision-services.md).

**External guardrails** check what goes to a model and what comes back,
as each team's policy says: Azure AI Content Safety (Prompt Shields and
harm categories), Amazon Bedrock Guardrails, Lakera Guard, the OpenAI
moderation API, or Llama Guard on your own servers. The gateway asks them
after PII and DLP, blocks (403 `guardrail_blocked`) or only marks what they
flag, and records which one did, never the text. Answers are checked too:
a streamed one in parts as it comes, each part held until it is checked. Configured in the console (Guardrails); why:
[ADR-0024](docs/adr/0024-external-guardrails.md).

**An agent reports a problem.** `POST /v1/stratum/incidents` with its key and
`{ "what": "<what happened, 20 to 4000 characters>", "about": "agent" |
"chat" | "other", "task": "<task>" }`: the gateway passes it on, with the
agent, team and person its key is, to the incident service (Stratum
Enterprise → Incidentes) and answers 201 with its reference (`INC-0042`).
The agent needs no other secret and only talks to the gateway. Requests
records that it reported, never what. Why:
[ADR-0021](docs/adr/0021-agent-incident-reports.md).

**An agent's results.** The task a request names stays on its record, and
when the task ends the application says how: `POST /v1/stratum/tasks/<task>`
with `{ "outcome": "resolved" | "escalated" | "failed", "reason": "<code>" }`.
Agentes shows, for each agent, the share of its tasks it resolved on its own
and handed over to a person, why, and what a task costs and takes; tasks with
requests and no end show as open. With `X-Stratum-Agent-Version` on its
requests and ends, the results also come by version of its instructions, to
see what a change of prompt did. Why:
[ADR-0019](docs/adr/0019-task-outcomes.md).

**Traces.** With `OTEL_EXPORTER_OTLP_ENDPOINT` set, the gateway sends
OpenTelemetry spans to your collector (OTLP/HTTP in JSON, no dependencies):
its own span as a child of the client's `traceparent`, one for the decision
services and one for the call to the provider with the GenAI conventions'
attributes. Metadata only, never the prompt. The provider gets a
`traceparent`, so the trace goes on through it.
See [Traces](docs/architecture/traces.md) and [ADR-0013](docs/adr/0013-traces.md).

## Gateway configuration

| Variable | Default | Purpose |
|---|---|---|
| `STRATUM_CP_URL` | | Control plane URL (control plane mode). Must be https unless `STRATUM_CP_ALLOW_HTTP=true`. |
| `STRATUM_SYNC_TOKEN`, `STRATUM_INSTANCE_ID` | | Issued when you register the gateway in the control plane. |
| `STRATUM_CP_CLIENT_CERT` / `STRATUM_CP_CLIENT_KEY` | | Control plane mode: a certificate and its key (PEM files) the gateway presents to the control plane, for a way in that asks for one (mutual TLS, ADR-0029). Read again when the files change, so a renewal needs no restart. |
| `STRATUM_CP_CA_FILE` | | Control plane mode: the CAs trusted for the control plane's certificate *instead of* the system roots (a console behind a private CA). |
| `STRATUM_CONFIG_FILE` | | Standalone mode: path to the configuration file. |
| `STRATUM_SNAPSHOT_KEY` | | 64 hex chars. Enables the encrypted snapshot on disk and, with `STRATUM_VALKEY_URL`, its shared copy in Valkey, so the gateway can start while the control plane is unreachable. |
| `STRATUM_SNAPSHOT_PATH` | `/var/lib/stratum/snapshot.bin` | Where the snapshot is stored. |
| `STRATUM_SNAPSHOT_SHARED` | `true` | Keep the encrypted snapshot in Valkey too, so a new replica can start during a control plane outage. Needs Valkey and the snapshot key. See [Starting without the control plane](#starting-without-the-control-plane). |
| `STRATUM_SNAPSHOT_BOOTSTRAP_TIMEOUT` | `10s` | How long a starting gateway waits for the control plane before it serves the copy in Valkey. |
| `STRATUM_LISTEN_ADDR` / `STRATUM_ADMIN_ADDR` | `:20128` / `:9090` | Public and admin listeners. |
| `STRATUM_SYNC_INTERVAL` / `STRATUM_FULL_RESYNC_INTERVAL` | `30s` / `10m` | Delta sync cadence and full resync cadence. |
| `STRATUM_USAGE_PUSH` | `true` | Control plane mode: report each request's usage (metadata only) to the control plane, for the console's usage, spend and logs (ADR-0009). |
| `STRATUM_USAGE_INTERVAL` / `STRATUM_USAGE_BUFFER` | `10s` / `100000` | How often usage is sent, and how many records are kept while the control plane is unreachable (past that, new ones are dropped and counted). |
| `STRATUM_MCP_CATALOG_INTERVAL` | `10m` | Control plane mode: how often the gateway lists the tools of each MCP server (`tools/list`, never a call) and reports them to the console, which shows them to whoever administers the servers (ADR-0016). Also when the servers change. `0` turns it off. |
| `STRATUM_MAX_INFLIGHT` | `1024` | Concurrent requests before shedding load with 503 + `Retry-After`. |
| `STRATUM_CAPACITY_RPS_PER_CPU` | `1000` | Model requests per second one CPU takes with the gateway's own time under target (p50 1 ms, p99 3 ms), from the capacity bench ([gateway/bench](gateway/bench/README.md)). Times the gateway's CPUs it is its capacity, in `/metrics` and in Gateways. |
| `STRATUM_MAX_RPS` | `0` | Turn away model requests over this many per second with 503 `over_capacity` + `Retry-After`: `0` off, `auto` the gateway's capacity, or a number. |
| `STRATUM_CPU_REQUEST_MILLICORES` | | The pod's CPU request (the chart sets it): the CPUs the capacity counts on when there is no CPU limit. |
| `STRATUM_UPSTREAM_CONNECT_TIMEOUT` | `5s` | Max wait to connect to a provider, DNS included (100ms to 1m). With a route (`stratum/<name>`), it is what an unreachable first model costs each request until its breaker opens. |
| `STRATUM_UPSTREAM_HEADER_TIMEOUT` | `120s` | Max wait for the provider's first response byte. |
| `STRATUM_STREAM_IDLE_TIMEOUT` | `60s` | Max silence between streamed chunks. |
| `STRATUM_GUARDRAIL_STREAM_CHARS` | `500` | With a guardrail that blocks answers: the characters of a streamed answer held and checked at a time (50 to 20000; the first part is 120 or less). Smaller arrives smoother and costs more questions to the guardrail (ADR-0024). |
| `STRATUM_UPSTREAM_RETRIES` / `STRATUM_UPSTREAM_RETRY_MAX_WAIT` | `2` / `5s` | Retries before the first byte reaches the client, after an error connecting to the provider or a 429/502/503/504 from it, and the most time spent waiting between them (ADR-0010). `0` turns retries off. |
| `STRATUM_RETRY_BUDGET_RATIO` | `0.2` | Retries allowed per request on average, so a provider that is down does not get the traffic multiplied. |
| `STRATUM_BREAKER_THRESHOLD` / `STRATUM_BREAKER_COOLDOWN` | `5` / `30s` | Provider failures in a row after which requests to it are answered at once with 503 `provider_unavailable`, and for how long before a probe. `0` turns the breaker off. |
| `STRATUM_DECISION_URLS` | | Up to four external decision services, comma-separated base URLs, asked before each request goes to the provider (below). Empty: off. |
| `STRATUM_DECISION_TIMEOUT` / `STRATUM_DECISION_FAIL` | `200ms` / `open` | How long the gateway waits for all of them, and what it does when one does not answer: `open` sends the request, labelled `decision_skipped`; `closed` refuses it with 503 `decision_unavailable`. |
| `STRATUM_DECISION_TOKEN` | | Bearer token sent to the decision services. |
| `STRATUM_DECISION_TOOL_ARGUMENTS` | `false` | MCP tool calls go to the decision services with their arguments, not only their hash (ADR-0017). |
| `OTEL_EXPORTER_OTLP_ENDPOINT` / `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` | | OpenTelemetry collector for the gateway's spans, OTLP/HTTP in JSON (port 4318). The first gets `/v1/traces` appended, the second is used as is. Empty, or `OTEL_TRACES_EXPORTER=none`: no spans. |
| `OTEL_TRACES_SAMPLER` / `OTEL_TRACES_SAMPLER_ARG` | `parentbased_always_on` | Which requests are traced: `always_on`, `always_off`, `traceidratio` with a ratio, and their `parentbased_` forms, which follow the client's decision. |
| `OTEL_SERVICE_NAME`, `OTEL_RESOURCE_ATTRIBUTES`, `OTEL_EXPORTER_OTLP_HEADERS`, `OTEL_EXPORTER_OTLP_TIMEOUT`, `OTEL_BSP_*` | `stratum-gateway`, ... | As in the OpenTelemetry SDKs (timeouts and delays in milliseconds). `OTEL_EXPORTER_OTLP_PROTOCOL` may only be `http/json`. |
| `OTEL_EXPORTER_OTLP_METRICS_ENDPOINT` (or `OTEL_METRICS_EXPORTER=otlp` with `OTEL_EXPORTER_OTLP_ENDPOINT`) | | Also push the metrics of `/metrics` to an OTLP backend, OTLP/HTTP in JSON, every `OTEL_METRIC_EXPORT_INTERVAL` ms (60000), with `OTEL_EXPORTER_OTLP_METRICS_HEADERS`. The GenAI histograms arrive with their OpenTelemetry names. Unlike the SDKs, the traces' endpoint alone does not turn it on. |
| `STRATUM_TRACE_PROPAGATION` | `true` | Send `traceparent` to the provider and the decision services: the gateway's span with traces on, the client's own with them off. `false` sends none. |
| `STRATUM_DRAIN_DELAY` / `STRATUM_SHUTDOWN_TIMEOUT` | `5s` / `10m` | Graceful shutdown: readiness fails first, then in-flight streams get up to the timeout to finish. |
| `STRATUM_PII_ENABLED` | `true` | Global switch for PII/DLP scanning (actions are set per policy). |
| `STRATUM_PII_CACHE_ENTRIES` | `8192` | Messages whose PII/DLP scan result is kept, by SHA-256 (never the text), per generation of two: the history a conversation resends is not scanned again. `0` turns it off. |
| `GOGC` / `GOMEMLIMIT` | `200` / 90 % of the memory limit | Go's collector. When the environment does not set them, the gateway sets `GOGC=200` at start and, if its container has a memory limit, `GOMEMLIMIT` at 90 % of it: agents send requests of hundreds of KB, and at Go's default the collector put milliseconds on the gateway's p99. |
| `STRATUM_PROVIDER_SIGNALS` | `true` | The gateway's own provider signal (ADR-0033): a route's model that answers much slower than in the hour before goes to the end of its routes for 10 minutes. An organization can turn it off in Proveedores. |
| `STRATUM_SIGNAL_URL`, `STRATUM_SIGNAL_TOKEN` | empty | An outside source of provider signals (an SLA predictor, a status page), polled every `STRATUM_SIGNAL_INTERVAL` (5 s); with a token it may also push to the admin listener. [Contract](docs/architecture/provider-signals.md). |
| `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_SESSION_TOKEN`, `AWS_CONTAINER_CREDENTIALS_FULL_URI`, `AWS_CONTAINER_CREDENTIALS_RELATIVE_URI`, `AWS_CONTAINER_AUTHORIZATION_TOKEN(_FILE)`, `AWS_WEB_IDENTITY_TOKEN_FILE`, `AWS_ROLE_ARN`, `AWS_ROLE_SESSION_NAME` | empty | The gateway's own AWS identity, read as AWS's SDKs do, for Claude in Amazon Bedrock configurations with no credential (ADR-0035): the environment, an ECS task role or EKS Pod Identity, or an IAM role for the service account. |
| `STRATUM_PROMPT_CACHE` | `true` | Ask providers to cache the prompt when a request does not: Anthropic's automatic caching on Messages (not on Bedrock), a `prompt_cache_key` per key and task on OpenAI and Azure OpenAI. `X-Stratum-Prompt-Cache` and the label `prompt_cache_auto` say when it did. |
| `STRATUM_RECORD_CLIENT` | `true` | Each request's usage record says where it came from: the client's address and its User-Agent, shown in Requests. `false` leaves them out. They are kept as long as the request. |
| `STRATUM_INCIDENTS_URL` / `STRATUM_INCIDENTS_TOKEN` | | Where agents' reports of a problem go (`POST /v1/stratum/incidents`, ADR-0021): Stratum Enterprise's address and the token it expects. Empty: the endpoint answers 404. |
| `STRATUM_TRUSTED_PROXIES` | | Addresses or CIDRs, comma separated, of the proxies in front of the gateway (an ingress, a load balancer). Only from them is `X-Forwarded-For` believed; the client's address is then the nearest one in it that is not a trusted proxy. Empty: the connection's address. |
| `STRATUM_CORS_ALLOWED_ORIGINS` | | Comma-separated origins allowed to call the gateway from a browser. |
| `STRATUM_VALKEY_URL` | | Shared quota counters across replicas and the shared snapshot copy, e.g. `redis://valkey:6379/0` or `rediss://` for TLS. Without it each replica counts on its own. See [Quotas](#quotas-across-replicas). |
| `STRATUM_VALKEY_PASSWORD` | | Overrides the password in the URL, so the URL can live in a ConfigMap. |
| `STRATUM_VALKEY_CA_FILE` | | PEM file with the CA certificates to trust for `rediss://` instead of the system roots, for a Valkey with a private CA (Memorystore with in-transit encryption: every CA from `gcloud memorystore instances get-certificate-authority`). Read at start. |
| `STRATUM_QUOTA_SYNC_INTERVAL` / `STRATUM_QUOTA_STALE_AFTER` | `1s` / `30s` | How often usage is flushed to Valkey, and after how long without a flush the store counts as down. |
| `STRATUM_QUOTA_FAIL_MODE` | `open` | While Valkey is down: `open` keeps enforcing with last known totals plus local usage; `closed` rejects requests of teams that have a quota (503). |

## Quotas across replicas

Monthly token quotas are enforced per team. Each sync also brings the
control plane's count of the team's usage this month, from every gateway, and
the gateway never counts less than that: a restart or a replica on its own
does not reset the month, though it lags by about a minute. With one
replica, local counters are exact. With several, set `STRATUM_VALKEY_URL` so
they share one counter per team in Valkey (or Redis 6.2+):

- Valkey is **never on the request path**. Each replica checks against an
  in-memory total and flushes its usage once per second in a single atomic,
  idempotent script call that also refreshes the totals.
- Overspend is bounded by roughly one flush interval of traffic per replica.
- If Valkey is unreachable, requests keep flowing and each replica keeps
  counting locally; the backlog is written once Valkey returns, exactly once.
  During the outage a replica does not see the others' new usage, so a team
  can go over its quota by up to what the other replicas serve it meanwhile.
  If a quota is a hard billing limit, set `STRATUM_QUOTA_FAIL_MODE=closed`:
  that team's requests get 503 while Valkey is down instead.
- Run Valkey with persistence (AOF) or a replica. A Valkey that restarts
  empty resets the month's counters; the gateway reports it as
  `stratum_quota_store_regressions_total`.

Details in [ADR-0004](docs/adr/0004-quotas.md).

## Starting without the control plane

A gateway serves from its in-memory snapshot and keeps serving the last good
one while the control plane is unreachable. To let a *new* replica start
during such an outage (a pod rescheduled by Kubernetes, a scale-up, a network
cut between your datacenter and a hosted control plane), the gateways keep
the same encrypted snapshot they write to disk in Valkey as well:

- Each gateway stores it after every change; a version only replaces an
  older one, so racing replicas never put an old configuration back.
- A starting gateway tries the control plane first and uses the copy in
  Valkey only if it has not synced within `STRATUM_SNAPSHOT_BOOTSTRAP_TIMEOUT`.
- Valkey only sees ciphertext (AES-256-GCM with `STRATUM_SNAPSHOT_KEY`).
- Run Valkey **next to the gateways**, never on the far side of the link to
  the control plane: everything the gateways need to start has to live where
  they run.

Details in [ADR-0008](docs/adr/0008-snapshot-in-the-data-plane.md).

## Repository layout

```
gateway/        Go data plane (standard library only)
control-plane/  Next.js control plane and SQL migrations
api/            sync contract between the planes (JSON Schema + examples)
deploy/         Helm charts, Docker Compose, the demo, GCP reference deployment, standalone example
docs/           architecture and decision records (docs/adr)
```

## Contributing and security

See [CONTRIBUTING.md](CONTRIBUTING.md). Report vulnerabilities privately as
described in [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE) © 2026 Matech SAS, except the environmental impact method
and data in `control-plane/dashboard/lib/impacts`, ported from EcoLogits and
under the [MPL-2.0](control-plane/dashboard/lib/impacts/data/LICENSE-MPL-2.0)
file by file.
