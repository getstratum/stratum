// One sign-in for the console and its applications (migration 060,
// lib/signin.js): who gets in without being asked, who is asked again, and
// signing out of one signs out of all.
//
// Skipped without DATABASE_URL.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'

process.env.STRATUM_ENCRYPTION_KEY ??= randomBytes(32).toString('hex')
process.env.STRATUM_CONSOLE_URL = 'http://localhost:3000'
const ISS = 'http://localhost:3000'
const PASSWORD = 'correct horse battery'

const { NextRequest } = await import('next/server.js')
const pg = (await import('pg')).default
const { hashPassword } = await import('../lib/password.js')
const { closeDb } = await import('../lib/db.js')
const { resetKeyCache } = await import('../lib/oidc.js')

const url = process.env.DATABASE_URL
const skip = url ? false : 'DATABASE_URL not set'
let db
const orgs = []
const sql = async (text, params = []) => (await db.query(text, params)).rows

const mods = {}
/** Calls a route; `cookies` is { name: value }. Returns the cookies it set too. */
async function call(path, method, { cookies = {}, body, form, query = '', params = {} } = {}) {
  mods[path] ??= path.startsWith('.well-known')
    ? await import(`../app/${path}/route.js`)
    : await import(`../app/api/${path}/route.js`)
  const h = {}
  const jar = Object.entries(cookies).filter(([, v]) => v).map(([k, v]) => `${k}=${v}`).join('; ')
  if (jar) h.cookie = jar
  let payload
  if (body !== undefined) { h['content-type'] = 'application/json'; payload = JSON.stringify(body) }
  if (form !== undefined) { h['content-type'] = 'application/x-www-form-urlencoded'; payload = new URLSearchParams(form).toString() }
  const req = new NextRequest(`${ISS}/${path.startsWith('.well-known') ? '' : 'api/'}${path}${query}`, { method, headers: h, body: payload })
  const res = await mods[path][method](req, { params: Promise.resolve(params) })
  const text = await res.text()
  let parsed = null
  try { parsed = text ? JSON.parse(text) : null } catch { parsed = text }
  const set = (name) => res.cookies.get(name)?.value
  return { status: res.status, body: parsed, location: res.headers.get('location'), cookie: set, res }
}

