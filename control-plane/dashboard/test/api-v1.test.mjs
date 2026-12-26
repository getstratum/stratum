// The console API v1 (lib/api-v1, openapi/v1.json, docs/console/api-v1.md).
//
// Without a database: the contract and the operations match both ways, each
// operation asks for the permission its console route checks, and every
// route a service token can use is in the API v1 or in EXCLUDED with why.
//
// With DATABASE_URL: every operation through a service token, its answers
// checked against the contract (every field documented), and the API's own
// rules: problem details, cursors, entity tags, idempotency keys, rate limit.
//
//   DATABASE_URL=postgres://... node --import ./test/register.mjs --test test/api-v1.test.mjs

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, statSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { randomUUID, randomBytes, createHash } from 'node:crypto'
import { check, answerSchema, resolve } from './openapi-check.mjs'

// Webhook secrets are kept encrypted.
process.env.STRATUM_ENCRYPTION_KEY ??= 'cd'.repeat(32)
const { NextRequest } = await import('next/server.js')
const { GUARD } = await import('../lib/route.js')
const { SCOPES } = await import('../lib/service-token-scopes.js')
const { OPERATIONS, byId, match, handlerOf } = await import('../lib/api-v1/routes.js')
const { dispatch } = await import('../lib/api-v1/dispatch.js')
const { take, resetRateLimits } = await import('../lib/api-v1/rate-limit.js')
const { Valkey, valkeyConfig, parseReply } = await import('../lib/valkey.js')
const { tagMatches, etagOf, decodeCursor } = await import('../lib/api-v1/http.js')

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const spec = JSON.parse(readFileSync(join(ROOT, 'openapi/v1.json'), 'utf8'))
const API = join(ROOT, 'app/api')

// Routes a service token could use that the API v1 leaves out, and why.
const EXCLUDED = {
  'analytics/route.js:GET':    'a chart of the console; GET /usage and GET /requests give the same figures',
  'stats/route.js:GET':        'the console\'s home page figures; GET /usage gives them',
  'teams-detail/route.js:GET': 'a view of the console; GET /teams and GET /usage?by=team give it',
  'logs-recent/route.js:GET':  'the console\'s live view; GET /requests gives the same rows',
  'brand/assets/[sha]/route.js:GET': 'the brand\'s image bytes, for the console\'s pages; GET /brand/assets/{sha256} gives them to apps, ADR-0031',
  'brand/draft/route.js:GET': 'Marca\'s draft: edited in the console',
  'brand/versions/route.js:GET': 'Marca\'s versions: managed in the console',
  'gateway-groups/route.js:GET': 'gateway groups are set up in the console (Gateways, ADR-0030); GET /agents, /providers and /requests say each one\'s group',
}

// ── Contract, without a database ─────────────────────────────────────────

const specOps = []
for (const [path, item] of Object.entries(spec.paths)) {
  for (const [method, op] of Object.entries(item)) specOps.push({ path, method: method.toUpperCase(), op })
}

test('the contract and the operations match both ways', () => {
  const table = new Map(OPERATIONS.map(o => [`${o.method} ${o.path}`, o.id]))
  const inSpec = new Map(specOps.map(s => [`${s.method} ${s.path}`, s.op.operationId]))
  assert.deepEqual([...inSpec].sort(), [...table].sort())
  assert.equal(new Set(OPERATIONS.map(o => o.id)).size, OPERATIONS.length, 'operationIds are unique')
})

test('each operation asks for the permission its console route checks, and a token can have it', () => {
  for (const { path, method, op } of specOps) {
    const guard = handlerOf(byId.get(op.operationId))[GUARD]
    const where = `${method} ${path}`
    assert.equal(guard.kind, 'session', where)
    assert.notEqual(guard.serviceTokens, false, `${where}: its route keeps service tokens out`)
    assert.ok(SCOPES.includes(guard.permission), `${where}: ${guard.permission} is not a token scope`)
    assert.equal(op['x-stratum-permission'], guard.permission, where)
    assert.deepEqual(op.security, [{ serviceToken: [guard.permission] }, { oauth2: [guard.permission] }, { consoleSession: [guard.permission] }], where)
    assert.ok(op.responses.default, `${where}: errors are documented`)
  }
})

test('every route a service token can use is in the API v1, or excluded with a reason', async () => {
  const walk = d => readdirSync(d).flatMap(n => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p) : n === 'route.js' ? [p] : [] })
  const used = new Set(OPERATIONS.filter(o => o.run).map(o => o.run[0][o.run[1]]))
  const missing = []
  const seen = []
  for (const file of walk(API)) {
    const mod = await import(pathToFileURL(file).href)
    const rel = relative(API, file).split('\\').join('/')
    for (const m of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) {
      const g = mod[m]?.[GUARD]
      if (g?.kind !== 'session' || g.serviceTokens === false || !SCOPES.includes(g.permission)) continue
      const key = `${rel}:${m}`
      seen.push(key)
      if (!used.has(mod[m]) && !EXCLUDED[key]) missing.push(key)
    }
  }
  assert.deepEqual(missing, [], 'add them to lib/api-v1/routes.js and openapi/v1.json, or to EXCLUDED')
  for (const key of Object.keys(EXCLUDED)) assert.ok(seen.includes(key), `${key} is excluded but no longer exists`)
})

test('every reference of the contract resolves', () => {
  const refs = []
  const walk = (x) => {
    if (Array.isArray(x)) return x.forEach(walk)
    if (x && typeof x === 'object') for (const [k, v] of Object.entries(x)) k === '$ref' ? refs.push(v) : walk(v)
  }
  walk(spec)
  assert.ok(refs.length > 50)
  for (const r of refs) assert.ok(resolve(spec, { $ref: r }), r)
})

