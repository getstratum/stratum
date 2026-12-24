// Provider signals, Proveedores → Señales (lib/provider-signals.js,
// migration 078, ADR-0033): through the real route handlers and the sync
// body, against PostgreSQL.
//
//   DATABASE_URL=postgres://... node --import ./test/register.mjs --test test/
//
// Skipped without DATABASE_URL.

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID, createHash } from 'node:crypto'

const { NextRequest } = await import('next/server.js')
const pg = (await import('pg')).default
const { hashPassword } = await import('../lib/password.js')
const { closeDb } = await import('../lib/db.js')
const { parseSignal, parseReported, recordReported } = await import('../lib/provider-signals.js')
const { buildSyncResponse } = await import('../lib/sync.js')

process.env.STRATUM_ENCRYPTION_KEY ??= 'cd'.repeat(32)
const url = process.env.DATABASE_URL
const skip = url ? false : 'DATABASE_URL not set'
const PASSWORD = 'correct horse battery'
let db
const orgs = []
const sql = async (text, params = []) => (await db.query(text, params)).rows

const mods = {}
async function call(path, method, { as, body, params = {}, query = '' } = {}) {
  mods[path] ??= await import(`../app/api/${path}/route.js`)
  const headers = {}
  if (as) headers.cookie = `stratum_session=${as}`
  if (body !== undefined) headers['content-type'] = 'application/json'
  const req = new NextRequest(`http://console.test/api/${path}${query}`, {
    method, headers, body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  const res = await mods[path][method](req, { params: Promise.resolve(params) })
  const text = await res.text()
  return { status: res.status, body: text ? JSON.parse(text) : null }
}

async function org() {
  const id = randomUUID()
  orgs.push(id)
  await sql('INSERT INTO organizations (id, name) VALUES ($1, $2)', [id, `a-${id.slice(0, 8)}`])
  const [team] = await sql(`INSERT INTO teams (org_id, name) VALUES ($1, 'Ingeniería') RETURNING id`, [id])
  for (const provider of ['openai', 'groq', 'anthropic']) {
    await sql(`INSERT INTO provider_configs (id, org_id, provider, display_name, api_key_encrypted, enabled)
               VALUES ($1, $2, $3, $3, 'x', true)`, [`pc_${provider}_${id.slice(0, 8)}`, id, provider])
  }
  const hash = await hashPassword(PASSWORD)
  const out = { id, team: team.id }
  for (const role of ['admin', 'auditor']) {
    const email = `${role}-${id.slice(0, 8)}@example.com`
    await sql(`INSERT INTO users (org_id, team_id, email, role, password_hash) VALUES ($1, $2, $3, $4, $5)`,
      [id, team.id, email, role, hash])
    const r = await (await import('../app/api/session/route.js')).POST(new NextRequest('http://console.test/api/session', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: PASSWORD }),
    }))
    const cookie = r.cookies.get('stratum_session').value
    await sql('UPDATE console_sessions SET enrollment_only = false WHERE token_hash = $1',
      [createHash('sha256').update(cookie).digest('hex')])
    out[role] = cookie
  }
  return out
}

let A, B
before(async () => {
  if (!url) return
  db = new pg.Pool({ connectionString: url, max: 2 })
  A = await org()
  B = await org()
})
after(async () => {
  if (!db) return
  await sql('DELETE FROM organizations WHERE id = ANY($1::uuid[])', [orgs])
  await db.end()
  await closeDb()
})

test('a signal: a config, a state, a reason, until within a month', () => {
  const now = new Date('2026-12-23T12:00:00Z')
  const ok = parseSignal({ provider_config_id: 'pc_1', state: 'avoid', reason: ' incidente ', minutes: 60 }, now)
  assert.deepEqual(ok, { config: 'pc_1', model: null, state: 'avoid', reason: 'incidente', until: new Date('2026-12-23T13:00:00Z') })
  assert.equal(parseSignal({ provider_config_id: 'pc_1', state: 'out', reason: 'x', model: 'gpt-4o', until: '2026-12-24T00:00:00Z' }, now).model, 'gpt-4o')
  for (const bad of [
    {}, { provider_config_id: 'pc_1', state: 'down', reason: 'x', minutes: 5 }, { provider_config_id: 'pc_1', state: 'out', reason: '', minutes: 5 },
    { provider_config_id: 'pc_1', state: 'out', reason: 'x', minutes: 0 }, { provider_config_id: 'pc_1', state: 'out', reason: 'x', minutes: 31 * 24 * 60 },
    { provider_config_id: 'pc_1', state: 'out', reason: 'x', until: '2026-12-22T00:00:00Z' }, { provider_config_id: 'pc_1', state: 'out', reason: 'x', minutes: 5, model: 'con espacio' },
  ]) assert.throws(() => parseSignal(bad, now), JSON.stringify(bad))
})