async function person(org, team, role, { appAccess = true } = {}) {
  const email = `${role}-${randomUUID().slice(0, 8)}@example.com`
  const [u] = await sql(
    `INSERT INTO users (org_id, team_id, email, name, role, password_hash, app_access)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
    [org, team, email, `Persona ${role}`, role, await hashPassword(PASSWORD), appAccess])
  return { id: u.id, email }
}

/** Signs in to the console with a password: { session, signin } cookies. */
async function consoleSignIn(email) {
  const r = await call('session', 'POST', { body: { email, password: PASSWORD } })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  return { session: r.cookie('stratum_session'), signin: r.cookie('stratum_signin') }
}

const pkce = () => {
  const verifier = randomBytes(32).toString('base64url')
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') }
}
async function authorize(app, signin, extra = {}) {
  const p = pkce()
  const q = new URLSearchParams({
    response_type: 'code', client_id: app.id, redirect_uri: app.redirect, scope: 'openid email profile',
    state: 'st-1', nonce: 'n-1', code_challenge: p.challenge, code_challenge_method: 'S256', ...extra,
  })
  const r = await call('oidc/authorize', 'GET', { cookies: { stratum_signin: signin }, query: `?${q}` })
  const loc = new URL(r.location)
  return { ...p, status: r.status, location: r.location, code: loc.searchParams.get('code'), error: loc.searchParams.get('error'), interactive: loc.pathname === '/oidc/login' }
}
const claimsOf = (jwt) => JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString())

let O, portal, strict, other
before(async () => {
  if (!url) return
  db = new pg.Pool({ connectionString: url, max: 2 })
  resetKeyCache()
  const mk = async () => {
    const id = randomUUID()
    orgs.push(id)
    await sql('INSERT INTO organizations (id, name) VALUES ($1, $2)', [id, `Uno ${id.slice(0, 4)}`])
    const [team] = await sql(`INSERT INTO teams (org_id, name) VALUES ($1, 'Eng') RETURNING id`, [id])
    return { id, team: team.id }
  }
  const a = await mk()
  const b = await mk()
  const owner = await person(a.id, null, 'owner')
  const ownerSession = (await call('session', 'POST', { body: { email: owner.email, password: PASSWORD } })).cookie('stratum_session')
  await sql('UPDATE console_sessions SET enrollment_only = false WHERE token_hash = $1', [createHash('sha256').update(ownerSession).digest('hex')])
  const reg = async (cookie, body) => {
    const r = await call('apps', 'POST', { cookies: { stratum_session: cookie }, body })
    assert.equal(r.status, 201, JSON.stringify(r.body))
    return { id: r.body.app.id, secret: r.body.clientSecret, redirect: body.redirectUris[0] }
  }
  // An application that takes a password alone; the console's default asks for a second factor.
  portal = await reg(ownerSession, { name: 'Portal', redirectUris: ['https://chat.uno.example/api/auth/callback'], requireMfa: false })
  strict = await reg(ownerSession, { name: 'Gobierno', redirectUris: ['https://gob.uno.example/cb'], requireMfa: true })
  const ownerB = await person(b.id, null, 'owner')
  const sB = (await call('session', 'POST', { body: { email: ownerB.email, password: PASSWORD } })).cookie('stratum_session')
  await sql('UPDATE console_sessions SET enrollment_only = false WHERE token_hash = $1', [createHash('sha256').update(sB).digest('hex')])
  other = await reg(sB, { name: 'Otra', redirectUris: ['https://otra.example/cb'], requireMfa: false })
  O = {
    org: a.id, team: a.team, owner,
    auditor: await person(a.id, null, 'auditor'),
    manager: await person(a.id, a.team, 'team_manager'),
    ana: await person(a.id, a.team, 'member'),
  }
})

after(async () => {
  if (!db) return
  await sql('DELETE FROM organizations WHERE id = ANY($1::uuid[])', [orgs])
  await db.end()
  await closeDb()
})

test('discovery names the end_session_endpoint', { skip }, async () => {
  const d = await call('.well-known/openid-configuration', 'GET')
  assert.equal(d.body.end_session_endpoint, `${ISS}/api/oidc/logout`)
})

test('signed in at the console: an application signs in at once, with when and how', { skip }, async () => {
  const c = await consoleSignIn(O.auditor.email)
  assert.ok(c.signin, 'a sign-in session')
  const a = await authorize(portal, c.signin)
  assert.equal(a.status, 302)
  assert.ok(a.code, a.location)
  assert.equal(new URL(a.location).origin, 'https://chat.uno.example')
  assert.equal(new URL(a.location).searchParams.get('state'), 'st-1')
  const t = await call('oidc/token', 'POST', {
    form: { grant_type: 'authorization_code', redirect_uri: portal.redirect, code: a.code, code_verifier: a.verifier, client_id: portal.id, client_secret: portal.secret },
  })
  assert.equal(t.status, 200, JSON.stringify(t.body))
  const id = claimsOf(t.body.id_token)
  assert.equal(id.email, O.auditor.email)
  assert.deepEqual(id.amr, ['pwd'])
  const [s] = await sql('SELECT auth_time FROM sign_in_sessions WHERE token_hash = $1', [createHash('sha256').update(c.signin).digest('hex')])
  assert.equal(id.auth_time, Math.floor(new Date(s.auth_time).getTime() / 1000), 'when the person signed in, not now')
  const [entry] = await sql(`SELECT details FROM audit_log WHERE org_id = $1 AND action = 'app.login' ORDER BY at DESC LIMIT 1`, [O.org])
  assert.equal(entry.details.method, 'sign_in_session')
})

test('asked again: prompt=login, max_age, a second factor the application wants, another organization; prompt=none says why', { skip }, async () => {
  const c = await consoleSignIn(O.auditor.email)
  assert.ok((await authorize(portal, c.signin, { prompt: 'login' })).interactive)
  assert.ok((await authorize(portal, c.signin, { max_age: '0' })).interactive)
  assert.ok((await authorize(portal, c.signin, { max_age: '3600' })).code)
  assert.ok((await authorize(strict, c.signin)).interactive, 'a password is not enough for an application that asks for a second factor')
  assert.equal((await authorize(strict, c.signin, { prompt: 'none' })).error, 'interaction_required')
  assert.ok((await authorize(other, c.signin)).interactive, 'another organization\'s application')
  assert.equal((await authorize(portal, null, { prompt: 'none' })).error, 'login_required')
  assert.ok((await authorize(portal, 'x'.repeat(43))).interactive, 'an unknown cookie is no sign-in')
  assert.equal((await authorize(portal, c.signin, { prompt: 'none login' })).error, 'invalid_request')
  // Signed in with the organization's provider (Auth0, Entra...): its second
  // factor counts, so the application that asks for one gets in at once.
  await sql(`UPDATE sign_in_sessions SET amr = '{fed}' WHERE token_hash = $1`, [createHash('sha256').update(c.signin).digest('hex')])
  assert.ok((await authorize(strict, c.signin)).code)
})

test('who may no longer sign in to applications is asked again', { skip }, async () => {
  const c = await consoleSignIn(O.manager.email)
  assert.ok((await authorize(portal, c.signin)).code)
  await sql('UPDATE users SET app_access = false WHERE id = $1', [O.manager.id])
  assert.ok((await authorize(portal, c.signin)).interactive)
  await sql('UPDATE users SET app_access = true, is_active = false WHERE id = $1', [O.manager.id])
  assert.ok((await authorize(portal, c.signin)).interactive)
  await sql('UPDATE users SET is_active = true WHERE id = $1', [O.manager.id])
})

test('signed in at an application: the console takes it, by role and second factor', { skip }, async () => {
  // Ana, a member, signs in to the portal with her password.
  const signInApp = async (email) => {
    const a = await authorize(portal, null)
    const i = new URL(a.location).searchParams.get('i')
    const r = await call('oidc/login', 'POST', { body: { i, email, password: PASSWORD } })
    assert.equal(r.status, 200, JSON.stringify(r.body))
    return r.cookie('stratum_signin')
  }
  const ana = await signInApp(O.ana.email)
  assert.ok(ana)
  assert.ok((await authorize(portal, ana)).code, 'and the next application, at once')
  assert.equal((await call('session/resume', 'POST', { cookies: { stratum_signin: ana } })).status, 401, 'a member has no console')

  const auditor = await signInApp(O.auditor.email)
  const r = await call('session/resume', 'POST', { cookies: { stratum_signin: auditor } })
  assert.equal(r.status, 200)
  const consoleCookie = r.cookie('stratum_session')
  assert.ok(consoleCookie)
  assert.equal((await call('session', 'GET', { cookies: { stratum_session: consoleCookie } })).body.user.email, O.auditor.email)

  // An Owner signed in with a password only: the console wants the second factor.
  const owner = await signInApp(O.owner.email)
  assert.equal((await call('session/resume', 'POST', { cookies: { stratum_signin: owner } })).status, 401)
  await sql(`UPDATE sign_in_sessions SET amr = '{pwd,otp}' WHERE token_hash = $1`, [createHash('sha256').update(owner).digest('hex')])
  assert.equal((await call('session/resume', 'POST', { cookies: { stratum_signin: owner } })).status, 200)
  assert.equal((await call('session/resume', 'POST')).status, 401, 'nothing to take')
})

test('signing out of an application signs out of all, and goes back only where it belongs', { skip }, async () => {
  const c = await consoleSignIn(O.auditor.email)
  // The portal's ID token, as it would hand it back.
  const a = await authorize(portal, c.signin)
  const t = await call('oidc/token', 'POST', {
    form: { grant_type: 'authorization_code', redirect_uri: portal.redirect, code: a.code, code_verifier: a.verifier, client_id: portal.id, client_secret: portal.secret },
  })
  const out = await call('oidc/logout', 'GET', {
    cookies: { stratum_signin: c.signin, stratum_session: c.session },
    query: `?${new URLSearchParams({ id_token_hint: t.body.id_token, post_logout_redirect_uri: 'https://chat.uno.example/login?bye=1', state: 'z' })}`,
  })
  assert.equal(out.status, 303)
  assert.equal(out.location, 'https://chat.uno.example/login?bye=1&state=z')
  assert.equal(out.cookie('stratum_signin'), '')
  assert.equal(out.cookie('stratum_session'), '')
  assert.ok((await authorize(portal, c.signin)).interactive, 'the sign-in session ended')
  assert.equal((await call('session', 'GET', { cookies: { stratum_session: c.session } })).status, 401, 'and the console session')
  const [entry] = await sql(`SELECT actor_label FROM audit_log WHERE org_id = $1 AND action = 'app.logout' ORDER BY at DESC LIMIT 1`, [O.org])
  assert.equal(entry.actor_label, O.auditor.email)

  // Somewhere that is not the application's: the console's own page.
  const c2 = await consoleSignIn(O.auditor.email)
  for (const query of [
    `?client_id=${portal.id}&post_logout_redirect_uri=${encodeURIComponent('https://evil.example/x')}`,
    `?post_logout_redirect_uri=${encodeURIComponent('https://chat.uno.example/x')}`,
    `?client_id=${other.id}&post_logout_redirect_uri=${encodeURIComponent('https://chat.uno.example/x')}`,
  ]) {
    const r = await call('oidc/logout', 'GET', { cookies: { stratum_signin: c2.signin }, query })
    assert.equal(r.location, `${ISS}/oidc/login?signed_out=1`, query)
  }
  // By client_id alone, back where it belongs.
  const c3 = await consoleSignIn(O.auditor.email)
  const r = await call('oidc/logout', 'POST', { cookies: { stratum_signin: c3.signin }, form: { client_id: portal.id, post_logout_redirect_uri: 'https://chat.uno.example/login' } })
  assert.equal(r.location, 'https://chat.uno.example/login')
})

test('signing out of the console ends the sign-in; changing the password ends the others', { skip }, async () => {
  const c = await consoleSignIn(O.auditor.email)
  const out = await call('session', 'DELETE', { cookies: { stratum_session: c.session, stratum_signin: c.signin } })
  assert.equal(out.cookie('stratum_signin'), '')
  assert.ok((await authorize(portal, c.signin)).interactive)

  const here = await consoleSignIn(O.auditor.email)
  const elsewhere = await consoleSignIn(O.auditor.email)
  const r = await call('session/password', 'POST', {
    cookies: { stratum_session: here.session, stratum_signin: here.signin },
    body: { currentPassword: PASSWORD, newPassword: 'otra contraseña bien larga' },
  })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.ok((await authorize(portal, here.signin)).code, 'this browser keeps it')
  assert.ok((await authorize(portal, elsewhere.signin)).interactive, 'the others end')
  await sql('UPDATE users SET password_hash = $2 WHERE id = $1', [O.auditor.id, await hashPassword(PASSWORD)])
})