test('paths: a literal segment wins, other methods are named, encoded parameters are decoded', () => {
  assert.equal(match('GET', '/alerts/delivery').op.id, 'getAlertDelivery')
  assert.equal(match('GET', '/alerts/123').op.id, 'getAlert')
  assert.deepEqual(match('POST', '/alerts/delivery'), { allowed: ['GET'] })
  assert.deepEqual(match('PUT', '/teams').allowed.sort(), ['GET', 'POST'])
  assert.equal(match('GET', '/model-aliases/fast%20one').params.name, 'fast one')
  assert.equal(match('GET', '/nothing'), null)
  assert.equal(match('GET', '/teams/1/2'), null)
})

test('the rate limit: windows of 60 s on the clock per key, said in RateLimit fields', async () => {
  resetRateLimits()
  const t0 = 60_000 * 1000 // the start of a window
  const at = (dt, key = 'k', quota = 2) => take(key, { now: t0 + dt, quota, store: null })
  const a = await at(0)
  assert.equal(a.ok, true)
  assert.equal(a.headers['RateLimit-Policy'], '"default";q=2;w=60')
  assert.equal(a.headers.RateLimit, '"default";r=1;t=60')
  assert.equal((await at(1000)).headers.RateLimit, '"default";r=0;t=59')
  const no = await at(30_500)
  assert.equal(no.ok, false)
  assert.equal(no.retryAfter, 30)
  assert.equal(no.headers.RateLimit, '"default";r=0;t=30')
  assert.equal((await at(30_500, 'other')).ok, true, 'per key')
  assert.equal((await at(60_000)).ok, true, 'the next window')
  assert.equal((await take('k', { now: t0, quota: 0, store: null })).ok, true, '0 turns it off')
  resetRateLimits()
})

test('entity tags compare weakly; cursors are ours or nothing', () => {
  const tag = etagOf({ a: 1 })
  assert.match(tag, /^W\/"[A-Za-z0-9_-]{27}"$/)
  assert.ok(tagMatches(tag.slice(2), tag))
  assert.ok(tagMatches(`W/"x", ${tag}`, tag))
  assert.ok(tagMatches('*', tag))
  assert.ok(!tagMatches('W/"x"', tag))
  assert.equal(decodeCursor('not a cursor!'), null)
  assert.equal(decodeCursor(Buffer.from('[1]').toString('base64url')), null)
})

test('scripts/openapi-breaking.mjs tells a compatible change from a breaking one', async () => {
  const { execFileSync } = await import('node:child_process')
  const { mkdtempSync, writeFileSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const dir = mkdtempSync(join(tmpdir(), 'oas-'))
  const script = join(ROOT, '../../scripts/openapi-breaking.mjs')
  writeFileSync(join(dir, 'base.json'), JSON.stringify(spec))
  const run = (change) => {
    const head = structuredClone(spec)
    change(head)
    writeFileSync(join(dir, 'head.json'), JSON.stringify(head))
    try {
      execFileSync(process.execPath, [script, join(dir, 'base.json'), join(dir, 'head.json')], { stdio: 'pipe' })
      return 'ok'
    } catch (err) {
      return String(err.stderr)
    }
  }
  const S = (h) => h.components.schemas
  assert.equal(run(() => {}), 'ok')
  assert.equal(run((h) => { S(h).Team.properties.color = { type: 'string' } }), 'ok', 'a new field in an answer')
  assert.equal(run((h) => { S(h).Alert.properties.alert_type.enum.push('new_kind') }), 'ok', 'a new value in an answer')
  assert.equal(run((h) => { h.paths['/new'] = h.paths['/teams'] }), 'ok', 'a new operation')
  assert.match(run((h) => { delete S(h).Team.properties.name }), /GET \/teams\/\{id\} 200\.name: removed/)
  assert.match(run((h) => { S(h).Team.properties.name.type = ['string', 'null'] }), /name: may now be null/)
  assert.match(run((h) => { S(h).Team.required = ['id'] }), /name: no longer always there/)
  assert.match(run((h) => { S(h).TeamCreate.required.push('department') }), /POST \/teams body\.department: now required/)
  assert.match(run((h) => { S(h).AlertCreate.properties.alert_type.enum.pop() }), /no longer accepts "gateway_capacity"/)
  assert.match(run((h) => { delete h.paths['/teams'].post }), /POST \/teams: removed/)
  assert.match(run((h) => { h.paths['/teams'].get.parameters.push({ name: 'x', in: 'query', required: true, schema: { type: 'string' } }) }), /query:x: new and required/)
})

// ── Behaviour, against PostgreSQL ────────────────────────────────────────

const url = process.env.DATABASE_URL
const skip = url ? false : 'DATABASE_URL not set'
const PASSWORD = 'correct horse battery'
let db
const orgs = []
const sql = async (text, params = []) => (await db.query(text, params)).rows

const mods = {}
async function legacy(path, method, { as, body } = {}) {
  mods[path] ??= await import(`../app/api/${path}/route.js`)
  const headers = {}
  if (as) headers.cookie = `stratum_session=${as}`
  if (body !== undefined) headers['content-type'] = 'application/json'
  const req = new NextRequest(`http://console.test/api/${path}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined })
  const res = await mods[path][method](req, { params: Promise.resolve({}) })
  const text = await res.text()
  return { status: res.status, body: text ? JSON.parse(text) : null, res }
}

const checked = new Set()

/** A request to /api/v1, its answer checked against the contract. */
async function v1(method, path, { token, body, headers = {}, raw } = {}) {
  const h = { ...headers }
  if (token) h.authorization = `Bearer ${token}`
  if (body !== undefined) h['content-type'] ??= 'application/json'
  const req = new NextRequest(`http://console.test/api/v1${path}`, {
    method, headers: h, body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined),
  })
  const res = await dispatch(req)
  const text = await res.text()
  const isJson = /json/.test(res.headers.get('content-type') ?? '')
  const json = text && isJson ? JSON.parse(text) : null
  const m = match(method, path.split('?')[0])
  if (res.status >= 400) {
    assert.equal(res.headers.get('content-type'), 'application/problem+json', `${method} ${path}`)
    assert.deepEqual(check(spec, { $ref: '#/components/schemas/Problem' }, json), [], `${method} ${path}`)
    assert.equal(json.status, res.status)
    assert.equal(json.type, `https://github.com/getstratum/stratum/blob/main/docs/console/api-v1.md#${json.code}`)
  } else if (m?.op && !isJson && text) {
    // Not JSON (Prometheus text, FOCUS CSV): the media type the contract names.
    const type = (res.headers.get('content-type') ?? '').split(';')[0].trim()
    assert.ok(spec.paths[m.op.path][method.toLowerCase()].responses[res.status].content[type], `${method} ${m.op.path}: ${type}`)
    checked.add(m.op.id)
  } else if (m?.op && ![204, 304].includes(res.status)) {
    const schema = answerSchema(spec, m.op.path, method, res.status)
    assert.ok(schema, `${method} ${m.op.path} answers ${res.status}, which the contract does not name`)
    // One line per field, not per item.
    assert.deepEqual([...new Set(check(spec, schema, json).map(e => e.replace(/\[\d+\]/g, '[]')))], [], `${method} ${path}`)
    checked.add(m.op.id)
  } else if (m?.op) {
    assert.ok(spec.paths[m.op.path][method.toLowerCase()].responses[res.status], `${method} ${m.op.path}: ${res.status}`)
    checked.add(m.op.id)
  }
  assert.match(res.headers.get('ratelimit') ?? '', /^"default";r=\d+;t=\d+$/)
  return { status: res.status, body: isJson ? json : text, headers: res.headers }
}

