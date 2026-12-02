/**
 * lib/org-metrics.js — an organization's figures in the Prometheus text
 * format, for GET /api/v1/metrics (docs/console/metrics.md): what Grafana,
 * Datadog, New Relic or an OpenTelemetry Collector scrape from the console.
 *
 * The month is the calendar month in UTC, as quotas and budgets count it;
 * every figure is a gauge of the month so far, so a new month starts at 0.
 * Per team, per model and per gateway, never per person. With usage.read;
 * gateways, alerts and how many people and agents only when the session or
 * token also has gateways.read, alerts.read or users.read. Kept 30 seconds
 * per organization and permissions: a scrape every 15 s costs a query every
 * 30 s.
 */
import { holdsForOrg } from './route.js'

export const CACHE_MS = 30_000
// Models are what clients name: past this many, the rest add up as "_other".
export const MAX_MODELS = 100

const cache = new Map() // key → { at, text }

const esc = (v) => String(v ?? '').replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/"/g, '\\"')
const num = (v) => (v == null ? 0 : Number(v))

class Exposition {
  constructor() { this.lines = [] }

  /** A metric: help, type and its samples [{ labels, value }]. */
  add(name, help, type, samples) {
    this.lines.push(`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`)
    for (const { labels = {}, value } of samples) {
      const l = Object.entries(labels).map(([k, v]) => `${k}="${esc(v)}"`).join(',')
      this.lines.push(`${name}${l ? `{${l}}` : ''} ${Number.isFinite(value) ? value : 0}`)
    }
  }

  toString() { return `${this.lines.join('\n')}\n` }
}

const MONTH = `date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'`

