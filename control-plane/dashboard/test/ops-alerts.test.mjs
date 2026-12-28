// Alerts for provider signals and gateway capacity (lib/ops-alerts.js,
// migration 083): organization-wide, sent once per signal and at most every
// six hours per gateway, by one replica.
//
//   DATABASE_URL=postgres://... node --import ./test/register.mjs --test test/ops-alerts.test.mjs

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID, createHash } from 'node:crypto'

const { NextRequest } = await import('next/server.js')
const pg = (await import('pg')).default
const { hashPassword } = await import('../lib/password.js')
const { closeDb } = await import('../lib/db.js')
const { alertConfig } = await import('../lib/alert-delivery.js')
const { evaluateOps, signalMessage, capacityMessage } = await import('../lib/ops-alerts.js')
const { recordReported } = await import('../lib/provider-signals.js')

const url = process.env.DATABASE_URL
const skip = url ? false : 'DATABASE_URL not set'
const PASSWORD = 'correct horse battery'
const cfg = alertConfig({ STRATUM_CONSOLE_URL: 'https://s.acme.com' })
const quiet = { error: () => {} }
let db
const orgs = []
const sql = async (text, params = []) => (await db.query(text, params)).rows

before(async () => { if (url) db = new pg.Pool({ connectionString: url, max: 4 }) })
after(async () => {
  if (!db) return
  await db.query('DELETE FROM alerts WHERE org_id = ANY($1::uuid[])', [orgs])
  await db.query('DELETE FROM organizations WHERE id = ANY($1::uuid[])', [orgs])
  await db.end()
  await closeDb()
})

const mods = {}
async function call(path, method, { as, body, params = {} } = {}) {
  mods[path] ??= await import(`../app/api/${path}/route.js`)
  const headers = { cookie: `stratum_session=${as}` }
  if (body !== undefined) headers['content-type'] = 'application/json'
  const res = await mods[path][method](new NextRequest(`http://console.test/api/${path}`, {
    method, headers, body: body !== undefined ? JSON.stringify(body) : undefined,
  }), { params: Promise.resolve(params) })
  const text = await res.text()
  return { status: res.status, body: text ? JSON.parse(text) : null }
}

async function fixture() {
  const org = randomUUID(); orgs.push(org)
  await sql('INSERT INTO organizations (id, name) VALUES ($1, $2)', [org, `ops-${org.slice(0, 8)}`])
  const [pol] = await sql(`INSERT INTO policies (org_id, name) VALUES ($1, 'p') RETURNING id`, [org])
  const [team] = await sql(`INSERT INTO teams (org_id, name, policy_id) VALUES ($1, 'Eng', $2) RETURNING id`, [org, pol.id])
  const config = `pc_${randomUUID()}`
  await sql(`INSERT INTO provider_configs (id, org_id, provider, display_name, api_key_encrypted, enabled)
             VALUES ($1, $2, 'openai', 'OpenAI Brasil', 'iv:ct', true)`, [config, org])
  const gw = randomUUID()
  await sql(`INSERT INTO data_plane_instances (id, org_id, name, sync_token_hash, last_seen_at) VALUES ($1, $2, 'gw-sp', $3, now())`,
    [gw, org, createHash('sha256').update(gw).digest('hex')])
  const alert = async (type, destination = 'https://hooks.slack.com/services/T/B/x') => (await sql(
    `INSERT INTO alerts (org_id, team_id, alert_type, channel, destination) VALUES ($1, NULL, $2, 'slack', $3) RETURNING id`,
    [org, type, destination]))[0].id
  const signal = (state, minutesAgo = 1, source = 'manual') => sql(`
    INSERT INTO provider_signals (org_id, provider_config_id, model, state, reason, source, starts_at, until)
    VALUES ($1, $2, NULL, $3, 'incidente del proveedor', $4, now() - make_interval(mins => $5), now() + interval '1 hour') RETURNING id`,
    [org, config, state, source, minutesAgo])
  const load = (replicas) => sql('UPDATE data_plane_instances SET gateway_resources = $2 WHERE id = $1', [gw, JSON.stringify(replicas)])
  return { org, team: team.id, config, gw, alert, signal, load }
}