let A, B, token, tokenB, few

async function org() {
  const id = randomUUID()
  orgs.push(id)
  await sql('INSERT INTO organizations (id, name) VALUES ($1, $2)', [id, `v1-${id.slice(0, 8)}`])
  const [team] = await sql(`INSERT INTO teams (org_id, name) VALUES ($1, 'Ingeniería') RETURNING id`, [id])
  const email = `owner-${id.slice(0, 8)}@example.com`
  const { hashPassword } = await import('../lib/password.js')
  await sql(`INSERT INTO users (org_id, team_id, email, role, password_hash) VALUES ($1, $2, $3, 'owner', $4)`,
    [id, team.id, email, await hashPassword(PASSWORD)])
  const r = await legacy('session', 'POST', { body: { email, password: PASSWORD } })
  const cookie = r.res.cookies.get('stratum_session').value
  await sql('UPDATE console_sessions SET enrollment_only = false WHERE token_hash = $1',
    [createHash('sha256').update(cookie).digest('hex')])
  const t = await legacy('service-tokens', 'POST', { as: cookie, body: { name: 'all', scopes: SCOPES, expiresInDays: 1 } })
  assert.equal(t.status, 201, JSON.stringify(t.body))
  const small = await legacy('service-tokens', 'POST', { as: cookie, body: { name: 'few', scopes: ['teams.read'], expiresInDays: 1 } })
  return { id, team: team.id, owner: cookie, token: t.body.value, few: small.body.value }
}

before(async () => {
  if (!url) return
  const pg = (await import('pg')).default
  db = new pg.Pool({ connectionString: url, max: 2 })
  resetRateLimits()
  A = await org()
  B = await org()
  token = A.token
  tokenB = B.token
  few = A.few
  // What only the console makes (credentials, gateways, applications) and traffic.
  await sql(`INSERT INTO data_plane_instances (id, org_id, name, sync_token_hash) VALUES ($1, $2, 'gw-1', $3)`,
    [`dp_${randomBytes(8).toString('hex')}`, A.id, randomBytes(16).toString('hex')])
  await sql(`INSERT INTO provider_configs (id, org_id, provider, display_name, api_key_encrypted, enabled)
             VALUES ($1, $2, 'openai', 'OpenAI', '', true)`, [`pc_${randomBytes(8).toString('hex')}`, A.id])
  await sql(`INSERT INTO mcp_servers (id, org_id, name, url) VALUES ($1, $2, 'demo', 'http://mock:8080/mcp')`,
    [`mcp_${randomBytes(8).toString('hex')}`, A.id])
  await sql(`INSERT INTO guardrails (id, org_id, name, kind, url, settings) VALUES ($1, $2, 'propio', 'llama_guard', 'http://lg:8000/v1', '{"model":"llama-guard"}')`,
    [`grd_${randomBytes(8).toString('hex')}`, A.id])
  await sql(`INSERT INTO oidc_clients (id, org_id, name, secret_hash, redirect_uris) VALUES ($1, $2, 'Portal', 'x', $3)`,
    [`app_${randomBytes(8).toString('hex')}`, A.id, ['https://portal.example.com/cb']])
  await legacy('invitations', 'POST', { as: A.owner, body: { email: `inv-${A.id.slice(0, 8)}@example.com`, role: 'member', teamId: A.team } })
})

after(async () => {
  if (!db) return
  await sql('DELETE FROM api_idempotency WHERE created_at > now() - interval \'1 hour\' AND key LIKE \'test-%\'')
  await sql('DELETE FROM organizations WHERE id = ANY($1::uuid[])', [orgs])
  await db.end()
  const { closeDb } = await import('../lib/db.js')
  await closeDb()
})