test('signals: set, synced while in force, ended early, kept as the record; scoped to the organization', { skip }, async () => {
  const oa = `pc_openai_${A.id.slice(0, 8)}`
  // The auditor reads, the admin sets; another organization's config is not found.
  assert.equal((await call('provider-signals', 'POST', { as: A.auditor, body: { provider_config_id: oa, state: 'out', reason: 'x', minutes: 5 } })).status, 403)
  assert.equal((await call('provider-signals', 'POST', { as: A.admin, body: { provider_config_id: `pc_openai_${B.id.slice(0, 8)}`, state: 'out', reason: 'x', minutes: 5 } })).status, 404)

  const out = await call('provider-signals', 'POST', { as: A.admin, body: { provider_config_id: oa, state: 'out', reason: 'Incidente de OpenAI', minutes: 60 } })
  assert.equal(out.status, 201, JSON.stringify(out.body))
  assert.equal(out.body.config_name, 'openai')
  assert.equal(out.body.active, true)
  const avoid = await call('provider-signals', 'POST', { as: A.admin, body: { provider_config_id: oa, model: 'gpt-4o', state: 'avoid', reason: 'lento', minutes: 30 } })
  assert.equal(avoid.status, 201)

  const sync = async (orgId) => {
    const client = await db.connect()
    try {
      return JSON.parse(JSON.stringify(await buildSyncResponse(client, { orgId, sinceVersion: 0, syncIntervalS: 30, decrypt: v => v, warn: () => {} })))
    } finally {
      client.release()
    }
  }
  let s = await sync(A.id)
  assert.equal(s.provider_signals.length, 2)
  const sent = s.provider_signals.find(x => x.id === out.body.id)
  assert.deepEqual(Object.keys(sent).sort(), ['config', 'id', 'reason', 'source', 'state', 'until'])
  assert.equal(sent.config, oa)
  assert.equal(s.provider_signals.find(x => x.id === avoid.body.id).model, 'gpt-4o')
  assert.deepEqual((await sync(B.id)).provider_signals, [], 'another organization: none, and the list is sent so gateways clear theirs')

  // Ended early: gone from the sync, still in the record.
  assert.equal((await call('provider-signals', 'DELETE', { as: A.auditor, query: `?id=${out.body.id}` })).status, 403)
  assert.equal((await call('provider-signals', 'DELETE', { as: A.admin, query: `?id=${out.body.id}` })).status, 200)
  assert.equal((await call('provider-signals', 'DELETE', { as: A.admin, query: `?id=${out.body.id}` })).status, 404, 'once')
  s = await sync(A.id)
  assert.deepEqual(s.provider_signals.map(x => x.id), [avoid.body.id])
  // One past its time is not sent, nor listed as active.
  await sql(`UPDATE provider_signals SET starts_at = now() - interval '2 hours', until = now() - interval '1 minute' WHERE id = $1`, [avoid.body.id])
  assert.deepEqual((await sync(A.id)).provider_signals, [])
  const list = await call('provider-signals', 'GET', { as: A.auditor })
  assert.equal(list.status, 200)
  assert.deepEqual(list.body.signals.map(x => [x.id, x.active]).sort(), [[out.body.id, false], [avoid.body.id, false]].sort())
  assert.equal(list.body.signals.find(x => x.id === out.body.id).ended_by, `admin-${A.id.slice(0, 8)}@example.com`)
  assert.deepEqual((await call('provider-signals', 'GET', { as: B.admin })).body.signals, [])

  const audit = await sql(`SELECT action, details FROM audit_log WHERE org_id = $1 AND action LIKE 'provider_signal.%' ORDER BY id`, [A.id])
  assert.deepEqual(audit.map(a => a.action), ['provider_signal.create', 'provider_signal.create', 'provider_signal.end'])
  assert.equal(audit[0].details.reason, 'Incidente de OpenAI')
})

test('a gateway reports its own signals: only what reads as one', () => {
  const now = new Date('2026-12-23T12:00:00Z')
  const until = Math.floor(now.getTime() / 1000) + 600
  const r = parseReported(`host=gw-1;s=lat-0a1b2c3d-1|pc_x|gpt-4o|avoid|${until}|p95 9000 ms;s=lat-0a1b2c3d-2|pc_y||avoid|${until}|`, now)
  assert.equal(r.host, 'gw-1')
  assert.deepEqual(r.signals.map(x => [x.id, x.config, x.model, x.reason]), [['lat-0a1b2c3d-1', 'pc_x', 'gpt-4o', 'p95 9000 ms'], ['lat-0a1b2c3d-2', 'pc_y', null, 'latency']])
  for (const bad of [
    `s=x-1|pc_x|m|avoid|${until}|r`, `s=lat-0a1b2c3d-1|pc x|m|avoid|${until}|r`, `s=lat-0a1b2c3d-1|pc_x|m|out|${until}|r`,
    `s=lat-0a1b2c3d-1|pc_x|m|avoid|${until - 3600}|r`, `s=lat-0a1b2c3d-1|pc_x|m|avoid|${until + 3 * 3600}|r`, 'host=a b', '',
  ]) assert.deepEqual(parseReported(bad, now).signals, [], bad)
  assert.deepEqual(parseReported('x'.repeat(9000), now), { host: null, signals: [] })
  // From an outside source (migration 080): out too, a day at most.
  const ext = parseReported(`host=gw-1;s=ext-p1|pc_x||out|${until + 20 * 3600}|SLA at risk|external;s=ext-p2|pc_x||out|${until + 30 * 3600}|x|external;s=lat-0a1b2c3d-3|pc_x||out|${until}|x|latency`, now)
  assert.deepEqual(ext.signals.map(x => [x.id, x.state, x.source]), [['ext-p1', 'out', 'external']])
})

