// MCP servers and the tools a policy allows (lib/mcp.js, migration 040,
// ADR-0016): through the real route handlers and the sync body.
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
const { decryptSecret } = await import('../lib/secrets.js')
const { buildSyncResponse } = await import('../lib/sync.js')
const { serverFields, mcpToolsField, toolAllowed, catalogReport } = await import('../lib/mcp.js')

const url = process.env.DATABASE_URL
const skip = url ? false : 'DATABASE_URL not set'
const PASSWORD = 'correct horse battery'
let db
const orgs = []
const sql = async (text, params = []) => (await db.query(text, params)).rows

const mods = {}
async function call(path, method, { as, body, params = {} } = {}) {
  mods[path] ??= await import(`../app/api/${path}/route.js`)
  const headers = {}
  if (as) headers.cookie = `stratum_session=${as}`
  if (body !== undefined) headers['content-type'] = 'application/json'
  const req = new NextRequest(`http://console.test/api/${path}`, {
    method, headers, body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  const res = await mods[path][method](req, { params: Promise.resolve(params) })
  const text = await res.text()
  return { status: res.status, body: text ? JSON.parse(text) : null }
}

async function org() {
  const id = randomUUID()
  orgs.push(id)
  await sql('INSERT INTO organizations (id, name) VALUES ($1, $2)', [id, `mcp-${id.slice(0, 8)}`])
  const [team] = await sql(`INSERT INTO teams (org_id, name) VALUES ($1, 'Soporte') RETURNING id`, [id])
  const hash = await hashPassword(PASSWORD)
  const out = { id, team: team.id }
  for (const role of ['admin', 'auditor']) {
    const email = `${role}-${id.slice(0, 8)}@example.com`
    await sql(`INSERT INTO users (org_id, team_id, email, role, password_hash) VALUES ($1, $2, $3, $4, $5)`, [id, team.id, email, role, hash])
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
  await sql('DELETE FROM organizations WHERE id = ANY($1::uuid[])', [orgs])
  await db.end()
  await closeDb()
})

test('serverFields and mcpToolsField: what is accepted', () => {
  assert.deepEqual(serverFields({ name: 'tickets', url: 'http://mcp.svc:8080/mcp', authHeader: 'X-API-Key', secret: ' k ' }, { create: true }),
    { name: 'tickets', url: 'http://mcp.svc:8080/mcp', authHeader: 'X-API-Key', secret: 'k' })
  assert.throws(() => serverFields({ name: 'Tickets', url: 'https://x' }, { create: true }), /Nombre/)
  assert.throws(() => serverFields({ name: 'a', url: 'ftp://x' }, { create: true }), /http/)
  assert.throws(() => serverFields({ name: 'a', url: 'https://u:p@x' }, { create: true }), /credenciales/)
  assert.throws(() => serverFields({ authHeader: 'Mcp-Session-Id' }), /Encabezado/)
  assert.throws(() => serverFields({ secret: 'a\r\nInjected: 1' }), /Valor/)
  assert.deepEqual(mcpToolsField(['wiki/buscar', 'tickets/*', 'wiki/buscar']), ['tickets/*', 'wiki/buscar'])
  assert.throws(() => mcpToolsField(['tickets']), /servidor/)
  assert.ok(toolAllowed(['tickets/*'], 'tickets', 'crear'))
  assert.ok(!toolAllowed(['wiki/buscar'], 'wiki', 'editar'))
})

test('mcp servers: kept with their credential encrypted, never shown; gateways get them; policies allow their tools', { skip }, async () => {
  assert.equal((await call('mcp-servers', 'POST', { as: A.auditor, body: { name: 'x', url: 'https://x' } })).status, 403)
  assert.equal((await call('mcp-servers', 'POST', { as: A.admin, body: { name: 'x', url: 'https://x', secret: 'k' } })).status, 400,
    'a credential needs its header')
  const created = await call('mcp-servers', 'POST', { as: A.admin, body: {
    name: 'tickets', description: 'Soporte', url: 'https://mcp.tickets.test/mcp', authHeader: 'Authorization', secret: 'Bearer tk_secret_123456' } })
  assert.equal(created.status, 201)
  assert.equal(created.body.server.secret_hint, '…3456')
  assert.equal(JSON.stringify(created.body).includes('tk_secret'), false)
  assert.equal((await call('mcp-servers', 'POST', { as: A.admin, body: { name: 'tickets', url: 'https://otro' } })).status, 409)
  const [row] = await sql('SELECT secret_encrypted FROM mcp_servers WHERE org_id = $1', [A.id])
  assert.equal(decryptSecret(row.secret_encrypted), 'Bearer tk_secret_123456')
  await call('mcp-servers', 'POST', { as: A.admin, body: { name: 'wiki', url: 'http://wiki.svc:8080/mcp', enabled: false } })

  // A policy with tools of one server.
  const pol = await call('policies', 'POST', { as: A.admin, body: { name: 'Soporte', allowAllModels: true, mcpTools: ['tickets/buscar', 'tickets/crear'] } })
  assert.equal(pol.status, 201)
  assert.deepEqual(pol.body.mcp_tools, ['tickets/buscar', 'tickets/crear'])
  await sql('UPDATE teams SET policy_id = $1 WHERE id = $2', [pol.body.id, A.team])
  assert.equal((await call('policies', 'POST', { as: A.admin, body: { name: 'x', allowAllModels: true, mcpTools: ['nada'] } })).status, 400)

  const list = (await call('mcp-servers', 'GET', { as: A.auditor })).body.servers
  assert.deepEqual(list.map(s => [s.name, s.enabled, s.policies]), [['tickets', true, ['Soporte']], ['wiki', false, []]])

  // Gateways: the servers turned on, with the header; the policy's tools.
  const client = await db.connect()
  try {
    const sync = JSON.parse(JSON.stringify(await buildSyncResponse(client, {
      orgId: A.id, sinceVersion: 0, syncIntervalS: 30, decrypt: decryptSecret, warn: () => {} })))
    assert.deepEqual(sync.mcp_servers, [{ name: 'tickets', url: 'https://mcp.tickets.test/mcp', headers: { Authorization: 'Bearer tk_secret_123456' }, description: 'Soporte' }])
    assert.deepEqual(sync.policies.find(p => p.team_id === A.team).mcp_tools, ['tickets/buscar', 'tickets/crear'])
  } finally {
    client.release()
  }

  // Edits: the name stays; an empty credential keeps the one kept.
  const id = created.body.server.id
  assert.equal((await call('mcp-servers/[id]', 'PATCH', { as: A.admin, params: { id }, body: { name: 'otro' } })).status, 400)
  const edited = await call('mcp-servers/[id]', 'PATCH', { as: A.admin, params: { id }, body: { url: 'https://mcp2.tickets.test/mcp' } })
  assert.deepEqual([edited.status, edited.body.server.secret_hint], [200, '…3456'])
  // Allowed by a policy: not deleted.
  const del = await call('mcp-servers/[id]', 'DELETE', { as: A.admin, params: { id } })
  assert.equal(del.status, 409)
  assert.match(del.body.message, /Soporte/)
  await call('policies/[id]', 'PATCH', { as: A.admin, params: { id: pol.body.id }, body: { mcpTools: [] } })
  assert.equal((await call('mcp-servers/[id]', 'DELETE', { as: A.admin, params: { id } })).status, 200)
})

test('catalogReport: what a gateway may report', () => {
  assert.throws(() => catalogReport({ servers: 'x' }), /servers/)
  assert.deepEqual(catalogReport({ servers: [
    { name: 'demo', tools: [{ name: 'hora', description: 'La hora', read_only: true }, { name: '' }, { name: 'x'.repeat(200) }, { name: 'borrar', read_only: 'si' }] },
    { name: 'No Vale', tools: [] },
    { name: 'caido', tools: null, error: 'initialize: the server could not be reached' },
  ] }), [
    { name: 'demo', tools: [{ name: 'hora', description: 'La hora', read_only: true }, { name: 'borrar', description: '', read_only: false }], error: null },
    { name: 'caido', tools: [], error: 'initialize: the server could not be reached' },
  ])
})

test('what each server offers: a gateway reports it with its sync token; the list shows it, only for its organization', { skip }, async () => {
  const B = await org()
  for (const o of [A, B]) await sql(`INSERT INTO mcp_servers (id, org_id, name, url) VALUES ($1, $2, 'demo', 'http://mock:8080/mcp')`, [`mcp_${randomBytes(8).toString('hex')}`, o.id])
  await sql(`INSERT INTO mcp_servers (id, org_id, name, url) VALUES ($1, $2, 'caido', 'http://nadie:1/mcp')`, [`mcp_${randomBytes(8).toString('hex')}`, A.id])
  const token = randomBytes(16).toString('hex')
  const gw = `dp_${randomBytes(8).toString('hex')}`
  await sql(`INSERT INTO data_plane_instances (id, org_id, name, sync_token_hash) VALUES ($1, $2, 'gw', $3)`,
    [gw, A.id, createHash('sha256').update(token).digest('hex')])
  const report = async (body, auth = `Bearer ${token}`) => {
    const { POST } = await import('../app/api/internal/mcp-catalog/route.js')
    const res = await POST(new NextRequest('http://console.test/api/internal/mcp-catalog', {
      method: 'POST', headers: { authorization: auth, 'content-type': 'application/json' }, body: JSON.stringify(body) }))
    return { status: res.status, body: await res.json() }
  }
  const body = { instance_id: gw, servers: [
    { name: 'demo', tools: [{ name: 'clima', description: 'El clima' }, { name: 'hora', read_only: true }] },
    { name: 'caido', tools: [], error: 'initialize: the server could not be reached' },
    { name: 'ajeno', tools: [{ name: 'x' }] },
  ] }
  assert.equal((await report(body, 'Bearer otro')).status, 401)
  assert.equal((await report({ ...body, instance_id: 'dp_otro' })).status, 403)
  assert.equal((await report({ servers: 'x' })).status, 400)
  assert.deepEqual((await report(body)).body, { updated: 2 }, 'its organization\'s servers only')

  const list = (await call('mcp-servers', 'GET', { as: A.auditor })).body.servers
  const demo = list.find(s => s.name === 'demo')
  assert.deepEqual(demo.tools, [{ name: 'clima', description: 'El clima', read_only: false }, { name: 'hora', description: '', read_only: true }])
  assert.equal(demo.tools_error, null)
  assert.ok(demo.tools_at)
  assert.equal(list.find(s => s.name === 'caido').tools_error, 'initialize: the server could not be reached')
  const other = (await call('mcp-servers', 'GET', { as: B.auditor })).body.servers
  assert.equal(other.find(s => s.name === 'demo').tools, null, 'another organization\'s server is untouched')
})

// A GitHub App as an MCP server's credential (ADR-0025, migration 062).
const { generateKeyPairSync } = await import('node:crypto')
const appKey = () => generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs1', format: 'pem' })

test('serverFields: a GitHub App, its ids and its key', () => {
  const pem = appKey()
  const f = serverFields({ name: 'github', url: 'https://api.githubcopilot.com/mcp/', authKind: 'github_app', githubAppId: ' 123456 ', githubInstallationId: 7890123, privateKey: pem }, { create: true })
  assert.deepEqual([f.authKind, f.githubAppId, f.githubInstallationId, f.privateKey.trim()], ['github_app', '123456', '7890123', pem.trim()])
  assert.match(f.privateKeyHint, /^SHA256:.{12}…$/)
  assert.throws(() => serverFields({ authKind: 'oauth' }), /authKind/)
  assert.throws(() => serverFields({ githubAppId: 'abc' }), /número/)
  assert.throws(() => serverFields({ privateKey: 'no es un pem' }), /\.pem/)
  const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' })
  assert.throws(() => serverFields({ privateKey: ec }), /RSA/)
  assert.throws(() => serverFields({ githubApiUrl: 'http://ghe.acme.com/api/v3' }), /https/)
  assert.equal(serverFields({ githubApiUrl: 'https://ghe.acme.com/api/v3/' }).githubApiUrl, 'https://ghe.acme.com/api/v3')
  assert.throws(() => serverFields({ privateKey: pem, secret: 'x' }), /Una credencial a la vez/)
})

test('mcp servers with a GitHub App: the key kept encrypted and never shown; gateways get the App; moving between kinds', { skip }, async () => {
  const pem = appKey()
  const base = { url: 'https://api.githubcopilot.com/mcp/', authKind: 'github_app', githubAppId: '123456', githubInstallationId: '7890123' }
  assert.equal((await call('mcp-servers', 'POST', { as: A.admin, body: { name: 'gh-sin-clave', ...base } })).status, 400)
  assert.equal((await call('mcp-servers', 'POST', { as: A.admin, body: { name: 'gh-x', url: 'https://x', privateKey: pem } })).status, 400,
    'a key without authKind github_app')
  const created = await call('mcp-servers', 'POST', { as: A.admin, body: { name: 'github', ...base, privateKey: pem } })
  assert.equal(created.status, 201)
  const s = created.body.server
  assert.deepEqual([s.auth_kind, s.github_app_id, s.github_installation_id, s.github_api_url, s.auth_header], ['github_app', '123456', '7890123', null, null])
  assert.match(s.secret_hint, /^SHA256:/)
  assert.equal(JSON.stringify(created.body).includes('PRIVATE KEY'), false)
  const [{ details }] = await sql(`SELECT details FROM audit_log WHERE org_id = $1 AND action = 'mcp_server.create' AND target_id = 'github'`, [A.id])
  assert.equal(JSON.stringify(details).includes('PRIVATE KEY'), false)

  const syncOf = async () => {
    const client = await db.connect()
    try {
      return JSON.parse(JSON.stringify(await buildSyncResponse(client, { orgId: A.id, sinceVersion: 0, syncIntervalS: 30, decrypt: decryptSecret, warn: () => {} })))
    } finally { client.release() }
  }
  const gh = (await syncOf()).mcp_servers.find(x => x.name === 'github')
  assert.deepEqual(gh, { name: 'github', url: base.url, github_app: { app_id: '123456', installation_id: '7890123', private_key: pem.trim() + '\n' } })

  // A new installation, the key kept; GitHub Enterprise Server's API.
  const id = s.id
  const ed = await call('mcp-servers/[id]', 'PATCH', { as: A.admin, params: { id }, body: { githubInstallationId: '555', githubApiUrl: 'https://ghe.acme.com/api/v3' } })
  assert.deepEqual([ed.status, ed.body.server.github_installation_id, ed.body.server.secret_hint], [200, '555', s.secret_hint])
  assert.equal((await syncOf()).mcp_servers.find(x => x.name === 'github').github_app.api_url, 'https://ghe.acme.com/api/v3')
  assert.equal((await call('mcp-servers/[id]', 'PATCH', { as: A.admin, params: { id }, body: { secret: 'x', authHeader: 'Authorization' } })).status, 400)

  // To a header: the App and its key go; back to an App needs the key again.
  const toHeader = await call('mcp-servers/[id]', 'PATCH', { as: A.admin, params: { id }, body: { authKind: 'header' } })
  assert.deepEqual([toHeader.body.server.auth_kind, toHeader.body.server.github_app_id, toHeader.body.server.secret_hint], ['header', null, null])
  assert.deepEqual((await syncOf()).mcp_servers.find(x => x.name === 'github'), { name: 'github', url: base.url, headers: {} })
  assert.equal((await call('mcp-servers/[id]', 'PATCH', { as: A.admin, params: { id }, body: { authKind: 'github_app', githubAppId: '1', githubInstallationId: '2' } })).status, 400)
  const back = await call('mcp-servers/[id]', 'PATCH', { as: A.admin, params: { id }, body: { authKind: 'github_app', githubAppId: '1', githubInstallationId: '2', privateKey: pem } })
  assert.deepEqual([back.status, back.body.server.auth_kind, back.body.server.github_app_id], [200, 'github_app', '1'])
  assert.equal((await call('mcp-servers/[id]', 'DELETE', { as: A.admin, params: { id } })).status, 200)
})

// A Google service account with domain-wide delegation (ADR-0026, migration 066).
const saKey = (over = {}) => JSON.stringify({
  type: 'service_account', project_id: 'acme', private_key_id: 'abcdef0123456789', client_email: 'stratum@acme.iam.gserviceaccount.com',
  client_id: '1122334455', token_uri: 'https://oauth2.googleapis.com/token',
  private_key: generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }), ...over,
})
const GMAIL = ['https://www.googleapis.com/auth/gmail.readonly', 'https://www.googleapis.com/auth/gmail.compose']