async function build(db, session) {
  const org = session.orgId
  const x = new Exposition()

  // Teams: this month's traffic, and the limits their policy sets.
  const [{ rows: teams }, { rows: byTeam }, { rows: byModel }] = await Promise.all([
    db.query(`
      SELECT t.id::text AS id, t.name,
             COALESCE(t.monthly_budget_usd, p.monthly_budget_usd) AS budget,
             p.monthly_token_quota AS quota
        FROM teams t LEFT JOIN policies p ON p.id = t.policy_id AND p.org_id = t.org_id
       WHERE t.org_id = $1 ORDER BY t.name`, [org]),
    db.query(`
      SELECT team_id::text AS team_id, count(*) AS requests,
             count(*) FILTER (WHERE status_code >= 400) AS errors,
             count(*) FILTER (WHERE cost_usd IS NULL AND status_code < 400) AS unpriced,
             COALESCE(sum(tokens_input), 0) AS input, COALESCE(sum(tokens_output), 0) AS output,
             COALESCE(sum(cost_usd), 0) AS cost
        FROM request_logs
       WHERE org_id = $1 AND created_at >= ${MONTH}
       GROUP BY team_id`, [org]),
    db.query(`
      SELECT provider, model_id, count(*) AS requests,
             count(*) FILTER (WHERE status_code >= 400) AS errors,
             COALESCE(sum(tokens_input), 0) AS input, COALESCE(sum(tokens_output), 0) AS output,
             COALESCE(sum(cost_usd), 0) AS cost
        FROM request_logs
       WHERE org_id = $1 AND created_at >= ${MONTH}
       GROUP BY provider, model_id
       ORDER BY count(*) DESC`, [org]),
  ])

  // Usage of no team (a team deleted since, or none) adds up apart.
  const names = new Map(teams.map(t => [t.id, t.name]))
  const usage = new Map(teams.map(t => [t.id, null]))
  for (const r of byTeam) {
    const id = r.team_id && names.has(r.team_id) ? r.team_id : 'none'
    const prev = usage.get(id)
    usage.set(id, prev ? Object.fromEntries(Object.entries(r).map(([k, v]) => [k, k === 'team_id' ? id : num(prev[k]) + num(v)])) : r)
  }
  const team = (id) => ({ team: id === 'none' ? '' : names.get(id), team_id: id })
  const perTeam = (f) => [...usage].map(([id, r]) => ({ labels: team(id), value: r ? num(f(r)) : 0 }))

  x.add('stratum_org_team_month_requests', 'Requests of each team this month (UTC), through every gateway.', 'gauge', perTeam(r => r.requests))
  x.add('stratum_org_team_month_errors', 'Requests of each team this month that failed or were refused (status 400 or more).', 'gauge', perTeam(r => r.errors))
  x.add('stratum_org_team_month_tokens', 'Tokens of each team this month, input and output.', 'gauge',
    [...perTeam(r => r.input).map(s => ({ ...s, labels: { ...s.labels, type: 'input' } })),
     ...perTeam(r => r.output).map(s => ({ ...s, labels: { ...s.labels, type: 'output' } }))])
  x.add('stratum_org_team_month_cost_usd', 'Cost of each team this month in US$, at the organization\'s or the list prices.', 'gauge', perTeam(r => r.cost))
  x.add('stratum_org_team_month_unpriced_requests', 'Requests of each team this month to models without a price: not in the cost.', 'gauge', perTeam(r => r.unpriced))
  x.add('stratum_org_team_budget_usd', 'Monthly budget of each team in US$ (its own, or its policy\'s). Teams without one are left out.', 'gauge',
    teams.filter(t => t.budget != null).map(t => ({ labels: team(t.id), value: num(t.budget) })))
  x.add('stratum_org_team_token_quota', 'Monthly token quota of each team\'s policy. Teams without one are left out.', 'gauge',
    teams.filter(t => t.quota != null).map(t => ({ labels: team(t.id), value: num(t.quota) })))

  // Models, as requested: the most used MAX_MODELS, the rest as "_other".
  const models = byModel.slice(0, MAX_MODELS)
  const rest = byModel.slice(MAX_MODELS)
  if (rest.length) {
    models.push(rest.reduce((a, r) => {
      for (const k of ['requests', 'errors', 'input', 'output', 'cost']) a[k] = num(a[k]) + num(r[k])
      return a
    }, { provider: '_other', model_id: '_other' }))
  }
  const model = (r) => ({ provider: r.provider ?? '', model: r.model_id ?? '' })
  x.add('stratum_org_model_month_requests', 'Requests to each model this month.', 'gauge', models.map(r => ({ labels: model(r), value: num(r.requests) })))
  x.add('stratum_org_model_month_errors', 'Requests to each model this month that failed or were refused.', 'gauge', models.map(r => ({ labels: model(r), value: num(r.errors) })))
  x.add('stratum_org_model_month_tokens', 'Tokens of each model this month, input and output.', 'gauge',
    models.flatMap(r => [{ labels: { ...model(r), type: 'input' }, value: num(r.input) }, { labels: { ...model(r), type: 'output' }, value: num(r.output) }]))
  x.add('stratum_org_model_month_cost_usd', 'Cost of each model this month in US$.', 'gauge', models.map(r => ({ labels: model(r), value: num(r.cost) })))

  if (holdsForOrg(session, 'gateways.read')) {
    const { rows } = await db.query(`
      SELECT id, name, disabled, EXTRACT(EPOCH FROM (now() - last_seen_at))::bigint AS age,
             EXTRACT(EPOCH FROM (now() - last_usage_at))::bigint AS usage_age
        FROM data_plane_instances WHERE org_id = $1 ORDER BY name`, [org])
    const gw = (r) => ({ gateway: r.name, gateway_id: r.id })
    x.add('stratum_org_gateway_sync_age_seconds', 'Seconds since each gateway last synced with the console (-1: never). Disabled gateways are left out.', 'gauge',
      rows.filter(r => !r.disabled).map(r => ({ labels: gw(r), value: r.age == null ? -1 : num(r.age) })))
    x.add('stratum_org_gateway_usage_age_seconds', 'Seconds since each gateway last reported usage (-1: never). Disabled gateways are left out.', 'gauge',
      rows.filter(r => !r.disabled).map(r => ({ labels: gw(r), value: r.usage_age == null ? -1 : num(r.usage_age) })))
  }

  if (holdsForOrg(session, 'alerts.read')) {
    const { rows } = await db.query(`
      SELECT a.id::text AS id, a.alert_type, t.name AS team, a.is_active,
             EXTRACT(EPOCH FROM a.last_fired_at)::bigint AS fired, EXTRACT(EPOCH FROM a.last_error_at)::bigint AS failed
        FROM alerts a LEFT JOIN teams t ON t.id = a.team_id AND t.org_id = a.org_id
       WHERE a.org_id = $1 AND a.is_active ORDER BY t.name, a.alert_type`, [org])
    const al = (r) => ({ alert_id: r.id, type: r.alert_type, team: r.team ?? '' })
    x.add('stratum_org_alert_last_fired_timestamp_seconds', 'When each active alert last fired (Unix time; 0: never).', 'gauge',
      rows.map(r => ({ labels: al(r), value: num(r.fired) })))
    x.add('stratum_org_alert_last_error_timestamp_seconds', 'When each active alert last failed to be delivered (Unix time; 0: never, or delivered since).', 'gauge',
      rows.map(r => ({ labels: al(r), value: num(r.failed) })))
  }

  if (holdsForOrg(session, 'users.read')) {
    const [{ rows: people }, { rows: agents }] = await Promise.all([
      db.query(`SELECT COALESCE(is_active, true) AS active, count(*) AS n FROM users WHERE org_id = $1 GROUP BY 1`, [org]),
      db.query(`SELECT COALESCE(is_active, true) AS active, count(*) AS n FROM agents WHERE org_id = $1 GROUP BY 1`, [org]),
    ])
    const byState = (rows) => ['active', 'inactive'].map(state => ({
      labels: { state }, value: num(rows.find(r => r.active === (state === 'active'))?.n),
    }))
    x.add('stratum_org_people', 'People of the organization, active and not.', 'gauge', byState(people))
    x.add('stratum_org_agents', 'Agents of the organization, active and not.', 'gauge', byState(agents))
  }

  x.add('stratum_org_metrics_generated_timestamp_seconds', 'When these figures were computed (Unix time): they are kept 30 s.', 'gauge',
    [{ value: Math.floor(Date.now() / 1000) }])
  return x.toString()
}

/** The organization's figures, from cache when they are recent. */
export async function orgMetrics(db, session, { now = Date.now() } = {}) {
  const key = [session.orgId, ...['gateways.read', 'alerts.read', 'users.read'].map(p => (holdsForOrg(session, p) ? 1 : 0))].join(':')
  const hit = cache.get(key)
  if (hit && now - hit.at < CACHE_MS) return hit.text
  const text = await build(db, session)
  if (cache.size > 10_000) cache.clear()
  cache.set(key, { at: now, text })
  return text
}

/** For tests. */
export function resetOrgMetrics() {
  cache.clear()
}
