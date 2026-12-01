// OAuth 2.0 client credentials for the API v1 (migration 059,
// lib/machine-clients.js): machine clients with a secret or a key, their
// access tokens, and what revoking or narrowing them does at once.
//
// Skipped without DATABASE_URL.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { constants, createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto'

process.env.STRATUM_ENCRYPTION_KEY ??= randomBytes(32).toString('hex')
process.env.STRATUM_CONSOLE_URL = 'http://localhost:3000'
const ISS = 'http://localhost:3000'

const { NextRequest } = await import('next/server.js')
const MC = await import('../lib/machine-clients.js')
const { dispatch } = await import('../lib/api-v1/dispatch.js')

const url = process.env.DATABASE_URL
const skip = url ? false : 'DATABASE_URL not set'
let db, A
const orgs = []
const sql = async (text, params = []) => (await db.query(text, params)).rows

const mods = {}
async function call(path, method, { cookie, body, form, params = {}, headers = {} } = {}) {
  mods[path] ??= path.startsWith('.well-known/')
    ? await import(`../app/${path}/route.js`)
    : await import(`../app/api/${path}/route.js`)
  const h = { ...headers }
  if (cookie) h.cookie = `stratum_session=${cookie}`
  let payload
  if (body !== undefined) { h['content-type'] = 'application/json'; payload = JSON.stringify(body) }
  if (form !== undefined) { h['content-type'] = 'application/x-www-form-urlencoded'; payload = new URLSearchParams(form).toString() }
  const req = new NextRequest(`${ISS}/${path.startsWith('.well-known/') ? '' : 'api/'}${path}`, { method, headers: h, body: payload })
  const res = await mods[path][method](req, { params: Promise.resolve(params) })
  const text = await res.text()
  return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null }
}

async function v1(method, path, { token, body, headers = {} } = {}) {
  const h = { ...headers }
  if (token) h.authorization = `Bearer ${token}`
  if (body !== undefined) h['content-type'] = 'application/json'
  const res = await dispatch(new NextRequest(`${ISS}/api/v1${path}`, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined }))
  const text = await res.text()
  return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null }
}