test('serverFields: a Google service account, its key, scopes and mailbox', () => {
  const key = saKey()
  const f = serverFields({ authKind: 'google_sa', googleKey: key, googleScopes: `${GMAIL[1]}\n${GMAIL[0]} ${GMAIL[0]}`, googleSubject: ' Asistente@Acme.com ' })
  assert.deepEqual([f.authKind, f.googleKey, f.googleScopes, f.googleSubject, f.googleClientEmail, f.googleClientId, f.googleKeyHint],
    ['google_sa', key, [...GMAIL].sort(), 'asistente@acme.com', 'stratum@acme.iam.gserviceaccount.com', '1122334455', 'abcdef01…'])
  assert.throws(() => serverFields({ googleKey: '{' }), /JSON/)
  assert.throws(() => serverFields({ googleKey: saKey({ type: 'authorized_user' }) }), /JSON/)
  assert.throws(() => serverFields({ googleKey: saKey({ private_key: 'no' }) }), /no se pudo leer/)
  assert.throws(() => serverFields({ googleKey: saKey({ token_uri: 'http://oauth2.googleapis.com/token' }) }), /https/)
  assert.throws(() => serverFields({ googleScopes: ['https://evil.example/auth/x'] }), /no es un scope/)
  assert.throws(() => serverFields({ googleScopes: [] }), /entre 1 y 30/)
  assert.throws(() => serverFields({ googleSubject: 'nadie' }), /buzón/)
  assert.throws(() => serverFields({ googleKey: key, secret: 'x' }), /Una credencial a la vez/)
})

