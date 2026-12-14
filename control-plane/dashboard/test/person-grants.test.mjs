// Each person's own grant to their data (ADR-0027, lib/person-grants.js):
// asked for at the SSO sign-in, kept encrypted, refreshed only by the
// console, handed to gateways (POST /api/internal/person-token) and revoked
// with the person's access. Against a provider faked in this process.
//
//   DATABASE_URL=postgres://... node --import ./test/register.mjs --test test/
//
// The database steps are skipped without DATABASE_URL.

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, randomUUID, randomBytes, sign } from 'node:crypto'

process.env.STRATUM_ENCRYPTION_KEY ??= 'ab'.repeat(32)
process.env.STRATUM_CONSOLE_URL = 'https://console.example.com'

const sso = await import('../lib/sso.js')
const grants = await import('../lib/person-grants.js')
const { encryptSecret, decryptSecret } = await import('../lib/secrets.js')
const { hashSyncToken } = await import('../lib/instance-auth.js')
const { NextRequest } = await import('next/server.js')

const ISS = 'https://idp-grants.example.com'
const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 })
const jwt = (claims) => {
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString('base64url')
  const head = `${enc({ alg: 'RS256', kid: 'r1', typ: 'JWT' })}.${enc(claims)}`
  return `${head}.${sign('RSA-SHA256', Buffer.from(head), rsa.privateKey).toString('base64url')}`
}
const now = () => Math.floor(Date.now() / 1000)

// The provider: discovery, keys, a token endpoint (code and refresh_token
// grants) and a revocation endpoint.
let answer = null
const calls = []
async function fakeFetch(url, init = {}) {
  const u = String(url)
  const ok = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
  if (u === `${ISS}/.well-known/openid-configuration`) {
    return ok({ issuer: ISS, authorization_endpoint: `${ISS}/authorize`, token_endpoint: `${ISS}/token`, jwks_uri: `${ISS}/jwks`, revocation_endpoint: `${ISS}/revoke` })
  }
  if (u === `${ISS}/jwks`) return ok({ keys: [{ ...rsa.publicKey.export({ format: 'jwk' }), kid: 'r1', alg: 'RS256', use: 'sig' }] })
  const form = Object.fromEntries(new URLSearchParams(String(init.body ?? '')))
  calls.push({ url: u, form })
  if (u === `${ISS}/token`) {
    const a = typeof answer === 'function' ? answer(form) : answer
    return new Response(JSON.stringify(a.body), { status: a.status ?? 200, headers: { 'content-type': 'application/json' } })
  }
  if (u === `${ISS}/revoke`) return new Response('', { status: 200 })
  return new Response('not found', { status: 404 })
}

const GMAIL = ['https://www.googleapis.com/auth/gmail.compose', 'https://www.googleapis.com/auth/gmail.readonly']

test('the scopes the provider granted: what it says, else what was asked', () => {
  assert.deepEqual(grants.grantedScopes({ scope: 'openid  email https://x/a' }, ['b']), ['openid', 'email', 'https://x/a'])
  assert.deepEqual(grants.grantedScopes({}, ['b']), ['b'])
})

const url = process.env.DATABASE_URL
const skip = url ? false : 'DATABASE_URL not set'
let db
let O
const pg = url ? (await import('pg')).default : null
const sql = async (text, params = []) => (await db.query(text, params)).rows

