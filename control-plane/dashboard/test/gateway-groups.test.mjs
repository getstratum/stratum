// Gateway groups (ADR-0030, migration 071): the routes that make them, put
// gateways, agents and providers in them, and what a gateway of each group
// then syncs.
//
//   DATABASE_URL=postgres://... node --import ./test/register.mjs --test test/
//
// Database tests are skipped without DATABASE_URL.

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID, randomBytes, createHash } from 'node:crypto'

process.env.STRATUM_ENCRYPTION_KEY ??= randomBytes(32).toString('hex')
const { NextRequest } = await import('next/server.js')
const pg = (await import('pg')).default
const { hashPassword } = await import('../lib/password.js')
const { closeDb } = await import('../lib/db.js')
const { covers, GENERAL } = await import('../lib/gateway-groups.js')

const url = process.env.DATABASE_URL
const skip = url ? false : 'DATABASE_URL not set'
const PASSWORD = 'correct horse battery'
let db
const orgs = []
const sql = async (text, params = []) => (await db.query(text, params)).rows

const mods = {}
async function call(path, method, { as, body, query = '', params = {}, headers: extra = {} } = {}) {
  mods[path] ??= await import(`../app/api/${path}/route.js`)
  const headers = { ...extra }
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
  await sql('INSERT INTO organizations (id, name) VALUES ($1, $2)', [id, `gg-${id.slice(0, 8)}`])
  const [team] = await sql(`INSERT INTO teams (org_id, name) VALUES ($1, 'Riesgo') RETURNING id`, [id])
  const hash = await hashPassword(PASSWORD)
  const out = { id, team: team.id }
  for (const role of ['admin', 'auditor', 'team_manager']) {
    const email = `${role}-${id.slice(0, 8)}@example.com`
    await sql(`INSERT INTO users (org_id, team_id, email, role, password_hash, api_key_hash) VALUES ($1, $2, $3, $4, $5, $6)`,
      [id, team.id, email, role, hash, randomBytes(32).toString('hex')])
    const r = await (await import('../app/api/session/route.js')).POST(new NextRequest('http://console.test/api/session', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: PASSWORD }),
    }))
    const cookie = r.cookies.get('stratum_session').value
    await sql('UPDATE console_sessions SET enrollment_only = false WHERE token_hash = $1', [createHash('sha256').update(cookie).digest('hex')])
    out[role] = cookie
  }
  return out
}

let A
before(async () => {
  if (!url) return
  db = new pg.Pool({ connectionString: url, max: 2 })
  A = await org()
})
after(async () => {
  if (!db) return
  await sql('DELETE FROM agents WHERE org_id = ANY($1::uuid[])', [orgs])
  await sql('DELETE FROM data_plane_instances WHERE org_id = ANY($1::uuid[])', [orgs])
  await sql('DELETE FROM gateway_groups WHERE org_id = ANY($1::uuid[])', [orgs])
  await sql('DELETE FROM organizations WHERE id = ANY($1::uuid[])', [orgs])
  await db.end()
  await closeDb()
})

test('covers: null is every group', () => {
  assert.equal(covers(null, GENERAL), true)
  assert.equal(covers([GENERAL], GENERAL), true)
  assert.equal(covers([], GENERAL), false)
})

const sync = (token, since) => call('internal/sync', 'GET', { query: `?since_version=${since}`, headers: { authorization: `Bearer ${token}` } })