test('mcp servers with a Google service account: the key never shown; gateways get it, and people\'s emails only when SSO vouches for them', { skip }, async () => {
  const domain = `acme-${A.id.slice(0, 8)}.com`
  const syncOf = async (since = 0) => {
    const client = await db.connect()
    try {
      return JSON.parse(JSON.stringify(await buildSyncResponse(client, { orgId: A.id, sinceVersion: since, syncIntervalS: 30, decrypt: decryptSecret, warn: () => {} })))
    } finally { client.release() }
  }
  const person = async (name, verified) => (await sql(
    `INSERT INTO users (org_id, team_id, email, name, role, sso_verified_at) VALUES ($1, $2, $3, $4, 'member', $5) RETURNING id::text AS id`,
    [A.id, A.team, `${name}@${domain}`, name, verified ? new Date() : null]))[0].id
  const ana = await person('Ana', true)
  const beto = await person('beto', false)
  const emails = (s) => Object.fromEntries(s.people.filter(p => p.email).map(p => [p.id, p.email]))
  assert.deepEqual(emails(await syncOf()), {}, 'no Google service account: no emails')

  const key = saKey()
  const base = { url: 'https://gmailmcp.googleapis.com/mcp/v1', authKind: 'google_sa' }
  assert.equal((await call('mcp-servers', 'POST', { as: A.admin, body: { name: 'gmail', ...base, googleScopes: GMAIL } })).status, 400, 'no key')
  assert.equal((await call('mcp-servers', 'POST', { as: A.admin, body: { name: 'gmail', url: base.url, googleKey: key, googleScopes: GMAIL } })).status, 400,
    'a key without authKind google_sa')
  const created = await call('mcp-servers', 'POST', { as: A.admin, body: { name: 'gmail', ...base, googleKey: key, googleScopes: GMAIL, googleSubject: `buzon@${domain}` } })
  assert.equal(created.status, 201, JSON.stringify(created.body))
  const s = created.body.server
  assert.deepEqual([s.auth_kind, s.google_client_email, s.google_client_id, s.google_subject, s.auth_header, s.google_scopes],
    ['google_sa', 'stratum@acme.iam.gserviceaccount.com', '1122334455', `buzon@${domain}`, null, [...GMAIL].sort()])
  assert.equal(JSON.stringify(created.body).includes('PRIVATE KEY'), false)
  const [{ details }] = await sql(`SELECT details FROM audit_log WHERE org_id = $1 AND action = 'mcp_server.create' AND target_id = 'gmail'`, [A.id])
  assert.equal(JSON.stringify(details).includes('PRIVATE KEY'), false)
  const listed = (await call('mcp-servers', 'GET', { as: A.auditor })).body.servers.find(x => x.name === 'gmail')
  assert.equal(JSON.stringify(listed).includes('PRIVATE KEY'), false)

  let sync = await syncOf()
  assert.deepEqual(sync.mcp_servers.find(x => x.name === 'gmail'),
    { name: 'gmail', url: base.url, google_service_account: { key, scopes: [...GMAIL].sort(), subject: `buzon@${domain}` } })
  assert.deepEqual(emails(sync), {}, 'SSO does not vouch for anyone yet')

  // SSO enforced for the domain: Ana, whom it vouched for, gets her email;
  // beto, created by hand and never signed in with SSO, does not.
  const v0 = sync.current_version
  await sql(`INSERT INTO sso_providers (org_id, kind, issuer, client_id, client_secret_encrypted, domains, enforce)
             VALUES ($1, 'google', 'https://accounts.google.com', 'c', 'x', $2, true)`, [A.id, [domain]])
  const { resyncPeople } = await import('../lib/sync.js')
  await resyncPeople(db, A.id)
  sync = await syncOf(v0)
  assert.deepEqual(emails(sync), { [ana]: `ana@${domain}` }, 'a delta sends everyone again, with the emails')
  assert.ok(sync.people.some(p => p.id === beto && !p.email))
  // Not enforced: no emails.
  await sql('UPDATE sso_providers SET enforce = false WHERE org_id = $1', [A.id])
  assert.deepEqual(emails(await syncOf()), {})
  await sql('UPDATE sso_providers SET enforce = true WHERE org_id = $1', [A.id])
  // Without access to applications: revoked, and no email.
  await sql('UPDATE users SET app_access = false WHERE id = $1', [ana])
  assert.deepEqual(emails(await syncOf()), {})
  await sql('UPDATE users SET app_access = true WHERE id = $1', [ana])

  // Turned into a header: the delta takes the emails away.
  const v1 = (await syncOf()).current_version
  const toHeader = await call('mcp-servers/[id]', 'PATCH', { as: A.admin, params: { id: s.id }, body: { authKind: 'header' } })
  assert.deepEqual([toHeader.status, toHeader.body.server.auth_kind, toHeader.body.server.google_scopes, toHeader.body.server.secret_hint],
    [200, 'header', null, null])
  sync = await syncOf(v1)
  assert.ok(sync.people.some(p => p.id === ana && !p.email), 'sent again, without her email')
  assert.deepEqual(sync.mcp_servers.find(x => x.name === 'gmail'), { name: 'gmail', url: base.url, headers: {} })
  assert.equal((await call('mcp-servers/[id]', 'PATCH', { as: A.admin, params: { id: s.id }, body: { authKind: 'google_sa', googleScopes: GMAIL } })).status, 400,
    'back to a service account needs its key again')
  const back = await call('mcp-servers/[id]', 'PATCH', { as: A.admin, params: { id: s.id }, body: { authKind: 'google_sa', googleKey: key, googleScopes: GMAIL } })
  assert.deepEqual([back.status, back.body.server.auth_kind, back.body.server.google_subject], [200, 'google_sa', null])
  // Scopes changed, the key kept.
  const sc = await call('mcp-servers/[id]', 'PATCH', { as: A.admin, params: { id: s.id }, body: { googleScopes: GMAIL.slice(0, 1) } })
  assert.deepEqual([sc.status, sc.body.server.google_scopes, sc.body.server.secret_hint], [200, GMAIL.slice(0, 1), back.body.server.secret_hint])
  assert.equal((await call('mcp-servers/[id]', 'DELETE', { as: A.admin, params: { id: s.id } })).status, 200)
  assert.deepEqual(emails(await syncOf()), {})
  await sql('DELETE FROM sso_providers WHERE org_id = $1', [A.id])
})