test('policies: a monthly token quota can be none (null or 0), and only a change that names it touches it', { skip }, async () => {
  const none = await v1('POST', '/policies', { token, body: { name: 'Sin cuota', allowed_models: ['gpt-4o-mini'], monthly_token_quota: null } })
  assert.equal(none.status, 201, JSON.stringify(none.body))
  assert.equal(none.body.monthly_token_quota, null)
  const plain = await v1('POST', '/policies', { token, body: { name: 'Con cuota', allowed_models: ['gpt-4o-mini'] } })
  assert.equal(String(plain.body.monthly_token_quota), '1000000', 'absent on create: the default')
  const id = plain.body.id
  const set = async (body) => {
    const r = await v1('PATCH', `/policies/${id}`, { token, body })
    assert.equal(r.status, 200, JSON.stringify(r.body))
    return r.body.monthly_token_quota == null ? null : String(r.body.monthly_token_quota)
  }
  assert.equal(await set({ monthly_token_quota: 500 }), '500')
  assert.equal(await set({ budget_enforced: true }), '500', 'a change that does not name it keeps it')
  assert.equal(await set({ monthly_token_quota: null }), null)
  assert.equal(await set({ monthly_token_quota: 500 }), '500')
  assert.equal(await set({ monthly_token_quota: 0 }), null, '0 is no quota, not nothing allowed')
  for (const p of [none.body.id, id]) assert.equal((await v1('DELETE', `/policies/${p}`, { token })).status, 204)
})

test('policies: every version is kept, and what changed since (migration 073)', { skip }, async () => {
  const p = await v1('POST', '/policies', { token, body: { name: 'Versionada', allowed_models: ['gpt-4o-mini'], pii_action: 'log' } })
  assert.equal(p.status, 201, JSON.stringify(p.body))
  const first = Number(p.body.version)
  const changed = await v1('PATCH', `/policies/${p.body.id}`, { token, body: { pii_action: 'block', allowed_models: ['gpt-4o-mini', 'gpt-4o'] } })
  assert.equal(changed.status, 200)
  const r = await v1('GET', `/policies/${p.body.id}/versions/${first}`, { token })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.equal(r.body.version, first)
  assert.equal(r.body.content.pii_action, 'log')
  assert.equal(r.body.current.version, Number(changed.body.version))
  assert.equal(r.body.current.later, 1)
  assert.deepEqual(r.body.changes.map(c => c.field), ['allowed_models', 'pii_action'])
  assert.deepEqual(r.body.changes[1], { field: 'pii_action', before: 'log', after: 'block' })
  // A request's record names its policy at that version: Requests says it changed since.
  await sql(`INSERT INTO request_logs (org_id, team_id, provider, model_id, status_code, policy_id, policy_version, config_version, decision_versions)
             VALUES ($1, $2, 'openai', 'versioned-rules', 403, $3, $4, 77, '{guard-v9}')`, [A.id, A.team, p.body.id, first])
  const req = (await v1('GET', '/requests?model=versioned-rules', { token })).body.data[0]
  assert.equal(req.policy_name, 'Versionada')
  assert.equal(req.policy_version, first)
  assert.equal(req.policy_current_version, Number(changed.body.version))
  assert.equal(req.config_version, 77)
  assert.deepEqual(req.decision_versions, ['guard-v9'])
  assert.ok(req.policy_version_at)
  // The rules of a deleted policy stay, for the requests it decided.
  assert.equal((await v1('DELETE', `/policies/${p.body.id}`, { token })).status, 204)
  const gone = await v1('GET', `/policies/${p.body.id}/versions/${first}`, { token })
  assert.equal(gone.status, 200)
  assert.equal(gone.body.current, null)
  assert.deepEqual(gone.body.changes, [])
  assert.equal((await v1('GET', `/policies/${p.body.id}/versions/1`, { token })).status, 404)
  assert.equal((await v1('GET', `/policies/${p.body.id}/versions/${first}`, { token: tokenB })).status, 404, 'another organization')
})

test('teams: create with snake_case, read, page, change, delete', { skip }, async () => {
  const policy = await v1('POST', '/policies', { token, body: { name: 'Base', allowed_models: ['gpt-4o-mini'], monthly_budget_usd: 50 } })
  assert.equal(policy.status, 201, JSON.stringify(policy.body))
  assert.equal(policy.headers.get('location'), `/api/v1/policies/${policy.body.id}`)
  const pread = await v1('GET', `/policies/${policy.body.id}`, { token })
  const pset = await v1('PATCH', `/policies/${policy.body.id}`, { token, body: { budget_enforced: true }, headers: { 'if-match': pread.headers.get('etag') } })
  assert.equal(pset.status, 200, JSON.stringify(pset.body))
  assert.equal(pset.body.budget_enforced, true)
  const made = await v1('POST', '/teams', { token, body: { name: 'Datos', policy_id: policy.body.id, monthly_budget_usd: 20 } })
  assert.equal(made.status, 201, JSON.stringify(made.body))
  assert.equal(made.body.policy_id, policy.body.id, 'policy_id reached the route as policyId')
  const id = made.body.id

  const read = await v1('GET', `/teams/${id}`, { token })
  assert.equal(read.status, 200)
  assert.equal(read.body.policy_name, 'Base')
  const tag = read.headers.get('etag')
  assert.equal((await v1('GET', `/teams/${id}`, { token, headers: { 'if-none-match': tag } })).status, 304)

  const stale = await v1('PATCH', `/teams/${id}`, { token, body: { name: 'Otro' }, headers: { 'if-match': 'W/"old"' } })
  assert.equal(stale.status, 412)
  assert.equal(stale.body.code, 'precondition_failed')
  assert.equal((await sql('SELECT name FROM teams WHERE id = $1', [id]))[0].name, 'Datos', 'nothing changed')
  const ok = await v1('PATCH', `/teams/${id}`, { token, body: { name: 'Datos y BI' }, headers: { 'if-match': tag } })
  assert.equal(ok.status, 200, JSON.stringify(ok.body))
  assert.notEqual((await v1('GET', `/teams/${id}`, { token })).headers.get('etag'), tag)

  for (let i = 0; i < 4; i++) assert.equal((await v1('POST', '/teams', { token, body: { name: `Equipo ${i}` } })).status, 201)
  const all = (await v1('GET', '/teams?limit=200', { token })).body.data.map(t => t.id)
  const pages = []
  let cursor = ''
  do {
    const p = await v1('GET', `/teams?limit=2${cursor ? `&cursor=${cursor}` : ''}`, { token })
    assert.equal(p.status, 200)
    assert.ok(p.body.data.length <= 2)
    pages.push(...p.body.data.map(t => t.id))
    cursor = p.body.next_cursor
  } while (cursor)
  assert.deepEqual(pages, all)
  assert.equal(all.length, 6)

  assert.equal((await v1('DELETE', `/teams/${id}`, { token })).status, 204)
  assert.equal((await v1('GET', `/teams/${id}`, { token })).status, 404)
  assert.equal((await v1('GET', `/teams/${B.team}`, { token })).status, 404, 'another organization\'s')
  assert.equal((await v1('DELETE', `/policies/${policy.body.id}`, { token })).status, 204)
})

