// An organization's figures for Prometheus (lib/org-metrics.js, GET
// /api/v1/metrics), against PostgreSQL; and the dashboards and rules of
// deploy/observability, checked against the metrics that exist.
//
//   DATABASE_URL=postgres://... node --import ./test/register.mjs --test test/org-metrics.test.mjs

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID, randomBytes } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const { orgMetrics, resetOrgMetrics, MAX_MODELS } = await import('../lib/org-metrics.js')

const ROOT = fileURLToPath(new URL('../../..', import.meta.url))
const url = process.env.DATABASE_URL
const skip = url ? false : 'DATABASE_URL not set'
let db
const orgs = []
const sql = async (text, params = []) => (await db.query(text, params)).rows

/** The samples of a text exposition: [{ name, labels, value }], checking every line's form. */
export function parse(text) {
  const out = []
  const typed = new Set()
  for (const line of text.trimEnd().split('\n')) {
    if (line.startsWith('# HELP ')) continue
    const t = /^# TYPE ([a-z_:][a-z0-9_:]*) (gauge|counter|histogram)$/.exec(line)
    if (t) { typed.add(t[1]); continue }
    const m = /^([a-z_:][a-z0-9_:]*)(\{(.*)\})? (-?[0-9.e+]+)$/.exec(line)
    assert.ok(m, `not a sample: ${line}`)
    assert.ok(typed.has(m[1]), `${m[1]} has no TYPE before it`)
    const labels = {}
    for (const l of (m[3] ?? '').matchAll(/([a-z_]+)="((?:[^"\\]|\\.)*)"/g)) labels[l[1]] = l[2].replace(/\\"/g, '"').replace(/\\n/g, '\n').replace(/\\\\/g, '\\')
    out.push({ name: m[1], labels, value: Number(m[4]) })
  }
  return out
}

const pick = (samples, name, labels = {}) =>
  samples.filter(s => s.name === name && Object.entries(labels).every(([k, v]) => s.labels[k] === v))

let A, teams
before(async () => {
  if (!url) return
  const pg = (await import('pg')).default
  db = new pg.Pool({ connectionString: url, max: 2 })
  const id = randomUUID()
  orgs.push(id, randomUUID())
  await sql('INSERT INTO organizations (id, name) VALUES ($1, $2), ($3, $4)', [id, `m-${id.slice(0, 8)}`, orgs[1], `m2-${id.slice(0, 8)}`])
  const [pol] = await sql(`INSERT INTO policies (org_id, name, monthly_token_quota, monthly_budget_usd) VALUES ($1, 'Base', 500000, 50) RETURNING id`, [id])
  teams = await sql(`INSERT INTO teams (org_id, name, policy_id, monthly_budget_usd) VALUES ($1, 'Datos "BI"', $2, 20), ($1, 'Ventas', $2, NULL), ($1, 'Sin uso', NULL, NULL)
                     RETURNING id::text, name`, [id, pol.id])
  const [other] = await sql(`INSERT INTO teams (org_id, name) VALUES ($1, 'Otra') RETURNING id`, [orgs[1]])
  const now = new Date()
  const lastMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 15))
  const log = (team, provider, model, status, cost, at = now, org = id) => sql(
    `INSERT INTO request_logs (org_id, team_id, provider, model_id, status_code, tokens_input, tokens_output, cost_usd, created_at)
     VALUES ($1, $2, $3, $4, $5, 100, 50, $6, $7)`, [org, team, provider, model, status, cost, at])
  await log(teams[0].id, 'openai', 'gpt-4o-mini', 200, 0.01)
  await log(teams[0].id, 'openai', 'gpt-4o-mini', 200, 0.02)
  await log(teams[0].id, 'openai', 'gpt-4o', 429, null)
  await log(teams[1].id, 'anthropic', 'claude-x', 200, null)
  await log(null, 'openai', 'gpt-4o-mini', 200, 0.5)
  await log(teams[0].id, 'openai', 'gpt-4o-mini', 200, 9, lastMonth) // another month
  await log(other.id, 'openai', 'gpt-4o-mini', 200, 7, now, orgs[1]) // another organization
  await sql(`INSERT INTO data_plane_instances (id, org_id, name, sync_token_hash, last_seen_at) VALUES ($1, $2, 'gw-a', $3, now() - interval '42 seconds'), ($4, $2, 'gw-b', $5, NULL)`,
    [`dp_${randomBytes(6).toString('hex')}`, id, randomBytes(8).toString('hex'), `dp_${randomBytes(6).toString('hex')}`, randomBytes(8).toString('hex')])
  await sql(`INSERT INTO alerts (org_id, team_id, alert_type, threshold_pct, channel, destination, last_fired_at) VALUES ($1, $2, 'budget', 80, 'email', 'a@b.c', '2026-11-01T00:00:00Z')`, [id, teams[0].id])
  await sql(`INSERT INTO users (org_id, team_id, email, role, is_active) VALUES ($1, $2, $3, 'member', true), ($1, $2, $4, 'member', false)`,
    [id, teams[0].id, `p1-${id.slice(0, 8)}@x.com`, `p2-${id.slice(0, 8)}@x.com`])
  A = id
})