const posts = () => {
  const sent = []
  return { sent, deps: { fetch: async (u, o) => { sent.push(JSON.parse(o.body).text); return { ok: true, status: 200 } } } }
}
const mine = (r, org) => r.filter(x => x.orgId === org)

test('messages: what the signal or the gateway is, and where to look', () => {
  const s = signalMessage('Acme', { config_name: 'OpenAI Brasil', model: 'gpt-4o', state: 'out', source: 'external', reason: 'SLA en riesgo',
    until: '2026-12-26T20:00:00Z', host: 'gw-sp-1' }, { consoleUrl: 'https://s.acme.com' })
  assert.equal(s.subject, '[Stratum] OpenAI Brasil · gpt-4o: fuera de las rutas')
  assert.match(s.text, /desde la fuente externa/)
  assert.match(s.text, /SLA en riesgo/)
  assert.match(s.text, /2026-12-26 20:00/)
  assert.match(s.text, /gw-sp-1/)
  assert.match(s.text, /https:\/\/s\.acme\.com\/providers/)
  const c = capacityMessage('Acme', { name: 'gw-sp', state: 'near_capacity', rps: 900, capacity_rps: 1000, replicas: 2, cpus_total: 1, turned_away: 0 })
  assert.equal(c.subject, '[Stratum] El gateway gw-sp está al 90 % de su capacidad')
  const t = capacityMessage('Acme', { name: 'gw-sp', state: 'turning_away', rps: 1200, capacity_rps: 1000, replicas: 1, cpus_total: 1, turned_away: 37, group: 'Críticas' })
  assert.match(t.subject, /rechazando pedidos/)
  assert.match(t.text, /37 pedidos/)
  assert.match(t.text, /Grupo: Críticas/)
})

test('provider signals: once per signal and start, by one of two replicas, and only new ones', { skip }, async () => {
  const f = await fixture()
  await f.alert('provider_signal')
  await f.alert('provider_signal', 'https://hooks.slack.com/services/T/B/y')
  const [old] = await f.signal('avoid', 180) // three hours old: not news
  const [s] = await f.signal('out')
  const p = posts()
  const [r1, r2] = await Promise.all([evaluateOps(db, { cfg, deps: p.deps, log: quiet }), evaluateOps(db, { cfg, deps: p.deps, log: quiet })])
  const sent = [...mine(r1, f.org), ...mine(r2, f.org)]
  assert.deepEqual(sent.map(x => [x.kind, x.key.split('@')[0], x.sent]), [['provider_signal', s.id, 2]])
  assert.equal(p.sent.length, 2, 'one message to each alert')
  assert.ok(!p.sent.some(t => t.includes(old.id)))
  assert.deepEqual(mine(await evaluateOps(db, { cfg, deps: p.deps, log: quiet }), f.org), [], 'not again')

  // Ended: nothing. A latency signal that comes back after ending is a new start.
  await sql(`UPDATE provider_signals SET ended_at = now() WHERE id = $1`, [s.id])
  const [inst] = await sql(`SELECT id, org_id FROM data_plane_instances WHERE id = $1`, [f.gw])
  const until = Math.floor(Date.now() / 1000) + 600
  const header = `host=gw-sp-1;s=lat-0a1b2c3d-1|${f.config}|gpt-4o|avoid|${until}|p95 9500 ms|latency`
  await recordReported(db, inst, header)
  let r = mine(await evaluateOps(db, { cfg, deps: p.deps, log: quiet }), f.org)
  assert.equal(r.length, 1)
  assert.match(p.sent.at(-1), /por latencia/)
  await recordReported(db, inst, null) // the replica stops reporting it: ended
  await sql(`UPDATE provider_signals SET starts_at = starts_at - interval '1 minute' WHERE org_id = $1 AND source = 'latency'`, [f.org])
  await recordReported(db, inst, header) // back
  r = mine(await evaluateOps(db, { cfg, deps: p.deps, log: quiet }), f.org)
  assert.equal(r.length, 1, 'told again when it comes back')
})