test('agents: the key is shown once, usage does not change the entity tag', { skip }, async () => {
  const made = await v1('POST', '/agents', { token, body: { name: 'Bot', team_id: A.team } })
  assert.equal(made.status, 201, JSON.stringify(made.body))
  assert.match(made.body.api_key, /^aig_agt_/)
  const id = made.body.id
  const before = await v1('GET', `/agents/${id}`, { token })
  assert.equal(before.status, 200)
  assert.ok(!('api_key' in before.body))
  await sql(`INSERT INTO request_logs (org_id, team_id, agent_id, provider, model_id, cost_usd, status_code) VALUES ($1, $2, $3, 'openai', 'gpt-4o-mini', 0.01, 200)`,
    [A.id, A.team, id])
  const after = await v1('GET', `/agents/${id}`, { token })
  assert.equal(after.body.requests_month, '1')
  assert.equal(after.headers.get('etag'), before.headers.get('etag'), 'traffic is not a change of the agent')

  const off = await v1('PATCH', `/agents/${id}`, { token, body: { is_active: false }, headers: { 'if-match': before.headers.get('etag') } })
  assert.equal(off.status, 200, JSON.stringify(off.body))
  assert.equal(off.body.is_active, false)
  const rotated = await v1('POST', `/agents/${id}/rotate-key`, { token })
  assert.match(rotated.body.api_key, /^aig_agt_/)
  assert.equal((await v1('DELETE', `/agents/${id}/key`, { token })).status, 204)
  assert.equal((await sql('SELECT api_key_hash FROM agents WHERE id = $1', [id]))[0].api_key_hash, null)
  const tasks = await v1('GET', `/agents/${id}/tasks?days=7`, { token })
  assert.equal(tasks.status, 200)
  assert.equal((await v1('GET', `/agents/${id}/tasks?days=5`, { token })).status, 400)
})

test('people, alerts and model routes', { skip }, async () => {
  const email = `bea-${A.id.slice(0, 8)}@example.com`
  const key = await v1('POST', '/users', { token, body: { email, role: 'member', team_id: A.team, give_api_key: true } })
  assert.equal(key.status, 403, 'a person\'s key is theirs: a token does not make one')
  const u = await v1('POST', '/users', { token, body: { email, name: 'Bea', role: 'member', team_id: A.team } })
  assert.equal(u.status, 201, JSON.stringify(u.body))
  assert.equal(u.body.api_key, null)
  assert.equal(u.body.team_id, A.team)
  const changed = await v1('PATCH', `/users/${u.body.id}`, { token, body: { name: 'Beatriz', app_access: false } })
  assert.equal(changed.status, 200, JSON.stringify(changed.body))
  assert.equal(changed.body.app_access, false)
  assert.equal((await v1('DELETE', `/users/${u.body.id}/key`, { token })).status, 204)
  assert.equal((await v1('GET', `/users/${u.body.id}`, { token })).body.has_api_key, false)

  // People who signed in with SSO and wait for approval (migration 065).
  const { createPending } = await import('../lib/sso.js')
  const waiting = []
  for (const n of ['ana', 'beto', 'cata']) waiting.push(await createPending(db, A.id, `${n}-${A.id.slice(0, 8)}@example.com`, { name: n }))
  const listed = await v1('GET', '/users?limit=100', { token })
  assert.equal(listed.body.data.find(x => x.id === waiting[0]).approval, 'pending')
  assert.equal((await v1('POST', '/users/approvals', { token, body: { ids: waiting.slice(0, 2) } })).status, 400, 'a team is a must')
  const approved = await v1('POST', '/users/approvals', { token, body: { ids: waiting.slice(0, 2), team_id: A.team } })
  assert.equal(approved.status, 200, JSON.stringify(approved.body))
  assert.deepEqual(approved.body.users.map(x => [x.is_active, x.approval, x.team_id]), [[true, null, A.team], [true, null, A.team]])
  // Whoever is rejected or turned off loses the grant to their data (ADR-0027).
  const grant = (id) => sql(`INSERT INTO person_grants (user_id, org_id, issuer, refresh_token_encrypted) VALUES ($1, $2, 'https://accounts.google.com', 'x')`, [id, A.id])
  const granted = async (id) => (await sql('SELECT count(*)::int AS n FROM person_grants WHERE user_id = $1', [id]))[0].n
  await grant(waiting[2])
  await grant(waiting[1])
  const rejected = await v1('POST', '/users/rejections', { token, body: { ids: [waiting[2]], reason: 'no es de acá' } })
  assert.equal(rejected.status, 200, JSON.stringify(rejected.body))
  assert.equal(rejected.body.users[0].approval, 'rejected')
  assert.equal(await granted(waiting[2]), 0)
  assert.equal(await granted(waiting[1]), 1)
  assert.equal((await v1('PATCH', `/users/${waiting[1]}`, { token, body: { name: 'Beto' } })).status, 200)
  assert.equal(await granted(waiting[1]), 1, 'another change keeps it')
  assert.equal((await v1('PATCH', `/users/${waiting[1]}`, { token, body: { is_active: false } })).status, 200)
  assert.equal(await granted(waiting[1]), 0)
  assert.equal((await v1('POST', '/users/rejections', { token, body: { ids: [waiting[0]] } })).status, 409, 'no longer waiting')
  assert.equal((await v1('PATCH', `/users/${waiting[2]}`, { token, body: { is_active: true } })).status, 409, 'approved with a team, not turned on')

  const al = await v1('POST', '/alerts', { token, body: { team_id: A.team, alert_type: 'quota', threshold_pct: 80, channel: 'email', destination: 'ops@example.com' } })
  assert.equal(al.status, 201, JSON.stringify(al.body))
  const tag = (await v1('GET', `/alerts/${al.body.id}`, { token })).headers.get('etag')
  assert.equal((await v1('PATCH', `/alerts/${al.body.id}`, { token, body: { is_active: false }, headers: { 'if-match': tag } })).status, 200)
  assert.equal((await v1('DELETE', `/alerts/${al.body.id}`, { token, headers: { 'if-match': tag } })).status, 412, 'it changed')
  assert.equal((await v1('DELETE', `/alerts/${al.body.id}`, { token })).status, 204)

  const ra = await v1('POST', '/model-aliases', { token, body: { name: 'rapido', description: 'Lo barato', targets: [{ provider: 'openai', model: 'gpt-4o-mini' }] } })
  assert.equal(ra.status, 201, JSON.stringify(ra.body))
  assert.equal(ra.headers.get('location'), '/api/v1/model-aliases/rapido')
  const put = await v1('PUT', '/model-aliases/rapido', { token, body: { targets: [{ provider: 'openai', model: 'gpt-4o' }] } })
  assert.equal(put.status, 200, JSON.stringify(put.body))
  assert.equal((await v1('GET', '/model-aliases/rapido', { token })).body.targets[0].model, 'gpt-4o')
  assert.equal((await v1('DELETE', '/model-aliases/rapido', { token })).status, 204)

  const ms = await v1('PATCH', '/models', { token, body: { provider: 'openai', model_id: 'gpt-4o-mini', enabled: false } })
  assert.equal(ms.status, 200, JSON.stringify(ms.body))
})