test('serverFields: each person\'s own account, its scopes', () => {
  const f = serverFields({ authKind: 'sso_person', personScopes: `${GMAIL[1]}\n${GMAIL[0]}, ${GMAIL[0]}` })
  assert.deepEqual([f.authKind, f.personScopes], ['sso_person', [...GMAIL].sort()])
  assert.deepEqual(serverFields({ personScopes: ['Mail.Send', 'https://graph.microsoft.com/Calendars.Read'] }).personScopes,
    ['Mail.Send', 'https://graph.microsoft.com/Calendars.Read'].sort(), 'Microsoft Graph\'s too')
  assert.throws(() => serverFields({ personScopes: [] }), /entre 1 y 30/)
  assert.throws(() => serverFields({ personScopes: ['a b<'] }), /no es un scope/)
  assert.throws(() => serverFields({ personScopes: 3 }), /una lista/)
})

test('mcp servers with each person\'s own account: no secret; gateways get the scopes; moving between kinds', { skip }, async () => {
  const syncOf = async () => {
    const client = await db.connect()
    try {
      return JSON.parse(JSON.stringify(await buildSyncResponse(client, { orgId: A.id, sinceVersion: 0, syncIntervalS: 30, decrypt: decryptSecret, warn: () => {} })))
    } finally { client.release() }
  }
  const base = { name: 'gmail-own', url: 'https://gmailmcp.googleapis.com/mcp/v1' }
  assert.equal((await call('mcp-servers', 'POST', { as: A.admin, body: { ...base, authKind: 'sso_person' } })).status, 400, 'no scopes')
  assert.equal((await call('mcp-servers', 'POST', { as: A.admin, body: { ...base, personScopes: GMAIL } })).status, 400, 'scopes without the kind')
  assert.equal((await call('mcp-servers', 'POST', { as: A.admin, body: { ...base, authKind: 'sso_person', personScopes: GMAIL, secret: 'Bearer x' } })).status, 400, 'no secret')
  const created = await call('mcp-servers', 'POST', { as: A.admin, body: { ...base, authKind: 'sso_person', personScopes: GMAIL } })
  assert.equal(created.status, 201, JSON.stringify(created.body))
  const s = created.body.server
  assert.deepEqual([s.auth_kind, s.person_scopes, s.secret_hint, s.auth_header], ['sso_person', [...GMAIL].sort(), null, null])
  assert.deepEqual((await syncOf()).mcp_servers.find(x => x.name === 'gmail-own'),
    { name: 'gmail-own', url: base.url, person_account: { scopes: [...GMAIL].sort() } })

  // Scopes changed; a header refused while it is this kind.
  const sc = await call('mcp-servers/[id]', 'PATCH', { as: A.admin, params: { id: s.id }, body: { personScopes: GMAIL.slice(0, 1) } })
  assert.deepEqual([sc.status, sc.body.server.person_scopes], [200, GMAIL.slice(0, 1)])
  assert.equal((await call('mcp-servers/[id]', 'PATCH', { as: A.admin, params: { id: s.id }, body: { secret: 'Bearer x', authHeader: 'Authorization' } })).status, 400)
  // To a header: the scopes go.
  const toHeader = await call('mcp-servers/[id]', 'PATCH', { as: A.admin, params: { id: s.id }, body: { authKind: 'header', authHeader: 'Authorization', secret: 'Bearer t' } })
  assert.deepEqual([toHeader.status, toHeader.body.server.auth_kind, toHeader.body.server.person_scopes], [200, 'header', null])
  assert.equal((await call('mcp-servers/[id]', 'PATCH', { as: A.admin, params: { id: s.id }, body: { personScopes: GMAIL } })).status, 400)
  assert.equal((await call('mcp-servers/[id]', 'PATCH', { as: A.admin, params: { id: s.id }, body: { authKind: 'sso_person' } })).status, 400, 'back needs its scopes')
  // Back: the header's secret goes.
  const back = await call('mcp-servers/[id]', 'PATCH', { as: A.admin, params: { id: s.id }, body: { authKind: 'sso_person', personScopes: GMAIL } })
  assert.deepEqual([back.status, back.body.server.auth_kind, back.body.server.secret_hint, back.body.server.auth_header], [200, 'sso_person', null, null])
  assert.equal((await sql('SELECT secret_encrypted FROM mcp_servers WHERE id = $1', [s.id]))[0].secret_encrypted, null)
  assert.equal((await call('mcp-servers/[id]', 'DELETE', { as: A.admin, params: { id: s.id } })).status, 200)
})