before(async () => {
  if (!url) return
  db = new pg.Pool({ connectionString: url, max: 3 })
  const id = randomUUID()
  const domain = `grants-${id.slice(0, 8)}.com`
  await sql('INSERT INTO organizations (id, name) VALUES ($1, $2)', [id, `g-${id.slice(0, 8)}`])
  const [team] = await sql(`INSERT INTO teams (org_id, name) VALUES ($1, 'Eng') RETURNING id`, [id])
  const person = async (name) => (await sql(
    `INSERT INTO users (org_id, team_id, email, name, role) VALUES ($1, $2, $3, $4, 'member') RETURNING id::text AS id`,
    [id, team.id, `${name}@${domain}`, name]))[0].id
  O = { id, domain, team: team.id, ana: await person('ana'), beto: await person('beto') }
  await sql(`INSERT INTO sso_providers (org_id, kind, issuer, client_id, client_secret_encrypted, domains, data_scopes)
             VALUES ($1, 'oidc', $2, 'client-g', $3, $4, $5)`, [id, ISS, encryptSecret('s3cret'), [domain], GMAIL])
  const token = `dp_sync_${randomBytes(32).toString('hex')}`
  await sql('INSERT INTO data_plane_instances (id, org_id, name, sync_token_hash) VALUES ($1, $2, $3, $4)',
    [`dp_${randomBytes(16).toString('hex')}`, id, 'gw', hashSyncToken(token)])
  O.token = token
  await sql(`INSERT INTO mcp_servers (id, org_id, name, url, auth_kind, person_scopes)
             VALUES (gen_random_uuid()::text, $1, 'gmail', 'https://gmailmcp.googleapis.com/mcp/v1', 'sso_person', $2)`, [id, GMAIL])
  await sql(`INSERT INTO mcp_servers (id, org_id, name, url, auth_kind, person_scopes)
             VALUES (gen_random_uuid()::text, $1, 'drive', 'https://drivemcp.googleapis.com/mcp/v1', 'sso_person', $2)`, [id, ['https://www.googleapis.com/auth/drive.readonly']])
})

after(async () => {
  if (!db) return
  await sql('DELETE FROM organizations WHERE id = $1', [O.id])
  await db.end()
  const { closeDb } = await import('../lib/db.js')
  await closeDb?.()
})

async function signIn(email, tokens) {
  const s = await sso.startSso(db, { email, fetchImpl: fakeFetch })
  const q = new URL(s.redirect).searchParams
  answer = () => ({ body: { id_token: jwt({ iss: ISS, aud: 'client-g', exp: now() + 300, iat: now(), nonce: q.get('nonce'), email, email_verified: true }), ...tokens } })
  const out = await sso.finishSso(db, { state: q.get('state'), code: 'c', browser: s.browser, fetchImpl: fakeFetch })
  return { q, out }
}

test('the sign-in asks for the data scopes offline, with consent until a grant covers them, and keeps it encrypted', { skip }, async () => {
  sso.resetSsoCache()
  const email = `ana@${O.domain}`
  const { q, out } = await signIn(email, { access_token: 'at-1', refresh_token: 'rt-1', expires_in: 3599, scope: `openid email ${GMAIL.join(' ')}` })
  assert.equal(out.user.id, O.ana)
  assert.deepEqual(q.get('scope').split(' ').sort(), ['email', 'offline_access', 'openid', 'profile', ...GMAIL].sort())
  assert.equal(q.get('prompt'), 'consent', 'no grant yet')
  assert.equal(q.get('access_type'), null, 'only Google takes access_type')
  const [g] = await sql('SELECT * FROM person_grants WHERE user_id = $1', [O.ana])
  assert.equal(g.issuer, ISS)
  assert.notEqual(g.refresh_token_encrypted, 'rt-1')
  assert.equal(decryptSecret(g.refresh_token_encrypted), 'rt-1')
  assert.equal(decryptSecret(g.access_token_encrypted), 'at-1')
  assert.ok(g.scopes.includes(GMAIL[0]))

  // Again, with the grant: no consent screen; the fresh access token is kept, the refresh token stays.
  const again = await signIn(email, { access_token: 'at-2', expires_in: 3599 })
  assert.equal(again.q.get('prompt'), null)
  const [g2] = await sql('SELECT * FROM person_grants WHERE user_id = $1', [O.ana])
  assert.equal(decryptSecret(g2.access_token_encrypted), 'at-2')
  assert.equal(decryptSecret(g2.refresh_token_encrypted), 'rt-1')

  // More scopes asked for than granted: consent again.
  assert.equal(await grants.needsConsent(db, O.id, email, [...GMAIL, 'https://www.googleapis.com/auth/drive.readonly']), true)
  assert.equal(await grants.needsConsent(db, O.id, email, GMAIL), false)
})