test('signals by latency: kept as the record, never synced back; the organization turns them off', { skip }, async () => {
  const oa = `pc_openai_${A.id.slice(0, 8)}`
  const inst = { id: `dp_${A.id}`, org_id: A.id }
  await sql(`INSERT INTO data_plane_instances (id, org_id, name, sync_token_hash) VALUES ($1, $2, 'gw', $1) ON CONFLICT DO NOTHING`, [inst.id, A.id])
  const until = Math.floor(Date.now() / 1000) + 600
  await recordReported(db, inst, `host=gw-1;s=lat-0a1b2c3d-1|${oa}|gpt-4o|avoid|${until}|p95 9000 ms`)
  // Seen again: one row, the later end. Another organization's config: nothing.
  await recordReported(db, inst, `host=gw-1;s=lat-0a1b2c3d-1|${oa}|gpt-4o|avoid|${until + 300}|p95 9500 ms;s=lat-0a1b2c3d-2|pc_openai_${B.id.slice(0, 8)}||avoid|${until}|x`)
  const rows = await sql(`SELECT source, host, instance_id, model, reason, until FROM provider_signals WHERE org_id = $1 AND source = 'latency'`, [A.id])
  assert.equal(rows.length, 1)
  assert.deepEqual([rows[0].host, rows[0].instance_id, rows[0].model, rows[0].reason], ['gw-1', inst.id, 'gpt-4o', 'p95 9500 ms'])
  assert.equal(rows[0].until.getTime(), (until + 300) * 1000)
  assert.equal((await sql(`SELECT count(*)::int AS n FROM provider_signals WHERE org_id = $1`, [B.id]))[0].n, 0)
  // An outside source's, kept per replica.
  await recordReported(db, inst, `host=gw-1;s=lat-0a1b2c3d-1|${oa}|gpt-4o|avoid|${until + 300}|p95 9500 ms;s=ext-p1|${oa}||out|${until}|SLA at risk|external`)
  const ext = await sql(`SELECT state, source, reason FROM provider_signals WHERE org_id = $1 AND source = 'external'`, [A.id])
  assert.deepEqual(ext.map(r => [r.state, r.source, r.reason]), [['out', 'external', 'SLA at risk']])

  const list = await call('provider-signals', 'GET', { as: A.auditor })
  const own = list.body.signals.find(x => x.source === 'latency')
  assert.equal(own.active, true)
  assert.equal(list.body.latency_signals, true)
  // Not ended from the console: the replica judges its own traffic.
  assert.equal((await call('provider-signals', 'DELETE', { as: A.admin, query: `?id=${own.id}` })).status, 404)

  const sync = async () => {
    const client = await db.connect()
    try {
      return JSON.parse(JSON.stringify(await buildSyncResponse(client, { orgId: A.id, sinceVersion: 0, syncIntervalS: 30, decrypt: v => v, warn: () => {} })))
    } finally {
      client.release()
    }
  }
  let s = await sync()
  assert.ok(!s.provider_signals.some(x => x.id === own.id), 'not sent back to gateways')
  assert.equal('latency_signals' in s.organization, false, 'on: not sent')

  assert.equal((await call('provider-signals/settings', 'PATCH', { as: A.auditor, body: { latency_signals: false } })).status, 403)
  assert.equal((await call('provider-signals/settings', 'PATCH', { as: A.admin, body: { latency_signals: 'no' } })).status, 400)
  assert.equal((await call('provider-signals/settings', 'PATCH', { as: A.admin, body: { latency_signals: false } })).status, 200)
  s = await sync()
  assert.equal(s.organization.latency_signals, false)
  assert.equal((await call('provider-signals', 'GET', { as: A.auditor })).body.latency_signals, false)
  const audit = await sql(`SELECT details FROM audit_log WHERE org_id = $1 AND action = 'provider_signal.settings'`, [A.id])
  assert.deepEqual(audit.map(a => a.details.latencySignals), [false])

  // A sync that no longer reports them ends them: their source cleared them.
  await recordReported(db, inst, null)
  const left = await sql(`SELECT source, ended_by FROM provider_signals WHERE org_id = $1 AND source <> 'manual' ORDER BY source`, [A.id])
  assert.deepEqual(left.map(r => [r.source, r.ended_by]), [['external', 'gateway'], ['latency', 'gateway']])
  // Seen again: in force again.
  await recordReported(db, inst, `host=gw-1;s=ext-p1|${oa}||out|${until}|SLA at risk|external`)
  assert.deepEqual((await sql(`SELECT ended_at FROM provider_signals WHERE org_id = $1 AND source = 'external'`, [A.id])).map(r => r.ended_at), [null])
})
