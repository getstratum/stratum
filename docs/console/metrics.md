# Metrics for Prometheus, Grafana and Datadog

Two sources, each for its own question:

| | What it says | Where | Who reads it |
|---|---|---|---|
| **The gateways** | how they serve: traffic, refusals, provider latency and tokens (OpenTelemetry GenAI), configuration, quotas | `:9090/metrics` on each gateway pod | whoever runs the installation; no credential, so keep the port inside the network |
| **The console** | the organization's month: cost, tokens and requests per team and model, budgets and quotas, gateways and alerts | `GET /api/v1/metrics` | a service token of the organization |

Both are the Prometheus text format. `deploy/observability/` has a Grafana
dashboard for each, and alerting rules on the organization's figures (the
gateway's own are in its chart, `metrics.prometheusRule`).

## The organization's figures

```sh
curl -s -H "Authorization: Bearer stsvc_..." https://console.example.com/api/v1/metrics
```

The token needs `usage.read`. With `gateways.read`, `alerts.read` and
`users.read` too, the answer adds the gateways, the alerts and how many
people and agents; without them those metrics are left out. A console
session works with a role that sees the whole organization (Owner, Admin,
Auditor).

Every figure is a **gauge of the month so far**, in the calendar month in
UTC as quotas and budgets count it: a new month starts at 0. They are
computed at most every 30 seconds per console replica, so scraping every
60 seconds is plenty. **Never per person**: per team, model and gateway.
Models are what clients name: the 100 most used this month have their own
series and the rest add up as `model="_other"`.

| Metric | Labels | |
|---|---|---|
| `stratum_org_team_month_requests` | `team`, `team_id` | requests this month |
| `stratum_org_team_month_errors` | `team`, `team_id` | failed or refused (status 400 or more) |
| `stratum_org_team_month_tokens` | `team`, `team_id`, `type` (`input`, `output`) | tokens |
| `stratum_org_team_month_cost_usd` | `team`, `team_id` | cost in US$, at the organization's or the list prices |
| `stratum_org_team_month_unpriced_requests` | `team`, `team_id` | requests to models without a price, not in the cost |
| `stratum_org_team_budget_usd` | `team`, `team_id` | the monthly budget (the team's, or its policy's); absent without one |
| `stratum_org_team_token_quota` | `team`, `team_id` | the policy's monthly token quota; absent without one |
| `stratum_org_model_month_requests` | `provider`, `model` | requests to each model |
| `stratum_org_model_month_errors` | `provider`, `model` | of them, failed or refused |
| `stratum_org_model_month_tokens` | `provider`, `model`, `type` | tokens |
| `stratum_org_model_month_cost_usd` | `provider`, `model` | cost in US$ |
| `stratum_org_gateway_sync_age_seconds` | `gateway`, `gateway_id` | since it last synced (-1: never); `gateways.read` |
| `stratum_org_gateway_usage_age_seconds` | `gateway`, `gateway_id` | since it last reported usage (-1: never); `gateways.read` |
| `stratum_org_alert_last_fired_timestamp_seconds` | `alert_id`, `type`, `team` | when each active alert last fired (0: never); `alerts.read` |
| `stratum_org_alert_last_error_timestamp_seconds` | `alert_id`, `type`, `team` | when it last failed to be delivered (0: never); `alerts.read` |
| `stratum_org_people`, `stratum_org_agents` | `state` (`active`, `inactive`) | how many; `users.read` |
| `stratum_org_metrics_generated_timestamp_seconds` | | when the figures were computed |

Usage of no team (a team deleted since) is `team_id="none"`. With more than
one console replica, each answers the same figures: take
`max without (instance, pod)` before adding them up, as the dashboards and
rules do.

## Collecting them

**Prometheus**:

```yaml
scrape_configs:
  - job_name: stratum-organization
    metrics_path: /api/v1/metrics
    scheme: https
    scrape_interval: 60s
    authorization:
      credentials_file: /etc/prometheus/stratum-token   # stsvc_...
    static_configs:
      - targets: [console.example.com]
```

With the **Prometheus Operator**, the console's chart makes the
ServiceMonitor: `metrics.serviceMonitor.enabled=true` and
`metrics.serviceMonitor.tokenSecret.name`, a Secret with the token in
`token`.

**OpenTelemetry Collector** (and from it Datadog, New Relic, Dynatrace,
Elastic, Azure Monitor or Cloud Monitoring), its `prometheus` receiver:

```yaml
receivers:
  prometheus:
    config:
      scrape_configs:
        - job_name: stratum-organization
          metrics_path: /api/v1/metrics
          scheme: https
          scrape_interval: 60s
          authorization:
            credentials: ${env:STRATUM_TOKEN}
          static_configs:
            - targets: [console.example.com]
```

**Datadog Agent**, its OpenMetrics check (`conf.d/openmetrics.d/conf.yaml`):

```yaml
instances:
  - openmetrics_endpoint: https://console.example.com/api/v1/metrics
    namespace: stratum
    metrics: ["stratum_org_.*"]
    headers:
      Authorization: "Bearer stsvc_..."
    min_collection_interval: 60
```

The gateways' `:9090/metrics` is collected the same way, without the
header; the gateway's chart makes its ServiceMonitor
(`metrics.serviceMonitor.enabled`).

**Pushed, without a Prometheus**: the gateways can also send the same
metrics to an OpenTelemetry collector or straight to a backend that takes
OTLP/HTTP in JSON (`OTEL_EXPORTER_OTLP_METRICS_ENDPOINT`, every 60 s; the
chart's `metrics.otlp.endpoint`). The GenAI histograms arrive as
`gen_ai.client.token.usage` and `gen_ai.client.operation.duration` with
`gen_ai.*` and `error.type` attributes; counters without the `_total` that
Prometheus adds back. Pushing them does not turn `/metrics` off.

## Dashboards and rules

- `deploy/observability/grafana/stratum-organization.json` — the month per
  team and model, budgets and quotas used, gateways and alerts. Import it
  in Grafana (Dashboards → New → Import) and choose the Prometheus data
  source.
- `deploy/observability/grafana/stratum-gateway.json` — traffic, refusals,
  provider latency (p50, p95), tokens per model, configuration age, quota
  store, usage reporting, decision services.
- `deploy/observability/prometheus/stratum-organization.rules.yaml` —
  budgets at 90 % and spent, token quotas at 90 %, teams with many errors,
  gateways that stopped syncing or never did, alerts that cannot be
  delivered, figures that stopped being computed. Load it with
  `rule_files`, or put its groups in a PrometheusRule. CI tests it with
  `promtool test rules`.

The console's alerts (Alertas: email or a webhook per team) stay the way to
tell a team; these rules are for whoever operates.
