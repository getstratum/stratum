// The API v1 as an MCP server (lib/api-v1/mcp.js, docs/console/mcp.md).
//
// Without a database: the tools come from the contract, with their
// arguments, and the ones that hand out a secret are not there.
// With DATABASE_URL: the protocol, old and 2026-07-28, as a client sees it,
// and the tools a credential may call, through the API v1.
//
//   DATABASE_URL=postgres://... node --import ./test/register.mjs --test test/api-v1-mcp.test.mjs
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID, createHash } from 'node:crypto'

process.env.STRATUM_ENCRYPTION_KEY ??= 'cd'.repeat(32)
const { NextRequest } = await import('next/server.js')
const { SCOPES } = await import('../lib/service-token-scopes.js')
const { TOOLS, VERSIONS, STATELESS } = await import('../lib/api-v1/mcp.js')
const { OPERATIONS } = await import('../lib/api-v1/routes.js')
const { resetRateLimits } = await import('../lib/api-v1/rate-limit.js')
const route = await import('../app/api/v1/mcp/route.js')

test('every operation is a tool but those that hand out a secret', () => {
  const names = new Set(TOOLS.map(t => t.def.name))
  for (const op of OPERATIONS) {
    assert.equal(names.has(op.id), !op.secrets?.length, op.id)
  }
  for (const id of ['createAgent', 'rotateAgentKey', 'createWebhook']) assert.equal(names.has(id), false, id)
  const create = TOOLS.find(t => t.def.name === 'createTeam').def
  assert.deepEqual(create.inputSchema.required, ['body'])
  assert.equal(create.inputSchema.properties.body.type, 'object')
  assert.equal(JSON.stringify(create.inputSchema).includes('$ref'), false, 'references written out')
  assert.equal(create.annotations.readOnlyHint, false)
  const list = TOOLS.find(t => t.def.name === 'listTeams').def
  assert.ok(list.inputSchema.properties.limit && list.inputSchema.properties.cursor)
  assert.equal(list.annotations.readOnlyHint, true)
  const del = TOOLS.find(t => t.def.name === 'deleteTeam').def
  assert.deepEqual([del.annotations.destructiveHint, del.inputSchema.required], [true, ['id']])
  for (const t of TOOLS) assert.ok(/^[A-Za-z0-9_.-]{1,128}$/.test(t.def.name) && SCOPES.includes(t.permission), t.def.name)
})

const url = process.env.DATABASE_URL
const skip = url ? false : 'DATABASE_URL not set'
const PASSWORD = 'correct horse battery'
let db, A
const orgs = []
const sql = async (text, params = []) => (await db.query(text, params)).rows