test('a server always available in applications: kept, shown and sent to gateways only when on', { skip }, async () => {
  assert.throws(() => serverFields({ alwaysOn: 'yes' }), /alwaysOn/)
  const made = await call('mcp-servers', 'POST', { as: A.admin, body: { name: 'agenda', url: 'https://mcp.agenda/mcp', alwaysOn: true } })
  assert.equal(made.status, 201, JSON.stringify(made.body))
  assert.equal(made.body.server.always_on, true)
  const syncOf = async () => {
    const client = await db.connect()
    try {
      return JSON.parse(JSON.stringify(await buildSyncResponse(client, { orgId: A.id, sinceVersion: 0, syncIntervalS: 30, decrypt: decryptSecret, warn: () => {} })))
    } finally { client.release() }
  }
  assert.equal((await syncOf()).mcp_servers.find(x => x.name === 'agenda').always_on, true)
  const off = await call('mcp-servers/[id]', 'PATCH', { as: A.admin, params: { id: made.body.server.id }, body: { alwaysOn: false } })
  assert.equal(off.body.server.always_on, false)
  assert.equal('always_on' in (await syncOf()).mcp_servers.find(x => x.name === 'agenda'), false, 'said only when it is so')
  assert.equal((await call('mcp-servers/[id]', 'DELETE', { as: A.admin, params: { id: made.body.server.id } })).status, 200)
})