test('every read answers what the contract says', { skip }, async () => {
  const reads = OPERATIONS.filter(o => o.method === 'GET' && !o.path.includes('{'))
  for (const op of reads) {
    const r = await v1('GET', op.path, { token })
    assert.equal(r.status, 200, `${op.path}: ${JSON.stringify(r.body)}`)
    if (op.list) assert.ok(Array.isArray(r.body.data) && 'next_cursor' in r.body, op.path)
  }
  // Items read from their lists.
  for (const op of OPERATIONS.filter(o => o.item)) {
    const list = (await v1('GET', byId.get(op.item).path, { token })).body.data
    if (!list.length) continue
    const key = list[0][op.key ?? 'id']
    const r = await v1('GET', op.path.replace(/\{\w+\}/, encodeURIComponent(key)), { token })
    assert.equal(r.status, 200, `${op.path}: ${JSON.stringify(r.body)}`)
    assert.deepEqual(r.body, list[0])
  }
  assert.ok((await v1('GET', '/provider-types', { token })).body.data.some(p => 'key_required' in p))
})

test('the request log pages by time and id: rows at the same instant are not lost', { skip }, async () => {
  const at = '2026-11-02T10:00:00.123456Z'
  for (let i = 0; i < 5; i++) {
    await sql(`INSERT INTO request_logs (org_id, team_id, provider, model_id, status_code, created_at) VALUES ($1, $2, 'openai', 'same-instant', 200, $3)`, [A.id, A.team, at])
  }
  const ids = []
  let cursor = ''
  do {
    const p = await v1('GET', `/requests?period=2026-11&model=same-instant&limit=2${cursor ? `&cursor=${cursor}` : ''}`, { token })
    assert.equal(p.status, 200, JSON.stringify(p.body))
    assert.ok(!p.body.data.some(r => 'cursor_at' in r))
    ids.push(...p.body.data.map(r => r.id))
    cursor = p.body.next_cursor
  } while (cursor)
  assert.equal(new Set(ids).size, 5)
  assert.equal((await v1('GET', '/requests?cursor=bm9wZQ', { token })).status, 400)
})

test('the audit log pages with its own cursor', { skip }, async () => {
  const first = await v1('GET', '/audit-events?limit=3', { token })
  assert.equal(first.body.data.length, 3)
  assert.ok(first.body.next_cursor)
  const second = await v1('GET', `/audit-events?limit=3&cursor=${first.body.next_cursor}`, { token })
  assert.ok(Number(second.body.data[0].id) < Number(first.body.data[2].id))
  assert.equal((await v1('GET', '/audit-events?result=nope', { token })).status, 400)
})

test('errors are problem details, in English for integrations unless they ask', { skip }, async () => {
  const none = await v1('GET', '/teams')
  assert.equal(none.status, 401)
  assert.equal(none.body.code, 'unauthorized')
  assert.match(none.body.detail, /Authorization: Bearer stsvc_/, 'in English, saying what to send')
  assert.equal(none.headers.get('www-authenticate'), 'Bearer realm="stratum"')
  const bad = await v1('GET', '/teams', { token: 'stsvc_nope', headers: { 'accept-language': 'es-AR,es;q=0.9' } })
  assert.equal(bad.body.code, 'invalid_token')
  const denied = await v1('GET', '/users', { token: few })
  assert.equal(denied.status, 403)
  assert.equal(denied.body.detail, 'The token does not have permission for this.')
  assert.equal(denied.body.error, 'forbidden', 'the console\'s fields are kept')
  const es = await v1('POST', '/teams', { token, body: {}, headers: { 'accept-language': 'es' } })
  assert.equal(es.status, 400)
  assert.equal(es.body.code, 'bad_request')
  assert.match(es.body.detail, /nombre/)
  assert.equal((await v1('POST', '/teams', { token, raw: '{nope', headers: { 'content-type': 'application/json' } })).body.code, 'invalid_json')
  assert.equal((await v1('POST', '/teams', { token, raw: 'x', headers: { 'content-type': 'text/plain' } })).status, 415)
  const nowhere = await v1('GET', '/nowhere', { token })
  assert.equal(nowhere.status, 404)
  const wrong = await v1('PUT', '/teams', { token, body: {} })
  assert.equal(wrong.status, 405)
  assert.equal(wrong.headers.get('allow'), 'GET, POST')
  assert.equal((await v1('GET', '/teams?limit=0', { token })).body.code, 'invalid_limit')
  assert.equal((await v1('GET', '/teams?cursor=%%%', { token })).body.code, 'invalid_cursor')
})