test('gateway capacity: turning away or above 80 %, at most every six hours per gateway and state', { skip }, async () => {
  const f = await fixture()
  const a = await f.alert('gateway_capacity')
  const p = posts()
  await f.load({ 'gw-sp-1': { cpus: 1, capacity_rps: 1000, rps: 700, rejected: 0, overloaded: 0 } })
  assert.deepEqual(mine(await evaluateOps(db, { cfg, deps: p.deps, log: quiet }), f.org), [], '70 %: Gateways shows it, no alert')
  await f.load({ 'gw-sp-1': { cpus: 1, capacity_rps: 1000, rps: 850, rejected: 0, overloaded: 0 } })
  let r = mine(await evaluateOps(db, { cfg, deps: p.deps, log: quiet }), f.org)
  assert.deepEqual(r.map(x => [x.kind, x.key.split(':')[1], x.sent]), [['gateway_capacity', 'near_capacity', 1]])
  assert.match(p.sent[0], /85 %/)
  assert.deepEqual(mine(await evaluateOps(db, { cfg, deps: p.deps, log: quiet }), f.org), [], 'not again within six hours')
  await f.load({ 'gw-sp-1': { cpus: 1, capacity_rps: 1000, rps: 1100, rejected: 12, overloaded: 3 } })
  r = mine(await evaluateOps(db, { cfg, deps: p.deps, log: quiet }), f.org)
  assert.deepEqual(r.map(x => x.key.split(':')[1]), ['turning_away'], 'another state: told')
  const [row] = await sql('SELECT last_fired_at, last_error FROM alerts WHERE id = $1', [a])
  assert.ok(row.last_fired_at)
  // A gateway that stopped syncing is not news.
  await sql(`UPDATE data_plane_instances SET last_seen_at = now() - interval '1 hour' WHERE id = $1`, [f.gw])
  await sql(`DELETE FROM ops_notices WHERE org_id = $1`, [f.org])
  assert.deepEqual(mine(await evaluateOps(db, { cfg, deps: p.deps, log: quiet }), f.org), [])
})

test('alerts API: the organization\'s types have no team and need the whole organization', { skip }, async () => {
  const f = await fixture()
  const hash = await hashPassword(PASSWORD)
  const login = async (role, teamId = null) => {
    const email = `${role}-${randomUUID().slice(0, 8)}@example.com`
    await sql('INSERT INTO users (org_id, email, role, password_hash, team_id) VALUES ($1, $2, $3, $4, $5)', [f.org, email, role, hash, teamId])
    mods.session ??= await import('../app/api/session/route.js')
    const res = await mods.session.POST(new NextRequest('http://console.test/api/session', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: PASSWORD }),
    }))
    const cookie = res.cookies.get('stratum_session').value
    await sql('UPDATE console_sessions SET enrollment_only = false WHERE token_hash = $1', [createHash('sha256').update(cookie).digest('hex')])
    return cookie
  }
  const owner = await login('owner')
  const manager = await login('team_manager', f.team)
  const body = { alertType: 'provider_signal', channel: 'email', destination: 'ops@acme.com' }

  assert.equal((await call('alerts', 'POST', { as: manager, body: { ...body, teamId: f.team } })).status, 403)
  const made = await call('alerts', 'POST', { as: owner, body: { ...body, teamId: f.team } })
  assert.deepEqual([made.status, made.body.team_id, made.body.alert_type], [201, null, 'provider_signal'], 'a team given is ignored')
  assert.equal((await call('alerts', 'POST', { as: owner, body: { ...body, alertType: 'quota' } })).status, 400, 'a team\'s type still needs its team')
  // A team manager does not see it; nobody turns it into a team's alert.
  assert.ok(!(await call('alerts', 'GET', { as: manager })).body.some(a => a.id === made.body.id))
  const patch = await call('alerts/[id]', 'PATCH', { as: owner, body: { alertType: 'quota' }, params: { id: made.body.id } })
  assert.equal(patch.status, 400)
  assert.equal((await call('alerts/[id]', 'PATCH', { as: owner, body: { alertType: 'gateway_capacity' }, params: { id: made.body.id } })).status, 200)
})