test('groups: made by an admin, refused to an auditor; a gateway, an agent and providers in one', { skip }, async () => {
  // Making them.
  assert.equal((await call('gateway-groups', 'POST', { as: A.auditor, body: { name: 'Críticas' } })).status, 403)
  assert.equal((await call('gateway-groups', 'POST', { as: A.admin, body: { name: 'general' } })).status, 400)
  const made = await call('gateway-groups', 'POST', { as: A.admin, body: { name: 'Críticas', description: 'Datos de clientes' } })
  assert.equal(made.status, 201, JSON.stringify(made.body))
  const group = made.body.id
  assert.equal((await call('gateway-groups', 'POST', { as: A.admin, body: { name: 'críticas' } })).status, 409)

  // A gateway in it, and one in General.
  const crit = await call('internal/instances', 'POST', { as: A.admin, body: { name: 'gw-crit', gateway_group_id: group } })
  assert.equal(crit.status, 201)
  const gen = await call('internal/instances', 'POST', { as: A.admin, body: { name: 'gw-gen' } })

  // An agent in it: only whoever manages gateways says so.
  const bad = await call('agents', 'POST', { as: A.team_manager, body: { name: 'b', teamId: A.team, gatewayGroupId: group } })
  assert.equal(bad.status, 403)
  const agent = await call('agents', 'POST', { as: A.admin, body: { name: 'riesgo-bot', teamId: A.team, gatewayGroupId: group } })
  assert.equal(agent.status, 201, JSON.stringify(agent.body))
  assert.equal(agent.body.agent.gateway_group_id, group)
  assert.equal(agent.body.agent.gateway_group_name, 'Críticas')
  const moveByTm = await call('agents/[id]', 'PATCH', { as: A.team_manager, params: { id: agent.body.agent.id }, body: { gatewayGroupId: null } })
  assert.equal(moveByTm.status, 403)

  // Providers: one for every group; a second of the same provider only
  // where the first is not.
  const p1 = await call('internal/providers', 'POST', { as: A.admin, body: { provider: 'openai', api_key: 'sk-publica-1234' } })
  assert.equal(p1.status, 201)
  const overlap = await call('internal/providers', 'POST', { as: A.admin, body: { provider: 'openai', api_key: 'sk-privada-5678', add: true, gateway_groups: [group] } })
  assert.equal(overlap.status, 409, 'the first is in every group')
  assert.equal((await call('internal/providers', 'PATCH', { as: A.admin, query: `?id=${p1.body.id}`, body: { gateway_groups: [GENERAL] } })).status, 200)
  const p2 = await call('internal/providers', 'POST', { as: A.admin, body: { provider: 'openai', display_name: 'OpenAI privado', api_key: 'sk-privada-5678', add: true, gateway_groups: [group] } })
  assert.equal(p2.status, 201, JSON.stringify(p2.body))
  // Without add, with two of them: which one is not clear.
  assert.equal((await call('internal/providers', 'POST', { as: A.admin, body: { provider: 'openai', api_key: 'sk-x' } })).status, 409)
  // Turning the first one to every group again collides.
  assert.equal((await call('internal/providers', 'PATCH', { as: A.admin, query: `?id=${p1.body.id}`, body: { gateway_groups: null } })).status, 409)

  // What each gateway syncs.
  const c = (await sync(crit.body.sync_token, 0)).body
  const g = (await sync(gen.body.sync_token, 0)).body
  const live = (body) => body.provider_configs.filter(p => !p.revoked).map(p => p.api_key)
  assert.deepEqual(live(c), ['sk-privada-5678'])
  assert.deepEqual(live(g), ['sk-publica-1234'])
  const agentKey = `agent:${agent.body.agent.id}`
  assert.ok(c.api_keys.some(k => k.id === agentKey && !k.revoked))
  assert.ok(g.api_keys.some(k => k.id === agentKey && k.revoked && k.key_hash === ''))
  assert.ok(c.api_keys.filter(k => !k.id.startsWith('agent:')).every(k => k.revoked && k.key_hash === ''), 'no person in the critical group')

  // The groups page says what each holds.
  const list = await call('gateway-groups', 'GET', { as: A.auditor })
  assert.equal(list.status, 200)
  const [general, critical] = list.body.groups
  assert.equal(general.id, GENERAL)
  assert.deepEqual([critical.name, critical.gateways, critical.agents], ['Críticas', 1, 1])
  assert.deepEqual(critical.providers.map(p => p.display_name), ['OpenAI privado'])
  assert.deepEqual(general.providers.map(p => p.provider), ['openai'])

  // Moving the General gateway to the group: its next delta starts over,
  // so the people's keys it had leave it now.
  const v = g.current_version
  const moved = await call('internal/instances', 'PATCH', { as: A.admin, query: `?id=${gen.body.id}`, body: { action: 'move', gateway_group_id: group } })
  assert.equal(moved.status, 200)
  const after = (await sync(gen.body.sync_token, v)).body
  assert.ok(after.api_keys.filter(k => !k.id.startsWith('agent:')).length >= 3, 'every person, as a revocation')
  assert.ok(after.api_keys.filter(k => !k.id.startsWith('agent:')).every(k => k.revoked))
  assert.deepEqual(live(after), ['sk-privada-5678'])
  assert.ok(after.current_version > v)
  // And the delta after that one is a delta again.
  const again = (await sync(gen.body.sync_token, after.current_version)).body
  assert.equal(again.api_keys.length, 0)

  // A group with gateways or agents is not deleted; empty, it is, and the
  // lists that named it forget it.
  assert.equal((await call('gateway-groups', 'DELETE', { as: A.admin, query: `?id=${group}` })).status, 409)
  await call('internal/instances', 'PATCH', { as: A.admin, query: `?id=${gen.body.id}`, body: { action: 'move', gateway_group_id: null } })
  await call('internal/instances', 'DELETE', { as: A.admin, query: `?id=${crit.body.id}` })
  await call('agents/[id]', 'PATCH', { as: A.admin, params: { id: agent.body.agent.id }, body: { gatewayGroupId: null } })
  const gone = await call('gateway-groups', 'DELETE', { as: A.admin, query: `?id=${group}` })
  assert.equal(gone.status, 200, JSON.stringify(gone.body))
  const [p2row] = await sql('SELECT gateway_groups::text[] AS g FROM provider_configs WHERE id = $1', [p2.body.id])
  assert.deepEqual(p2row.g, [])
  const audit = await sql(`SELECT action FROM audit_log WHERE org_id = $1 AND action LIKE 'gateway%' AND result = 'ok' ORDER BY at`, [A.id])
  assert.deepEqual([...new Set(audit.map(a => a.action))].sort(),
    ['gateway.disable', 'gateway.move', 'gateway.register', 'gateway_group.create', 'gateway_group.delete'])
})