test('an Idempotency-Key does the work once', { skip }, async () => {
  const key = `test-${randomUUID()}`
  const one = await v1('POST', '/teams', { token, body: { name: 'Una vez' }, headers: { 'idempotency-key': key } })
  assert.equal(one.status, 201)
  const two = await v1('POST', '/teams', { token, body: { name: 'Una vez' }, headers: { 'idempotency-key': key } })
  assert.equal(two.status, 201)
  assert.equal(two.headers.get('idempotent-replayed'), 'true')
  assert.deepEqual(two.body, one.body)
  assert.equal((await sql(`SELECT count(*)::int AS n FROM teams WHERE org_id = $1 AND name = 'Una vez'`, [A.id]))[0].n, 1)
  const other = await v1('POST', '/teams', { token, body: { name: 'Otra' }, headers: { 'idempotency-key': key } })
  assert.equal(other.status, 422)
  assert.equal(other.body.code, 'idempotency_key_reused')
  // Another credential with the same key is another request.
  assert.equal((await v1('POST', '/teams', { token: tokenB, body: { name: 'Una vez' }, headers: { 'idempotency-key': key } })).status, 201)

  // An error is kept too: the same answer again.
  const dupKey = `test-${randomUUID()}`
  const dup = await v1('POST', '/teams', { token, body: { name: 'Una vez' }, headers: { 'idempotency-key': dupKey } })
  assert.equal(dup.status, 409)
  assert.equal((await v1('POST', '/teams', { token, body: { name: 'Una vez' }, headers: { 'idempotency-key': dupKey } })).headers.get('idempotent-replayed'), 'true')

  // A secret is shown once: the replay has null, and the table never held it.
  const agentKey = `test-${randomUUID()}`
  const made = await v1('POST', '/agents', { token, body: { name: 'Una vez', team_id: A.team }, headers: { 'idempotency-key': agentKey } })
  assert.match(made.body.api_key, /^aig_agt_/)
  const again = await v1('POST', '/agents', { token, body: { name: 'Una vez', team_id: A.team }, headers: { 'idempotency-key': agentKey } })
  assert.equal(again.body.id, made.body.id)
  assert.equal(again.body.api_key, null)
  const [row] = await sql('SELECT body::text AS b FROM api_idempotency WHERE key = $1', [agentKey])
  assert.ok(!row.b.includes(made.body.api_key))

  // Still running.
  const busy = `test-${randomUUID()}`
  await sql('INSERT INTO api_idempotency (principal, key, request_hash) VALUES ($1, $2, $3)',
    [`token:${createHash('sha256').update(token).digest('hex')}`, busy, 'x'])
  assert.equal((await v1('POST', '/teams', { token, body: { name: 'X' }, headers: { 'idempotency-key': busy } })).status, 422, 'another request')
  await sql('UPDATE api_idempotency SET request_hash = $1 WHERE key = $2', [
    (await import('../lib/api-v1/idempotency.js')).requestHashOf('POST', '/api/v1/teams', '', JSON.stringify({ name: 'X' })), busy])
  assert.equal((await v1('POST', '/teams', { token, body: { name: 'X' }, headers: { 'idempotency-key': busy } })).status, 409)
  assert.equal((await v1('POST', '/teams', { token, body: { name: 'X' }, headers: { 'idempotency-key': 'con espacio' } })).status, 400)
})

test('too many requests: 429 with Retry-After', { skip }, async () => {
  const before = process.env.STRATUM_API_RATE_PER_MIN
  process.env.STRATUM_API_RATE_PER_MIN = '2'
  try {
    const h = { 'x-forwarded-for': `203.0.113.${Math.floor(Math.random() * 250)}` }
    assert.equal((await v1('GET', '/teams', { headers: h })).status, 401)
    assert.equal((await v1('GET', '/teams', { headers: h })).status, 401)
    const no = await v1('GET', '/teams', { headers: h })
    assert.equal(no.status, 429)
    assert.equal(no.body.code, 'rate_limited')
    assert.match(no.headers.get('retry-after'), /^\d+$/)
    assert.match(no.headers.get('ratelimit'), /^"default";r=0;t=\d+$/)
  } finally {
    if (before === undefined) delete process.env.STRATUM_API_RATE_PER_MIN
    else process.env.STRATUM_API_RATE_PER_MIN = before
  }
})

test('the contract and its reference are served', async () => {
  const { GET } = await import('../app/api/v1/openapi.json/route.js')
  const r = await GET(new NextRequest('http://console.test/api/v1/openapi.json'))
  assert.equal(r.status, 200)
  const served = await r.json()
  assert.deepEqual(served, spec)
  assert.equal((await GET(new NextRequest('http://console.test/api/v1/openapi.json', { headers: { 'if-none-match': r.headers.get('etag') } }))).status, 304)
  const docs = await (await import('../app/api/v1/docs/route.js')).GET(new NextRequest('http://console.test/api/v1/docs'))
  const html = await docs.text()
  for (const { op } of specOps) assert.ok(html.includes(`id="${op.operationId}"`), op.operationId)
})