test('Google: access_type offline and include_granted_scopes, no offline_access scope', { skip }, async () => {
  const GOOGLE = 'https://accounts.google.com'
  const fetchGoogle = async (u) => (String(u) === `${GOOGLE}/.well-known/openid-configuration`
    ? new Response(JSON.stringify({ issuer: GOOGLE, authorization_endpoint: `${GOOGLE}/o/oauth2/v2/auth`, token_endpoint: 'https://oauth2.googleapis.com/token', jwks_uri: `${ISS}/jwks` }), { status: 200 })
    : fakeFetch(u))
  sso.resetSsoCache()
  await sql('UPDATE sso_providers SET issuer = $2 WHERE org_id = $1', [O.id, GOOGLE])
  try {
    const s = await sso.startSso(db, { email: `beto@${O.domain}`, fetchImpl: fetchGoogle })
    const q = new URL(s.redirect).searchParams
    assert.equal(q.get('access_type'), 'offline')
    assert.equal(q.get('include_granted_scopes'), 'true')
    assert.equal(q.get('prompt'), 'consent')
    assert.ok(!q.get('scope').includes('offline_access'))
  } finally {
    await sql('UPDATE sso_providers SET issuer = $2 WHERE org_id = $1', [O.id, ISS])
    sso.resetSsoCache()
  }
})