after(async () => {
  if (!db) return
  await sql('DELETE FROM alerts WHERE org_id = ANY($1::uuid[])', [orgs]) // no cascade on alerts.org_id
  await sql('DELETE FROM organizations WHERE id = ANY($1::uuid[])', [orgs])
  await db.end()
})

const token = (scopes) => ({ orgId: A, role: 'service', scope: 'org', service: { scopes } })

test('this month per team and per model, only the organization\'s, in the text format', { skip }, async () => {
  resetOrgMetrics()
  const s = parse(await orgMetrics(db, token(['usage.read'])))
  const datos = { team: 'Datos "BI"', team_id: teams[0].id }
  assert.equal(pick(s, 'stratum_org_team_month_requests', datos)[0].value, 3)
  assert.equal(pick(s, 'stratum_org_team_month_errors', datos)[0].value, 1)
  assert.equal(pick(s, 'stratum_org_team_month_tokens', { ...datos, type: 'input' })[0].value, 300)
  assert.equal(pick(s, 'stratum_org_team_month_cost_usd', datos)[0].value, 0.03)
  assert.equal(pick(s, 'stratum_org_team_month_requests', { team_id: 'none', team: '' })[0].value, 1, 'usage of no team adds up apart')
  assert.equal(pick(s, 'stratum_org_team_month_unpriced_requests', { team: 'Ventas' })[0].value, 1)
  assert.equal(pick(s, 'stratum_org_team_month_requests', { team: 'Sin uso' })[0].value, 0, 'a team without traffic says 0')
  assert.equal(pick(s, 'stratum_org_team_budget_usd', datos)[0].value, 20, 'its own budget')
  assert.equal(pick(s, 'stratum_org_team_budget_usd', { team: 'Ventas' })[0].value, 50, 'its policy\'s')
  assert.equal(pick(s, 'stratum_org_team_budget_usd', { team: 'Sin uso' }).length, 0)
  assert.equal(pick(s, 'stratum_org_team_token_quota', { team: 'Ventas' })[0].value, 500000)
  assert.equal(pick(s, 'stratum_org_model_month_requests', { provider: 'openai', model: 'gpt-4o-mini' })[0].value, 3)
  assert.equal(pick(s, 'stratum_org_model_month_cost_usd', { model: 'gpt-4o-mini' })[0].value, 0.53)
  assert.equal(pick(s, 'stratum_org_model_month_errors', { model: 'gpt-4o' })[0].value, 1)
  assert.ok(!s.some(x => x.labels.team === 'Otra'), 'another organization never counts')
  // Only usage.read: no gateways, alerts or people.
  for (const n of ['stratum_org_gateway_sync_age_seconds', 'stratum_org_alert_last_fired_timestamp_seconds', 'stratum_org_people']) {
    assert.equal(pick(s, n).length, 0, n)
  }
  assert.ok(!/@/.test(await orgMetrics(db, token(['usage.read']))), 'never a person')
})

test('with gateways.read, alerts.read and users.read: gateways, alerts, people and agents', { skip }, async () => {
  resetOrgMetrics()
  const s = parse(await orgMetrics(db, token(['usage.read', 'gateways.read', 'alerts.read', 'users.read'])))
  const a = pick(s, 'stratum_org_gateway_sync_age_seconds', { gateway: 'gw-a' })[0].value
  assert.ok(a >= 42 && a < 60, String(a))
  assert.equal(pick(s, 'stratum_org_gateway_sync_age_seconds', { gateway: 'gw-b' })[0].value, -1, 'never synced')
  assert.equal(pick(s, 'stratum_org_alert_last_fired_timestamp_seconds', { type: 'budget', team: 'Datos "BI"' })[0].value, Date.parse('2026-11-01T00:00:00Z') / 1000)
  assert.equal(pick(s, 'stratum_org_people', { state: 'active' })[0].value, 1)
  assert.equal(pick(s, 'stratum_org_people', { state: 'inactive' })[0].value, 1)
  assert.equal(pick(s, 'stratum_org_agents', { state: 'active' })[0].value, 0)
})