const basic = (id, secret) => ({ authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}` })
const tokenFor = (form, headers = {}) => call('oidc/token', 'POST', { form: { grant_type: 'client_credentials', ...form }, headers })
const claimsOf = (jwt) => JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString())

/** A client assertion (RFC 7523) signed with `key` as `alg`. */
function assertion(clientId, privateKey, alg, claims = {}, kid) {
  const now = Math.floor(Date.now() / 1000)
  const h = Buffer.from(JSON.stringify({ alg, typ: 'JWT', ...(kid ? { kid } : {}) })).toString('base64url')
  const b = Buffer.from(JSON.stringify({
    iss: clientId, sub: clientId, aud: `${ISS}/api/oidc/token`, iat: now, exp: now + 60, jti: randomUUID(), ...claims,
  })).toString('base64url')
  const data = Buffer.from(`${h}.${b}`)
  const sig = alg === 'RS256' ? sign('RSA-SHA256', data, privateKey)
    : alg === 'PS256' ? sign('sha256', data, { key: privateKey, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 })
      : sign('sha256', data, { key: privateKey, dsaEncoding: 'ieee-p1363' })
  return `${h}.${b}.${sig.toString('base64url')}`
}
const withAssertion = (jwt, extra = {}) => tokenFor({ client_assertion_type: MC.ASSERTION_TYPE, client_assertion: jwt, ...extra })

before(async () => {
  if (!url) return
  const pg = (await import('pg')).default
  db = new pg.Pool({ connectionString: url, max: 4 })
  const id = randomUUID()
  orgs.push(id)
  await sql('INSERT INTO organizations (id, name) VALUES ($1, $2)', [id, `mc-${id.slice(0, 8)}`])
  const [team] = await sql(`INSERT INTO teams (org_id, name) VALUES ($1, 'Plataforma') RETURNING id`, [id])
  const { hashPassword } = await import('../lib/password.js')
  const out = { id, team: team.id }
  for (const role of ['owner', 'admin']) {
    const email = `${role}-${id.slice(0, 8)}@example.com`
    await sql(`INSERT INTO users (org_id, team_id, email, role, password_hash) VALUES ($1, $2, $3, $4, $5)`, [id, team.id, email, role, await hashPassword('correct horse battery')])
    const session = await import('../app/api/session/route.js')
    const res = await session.POST(new NextRequest(`${ISS}/api/session`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: 'correct horse battery' }),
    }))
    const cookie = res.cookies.get('stratum_session').value
    await sql('UPDATE console_sessions SET enrollment_only = false WHERE token_hash = $1', [createHash('sha256').update(cookie).digest('hex')])
    out[role] = cookie
  }
  A = out
})

after(async () => {
  if (!db) return
  await sql('DELETE FROM organizations WHERE id = ANY($1::uuid[])', [orgs])
  await db.end()
  const { closeDb } = await import('../lib/db.js')
  await closeDb()
})

test('discovery says client_credentials and private_key_jwt, also at RFC 8414\'s address', { skip }, async () => {
  for (const path of ['.well-known/openid-configuration', '.well-known/oauth-authorization-server']) {
    const d = await call(path, 'GET')
    assert.equal(d.status, 200)
    assert.ok(d.body.grant_types_supported.includes('client_credentials'), path)
    assert.ok(d.body.token_endpoint_auth_methods_supported.includes('private_key_jwt'))
    assert.ok(d.body.scopes_supported.includes('teams.read'))
    assert.equal(d.body.token_endpoint, `${ISS}/api/oidc/token`)
  }
})

let secretClient, secret
test('a client with a secret: shown once, Owners only; never as a hash', { skip }, async () => {
  assert.equal((await call('machine-clients', 'POST', { cookie: A.admin, body: { name: 'x', scopes: ['teams.read'] } })).status, 403)
  assert.equal((await call('machine-clients', 'POST', { cookie: A.owner, body: { name: 'x', scopes: ['tokens.manage'] } })).status, 400)
  const r = await call('machine-clients', 'POST', { cookie: A.owner, body: { name: 'terraform', scopes: ['teams.read', 'teams.manage'] } })
  assert.equal(r.status, 201, JSON.stringify(r.body))
  secretClient = r.body.client
  secret = r.body.secret
  assert.match(secretClient.client_id, /^mc_[0-9a-f]{24}$/)
  assert.match(secret, /^stcs_/)
  assert.equal(secretClient.auth_method, 'client_secret')
  const list = await call('machine-clients', 'GET', { cookie: A.admin })
  assert.equal(list.status, 200)
  assert.equal(list.body.tokenEndpoint, `${ISS}/api/oidc/token`)
  const text = JSON.stringify(list.body)
  assert.ok(!text.includes(secret) && !text.includes('secret_hash'))
})

test('client_credentials: an access token for /api/v1 with the client\'s scopes', { skip }, async () => {
  const t = await tokenFor({}, basic(secretClient.client_id, secret))
  assert.equal(t.status, 200, JSON.stringify(t.body))
  assert.equal(t.headers.get('cache-control'), 'no-store')
  assert.equal(t.body.token_type, 'Bearer')
  assert.equal(t.body.expires_in, 900)
  assert.equal(t.body.scope, 'teams.read teams.manage')
  const header = JSON.parse(Buffer.from(t.body.access_token.split('.')[0], 'base64url').toString())
  assert.equal(header.typ, 'at+jwt')
  const c = claimsOf(t.body.access_token)
  assert.equal(c.iss, ISS)
  assert.equal(c.aud, `${ISS}/api/v1`)
  assert.equal(c.sub, secretClient.client_id)
  assert.equal(c.exp - c.iat, 900)

  const teams = await v1('GET', '/teams', { token: t.body.access_token })
  assert.equal(teams.status, 200, JSON.stringify(teams.body))
  assert.ok(teams.body.data.some(x => x.name === 'Plataforma'))
  assert.equal((await v1('GET', '/users', { token: t.body.access_token })).status, 403, 'outside its scopes')
  // The console's own routes are not for it, as for a service token.
  const legacy = await import('../app/api/teams/route.js')
  const res = await legacy.GET(new NextRequest(`${ISS}/api/teams`, { headers: { authorization: `Bearer ${t.body.access_token}` } }), { params: Promise.resolve({}) })
  assert.equal(res.status, 404)

  // In the audit log as the client, with what it did.
  const made = await v1('POST', '/teams', { token: t.body.access_token, body: { name: `mc-${randomUUID().slice(0, 6)}` } })
  assert.equal(made.status, 201, JSON.stringify(made.body))
  const [entry] = await sql(`SELECT actor_label, actor_role FROM audit_log WHERE org_id = $1 AND action = 'team.create' ORDER BY at DESC LIMIT 1`, [A.id])
  assert.deepEqual(entry, { actor_label: 'client:terraform', actor_role: 'service' })
  // Each token is in the audit log only when asked; refusals always are.
  assert.equal((await sql(`SELECT count(*)::int AS n FROM audit_log WHERE org_id = $1 AND action = 'machine_client.token'`, [A.id]))[0].n, 0)
  process.env.STRATUM_AUDIT_CLIENT_TOKENS = 'all'
  try {
    assert.equal((await tokenFor({}, basic(secretClient.client_id, secret))).status, 200)
  } finally {
    delete process.env.STRATUM_AUDIT_CLIENT_TOKENS
  }
  const [issued] = await sql(`SELECT result, details FROM audit_log WHERE org_id = $1 AND action = 'machine_client.token' ORDER BY at DESC LIMIT 1`, [A.id])
  assert.equal(issued.result, 'ok')
  assert.equal(issued.details.scope, 'teams.read teams.manage')
  assert.equal(MC.auditTokens({ STRATUM_AUDIT_CLIENT_TOKENS: 'ALL' }), 'all')
  assert.equal(MC.auditTokens({}), 'denied')
})

test('client_credentials: fewer scopes when asked; never more', { skip }, async () => {
  const narrow = await tokenFor({ scope: 'teams.read', client_id: secretClient.client_id, client_secret: secret })
  assert.equal(narrow.status, 200, JSON.stringify(narrow.body))
  assert.equal(narrow.body.scope, 'teams.read')
  assert.equal((await v1('POST', '/teams', { token: narrow.body.access_token, body: { name: 'no' } })).status, 403)
  const more = await tokenFor({ scope: 'teams.read users.read' }, basic(secretClient.client_id, secret))
  assert.equal(more.status, 400)
  assert.equal(more.body.error, 'invalid_scope')
  const target = await tokenFor({ resource: 'https://elsewhere.example.com' }, basic(secretClient.client_id, secret))
  assert.equal(target.body.error, 'invalid_target')
  assert.equal((await tokenFor({ resource: `${ISS}/api/v1` }, basic(secretClient.client_id, secret))).status, 200)
})

test('a wrong secret is refused and in the audit log; an application is not a machine client', { skip }, async () => {
  const bad = await tokenFor({}, basic(secretClient.client_id, 'stcs_wrong'))
  assert.equal(bad.status, 401)
  assert.equal(bad.body.error, 'invalid_client')
  assert.match(bad.headers.get('www-authenticate'), /^Basic/)
  const [denied] = await sql(`SELECT result, details FROM audit_log WHERE org_id = $1 AND action = 'machine_client.token' ORDER BY at DESC LIMIT 1`, [A.id])
  assert.equal(denied.result, 'denied')
  assert.ok(!JSON.stringify(denied.details).includes('stcs_wrong'))
  assert.equal((await tokenFor({}, basic('app_0123456789abcdef01234567', 'stsec_x'))).body.error, 'invalid_client')
  // A forged token: another key, or another audience.
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const h = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'at+jwt', kid: 'x' })).toString('base64url')
  const now = Math.floor(Date.now() / 1000)
  const b = Buffer.from(JSON.stringify({ iss: ISS, aud: `${ISS}/api/v1`, client_id: secretClient.client_id, org_id: A.id, scope: 'teams.read', exp: now + 60 })).toString('base64url')
  const forged = `${h}.${b}.${sign('RSA-SHA256', Buffer.from(`${h}.${b}`), privateKey).toString('base64url')}`
  assert.equal((await v1('GET', '/teams', { token: forged })).status, 401)
})

test('one client is one caller: the same Idempotency-Key across its access tokens', { skip }, async () => {
  const one = (await tokenFor({}, basic(secretClient.client_id, secret))).body.access_token
  const two = (await tokenFor({}, basic(secretClient.client_id, secret))).body.access_token
  assert.notEqual(one, two)
  const key = `mc-${randomUUID()}`
  const body = { name: `idem-${randomUUID().slice(0, 6)}` }
  const first = await v1('POST', '/teams', { token: one, body, headers: { 'idempotency-key': key } })
  assert.equal(first.status, 201)
  const again = await v1('POST', '/teams', { token: two, body, headers: { 'idempotency-key': key } })
  assert.equal(again.headers.get('idempotent-replayed'), 'true')
  assert.equal(again.body.id, first.body.id)
})

test('rotating: the previous secret works for a day; a scope taken away and a revoked client stop at once', { skip }, async () => {
  const live = (await tokenFor({}, basic(secretClient.client_id, secret))).body.access_token
  const r = await call('machine-clients/[id]', 'POST', { cookie: A.owner, params: { id: secretClient.id }, body: { action: 'rotate-secret' } })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.notEqual(r.body.secret, secret)
  assert.equal((await tokenFor({}, basic(secretClient.client_id, secret))).status, 200, 'the previous one, still')
  assert.equal((await tokenFor({}, basic(secretClient.client_id, r.body.secret))).status, 200)
  await sql(`UPDATE machine_clients SET previous_expires_at = now() - interval '1 second' WHERE id = $1`, [secretClient.id])
  assert.equal((await tokenFor({}, basic(secretClient.client_id, secret))).status, 401, 'after a day, no more')
  secret = r.body.secret

  const p = await call('machine-clients/[id]', 'PATCH', { cookie: A.owner, params: { id: secretClient.id }, body: { scopes: ['teams.manage'] } })
  assert.equal(p.status, 200, JSON.stringify(p.body))
  assert.equal((await v1('GET', '/teams', { token: live })).status, 403, 'teams.read taken away, in a token made before')
  const d = await call('machine-clients/[id]', 'DELETE', { cookie: A.owner, params: { id: secretClient.id } })
  assert.equal(d.status, 200)
  assert.equal((await v1('POST', '/teams', { token: live, body: { name: 'gone' } })).status, 401, 'revoked: its tokens stop')
  assert.equal((await tokenFor({}, basic(secretClient.client_id, secret))).status, 401)
  const actions = (await sql(`SELECT action FROM audit_log WHERE org_id = $1 AND target_type = 'machine_client'`, [A.id])).map(a => a.action)
  for (const a of ['machine_client.create', 'machine_client.secret.rotate', 'machine_client.update', 'machine_client.revoke']) assert.ok(actions.includes(a), a)
})

test('private_key_jwt: RS256, PS256 and ES256; each assertion once; for this issuer; short', { skip }, async () => {
  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const pem = rsa.publicKey.export({ type: 'spki', format: 'pem' })
  // A private key is refused, whatever its shape.
  assert.equal((await call('machine-clients', 'POST', { cookie: A.owner, body: { name: 'k', scopes: ['teams.read'], authMethod: 'private_key_jwt', publicKeys: rsa.privateKey.export({ type: 'pkcs8', format: 'pem' }) } })).status, 400)
  assert.equal((await call('machine-clients', 'POST', { cookie: A.owner, body: { name: 'k', scopes: ['teams.read'], authMethod: 'private_key_jwt', publicKeys: rsa.privateKey.export({ format: 'jwk' }) } })).status, 400)
  const small = generateKeyPairSync('rsa', { modulusLength: 1024 }).publicKey.export({ type: 'spki', format: 'pem' })
  assert.equal((await call('machine-clients', 'POST', { cookie: A.owner, body: { name: 'k', scopes: ['teams.read'], authMethod: 'private_key_jwt', publicKeys: small } })).status, 400)

  const r = await call('machine-clients', 'POST', {
    cookie: A.owner,
    body: { name: 'ci', scopes: ['teams.read'], authMethod: 'private_key_jwt', publicKeys: JSON.stringify({ keys: [{ ...ec.publicKey.export({ format: 'jwk' }), kid: 'ec-1' }]}) },
  })
  assert.equal(r.status, 201, JSON.stringify(r.body))
  assert.equal(r.body.secret, null)
  const c = r.body.client
  assert.equal(c.public_keys[0].kid, 'ec-1')
  // Another key, from PEM, alongside: the kid is its thumbprint.
  const p = await call('machine-clients/[id]', 'PATCH', { cookie: A.owner, params: { id: c.id }, body: { publicKeys: `${pem}` } })
  assert.equal(p.status, 200)
  assert.match(p.body.public_keys[0].kid, /^[A-Za-z0-9_-]{43}$/)
  await call('machine-clients/[id]', 'PATCH', { cookie: A.owner, params: { id: c.id }, body: { publicKeys: [{ ...ec.publicKey.export({ format: 'jwk' }), kid: 'ec-1' }, rsa.publicKey.export({ format: 'jwk' })] } })

  for (const [alg, key] of [['ES256', ec.privateKey], ['RS256', rsa.privateKey], ['PS256', rsa.privateKey]]) {
    const t = await withAssertion(assertion(c.client_id, key, alg))
    assert.equal(t.status, 200, `${alg}: ${JSON.stringify(t.body)}`)
    assert.equal((await v1('GET', '/teams', { token: t.body.access_token })).status, 200, alg)
  }
  const once = assertion(c.client_id, ec.privateKey, 'ES256', {}, 'ec-1')
  assert.equal((await withAssertion(once)).status, 200)
  assert.equal((await withAssertion(once)).body.error, 'invalid_client', 'replayed')
  const refused = async (claims, key = ec.privateKey) => (await withAssertion(assertion(c.client_id, key, 'ES256', claims))).body.error
  assert.equal(await refused({ aud: 'https://elsewhere.example.com' }), 'invalid_client')
  assert.equal(await refused({ exp: Math.floor(Date.now() / 1000) - 5 }), 'invalid_client')
  assert.equal(await refused({ exp: Math.floor(Date.now() / 1000) + 3600 }), 'invalid_client', 'too long')
  assert.equal(await refused({ jti: undefined }), 'invalid_client')
  assert.equal(await refused({}, generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey), 'invalid_client', 'another key')
  assert.equal(await refused({ aud: ISS }), undefined, 'the issuer is a fine audience too')
  // A key client has no secret.
  assert.equal((await tokenFor({}, basic(c.client_id, 'stcs_x'))).status, 401)
  assert.equal((await call('machine-clients/[id]', 'POST', { cookie: A.owner, params: { id: c.id }, body: { action: 'rotate-secret' } })).status, 400)
})
