# Observability

Dashboards and alerting rules for Stratum, for any Prometheus and Grafana
(docs/console/metrics.md says where the metrics come from and how to
collect them):

| File | |
|---|---|
| `grafana/stratum-organization.json` | an organization's month, from the console's `GET /api/v1/metrics` |
| `grafana/stratum-gateway.json` | the gateways, from their `:9090/metrics` |
| `prometheus/stratum-organization.rules.yaml` | alerts on the organization's figures: budgets, quotas, errors, gateways, alert delivery |
| `prometheus/stratum-organization.test.yaml` | `promtool test rules` for them (CI) |

The gateway's own alerting rules (SLO burn rate, stale configuration,
usage dropped) are in its chart: `metrics.prometheusRule.enabled`.
test/org-metrics.test.mjs (the console) checks that every metric the
dashboards and rules use exists.