test('kept 30 s; past the most used models, the rest add up as _other', { skip }, async () => {
  resetOrgMetrics()
  const t = token(['usage.read'])
  const first = await orgMetrics(db, t, { now: 1_000_000 })
  for (let i = 0; i < MAX_MODELS + 3; i++) {
    await sql(`INSERT INTO request_logs (org_id, team_id, provider, model_id, status_code, cost_usd) VALUES ($1, $2, 'p', $3, 200, 0.001)`, [A, teams[1].id, `m-${i}`])
  }
  assert.equal(await orgMetrics(db, t, { now: 1_000_000 + 29_000 }), first, 'from cache')
  const s = parse(await orgMetrics(db, t, { now: 1_000_000 + 31_000 }))
  const models = pick(s, 'stratum_org_model_month_requests')
  assert.equal(models.length, MAX_MODELS + 1)
  assert.equal(pick(s, 'stratum_org_model_month_requests', { model: '_other' })[0].value > 0, true)
  assert.equal(models.reduce((a, x) => a + x.value, 0), 5 + MAX_MODELS + 3, 'nothing lost')
})

// ── deploy/observability ──────────────────────────────────────────────────

const OBS = join(ROOT, 'deploy/observability')
const consoleNames = () => [...readFileSync(fileURLToPath(new URL('../lib/org-metrics.js', import.meta.url)), 'utf8').matchAll(/'(stratum_org_[a-z_]+)'/g)].map(m => m[1])
const gatewayNames = () => {
  const dir = join(ROOT, 'gateway/internal/metrics')
  const src = readdirSync(dir).filter(f => f.endsWith('.go') && !f.endsWith('_test.go')).map(f => readFileSync(join(dir, f), 'utf8')).join('\n')
  return [...src.matchAll(/"((?:stratum|gen_ai)_[a-z_]+)"|# TYPE ((?:stratum|gen_ai)_[a-z_]+)/g)].map(m => m[1] ?? m[2])
}

/** Metric names an expression uses (not functions, labels or keywords). */
function namesIn(expr) {
  const clean = expr.replace(/\{[^}]*\}/g, '').replace(/"[^"]*"/g, '').replace(/\[[^\]]*\]/g, '')
    .replace(/\b(by|without|on|ignoring|group_left|group_right)\s*\([^)]*\)/g, '')
  return [...clean.matchAll(/\b((?:stratum|gen_ai)_[a-z_]+)\b/g)].map(m => m[1].replace(/_(bucket|sum|count)$/, ''))
}

test('the dashboards and the rules use only metrics that exist', () => {
  const known = new Set([...consoleNames(), ...gatewayNames()])
  assert.ok(known.has('stratum_org_team_month_cost_usd') && known.has('stratum_requests_total') && known.has('gen_ai_client_token_usage'))
  const exprs = []
  for (const f of readdirSync(join(OBS, 'grafana'))) {
    const d = JSON.parse(readFileSync(join(OBS, 'grafana', f), 'utf8'))
    assert.ok(d.title && d.uid && Array.isArray(d.panels), f)
    const walk = (x) => {
      if (Array.isArray(x)) return x.forEach(walk)
      if (x && typeof x === 'object') for (const [k, v] of Object.entries(x)) k === 'expr' || k === 'query' ? typeof v === 'string' && exprs.push([f, v]) : walk(v)
    }
    walk(d.panels)
    walk(d.templating)
  }
  for (const f of readdirSync(join(OBS, 'prometheus'))) {
    const text = readFileSync(join(OBS, 'prometheus', f), 'utf8')
    for (const m of text.matchAll(/expr: \|?\s*\n?([\s\S]*?)(?=\n\s*(for|labels|annotations|- alert|- record|$))/g)) exprs.push([f, m[1]])
  }
  assert.ok(exprs.length > 10)
  const unknown = exprs.flatMap(([f, e]) => namesIn(e).filter(n => !known.has(n)).map(n => `${f}: ${n}`))
  assert.deepEqual([...new Set(unknown)], [])
})