test('a person\'s token: kept while it lasts, refreshed under the row lock, a rotated refresh token kept, a refused grant marked', { skip }, async () => {
  sso.resetSsoCache()
  const pc = (iss) => sso.providerConfig(iss, fakeFetch)
  const ask = (scopes = GMAIL) => grants.personToken(db, { orgId: O.id, userId: O.ana, scopes, fetchImpl: fakeFetch, providerConfig: pc })
  calls.length = 0
  assert.equal((await ask()).accessToken, 'at-2', 'the one kept')
  assert.equal(calls.length, 0)

  // About to expire: refreshed, with the client's credentials; the new refresh token replaces the old.
  await sql(`UPDATE person_grants SET access_expires_at = now() + interval '1 minute' WHERE user_id = $1`, [O.ana])
  answer = () => ({ body: { access_token: 'at-3', expires_in: 3600, refresh_token: 'rt-2' } })
  const t = await ask()
  assert.equal(t.accessToken, 'at-3')
  assert.ok(t.expiresAt.getTime() > Date.now() + 3000_000)
  assert.deepEqual(calls.at(-1).form, { grant_type: 'refresh_token', refresh_token: 'rt-1', client_id: 'client-g', client_secret: 's3cret' })
  const [g] = await sql('SELECT * FROM person_grants WHERE user_id = $1', [O.ana])
  assert.equal(decryptSecret(g.refresh_token_encrypted), 'rt-2')
  assert.ok(g.refreshed_at)

  // Several at once (gateways, console replicas): one refresh.
  await sql(`UPDATE person_grants SET access_expires_at = now() WHERE user_id = $1`, [O.ana])
  answer = () => ({ body: { access_token: 'at-4', expires_in: 3600 } })
  calls.length = 0
  const many = await Promise.all([ask(), ask(), ask()])
  assert.deepEqual(many.map(x => x.accessToken), ['at-4', 'at-4', 'at-4'])
  assert.equal(calls.filter(c => c.url === `${ISS}/token`).length, 1)
  assert.equal(decryptSecret((await sql('SELECT refresh_token_encrypted FROM person_grants WHERE user_id = $1', [O.ana]))[0].refresh_token_encrypted), 'rt-2', 'no new one sent: the old one stays')

  // Scopes the grant does not cover: consent.
  await assert.rejects(ask(['https://www.googleapis.com/auth/drive.readonly']), grants.ConsentRequired)
  // Someone who never granted.
  await assert.rejects(grants.personToken(db, { orgId: O.id, userId: O.beto, scopes: GMAIL, fetchImpl: fakeFetch, providerConfig: pc }), grants.ConsentRequired)

  // The provider refuses (revoked, a testing grant past its days): marked, and the next sign-in asks for consent.
  await sql(`UPDATE person_grants SET access_expires_at = now() WHERE user_id = $1`, [O.ana])
  answer = () => ({ status: 400, body: { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' } })
  await assert.rejects(ask(), grants.ConsentRequired)
  const [f] = await sql('SELECT failed_at, failure, access_token_encrypted FROM person_grants WHERE user_id = $1', [O.ana])
  assert.ok(f.failed_at, 'the mark outlives the refusal')
  assert.match(f.failure, /invalid_grant/)
  assert.equal(f.access_token_encrypted, null)
  assert.equal(await grants.needsConsent(db, O.id, `ana@${O.domain}`, GMAIL), true)
  // Another failure (the provider down): not the person's to fix.
  await sql(`UPDATE person_grants SET failed_at = NULL WHERE user_id = $1`, [O.ana])
  answer = () => ({ status: 503, body: { error: 'temporarily_unavailable' } })
  await assert.rejects(ask(), err => !(err instanceof grants.ConsentRequired) && /503/.test(err.message))
  assert.equal((await sql('SELECT failed_at FROM person_grants WHERE user_id = $1', [O.ana]))[0].failed_at, null)
})

test('POST /api/internal/person-token: with the sync token, for an active person, of a server of that kind', { skip }, async () => {
  sso.resetSsoCache()
  await sso.providerConfig(ISS, fakeFetch)
  await sql(`UPDATE person_grants SET access_token_encrypted = $2, access_expires_at = now() + interval '30 minutes', failed_at = NULL
              WHERE user_id = $1`, [O.ana, encryptSecret('at-route')])
  const route = await import('../app/api/internal/person-token/route.js')
  const post = async (body, token = O.token) => {
    const res = await route.POST(new NextRequest('http://console.test/api/internal/person-token', {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(body),
    }), { params: Promise.resolve({}) })
    return { status: res.status, body: await res.json() }
  }
  const ok = await post({ person: O.ana, server: 'gmail' })
  assert.equal(ok.status, 200, JSON.stringify(ok.body))
  assert.equal(ok.body.access_token, 'at-route')
  assert.ok(Date.parse(ok.body.expires_at) > Date.now())

  assert.equal((await post({ person: O.ana, server: 'gmail' }, 'dp_sync_wrong')).status, 401)
  assert.equal((await post({ person: O.ana, server: 'nope' })).status, 404)
  assert.equal((await post({ person: 'x', server: 'gmail' })).status, 400)
  const drive = await post({ person: O.ana, server: 'drive' })
  assert.deepEqual([drive.status, drive.body.error.type], [403, 'consent_required'])
  const beto = await post({ person: O.beto, server: 'gmail' })
  assert.deepEqual([beto.status, beto.body.error.type], [403, 'consent_required'])
  await sql('UPDATE users SET app_access = false WHERE id = $1', [O.ana])
  const off = await post({ person: O.ana, server: 'gmail' })
  assert.deepEqual([off.status, off.body.error.type], [403, 'not_allowed'])
  await sql('UPDATE users SET app_access = true WHERE id = $1', [O.ana])
})

test('revoking: deleted here and revoked at the provider with the client\'s credentials', { skip }, async () => {
  sso.resetSsoCache()
  const pc = (iss) => sso.providerConfig(iss, fakeFetch)
  await sql(`INSERT INTO person_grants (user_id, org_id, issuer, refresh_token_encrypted, scopes) VALUES ($1, $2, $3, $4, $5)`,
    [O.beto, O.id, ISS, encryptSecret('rt-beto'), GMAIL])
  calls.length = 0
  assert.equal(await grants.revokeGrants(db, { orgId: O.id, userIds: [O.beto], fetchImpl: fakeFetch, providerConfig: pc }), 1)
  assert.deepEqual(calls.map(c => [c.url, c.form.token, c.form.client_id]), [[`${ISS}/revoke`, 'rt-beto', 'client-g']])
  assert.equal((await sql('SELECT count(*)::int AS n FROM person_grants WHERE user_id = $1', [O.beto]))[0].n, 0)
  assert.equal((await sql('SELECT count(*)::int AS n FROM person_grants WHERE user_id = $1', [O.ana]))[0].n, 1, 'only those named')

  // The provider failing to revoke does not keep the grant here.
  const down = async (u, init) => (String(u) === `${ISS}/revoke` ? Promise.reject(new Error('down')) : fakeFetch(u, init))
  assert.equal(await grants.revokeGrants(db, { orgId: O.id, fetchImpl: down, providerConfig: pc }), 1)
  assert.equal((await sql('SELECT count(*)::int AS n FROM person_grants WHERE org_id = $1', [O.id]))[0].n, 0)
})

test('PUT /api/sso: the data scopes kept and shown; turned off, every grant is revoked', { skip }, async () => {
  const { hashPassword } = await import('../lib/password.js')
  const { createHash } = await import('node:crypto')
  const email = `jefa-${O.id.slice(0, 8)}@example.com`
  await sql(`INSERT INTO users (org_id, team_id, email, role, password_hash) VALUES ($1, $2, $3, 'owner', $4)`,
    [O.id, O.team, email, await hashPassword('correct horse battery')])
  const r = await (await import('../app/api/session/route.js')).POST(new NextRequest('http://console.test/api/session', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: 'correct horse battery' }),
  }))
  const cookie = r.cookies.get('stratum_session').value
  await sql('UPDATE console_sessions SET enrollment_only = false WHERE token_hash = $1', [createHash('sha256').update(cookie).digest('hex')])
  const route = await import('../app/api/sso/route.js')
  const put = async (body) => {
    const res = await route.PUT(new NextRequest('http://console.test/api/sso', {
      method: 'PUT', headers: { 'content-type': 'application/json', cookie: `stratum_session=${cookie}` }, body: JSON.stringify(body),
    }), { params: Promise.resolve({}) })
    return { status: res.status, body: await res.json() }
  }
  sso.resetSsoCache()
  await sso.providerConfig(ISS, fakeFetch)
  const base = { kind: 'oidc', issuer: ISS, clientId: 'client-g', domains: [O.domain] }
  const bad = await put({ ...base, dataScopes: ['no válido'] })
  assert.equal(bad.status, 400, JSON.stringify(bad.body))
  const set = await put({ ...base, dataScopes: `${GMAIL[1]}\n${GMAIL[0]}` })
  assert.equal(set.status, 200, JSON.stringify(set.body))
  assert.deepEqual(set.body.provider.dataScopes, [...GMAIL].sort())
  const kept = await put(base)
  assert.deepEqual(kept.body.provider.dataScopes, [...GMAIL].sort(), 'not named: kept')

  await sql(`INSERT INTO person_grants (user_id, org_id, issuer, refresh_token_encrypted, scopes) VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (user_id) DO NOTHING`, [O.beto, O.id, ISS, encryptSecret('rt-b'), GMAIL])
  calls.length = 0
  const real = globalThis.fetch
  globalThis.fetch = fakeFetch
  const off = await put({ ...base, dataScopes: [] }).finally(() => { globalThis.fetch = real })
  assert.equal(off.status, 200, JSON.stringify(off.body))
  assert.deepEqual(off.body.provider.dataScopes, [])
  assert.equal((await sql('SELECT count(*)::int AS n FROM person_grants WHERE org_id = $1', [O.id]))[0].n, 0)
  assert.ok(calls.some(c => c.url === `${ISS}/revoke` && c.form.token === 'rt-b'), 'revoked at the provider')
})