test('consumption by gateway group, and an agent moved between groups by a service token with agents.group (API v1)', { skip }, async () => {
  const B = await org()
  const [g] = await sql(`INSERT INTO gateway_groups (org_id, name) VALUES ($1, 'Aisladas') RETURNING id`, [B.id])
  const gwIn = `dp_${randomBytes(6).toString('hex')}`
  const gwGeneral = `dp_${randomBytes(6).toString('hex')}`
  await sql(`INSERT INTO data_plane_instances (id, org_id, name, sync_token_hash, gateway_group_id) VALUES ($1, $2, 'gw-a', $3, $4)`, [gwIn, B.id, randomBytes(16).toString('hex'), g.id])
  await sql(`INSERT INTO data_plane_instances (id, org_id, name, sync_token_hash) VALUES ($1, $2, 'gw-g', $3)`, [gwGeneral, B.id, randomBytes(16).toString('hex')])
  const put = (instance, n) => sql(`
    INSERT INTO request_logs (id, created_at, org_id, team_id, provider, model_id, tokens_input, tokens_output, cost_usd, status_code, latency_ms, instance_id)
    SELECT gen_random_uuid(), now() - interval '1 hour', $1, $2, 'openai', 'gpt-4o', 100, 10, 0.01, 200, 300, $3 FROM generate_series(1, $4)`,
    [B.id, B.team, instance, n])
  await put(gwIn, 3)
  await put(gwGeneral, 2)
  await put(null, 1) // recorded without its gateway: not in this dimension

  const { consumption, parseQuery } = await import('../lib/consumption.js')
  const from = new Date(Date.now() - 86_400_000)
  const to = new Date()
  const r = await consumption(db, { orgId: B.id, scope: 'org' }, { from, to, by: 'gateway_group', filter: null })
  assert.deepEqual(r.rows.map(x => [x.key, x.label, x.requests]).sort(), [[GENERAL, 'General', 2], [g.id, 'Aisladas', 3]].sort())
  assert.equal(r.totals.requests, 5)
  const only = await consumption(db, { orgId: B.id, scope: 'org' }, { from, to, by: 'team', filter: { kind: 'gateway_group', value: g.id } })
  assert.equal(only.totals.requests, 3)
  assert.deepEqual(parseQuery(new URLSearchParams({ gateway_group: g.id })).filter, { kind: 'gateway_group', value: g.id })
  assert.throws(() => parseQuery(new URLSearchParams({ gateway_group: 'Aisladas' })), /inválido/)

  // A service token: keys.manage alone does not move an agent; with agents.group it does.
  const made = await call('agents', 'POST', { as: B.admin, body: { name: 'mover-bot', teamId: B.team } })
  assert.equal(made.status, 201, JSON.stringify(made.body))
  const id = made.body.agent.id
  const { createToken } = await import('../lib/service-tokens.js')
  const keysOnly = await createToken(db, { orgId: B.id }, { name: 'keys', scopes: ['keys.manage'], days: 1 })
  const both = await createToken(db, { orgId: B.id }, { name: 'both', scopes: ['keys.manage', 'agents.group'], days: 1 })
  const { dispatch } = await import('../lib/api-v1/dispatch.js')
  const move = async (token, value) => {
    const res = await dispatch(new NextRequest(`http://console.test/api/v1/agents/${id}`, {
      method: 'PATCH', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ gateway_group_id: value }),
    }))
    return { status: res.status, body: await res.json() }
  }
  const refused = await move(keysOnly.raw, g.id)
  assert.equal(refused.status, 403, JSON.stringify(refused.body))
  const moved = await move(both.raw, g.id)
  assert.equal(moved.status, 200, JSON.stringify(moved.body))
  assert.equal(moved.body.gateway_group_id, g.id)
  assert.equal((await move(both.raw, GENERAL)).body.gateway_group_id, null)
  const [{ details }] = await sql(`SELECT details FROM audit_log WHERE org_id = $1 AND action = 'agent.update' ORDER BY at DESC LIMIT 1`, [B.id])
  assert.equal(details.gatewayGroupId, null)
})