async function legacy(path, method, { as, body } = {}) {
  const mod = await import(`../app/api/${path}/route.js`)
  const headers = {}
  if (as) headers.cookie = `stratum_session=${as}`
  if (body !== undefined) headers['content-type'] = 'application/json'
  const res = await mod[method](new NextRequest(`http://console.test/api/${path}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined }),
    { params: Promise.resolve({}) })
  const text = await res.text()
  return { status: res.status, body: text ? JSON.parse(text) : null, res }
}

/** One MCP message to /api/v1/mcp: the HTTP status and the JSON-RPC answer. */
async function mcp(token, method, params, { id = 1, headers = {} } = {}) {
  const h = { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers }
  if (token) h.authorization = `Bearer ${token}`
  const msg = { jsonrpc: '2.0', method, ...(params ? { params } : {}), ...(id === null ? {} : { id }) }
  const res = await route.POST(new NextRequest('http://console.test/api/v1/mcp', { method: 'POST', headers: h, body: JSON.stringify(msg) }))
  const text = await res.text()
  return { status: res.status, body: text ? JSON.parse(text) : null, res }
}
const modern = (method, name) => ({ 'mcp-protocol-version': STATELESS, 'mcp-method': method, ...(name ? { 'mcp-name': name } : {}) })
const meta = { 'io.modelcontextprotocol/protocolVersion': STATELESS, 'io.modelcontextprotocol/clientCapabilities': {} }

before(async () => {
  if (!url) return
  const pg = (await import('pg')).default
  db = new pg.Pool({ connectionString: url, max: 2 })
  resetRateLimits()
  const id = randomUUID()
  orgs.push(id)
  await sql('INSERT INTO organizations (id, name) VALUES ($1, $2)', [id, `mcp-${id.slice(0, 8)}`])
  const [team] = await sql(`INSERT INTO teams (org_id, name) VALUES ($1, 'Ingeniería') RETURNING id`, [id])
  const email = `owner-${id.slice(0, 8)}@example.com`
  const { hashPassword } = await import('../lib/password.js')
  await sql(`INSERT INTO users (org_id, team_id, email, role, password_hash) VALUES ($1, $2, $3, 'owner', $4)`, [id, team.id, email, await hashPassword(PASSWORD)])
  const r = await legacy('session', 'POST', { body: { email, password: PASSWORD } })
  const cookie = r.res.cookies.get('stratum_session').value
  await sql('UPDATE console_sessions SET enrollment_only = false WHERE token_hash = $1', [createHash('sha256').update(cookie).digest('hex')])
  const all = await legacy('service-tokens', 'POST', { as: cookie, body: { name: 'agente-admin', scopes: SCOPES, expiresInDays: 1 } })
  const few = await legacy('service-tokens', 'POST', { as: cookie, body: { name: 'solo-equipos', scopes: ['teams.read'], expiresInDays: 1 } })
  A = { id, team: team.id, token: all.body.value, few: few.body.value }
})
after(async () => {
  if (!db) return
  await sql('DELETE FROM organizations WHERE id = ANY($1::uuid[])', [orgs])
  await db.end()
  const { closeDb } = await import('../lib/db.js')
  await closeDb()
})

test('a client of 2025: initialize, the tools its credential may call, a call', { skip }, async () => {
  const init = await mcp(A.token, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } })
  assert.equal(init.status, 200)
  assert.equal(init.body.result.protocolVersion, '2025-06-18')
  assert.ok(init.body.result.capabilities.tools)
  assert.equal(init.res.headers.get('mcp-session-id'), null, 'no sessions')
  assert.equal((await mcp(A.token, 'notifications/initialized', null, { id: null })).status, 202)

  // Only what the credential may do.
  const few = (await mcp(A.few, 'tools/list')).body.result.tools.map(t => t.name).sort()
  assert.deepEqual(few, ['getTeam', 'listTeams'])
  const all = (await mcp(A.token, 'tools/list')).body.result.tools
  assert.ok(all.length > 40)

  // A change, then a read: through the API v1, with its audit.
  const made = await mcp(A.token, 'tools/call', { name: 'createTeam', arguments: { body: { name: 'Soporte' } } })
  assert.equal(made.body.result.isError, undefined, JSON.stringify(made.body))
  const team = made.body.result.structuredContent
  assert.equal(team.name, 'Soporte')
  const read = await mcp(A.few, 'tools/call', { name: 'getTeam', arguments: { id: team.id } })
  assert.equal(read.body.result.structuredContent.id, team.id)
  const [entry] = await sql(`SELECT actor_label FROM audit_log WHERE org_id = $1 AND action = 'team.create'`, [A.id])
  assert.match(entry.actor_label, /agente-admin/)

  // Refusals are results the model reads, not protocol errors.
  const denied = await mcp(A.few, 'tools/call', { name: 'createTeam', arguments: { body: { name: 'x' } } })
  assert.equal(denied.body.result.isError, true)
  assert.match(denied.body.result.content[0].text, /teams\.manage/)
  const bad = await mcp(A.token, 'tools/call', { name: 'createTeam', arguments: { body: {} } })
  assert.equal(bad.body.result.isError, true)
  const missing = await mcp(A.token, 'tools/call', { name: 'getTeam', arguments: {} })
  assert.match(missing.body.result.content[0].text, /Missing id/)
  assert.equal((await mcp(A.token, 'tools/call', { name: 'createAgent', arguments: {} })).body.error.code, -32602, 'a tool that hands out a secret is not there')
  assert.equal((await mcp(A.token, 'resources/list')).body.error.code, -32601)
})

test('a client of 2026-07-28: discover, headers that say what the body says', { skip }, async () => {
  const d = await mcp(A.token, 'server/discover', { _meta: meta }, { headers: modern('server/discover') })
  assert.equal(d.status, 200)
  assert.deepEqual(d.body.result.supportedVersions, VERSIONS)
  assert.equal(d.body.result.resultType, 'complete')
  const list = await mcp(A.few, 'tools/list', { _meta: meta }, { headers: modern('tools/list') })
  assert.equal(list.body.result.cacheScope, 'private')
  const call = await mcp(A.few, 'tools/call', { name: 'listTeams', arguments: { limit: 1 }, _meta: meta }, { headers: modern('tools/call', 'listTeams') })
  assert.equal(call.body.result.resultType, 'complete')
  assert.equal(call.body.result.structuredContent.data.length, 1)
  // The tool in the header is not the one in the body.
  const lie = await mcp(A.token, 'tools/call', { name: 'deleteTeam', arguments: { id: A.team }, _meta: meta }, { headers: modern('tools/call', 'listTeams') })
  assert.deepEqual([lie.status, lie.body.error.code], [400, -32020])
  assert.equal((await sql('SELECT count(*)::int AS n FROM teams WHERE id = $1', [A.team]))[0].n, 1)
  const old = await mcp(A.token, 'tools/list', null, { headers: { 'mcp-protocol-version': '2024-01-01' } })
  assert.deepEqual([old.status, old.body.error.code], [400, -32022])
  assert.equal((await mcp(A.token, 'nada', { _meta: meta }, { headers: modern('nada') })).status, 404)
})

test('without a valid credential: 401, and nothing else is said', { skip }, async () => {
  const none = await mcp(null, 'tools/list')
  assert.equal(none.status, 401)
  assert.match(none.res.headers.get('www-authenticate'), /Bearer/)
  assert.equal((await mcp('stsvc_falso', 'initialize', { protocolVersion: '2025-06-18' })).status, 401)
  assert.equal((await route.GET()).status, 405)
})
