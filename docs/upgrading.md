# Upgrading

Upgrade the **control plane first, then the gateways**. A control plane
works with gateways of the previous release, and its migrations work with
the console of the previous release, so neither step needs downtime.
Gateways newer than their control plane are not tested.

Migrations are applied by the control plane chart (an init container in
every pod), by `make up` with Docker Compose, or by you with the
`stratum-migrations` image of the same version
([chart README](../deploy/helm/stratum-control-plane/README.md#migrations)).
Back up the database before you upgrade.

## From 1.4 to 1.5

- **Claude in Amazon Bedrock** (ADR-0035, no migration): a new provider,
  `bedrock`, at the region's bedrock-mantle endpoint, in Anthropic's
  Messages format. Its credential is a Bedrock API key, an IAM access key
  as JSON, or none, and then gateways sign with the AWS identity they run
  as (EKS IAM role for the service account or Pod Identity, ECS task
  role, the `AWS_*` environment). A route can fall back from
  `anthropic/claude-…` to `bedrock/anthropic.claude-…`; the catalog lists
  the Bedrock models with their `same_model`. Gateways before 1.5 do not
  know this provider: redeploy them before adding one. In the API v1,
  `/provider-types` adds `aws`. `STRATUM_CLOUD_ALLOW_HTTP=true` (console)
  replaces `STRATUM_GOOGLE_CLOUD_ALLOW_HTTP`, which still works: a
  plain-HTTP address for these providers, only for tests against a mock.
  ([Claude in Amazon Bedrock](console/providers-and-gateways.md#claude-in-amazon-bedrock-adr-0035))

- **Gateway groups in Consumo and the API v1:** Consumo adds up usage by
  gateway group (`by=gateway_group`, filter `gateway_group`). A new
  permission, `agents.group` (Owner, Admin; a service token scope), changes
  an agent's group: the console asks for it where it asked for
  `gateways.manage`, which Owners and Admins hold too, so nothing changes
  for people. A service token needs it besides `keys.manage` to send
  `gateway_group_id` in `POST` or `PATCH /api/v1/agents`.

- **Alerts for provider signals and gateway capacity** (migration 083,
  additive): two organization-wide alert types in Alertas, *Señal de
  proveedor* and *Capacidad de los gateways*
  ([Teams, limits and alerts](console/teams.md)). Nothing is sent until
  someone sets one up. In the API v1 an alert of these types has no
  `team_id`, which `POST /api/v1/alerts` no longer requires for them.

- **What the prompt cache saved** (migration 082, additive): each request
  records what its cache reads saved and its cache writes cost on top
  (`request_logs.cache_saved_usd`, `cache_extra_usd`), and Consumo shows
  the net per group and in total, with a **Políticas** dimension
  ([Consumption](console/usage.md)). The API v1 adds `by=policy`, the
  filter `policy` and `cache` in each row and the totals. Requests
  recorded before the migration have no savings; nothing to configure.

## From 1.3 to 1.4

- **Fallback to the same model at another provider** (migration 081,
  ADR-0034): with *Respaldo en otro proveedor con el mismo modelo* on in a
  policy, a request that names a model directly, such as
  `anthropic/claude-opus-5-5`, goes on to the same model and version at
  another provider the organization configured and the policy allows
  (`vertex/claude-opus-5-5`, say) when its provider fails before anything
  reached the client. Which models are the same comes from the catalog's
  new `same_model` (Claude at Anthropic, on Vertex AI and Anthropic
  managed on Google Cloud). Such requests carry `routed_fallback` and
  `X-Stratum-Routed-To`; `stratum_same_model_fallbacks_total` counts them.
  Off by default; gateways before 1.4 ignore it.
  ([ADR-0034](adr/0034-same-model-fallback.md))

- **Provider signals** (migration 078, ADR-0033): Proveedores → *Señal*
  puts a configuration, or one of its models, at the end of the routes or
  out of them, until a time and with a reason, for an incident or a
  maintenance window. Gateways get them with each sync
  (`provider_signals`) and drop each at its end; requests whose order
  changed carry the label `routed_signal`. Gateways before 1.4 ignore them.
  Gateways also set their own by latency (migration 079), on by default:
  a model much slower than in the hour before goes to the end of its
  routes for 10 minutes. Off for an organization in Proveedores, or on a
  gateway with `STRATUM_PROVIDER_SIGNALS=false` (chart:
  `gateway.providerSignals`). And from an outside source (migration 080):
  `STRATUM_SIGNAL_URL` and `STRATUM_SIGNAL_TOKEN` (chart: `signalSource`),
  polled every 5 s, or pushed to `PUT /v1/stratum/signals` on the admin
  listener. ([The contract](architecture/provider-signals.md))
  ([Provider signals](console/providers-and-gateways.md#provider-signals-adr-0033))

- **Claude on Google Cloud** (ADR-0032, no migration): two new providers,
  `vertex` (Vertex AI, run by Google) and `anthropic-gcp` (the Claude API
  through Google Cloud Marketplace), in Anthropic's Messages format. Their
  credential is a service account's JSON key or none, and then gateways
  use the service account they run as on Google Cloud (Workload Identity),
  from the metadata server at `GCE_METADATA_HOST` or
  `metadata.google.internal`. A route can now fall back from
  `anthropic/claude-…` to `vertex/claude-…`. The catalog lists Claude
  under both. Gateways before 1.4 do not know these providers and answer
  their requests `502 provider_misconfigured`: redeploy the gateways
  before adding one. `STRATUM_GOOGLE_CLOUD_ALLOW_HTTP=true` (console) lets
  them have a plain-HTTP address: only for tests against a mock.
  ([Claude on Google Cloud](console/providers-and-gateways.md#claude-on-google-cloud-adr-0032))

- **A route between two configurations of one provider** (migration 077,
  additive): a route's model can name one configuration of its provider,
  so a route goes from one Azure OpenAI region or OpenAI account to
  another. A configuration can be **only for routes**: requests to its
  provider by name never reach it, and it does not count for "one enabled
  configuration per provider in a group" (ADR-0030). Requests and the CSV
  say which configuration answered (`provider_config` in the usage report,
  `provider_config_id` in `request_logs`). Gateways before 1.4 ignore both:
  they take a route-only configuration as one more of its provider and may
  answer requests by name with it. **Redeploy the gateways before marking
  a configuration only for routes** (the console does not check it).
  ([Rutas](console/providers-and-gateways.md#rutas))

- **A route may mix Anthropic with the other providers** (no setting): a
  request in OpenAI's format goes to a route's Anthropic models through
  Anthropic's OpenAI SDK compatibility endpoint, as an agent's fixed model
  already did; before, such a target was left out with
  `alias_format_mismatch`. A Messages request still goes only to
  Anthropic's. An OpenAI-format request to a route whose first model is
  Anthropic's now goes there, where before it skipped to the next one.

- **PII and DLP, five to seven times faster on long prompts** (no
  setting): the detectors now run only on the stretches of text that
  could hold a match, and a policy's block, redact and log rules share
  one pass over the body. They find the same things at the same places
  (a test checks it against the old way on thousands of texts). They
  run on the decoded body, without decoding it again, and a message seen
  before (the history a conversation resends) is answered from a cache of
  results kept by its SHA-256, never its text
  (`STRATUM_PII_CACHE_ENTRIES`, 8192; 0 turns it off). An 8 KB
  conversation went from about 4 ms of the gateway's own time to 0.4 ms
  at p50.

- **Long requests, without rebuilding them** (no setting): the gateway
  decodes only a request's top level and passes the members it does not
  change exactly as the client sent them (before, it decoded the whole
  body and encoded it again: whitespace and escapes such as `\u003c`
  could change, the content did not). PII and DLP read the JSON's bytes
  in place and rewrite only the strings they redact, with the same
  results (a test checks it against the decoded way on thousands of
  bodies). The body is read in one piece when the client sends its
  Content-Length. An agent's request of 300 KB went from about 9 ms of
  the gateway's own time to 1.8 ms at p50, and 64 KB from 1.8 ms to
  0.4 ms ([the bench](../gateway/bench/README.md#prompt-size)).

- **Go's collector, set for those requests**: at start the gateway sets
  `GOGC=200` and, when its container has a memory limit, `GOMEMLIMIT` at
  90 % of it, unless the environment already sets them (they keep
  priority). It logs the values it set. The overhead histograms
  (`stratum_gateway_overhead_seconds`, `stratum_gateway_phase_seconds`)
  have new buckets at 0.75, 1.5, 2, 3 and 4 ms, where the target is: a
  dashboard that lists buckets by hand needs them.

- **Capacity, limits and minimum resources** (migration 076, additive):
  each replica says with its syncs its CPUs, memory, capacity and requests
  per second, shown in Gateways
  ([Capacity, limits and minimum resources](console/providers-and-gateways.md#capacity-limits-and-minimum-resources)).
  New settings: `STRATUM_CAPACITY_RPS_PER_CPU` (chart
  `gateway.capacityPerCpu`, 1000) and `STRATUM_MAX_RPS` (`gateway.maxRps`,
  off). The chart now refuses `resources.requests.cpu` under `minCpu`
  (250m) without `allowSingleReplica`: raise the request, or set `minCpu`
  lower knowing the gateway's own time may go over its target. Three new
  alerts in the PrometheusRule.

- **What the gateway itself adds, measured** (migration 075, additive):
  gateways from 1.4 measure their own time on each request that reaches a
  provider, send it with its usage (`overhead_us`) and in a
  `Server-Timing` header, and export `stratum_gateway_overhead_seconds` and
  `stratum_gateway_phase_seconds`. Requests shows it per request and
  Gateways p50 and p99 per gateway
  ([What the gateway itself adds](console/providers-and-gateways.md#what-the-gateway-itself-adds)).
  Upgrade the console first: an older one ignores the field. The migration
  adds a partial index on `request_logs`; on a large table it takes a
  while, once.

- **Prompt cache asked for by the gateway** (no migration): gateways from
  1.4 add Anthropic's automatic caching to Messages requests without any
  `cache_control`, and a `prompt_cache_key` per key and task to OpenAI and
  Azure OpenAI requests without one
  ([Prompt cache](console/providers-and-gateways.md#prompt-cache)).
  Writing a prefix to Anthropic's cache costs 1.25 × its input once, so
  one-off long prompts cost a little more; repeated ones much less.
  `STRATUM_PROMPT_CACHE=false` (chart: `gateway.promptCache`) turns it off.

- **What a provider promises about the data** (migration 074, additive):
  a provider configuration can be marked *Sin retención de datos (ZDR)*
  and *Sin entrenamiento*, with what backs it, and a policy can require
  them (`require_zdr`, `require_no_training`; in the API v1 too).
  Gateways from 1.4 refuse an unmarked provider under those rules (403
  `provider_not_zdr`, `provider_may_train`), skip it in routes and label
  the requests a marked provider answered (`zdr`, `no_training`). Older
  gateways ignore the rules: upgrade every gateway before turning one on
  ([Teams](console/teams.md#what-is-enforced-and-what-is-not)). Nothing
  changes until someone marks a provider or turns a rule on.

- **Which rules decided each request** (migration 073, additive): the
  console keeps every version of every policy (`policy_versions`, filled
  for existing policies by the migration), and gateways from 1.4 report
  with each request its policy and version, their configuration's version
  and the `version` each decision service answers (optional in
  `/v1/check`). Requests shows them and the policy as it was
  ([Teams](console/teams.md#which-version-of-a-policy-decided-a-request));
  the API v1 adds the fields to requests and
  `GET /api/v1/policies/{id}/versions/{version}`. Upgrade the console
  before the gateways: an older console ignores the new fields. Decision
  services may start answering `version` at any time; older gateways
  ignore it.

- **The organization's brand** (migration 072, additive;
  [ADR-0031](adr/0031-organization-brand.md), [Marca](console/brand.md)):
  an Owner sets colors, logos and a few messages, and publishes them. The
  console applies them after sign-in; the portal and Stratum Enterprise
  read them with a service token that has the new scope `brand.read`
  (`GET /api/v1/brand`, `GET /api/v1/brand/assets/{sha256}`), so add it to
  their tokens. Nothing changes until a brand is published. With plans,
  the function `branding` gives it.

- **Gateway groups** (migration 071;
  [ADR-0030](adr/0030-gateway-groups.md)): a gateway gets only its group's
  agents and the providers, MCP servers and guardrails available there.
  Nothing changes until an Owner or Admin makes a second group: every
  gateway and agent is in General, and General gets everything as before.
  The gateway needs no upgrade for it. A provider may now have several
  configurations (the unique index on `provider_configs (org_id, provider)`
  goes), as long as no group has two enabled ones;
  `POST /api/internal/providers` still replaces the one a provider has,
  and adds another only with `add: true`. The API v1 adds
  `gateway_group_id` and `gateway_group_name` to agents and gateways,
  `gateway_groups` to providers, MCP servers and guardrails, and
  `gateway_name` and `gateway_group_name` to requests.

- **An MCP server's credential can be each person's own account**
  (migration 068, additive;
  [ADR-0027](adr/0027-mcp-server-credentials-each-persons-own-account.md)):
  SSO can ask for data scopes with the sign-in, and the console keeps each
  person's grant. Upgrade the gateways before turning on a server with
  this credential: older ones send no token and the server refuses their
  calls. Nothing changes until the scopes are set in **Ingreso con SSO**.

- **An action per kind of personal data** (migration 070, additive):
  `pii_type_actions` in policies (API v1 and the sync), set in the policy
  dialog. Upgrade the gateways before relying on it: older ones apply
  `pii_action` to every kind. The column `pii_types` of policies
  (migration 010) is a different thing and stays unused.

- **Connectors** (migration 069, additive;
  [ADR-0028](adr/0028-connectors-mcp-server-packages-per-provider.md)):
  packages of MCP servers per provider, starting with Google Workspace.
  The control plane reads a new feed once a day, `catalog/connectors.json`
  from the repository; set `STRATUM_CONNECTOR_CATALOG_URL`
  (`console.connectorCatalogUrl` in the chart) to a mirror, or `off` and
  apply it with `stratum-admin connectors-update --file`. Nothing is
  installed until an Owner does it. `GET /api/v1/mcp-servers` adds
  `connector_id`, `connector_app` and `own_description`.

## From 1.2 to 1.3

- **Consumo has an MCP tab, and models leave tool calls out.** An MCP tool
  call through the gateway is a request with provider `mcp`, and Consumo
  listed it among models (`mcp/<server>/<tool>`) and providers. From 1.3
  tool calls have their own dimension (`by=mcp` in `GET /api/v1/usage`,
  with the filter `mcp=<server>/<tool>`), and `by=model` and `by=provider`
  no longer return them: a script that read tool calls from those rows
  reads them with `by=mcp`. Totals by team, agent, person and label still
  count them as requests, and a tool call is no longer counted as a
  request of a model without a price.

- **SSO on a shared browser** (migration 064, additive): signing out of
  Stratum does not sign out of the identity provider, and the next person
  who typed their email and chose SSO got in as the person before, whose
  provider session was still there. When the provider answers for another
  email than the one typed, the console now asks it again to sign in
  (`prompt=login`; Google, `prompt=select_account`) and takes the account
  chosen there.

- **People waiting for approval** (migration 065, additive): with SSO set
  to *Queda pendiente de aprobación*, someone of the provider's domains
  who is not in Usuarios and signs in is created inactive, without a team,
  until an Owner or Admin approves them with a team
  ([SSO](console/sso.md#people-waiting-for-approval)). The default is as
  before: nobody is created. `GET /api/v1/users` returns them, with
  `approval` (`pending`, `rejected`); a script that counted inactive people
  may want to leave those out. New: `POST /api/v1/users/approvals`,
  `POST /api/v1/users/rejections` and the webhook event
  `stratum.user.pending`.

- **An MCP server's credential can be a Google service account**
  (migration 066, additive;
  [ADR-0026](adr/0026-mcp-server-credentials-google-service-account.md)),
  for Google Workspace's MCP servers,
  acting for the person of each call. Upgrade the gateways before turning
  one on: older ones send no token and Google refuses their calls. With
  such a server on and SSO enforced, the people directory sent to gateways
  carries the email of people the identity provider vouched for; it
  carries no emails otherwise. Whoever signed in with SSO before counts as
  vouched for, as the audit log recorded it; anyone else, from their first
  sign-in with SSO.

- **MCP servers always available in applications** (migration 067,
  additive): a server can be offered by the portal's chat without the
  person choosing it. `GET /v1/stratum/mcp` adds `always_on` to each
  server; gateways before 1.3 do not say it, and the portal then offers
  only what the person chooses.

## From 1.1 to 1.2

- **`GET /v1/models` lists custom providers' models.** The control plane
  never lists a custom provider's models (it does not call an address an
  administrator typed), so gateways before 1.2 left them out of
  `/v1/models` even for a policy that named them, and clients that pick
  from the list (chat apps, voice agents) could not offer them. Gateways of
  1.2 add the `custom-<name>/<model>` entries the caller's policy names. A
  policy with *all models* names none: name the custom models you want
  listed.

- **Streams that counted no tokens now count.** Gateways before 1.2 recorded
  0 tokens, and so charged nothing to quotas and budgets, for three kinds of
  request that providers answer with usage: an OpenAI-format request
  (`/v1/chat/completions`) to Anthropic, which goes to Anthropic's OpenAI SDK
  compatibility endpoint; a stream whose client sent its own
  `stream_options` without `include_usage`; and an OpenAI Responses stream
  (`/v1/responses`), whose usage comes in `response.completed`. Upgrade the
  gateways: such teams will reach their quotas and budgets as they should.
  An agent with a fixed Anthropic model also takes OpenAI-format requests
  now, instead of refusing them with `agent_model_mismatch`.

- **A policy can have no monthly token quota** (migration 063): an empty
  *Cuota mensual (tokens)* in Políticas, or `monthly_token_quota: null` (or
  0) in the API v1. Before, the console could not leave it empty, and a
  quota of 0, which Políticas showed as «Sin límite», was counted by the
  gateways as nothing allowed: its teams' requests were refused with
  `quota_exceeded`. The migration turns those 0s into no quota, so they get
  what the console said. A new policy still starts with 1,000,000 when the
  request does not name one. Gateways need nothing: they always read an
  empty quota as none.

- **A plan may limit a team's automations** (`automations_per_team`, for
  Stratum Enterprise's *Automatizaciones*): the console hands it to the
  organization's applications with the other entitlements, and *Mi
  organización* shows it. Without it, Stratum Enterprise keeps its own
  limit. Nothing to do.

- **The chart `stratum` (Helm):**
  - **A CloudNativePG cluster stays** (`helm.sh/resource-policy: keep`):
    `helm uninstall`, or an upgrade whose values stop naming it, no longer
    deletes it, and its volumes with it. The chart also refuses values
    that would leave out a cluster the release made (`postgresql.mode`
    other than `cnpg`): upgrade with the same `-f` files as the install,
    never `--reuse-values`. To stop using it, move the data, then delete
    the cluster by hand. Clusters made by an earlier chart get the
    annotation with this upgrade.
  - **The bootstrap Job waits for the database** (`wait-database`, before
    `wait-console`): on a new cluster it no longer uses up its retries
    before PostgreSQL takes connections. If a policy restricts the images
    or containers of Jobs in the namespace, it is the console's image.
  - **On premise through Gateway API:** `platforms/onprem-gateway-api.yaml`,
    on top of `platforms/onprem.yaml`, in place of ingress-nginx, which is
    no longer maintained. [On premise](deploy/onprem.md) has the Gateway
    and how to move an installation; `platforms/onprem.yaml` alone still
    uses ingress-nginx.

## From 1.0 to 1.1

- **An MCP server's credential can be a GitHub App** (migration 062,
  additive; [ADR-0025](adr/0025-mcp-server-credentials-github-app.md)):
  *Herramientas MCP* → a server → *Credencial: GitHub App*. Nothing changes
  for the servers you have. Gateways before 1.1 ignore it and reach the
  server without a credential: upgrade the gateways before turning one on.
  The gateways reach GitHub's API (`api.github.com`, or your GitHub
  Enterprise Server) to ask for the installation token: let them out to it.
  A refused call for want of it is recorded as `mcp_credential_unavailable`.

## From 0.9 to 1.0

1.0 is the first release with a compatibility promise: what stays stable
from here on, and how a change is announced before it breaks anything, is
in [compatibility.md](compatibility.md). Every migration in it (046 to
061) is additive. Upgrade the console first, then the gateways, then
Stratum Enterprise 1.0 if you use it: from 1.0 it reads the console
through `/api/v1`.

### Installation and organizations

- **One chart for demo, non-production and production**
  ([ADR-0022](adr/0022-deployment-profiles.md)): `stratum`, with the
  gateway's and the console's charts inside and a profile file for each
  use; and Compose for non-production in `deploy/nonprod`. Installations
  with the two charts keep working as they are. Both charts gain
  `allowSingleReplica` (only for a demo or a test) and `global.openshift`
  (no fixed user or group, for restricted-v2). `stratum-admin bootstrap`
  prepares an empty installation and can run again with nothing changing.
  The demo's files moved to `deploy/helm/stratum/files/demo` (the seed was
  `control-plane/seed/demo.sql`).
  `stratum-admin bootstrap --spec` also declares what applications next to
  the console need: teams, agents, applications that sign people in and
  service tokens (the chart's `bootstrap.spec`).

- **Suspending an organization stops its gateways too**
  ([ADR-0020](adr/0020-organizations-and-the-operator.md)). The sync now
  says the organization's state; a gateway from 1.0 refuses every request
  of a suspended organization with **403 `org_suspended`**. Gateways
  before 1.0 ignore it and keep serving it: upgrade them. `stratum-admin`
  gains `org-list`, `org-suspend` and `org-resume`.
- **Plan limits per organization** (migration 046). An organization can
  have limits that its own administrators cannot change: active people,
  active agents, teams, gateways, tokens and spend per month for every team
  together, and how many days requests are kept. Every organization starts
  without any, so nothing changes until someone sets them with
  `stratum-admin org-limits`. The monthly ones travel with the sync and
  only gateways from 1.0 enforce them (`org_quota_exceeded`,
  `org_budget_exceeded`, 429); older gateways ignore them.
- **Deleting an organization** (migration 047): `stratum-admin org-delete`
  suspends it and the daily maintenance deletes all of it 30 days later;
  `org-undelete` undoes it until then. Organizations are never deleted on
  upgrade. A new table, `platform_audit`, keeps what is done to
  organizations from outside them. `audit_log` stays append-only, except
  for the rows of an organization whose deletion is due.
- **Platform API** (migration 048): `/api/platform` lists, creates,
  suspends, deletes and sets the plan of organizations, and reads their
  usage per month, with a token that belongs to no organization
  ([docs/console/platform-api.md](console/platform-api.md)). It is closed
  until `stratum-admin platform-token-create` makes a token. If your
  console is public and the platform's clients are not, block
  `/api/platform/` at the proxy.
- **Invitations** (migration 049): people can be invited by email from
  Usuarios, and an organization's first Owner from the platform API or
  `stratum-admin org-invite`. Set `STRATUM_CONSOLE_URL` to the console's
  public address so links point there (without it, they point to the
  address the request came to), and `STRATUM_SMTP_URL` for them to go by
  email. Behind a proxy that only lets known paths through, add `/invite`.
- **Mi organización**: a new page for Owners, Admins and Auditors of an
  organization with a plan, with each limit against what it has; buttons
  that would go past a limit say "Fijado por tu plan". Nothing changes for
  an organization without one.
- **Paid functions by plan** (migration 050): a plan can list the paid
  functions it includes and the portal's seats; the Enterprise portal reads
  them at `GET /api/oidc/entitlements`. Organizations upgrade without a
  list, which means "whatever the license includes": nothing changes.
- **The prompt cache is counted and priced** (migration 052). Gateways
  before 1.0 did not read Anthropic's `cache_creation_input_tokens` and
  `cache_read_input_tokens`: a request that wrote 87,000 tokens to the
  cache was counted as a dozen, its cost was short by the same, and token
  quotas and budgets did not see it. From 1.0 `tokens_in` counts every
  input token, as the providers' usage pages do, and Requests and its CSV
  say which part was written to or read from the cache. Each part has its
  own price in Modelos; without one, Anthropic's (1.25 and 0.1 times the
  input price) and, for other providers, the input price, as before.
  Upgrade the gateways for it: older ones keep reporting without the cache.
- **Agents report problems** (ADR-0021): `POST /v1/stratum/incidents` on
  the gateway, with the agent's key, goes to Stratum Enterprise's
  Incidentes. Set `STRATUM_INCIDENTS_URL` and `STRATUM_INCIDENTS_TOKEN`
  (chart: `incidents.url`, `incidents.tokenSecret`) on the gateways, and
  the same token as `STRATUM_ENTERPRISE_INCIDENTS_TOKEN` in Stratum
  Enterprise. Without them the endpoint answers 404.
- **Where each request came from** (migration 054). Gateways from 1.0
  report the client's address and its User-Agent; Requests shows them
  and its CSV has two columns. Behind an ingress or a load balancer, set
  `STRATUM_TRUSTED_PROXIES` (chart: `gateway.trustedProxies`) to its
  addresses, or every request shows the proxy's: `X-Forwarded-For` is
  believed only from them. `STRATUM_RECORD_CLIENT=false`
  (`gateway.recordClient`) leaves both out. They are kept as long as the
  request.
- **Models that retire are told** (migration 053). When the catalog says a
  model retires and an organization names it in a policy or a route, or
  used it in the last 30 days, its Owners and Admins, and the team managers
  of the teams it touches, get an email a month before and again a week
  before (`STRATUM_SMTP_URL`), and Modelos shows it at the top. Alertas has
  a new type, «Un modelo que usa el equipo se retira», for Slack or another
  address. The catalog feed also takes the prompt cache's prices
  (`cache_write_per_mtok`, `cache_read_per_mtok`).
- **The models of each provider are listed every day**, not only when
  someone presses «Probar» in Proveedores: the control plane calls each
  enabled provider it can test, with its saved key, once a day. A model a
  provider stops listing keeps its row. `GET /api/platform/models` says,
  for the platform, which listed models the catalog lacks.
- **Refusals for a spent budget count as policy refusals** in Consumo and
  in usage reports, like a spent token quota (`budget_exceeded` was missing
  from that list).

### Integrations, observability and security

- **A language for each person and organization** (migration 055,
  additive): Mi cuenta → Idioma, Mi organización → Idioma (Owner and
  Admin), and Usuarios → Editar for people who only use applications. The
  applications next to the console get it in the OpenID Connect claim
  `locale` (scope `profile`); Spanish when nobody chose. The console
  speaks it too, English or Spanish. API: `PUT /api/session/locale`, `PATCH /api/org`,
  `locale` in `PATCH /api/users/:id` (null: the organization's).
- **Console API v1** (migration 056, additive): `/api/v1`, the API for
  integrations, with its contract at `/api/v1/openapi.json` and a reference
  at `/api/v1/docs` ([console/api-v1.md](console/api-v1.md)). **Service
  tokens work only there now**: a token sent to the console's own routes
  (`/api/users`, ...) gets 404 `use_api_v1`. Stratum Enterprise uses
  `/api/v1` from its matching release: upgrade the console and Stratum
  Enterprise together, the console first. The API's rate limit is 600
  requests a minute per credential (`STRATUM_API_RATE_PER_MIN`), shared by
  the console's replicas through Valkey when `STRATUM_VALKEY_URL` is set
  (the chart: `control-plane.valkey.url`), and per replica without it. A
  service token with `teams.manage` can now also rename a team and change
  its policy; before, only its budget.
- **The organization's figures for Prometheus**: `GET /api/v1/metrics`
  with a service token (`usage.read`; `gateways.read`, `alerts.read`,
  `users.read` add more): the month per team and model, budgets, quotas,
  gateways and alerts ([console/metrics.md](console/metrics.md)). Grafana
  dashboards and alerting rules in `deploy/observability/`; the console's
  chart makes a ServiceMonitor with `metrics.serviceMonitor.enabled`.
- **The gateways push their metrics over OTLP** when asked
  (`OTEL_EXPORTER_OTLP_METRICS_ENDPOINT`; the chart's
  `metrics.otlp.endpoint`), for backends without a Prometheus. Off unless
  set: the traces' endpoint alone does not turn it on.

- **Signed webhooks** (migration 057, additive): Webhooks, under
  Conexiones, and `/api/v1/webhooks`. The console POSTs an organization's
  events (alerts, a policy's default model, models retiring, gateways that
  stop syncing, people created or deactivated, every audit entry) to the
  URLs it subscribes, signed as Standard Webhooks says, with retries for
  about a day ([console/webhooks.md](console/webhooks.md)). Only to public
  addresses over https: a receiver inside your network needs
  `STRATUM_WEBHOOK_ALLOW_NETWORKS` (the chart's
  `control-plane.console.webhooks.allowNetworks`). Service tokens gain
  `webhooks.read` and `webhooks.manage`. Alerts' Slack and email
  destinations do not change.

- **Webhooks to PagerDuty, Opsgenie and Microsoft Teams** (migration 058,
  additive): a subscription's *Destino*, with the tool's key; and two more
  events, `stratum.limit.exhausted` (a team ran out of its budget or quota
  and the gateways refuse it) and `stratum.policy.violation` (refusals by
  policy, each minute) ([console/webhooks.md](console/webhooks.md#destinations)).
  API v1: `POST /webhook-destinations`.

- **OAuth 2.0 client credentials for the API v1** (migration 059,
  additive): **Clientes OAuth**, under Acceso, next to service tokens. A
  client authenticates with a secret or with its own key (private_key_jwt)
  at `/api/oidc/token` (`grant_type=client_credentials`) and gets a
  15-minute access token for `/api/v1` with its scopes; revoking it stops
  its tokens at once ([console/api-v1.md](console/api-v1.md#oauth-20-client-credentials)).
  Needs `STRATUM_CONSOLE_URL`. Discovery also at
  `/.well-known/oauth-authorization-server`. The audit log records the
  refused token requests; every token too with
  `STRATUM_AUDIT_CLIENT_TOKENS=all` (`console.oauth.auditTokens`).

- **One sign-in for the console and its applications** (migration 060,
  additive): signing in at the console or at an application's sign-in page
  is enough for the others in that browser, with the console session's
  limits; an application that asks for a second factor still gets one, and
  signing out of one signs out of all ([console/applications.md](console/applications.md#one-sign-in)).
  Discovery has `end_session_endpoint` (`/api/oidc/logout`): an application
  that signs people out should send them there; Stratum Enterprise's portal
  and app do from their matching release.

- **The AI cost in FOCUS 1.4**: Consumo → Exportar FOCUS, and
  `GET /api/v1/usage/focus` with its schema at `/usage/focus/schema`
  (`usage.read`), for FinOps tools ([console/focus.md](console/focus.md)).
  Nothing to migrate.

- **The console as an MCP server**: `POST /api/v1/mcp`, the API v1's
  operations as tools for agents that administer Stratum, with a service
  token or an OAuth client and its permissions; the operations that hand
  out a secret are left out ([console/mcp.md](console/mcp.md)). Nothing to
  migrate. Behind a proxy or an ingress, let `/api/v1/mcp` through as the
  rest of `/api/v1`.

- **External guardrails** (migration 061, additive;
  [ADR-0024](adr/0024-external-guardrails.md)): Conexiones → Guardrails, and
  a *Guardrails* section in each policy. Nothing changes until a policy uses
  one. Gateways before 1.0 ignore a policy's guardrails: upgrade them before
  relying on one. Refusals by a guardrail (`guardrail_blocked`,
  `guardrail_blocked_output`) count as policy refusals in Consumo and in
  the `stratum.policy.violation` webhook. API v1: `GET /guardrails`, and
  `guardrails` in policies. Gateway metrics:
  `stratum_guardrail_checks_total`, `stratum_guardrail_flagged_total`,
  `stratum_guardrail_errors_total`.
  Streamed answers are checked in parts
  (`STRATUM_GUARDRAIL_STREAM_CHARS`, 500): a client stopped midway gets an
  error event in its API's format. Stratum Enterprise's portal says so in
  the chat from its matching release; other applications should show the
  error their SDK raises.

- **MCP 2026-07-28** ([ADR-0023](adr/0023-mcp-2026-07-28.md)): gateways
  serve agents and servers of that version (no sessions) as well as the
  ones before. A request whose `Mcp-Method` or `Mcp-Name` header says
  something other than its body is now refused with 400 (JSON-RPC
  `-32020`), in any version: an agent that sends those headers wrong
  stops working. The MCP catalog tries each server without a session
  first; a server with sessions sees one more `tools/list`, refused, before
  `initialize`, only the first time each gateway lists it.

## From 0.8 to 0.9

0.9 is about measuring and governing agents by their results. Three
additive migrations; no setting to change.

- **An agent's tasks and how they end**
  ([ADR-0019](adr/0019-task-outcomes.md)). The `X-Stratum-Task` a request
  names (a model request or an MCP call) is now kept on its usage record
  (**migration 043**: `request_logs.task`, and the table
  `task_outcomes`). When a task ends, the application says how with
  `POST /v1/stratum/tasks/{task}` and its key: `{ "outcome": "resolved" |
  "escalated" | "failed", "reason": "<code>" }`, answered 202. The reason
  is a code (`customer_asked_for_a_person`), never a sentence: it is
  stored as usage metadata. The console shows each agent's results in
  Agentes (1, 7, 30 or 90 days), `GET /api/agents` says its last 30 days
  in `tasks_30d`, and `GET /api/agents/:id/tasks?days=` the detail. An
  application that never ends its tasks shows them open.
- **The version of an agent's instructions**: `X-Stratum-Agent-Version`
  (`v12`, `2026-11-18.1`, a commit) on its requests and on the end of its
  tasks, and the console cuts its results by version (**migration 044**).
  A malformed one (more than 64 characters, or anything but letters,
  digits and `. _ : -`) is **refused with 400 `invalid_agent_version`**:
  check what your agents send before you upgrade the gateways.
- **Each agent's last request**: Agentes and `GET /api/agents`
  (`last_request_at`, null after 90 days without one).
- **What each MCP server offers**
  ([ADR-0016](adr/0016-mcp-proxy.md#what-each-server-offers-from-09)):
  gateways list the tools of every MCP server turned on (`initialize`,
  `tools/list`, never a `tools/call`), with the server's credential, when
  the servers change and every `STRATUM_MCP_CATALOG_INTERVAL` (10 minutes;
  `0` turns it off), and report them to the console (**migration 045**:
  `tools`, `tools_error`, `tools_at`, `tools_gateway` on `mcp_servers`).
  So each gateway now reaches each server on its own, not only when an
  agent calls it: a server that logs or bills its connections sees them.
  Herramientas MCP shows each server's tools; `GET /api/mcp-servers`
  returns them (`providers.read`). The console still never calls a
  server.
- **The release workflow** fails when a chart cannot be pushed or tagged
  (0.8.0 was published with the gateway's chart untagged).

A 0.9 console works with 0.8 gateways: their agents have no tasks and the
MCP servers no tools until a 0.9 gateway reports them. A 0.8 console
would store each task's end a 0.9 gateway reports as one more request
(provider `stratum`, model `task`), and answer its MCP catalog with 404
(the gateway tries again later): upgrade the control plane first, as
always.

## From 0.7 to 0.8

- **MCP tool calls through the decision services**
  ([ADR-0017](adr/0017-tool-calls-decision-services.md)): with
  `STRATUM_DECISION_URLS` set, gateways ask the services about each
  `tools/call` the policy allows. A service that does not know tool calls
  sees a request with provider `mcp` and model `server/tool`. Their
  arguments go only with `STRATUM_DECISION_TOOL_ARGUMENTS=true` (chart:
  `decision.toolArguments`).
- **Requests:** a team refused an MCP server its policy does not allow is
  now recorded (model `server`, 403 `mcp_server_not_allowed`).
- **PII and DLP skip the ids and signatures of tool calls** (`tool_call_id`,
  a call's `id`, Gemini's `thought_signature`, the `signature` of a
  thinking block, the `encrypted_content` of a reasoning item): provider
  values sent back as they came, that the API key pattern mistook for keys.
  A call's arguments and every tool result are still scanned.
- **MCP tool calls fail closed** when the decision services do not answer
  (`STRATUM_DECISION_TOOL_FAIL=closed`, chart `decision.toolFailMode`),
  and wait for them up to a second (`STRATUM_DECISION_TOOL_TIMEOUT`,
  `decision.toolTimeout`). Model requests keep `STRATUM_DECISION_FAIL` and
  `STRATUM_DECISION_TIMEOUT`. For the previous behaviour, set
  `STRATUM_DECISION_TOOL_FAIL=open`.
- **Images and transcriptions** ([ADR-0018](adr/0018-images-and-transcriptions.md)):
  `/v1/images/generations` and `/v1/audio/transcriptions` (multipart) go
  through the policy, PII and DLP (the prompt), the decision services and
  Requests, priced per image and per minute of audio beside the tokens.
  **Migration 042**, additive: `images` and `audio_seconds` on
  `request_logs`; `cost_per_image` and `cost_per_audio_minute` on
  `ai_models` and `org_model_settings`. New `STRATUM_MAX_AUDIO_BYTES`
  (25 MiB). An image or a transcription without a model is refused
  (400 `model_required`): the policy's default model is for chat.
- **MCP requests take `X-Stratum-Labels`**, as model requests do: the
  labels go to the decision services and into Requests (the portal's
  `portal` and `with_tools` were lost). Malformed labels are refused with
  400 `invalid_labels`.
- **PII: a phone stands on its own.** Digits inside an identifier (an
  approval id like `ap_4088b3752e56`, a hash, a digest) are no longer
  redacted as a phone: the guard's approval id reached the person as
  `ap_[REDACTED:PHONE]6`.
- **DLP: names made of words are not keys.** The generic API key pattern
  (32+ letters, digits, `-` and `_`) now needs one stretch of 20+
  characters between `-` and `_` with letters and digits. Container, pod
  and release names (`stratum-demo-enterprise-stratum-gateway-1`), UUIDs
  and ids like `fc_<uuid>` no longer count as secrets: a team with
  `dlp_action: block` could not send the model the result of `docker ps`.
  Provider prefixes (`sk-`, `ghp_`, `AKIA`, `aig_`) and long random runs
  still count.
- **`GET /v1/stratum/mcp`:** the MCP servers a caller's policy allows,
  with the description written in the console (now in the sync too).
- **Migration 041, additive:** nullable `vision` and `tools` columns on
  `ai_models`, `provider_models` and `org_model_settings`: what a chat model
  can do besides text. Gateways say it in `GET /v1/models`
  (`capabilities`). Test each provider's connection again for what the
  providers say about it; until then, the catalog and the model's ID
  decide.

## From 0.6 to 0.7

- **Migration 040, additive:** the table `mcp_servers` and
  `policies.mcp_tools` (empty: no MCP server).
- **MCP tools for agents** ([ADR-0016](adr/0016-mcp-proxy.md)): gateways
  serve `/mcp/<server>`. Nothing changes until a server is added in
  *Herramientas MCP* and a policy allows its tools. Upgrade the gateways
  first: older ones answer 404 to `/mcp/`.
- **Inline images and PII:** gateways no longer scan base64 images and files
  that a request carries inline. Before, their digits could be flagged as a
  phone or a card, and redaction corrupted the image.

## From 0.5 to 0.6

- **Migration 038, additive:** a nullable `kind` column on `ai_models`,
  `provider_models` and `org_model_settings`. Nothing is backfilled: a
  model with no kind takes it from its ID.
- **Models have a kind** (chat, embeddings, images, speech to text, text to
  speech, moderation, other; [Kinds of model](console/providers-and-gateways.md#kinds-of-model)).
  The policy dialog opens on chat models; the others are one click away.
  Gateways of 0.6 say the kind in `GET /v1/models`; older ones leave it out,
  and clients that read it (the Enterprise portal) treat a model without
  one as chat.
- **Migration 039, additive:** `policies.default_model`,
  `request_logs.alias` (the route a request asked for, reported by 0.6
  gateways) and the table `default_model_notices`.
- **A policy can have a default model** ([Default model](console/providers-and-gateways.md#default-model)).
  Gateways before 0.6 ignore it: they neither mark it nor send model-less
  requests to it. Upgrade the gateways, then set defaults. Owners, Admins
  and team managers get an email when one stops working as set; set
  `STRATUM_SMTP_URL` if it is not.
- **Routes fall back on a 404** from the provider (the model is not there
  any more), not only on 429 and 5xx.
- **Test the connection again** to providers whose list says what each model
  is (Mistral, Together, OpenRouter): until then their models outside the
  catalog take the kind from their ID. Together's model list was read as
  empty before; it now lists its models.

## From 0.4 to 0.5

Tested from 0.4.0: its migrations and the demo organization, then the 0.5
migrations on top (035 to 037 applied). The whole release was also run
end to end on Docker Desktop with real providers (Groq and Gemini, free
tiers) and the Enterprise portal: 34 cases, all passing after the fixes
they found (#111, #112, #113).

**What to know before you upgrade**

- **Three migrations (035 to 037), all additive.** A column with a default
  (035) and two new tables (036, 037); nothing is rewritten or backfilled.
- **Upgrade every gateway before you create routes.** A gateway before 0.5
  refuses `stratum/<name>` as an unknown provider. The console warns in
  *Modelos* while one of them is syncing. Decision services
  (`STRATUM_DECISION_URLS`) and traces (`OTEL_EXPORTER_OTLP_ENDPOINT`) are
  gateway settings, off until you set them.
- **Requests to a model without a price now have no cost, not 0.** Neither
  the organization's price nor the catalog's: `request_logs.cost_usd` is
  NULL, *Requests* says "Sin precio", the CSV leaves the cell empty, and
  *Consumo* leaves them out of the estimate and says how many. Rows logged
  before the upgrade keep their 0. If you query `request_logs` yourself,
  sum with `COALESCE(cost_usd, 0)` and count `cost_usd IS NULL` apart.
- **A route skips a provider it cannot reach.** With a next model, an error
  connecting is not retried; `STRATUM_UPSTREAM_CONNECT_TIMEOUT` (5 s, chart:
  `gateway.upstreamConnectTimeout`) bounds what an unreachable provider
  costs each request until its breaker opens.
- **PII redaction changed for overlapping matches.** A card number is no
  longer also flagged as a phone, and nothing of it is left in the text
  (0.4 could leave its last digits). Content flags of new requests show one
  type where 0.4 showed two.
- **Go 1.26.11** (GO-2026-6859 in `net/http`): if you build your own
  gateway image, build it with this toolchain or later.
- **New in the console, off until used:** service tokens (*Tokens de
  servicio*) and, per application, letting an Auditor read a person's
  history (*Aplicaciones*).
- **Docker Compose:** `git pull` and `make up`.

## From 0.2 to 0.3

Tested from 0.2.0: its migrations and the demo data, with request logs
already in place, then the 0.3 migrations on top (026 to 032 applied, old
rows kept as they were). A 0.3 control plane sends gateways fields that a
0.2 gateway ignores, so syncing keeps working while you upgrade them.

**What to know before you upgrade**

- **Eight migrations (025 to 032), all additive.** New columns and tables;
  nothing is rewritten. 026 backfills the month's usage per team for this
  month and the previous one from `request_logs`, so on a large table it
  takes a while; 032 does not estimate old requests (see below).
- **Upgrade every gateway before relying on what they enforce.** A 0.2
  gateway ignores, until it is replaced:
  budgets that cut and the maximum tokens per request (026, *Políticas*);
  instructions for people (031);
  `X-Stratum-User`: a request from a key that acts for people is served and
  counted as the agent's own, under the agent's team policy (028);
  `X-Stratum-Labels`: the request is served, without labels (029);
  and `GET /v1/models`. The console lists the versions each gateway reported
  in its last syncs (*Gateways*).
- **Alerts are now sent.** Active alerts, by email or Slack webhook, once
  per alert and month. Email needs `STRATUM_SMTP_URL`; webhooks go only to
  the hosts in `STRATUM_ALERT_WEBHOOK_HOSTS` (chart: `console.alerts.*`,
  default `hooks.slack.com`). Review your alerts before upgrading if some
  were set up only as a reference.
- **`STRATUM_CONSOLE_URL`** (chart: `console.publicUrl`), the console's
  public https address, is new: alert messages link to it, and it is the
  issuer when your own applications sign people in with their console
  account (OIDC, [applications](console/applications.md)). Without it,
  alerts have no links and OIDC is off.
- **Estimated environmental impact** is computed for requests reported
  after the upgrade. Requests already logged have none, and Consumo shows
  their emissions as missing rather than zero.
- **Kubernetes:** the gateway chart can install SLO burn-rate alerting
  rules (`PrometheusRule`), off by default.
- **Docker Compose:** `git pull` and `make up`.

## From 0.1 to 0.2

Tested from 0.1.1 with real processes: the 0.2 migrations on a 0.1.1
database while the 0.1.1 console kept serving, the 0.2 console in its
place with a 0.1.1 gateway still running (sync, requests and usage kept
working), and the 0.2 gateway replacing it while the control plane was
down (it started from the snapshot the 0.1.1 gateway had written).

**What to know before you upgrade**

- **One migration (024), additive.** New tables for the live model
  catalog and per-organization model settings; nothing is rewritten.
- **Models turned off apply only on 0.2 gateways.** Modelos can turn a
  model off for the whole organization (`model_disabled`, 403). A 0.1
  gateway ignores the switch and keeps serving that model until it is
  upgraded: upgrade every gateway before relying on it.
- **The console reads a model catalog feed once a day** from
  `https://raw.githubusercontent.com/getstratum/stratum/main/catalog/models.json`
  (ADR-0012). It is the only call the control plane makes to the internet
  on its own. Point `STRATUM_MODEL_CATALOG_URL` (chart:
  `console.modelCatalogUrl`) at an https mirror, or set it to `off` and
  apply the catalog by hand
  ([without internet access](../deploy/helm/stratum-control-plane/README.md#without-internet-access)).
- **New image: `ghcr.io/getstratum/stratum-migrations`.** If you mirror
  images, mirror this one too, with the same tag as the console.
- **Kubernetes:** the control plane has its own Helm chart now
  (`oci://ghcr.io/getstratum/charts/stratum-control-plane`). If you ran it
  from your own manifests, install the chart with the same secret
  (`DATABASE_URL`, `STRATUM_ENCRYPTION_KEY`) and remove your Deployment;
  gateways keep serving while the console is replaced.
- **deploy/gcp:** `make deploy` replaces the Deployment of an earlier kit
  with the chart by itself (the console is down about a minute).
- **Docker Compose:** `git pull` and `make up`.

What is new for users is in the [changelog](../CHANGELOG.md).