test('webhooks through the API: the secret once, snake_case, If-Match, test and resend', { skip }, async () => {
  const types = await v1('GET', '/webhook-event-types', { token })
  assert.ok(types.body.data.some(t => t.type === 'stratum.audit.entry'))
  const made = await v1('POST', '/webhooks', { token, body: { url: 'https://hooks.example.com/stratum', event_types: ['stratum.alert.triggered'], description: 'PagerDuty' }, headers: { 'idempotency-key': `test-${randomUUID()}` } })
  assert.equal(made.status, 201, JSON.stringify(made.body))
  assert.match(made.body.secret, /^whsec_/)
  assert.equal(made.headers.get('location'), `/api/v1/webhooks/${made.body.id}`)
  assert.equal((await v1('POST', '/webhooks', { token, body: { url: 'https://10.0.0.1/x', event_types: ['stratum.alert.triggered'] } })).status, 400)
  const read = await v1('GET', `/webhooks/${made.body.id}`, { token })
  assert.ok(!('secret' in read.body))
  const changed = await v1('PATCH', `/webhooks/${made.body.id}`, { token, body: { event_types: ['stratum.gateway.unhealthy'] }, headers: { 'if-match': read.headers.get('etag') } })
  assert.equal(changed.status, 200, JSON.stringify(changed.body))
  assert.deepEqual(changed.body.event_types, ['stratum.gateway.unhealthy'])
  const rotated = await v1('POST', `/webhooks/${made.body.id}/rotate-secret`, { token })
  assert.match(rotated.body.secret, /^whsec_/)
  const t = await v1('POST', `/webhooks/${made.body.id}/test`, { token })
  assert.equal(t.status, 200, JSON.stringify(t.body))
  const list = await v1('GET', `/webhooks/${made.body.id}/deliveries?limit=1`, { token })
  assert.equal(list.body.data[0].id, t.body.delivery_id)
  assert.equal(list.body.data[0].payload.type, 'stratum.webhook.test')
  const again = await v1('POST', `/webhooks/${made.body.id}/deliveries/${t.body.delivery_id}/resend`, { token })
  assert.equal(again.status, 201, JSON.stringify(again.body))
  assert.equal(again.body.delivery.event_id, t.body.event_id)
  assert.equal((await v1('GET', '/webhooks', { token: tokenB })).body.data.length, 0, 'another organization\'s')
  assert.equal((await v1('DELETE', `/webhooks/${made.body.id}`, { token })).status, 204)
  // A signed webhook only: another destination is another operation.
  assert.equal((await v1('POST', '/webhooks', { token, body: { format: 'pagerduty', key: 'R0ut1ngK3yR0ut1ngK3yR0ut1ngK3y12', event_types: ['stratum.gateway.unhealthy'] } })).status, 400)
  assert.equal((await v1('POST', '/webhook-destinations', { token, body: { format: 'standard', url: 'https://hooks.example.com/x', event_types: ['stratum.alert.triggered'] } })).status, 400)
  const pd = await v1('POST', '/webhook-destinations', { token, body: { format: 'pagerduty', key: 'R0ut1ngK3yR0ut1ngK3yR0ut1ngK3y12', event_types: ['stratum.gateway.unhealthy'] } })
  assert.equal(pd.status, 201, JSON.stringify(pd.body))
  assert.equal(pd.headers.get('location'), `/api/v1/webhooks/${pd.body.id}`)
  assert.equal(pd.body.format, 'pagerduty')
  assert.ok(!JSON.stringify(pd.body).includes('R0ut1ngK3y'), 'the key is not shown back')
  assert.deepEqual(pd.body.event_types.sort(), ['stratum.gateway.recovered', 'stratum.gateway.unhealthy'])
  assert.equal((await v1('DELETE', `/webhooks/${pd.body.id}`, { token })).status, 204)
})

test('brand: an app reads the brand in use and its images (ADR-0031)', { skip }, async () => {
  const none = await v1('GET', '/brand', { token })
  assert.equal(none.status, 200)
  assert.equal(none.body.brand, null, 'no brand published: Stratum\'s own look')
  // A 1×1 PNG, published as the logo with a color and a message.
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')
  const sha = createHash('sha256').update(png).digest('hex')
  await sql(`INSERT INTO org_brand_assets (org_id, sha256, mime, bytes, width, height) VALUES ($1, $2, 'image/png', $3, 1, 1)`, [B.id, sha, png])
  const spec = { primary: '#0057b8', secondary: null, assets: { logo_light: sha }, messages: { es: { help: 'Mesa de ayuda: interno 4000' } } }
  await sql(`INSERT INTO org_brand_versions (org_id, number, spec) VALUES ($1, 1, $2)`, [B.id, spec])
  await sql(`INSERT INTO org_brands (org_id, draft, published_version) VALUES ($1, $2, 1)`, [B.id, spec])
  const r = await v1('GET', '/brand', { token: tokenB })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.equal(r.body.brand.version, 1)
  assert.equal(r.body.brand.tokens.light.accent.length, 7)
  assert.equal(r.body.brand.assets.logo_light.sha256, sha)
  assert.equal(r.body.brand.messages.es.help, 'Mesa de ayuda: interno 4000')
  assert.equal((await v1('GET', '/brand', { token: tokenB, headers: { 'if-none-match': r.headers.get('etag') } })).status, 304)
  const img = await v1('GET', `/brand/assets/${sha}`, { token: tokenB })
  assert.equal(img.status, 200)
  assert.deepEqual(Buffer.from(img.body.data, 'base64'), png)
  assert.equal(img.body.mime, 'image/png')
  // Another organization's image is not there for this one.
  assert.equal((await v1('GET', `/brand/assets/${sha}`, { token })).status, 404)
  assert.equal((await v1('GET', '/brand/assets/nothex', { token: tokenB })).status, 404)
})

test('every operation was tried', { skip }, () => {
  const untried = OPERATIONS.map(o => o.id).filter(id => !checked.has(id))
  // Those that need what a test cannot give: a mail server, the catalog feed.
  assert.deepEqual(untried.sort(), ['refreshModelCatalog', 'testAlert'])
})
