// Signed webhooks (lib/webhooks.js, migration 057): signatures as Standard
// Webhooks says, where the console may send, and, against PostgreSQL and a
// receiver in this process, events, deliveries, retries, rotation, tests,
// resends and the subscriptions turned off.
//
//   DATABASE_URL=postgres://... node --import ./test/register.mjs --test test/webhooks.test.mjs

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { createHash, createHmac, randomUUID, randomBytes } from 'node:crypto'

// The receiver is on this machine: allowed only because the test says so.
process.env.STRATUM_WEBHOOK_ALLOW_HTTP = 'true'
process.env.STRATUM_WEBHOOK_ALLOW_NETWORKS = '127.0.0.1/32'
process.env.STRATUM_ENCRYPTION_KEY ??= 'ab'.repeat(32)

const W = await import('../lib/webhooks.js')
const { NextRequest } = await import('next/server.js')

test('signatures: the Standard Webhooks test vector', () => {
  // From the specification's reference libraries.
  const secret = 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw'
  assert.equal(W.sign(secret, 'msg_p5jXN8AQM9LWM0D4loKWxJek', 1614265330, '{"test": 2432232314}'),
    'v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=')
  assert.match(W.newSecret(), /^whsec_[A-Za-z0-9+/]{32}$/)
})

test('where it may send: public https only, unless allowed', () => {
  const env = {}
  assert.equal(W.urlProblem('https://hooks.example.com/x', env), null)
  assert.ok(W.urlProblem('http://hooks.example.com/x', env), 'http')
  assert.ok(W.urlProblem('ftp://x', env))
  assert.ok(W.urlProblem('no url', env))
  for (const u of ['https://127.0.0.1/', 'https://10.1.2.3/', 'https://169.254.169.254/latest', 'https://[::1]/', 'https://[fd00:ec2::254]/', 'https://localhost:8443/', 'https://metadata.google.internal/'])
    assert.ok(W.urlProblem(u, env), u)
  assert.equal(W.urlProblem('https://10.1.2.3/', { STRATUM_WEBHOOK_ALLOW_NETWORKS: '10.0.0.0/8' }), null)
  assert.equal(W.urlProblem('http://10.1.2.3/', { STRATUM_WEBHOOK_ALLOW_NETWORKS: '10.0.0.0/8', STRATUM_WEBHOOK_ALLOW_HTTP: 'true' }), null)
  assert.equal(W.addressAllowed('8.8.8.8', {}), true)
  assert.equal(W.addressAllowed('::ffff:127.0.0.1', {}), false, 'v4 in v6 too')
  assert.equal(W.addressAllowed('192.168.1.10', {}), false)
  assert.equal(W.addressAllowed('2606:4700::1111', {}), true)
})

// ── Against PostgreSQL ───────────────────────────────────────────────────

const url = process.env.DATABASE_URL
const skip = url ? false : 'DATABASE_URL not set'
let db
const orgs = []
const sql = async (text, params = []) => (await db.query(text, params)).rows

// A receiver: what it got, and what it answers.
const got = []
const everything = [] // what got had, for the last test
let answer = 200
const receiver = http.createServer((req, res) => {
  let body = ''
  req.on('data', c => { body += c })
  req.on('end', () => {
    got.push({ path: req.url, headers: req.headers, body })
    everything.push(body)
    res.writeHead(answer).end('ok')
  })
})
let base

const mods = {}
async function call(path, method, { as, body, params = {}, query = '' } = {}) {
  mods[path] ??= await import(`../app/api/${path}/route.js`)
  const headers = {}
  if (as) headers.cookie = `stratum_session=${as}`
  if (body !== undefined) headers['content-type'] = 'application/json'
  const req = new NextRequest(`http://console.test/api/${path}${query}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined })
  const res = await mods[path][method](req, { params: Promise.resolve(params) })
  const text = await res.text()
  return { status: res.status, body: text ? JSON.parse(text) : null }
}

let A, B
async function org() {
  const id = randomUUID()
  orgs.push(id)
  await sql('INSERT INTO organizations (id, name) VALUES ($1, $2)', [id, `w-${id.slice(0, 8)}`])
  const [team] = await sql(`INSERT INTO teams (org_id, name) VALUES ($1, 'Ingeniería') RETURNING id`, [id])
  const out = { id, team: team.id }
  const { hashPassword } = await import('../lib/password.js')
  for (const role of ['owner', 'auditor']) {
    const email = `${role}-${id.slice(0, 8)}@example.com`
    await sql(`INSERT INTO users (org_id, team_id, email, role, password_hash) VALUES ($1, $2, $3, $4, $5)`, [id, team.id, email, role, await hashPassword('correct horse battery')])
    mods.session ??= await import('../app/api/session/route.js')
    const res = await mods.session.POST(new NextRequest('http://console.test/api/session', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: 'correct horse battery' }),
    }))
    const cookie = res.cookies.get('stratum_session').value
    await sql('UPDATE console_sessions SET enrollment_only = false WHERE token_hash = $1', [createHash('sha256').update(cookie).digest('hex')])
    out[role] = cookie
  }
  return out
}

before(async () => {
  if (!url) return
  const pg = (await import('pg')).default
  db = new pg.Pool({ connectionString: url, max: 4 })
  await new Promise(r => receiver.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${receiver.address().port}`
  A = await org()
  B = await org()
})

after(async () => {
  receiver.close()
  if (!db) return
  await sql('DELETE FROM alerts WHERE org_id = ANY($1::uuid[])', [orgs])
  await sql('DELETE FROM organizations WHERE id = ANY($1::uuid[])', [orgs])
  await db.end()
  const { closeDb } = await import('../lib/db.js')
  await closeDb()
})

/** Checks a request as a receiver would, with one of the secrets. */
function verify(req, secret) {
  const id = req.headers['webhook-id']
  const ts = req.headers['webhook-timestamp']
  const want = createHmac('sha256', Buffer.from(secret.replace(/^whsec_/, ''), 'base64')).update(`${id}.${ts}.${req.body}`).digest('base64')
  return req.headers['webhook-signature'].split(' ').includes(`v1,${want}`)
}

const send = async (now = null) => W.deliverDue(db, { now, log: { warn() {}, error() {} } })
/** Sends everything due now, then forgets what the receiver got. */
async function drain() {
  while ((await send()).length) { /* again */ }
  got.length = 0
}
/** What the receiver got, as events. */
const events = () => got.map(g => ({ ...JSON.parse(g.body), req: g }))
const deliveries = (sub) => sql('SELECT * FROM webhook_deliveries WHERE subscription_id = $1 ORDER BY created_at', [sub])

let hook, secret
test('a subscription: the secret once, the URL checked, only Owners and Admins', { skip }, async () => {
  const refused = await call('webhooks', 'POST', { as: A.auditor, body: { url: `${base}/in`, eventTypes: ['stratum.audit.entry'] } })
  assert.equal(refused.status, 403)
  assert.equal((await call('webhooks', 'POST', { as: A.owner, body: { url: 'https://169.254.169.254/', eventTypes: ['stratum.audit.entry'] } })).status, 400)
  assert.equal((await call('webhooks', 'POST', { as: A.owner, body: { url: `${base}/in`, eventTypes: ['stratum.nope'] } })).status, 400)
  const r = await call('webhooks', 'POST', { as: A.owner, body: { url: `${base}/in`, description: 'SIEM', eventTypes: ['stratum.audit.entry', 'stratum.user.created'] } })
  assert.equal(r.status, 201, JSON.stringify(r.body))
  hook = r.body.webhook
  secret = r.body.secret
  assert.match(secret, /^whsec_/)
  const [row] = await sql('SELECT secret_encrypted FROM webhook_subscriptions WHERE id = $1', [hook.id])
  assert.ok(!row.secret_encrypted.includes(secret.slice(6)), 'kept encrypted')
  const list = await call('webhooks', 'GET', { as: A.auditor })
  assert.equal(list.status, 200)
  assert.ok(!JSON.stringify(list.body).includes(secret), 'never shown again')
  assert.ok(list.body.event_types.some(t => t.type === 'stratum.alert.triggered' && t.description))
  assert.equal((await call('webhooks', 'GET', { as: B.owner })).body.webhooks.length, 0, 'another organization sees nothing')
})

test('an event: queued with what caused it, sent signed, as a CloudEvent', { skip }, async () => {
  got.length = 0
  // Creating a person is an audit entry and a stratum.user.created.
  const email = `nuevo-${A.id.slice(0, 8)}@example.com`
  const made = await call('users', 'POST', { as: A.owner, body: { email, role: 'member', teamId: A.team, password: 'otra contraseña larga' } })
  assert.equal(made.status, 201, JSON.stringify(made.body))
  const sent = await send()
  assert.ok(sent.length >= 2 && sent.every(s => s.ok), JSON.stringify(sent))
  const types = got.map(g => JSON.parse(g.body).type)
  assert.ok(types.includes('stratum.user.created') && types.includes('stratum.audit.entry'), types.join())
  for (const g of got) {
    assert.ok(verify(g, secret), 'signed with the secret')
    assert.match(g.headers['webhook-id'], /^evt_[0-9a-f]{32}$/)
    assert.ok(Math.abs(Number(g.headers['webhook-timestamp']) - Date.now() / 1000) < 60)
    assert.equal(g.headers['content-type'], 'application/json')
    const e = JSON.parse(g.body)
    assert.equal(e.specversion, '1.0')
    assert.equal(e.source, `urn:stratum:organization:${A.id}`)
    assert.equal(e.id, g.headers['webhook-id'])
  }
  const created = JSON.parse(got.find(g => JSON.parse(g.body).type === 'stratum.user.created').body)
  assert.equal(created.data.email, email)
  assert.equal(created.data.user_id, made.body.user.id)
  assert.equal((await send()).length, 0, 'sent once')
  // Another organization's events never reach it.
  got.length = 0
  await call('users', 'POST', { as: B.owner, body: { email: `x-${B.id.slice(0, 8)}@example.com`, role: 'member', teamId: B.team, password: 'otra contraseña larga' } })
  await send()
  assert.equal(got.length, 0)
})

test('an event of something rolled back is not sent', { skip }, async () => {
  const { withTransaction } = await import('../lib/route.js')
  await assert.rejects(withTransaction(db, async (tx) => {
    await W.emit(tx, A.id, 'stratum.audit.entry', { x: 1 })
    throw new Error('rolled back')
  }))
  assert.equal((await send()).length, 0)
})

test('failures: retried on the schedule, then failed; 410 turns the subscription off', { skip }, async () => {
  await drain()
  answer = 503
  await W.emit(db, A.id, 'stratum.audit.entry', { n: 1 })
  const t0 = new Date(Date.now() + 500)
  let r = await send(t0)
  assert.equal(r[0].ok, false)
  let [d] = (await deliveries(hook.id)).slice(-1)
  assert.equal(d.status, 'pending')
  assert.equal(d.attempts, 1)
  assert.equal(d.last_status, 503)
  const wait = (new Date(d.next_attempt_at) - t0) / 1000
  assert.ok(wait >= 4 && wait <= 6.5, `retried after ~5 s, not ${wait}`)
  assert.equal((await send(t0)).length, 0, 'not before its time')
  // Every attempt, up to the last.
  let now = t0
  for (let i = 2; i <= W.MAX_ATTEMPTS; i++) {
    now = new Date((await deliveries(hook.id)).slice(-1)[0].next_attempt_at.getTime() + 1000)
    r = await send(now)
    assert.equal(r.length, 1)
  }
  ;[d] = (await deliveries(hook.id)).slice(-1)
  assert.equal(d.status, 'failed')
  assert.equal(d.attempts, W.MAX_ATTEMPTS)
  assert.equal(got.length, W.MAX_ATTEMPTS)
  const [s] = await sql('SELECT enabled FROM webhook_subscriptions WHERE id = $1', [hook.id])
  assert.equal(s.enabled, true, 'it delivered recently: not turned off')

  // 410 Gone: off at once, recorded.
  answer = 410
  await W.emit(db, A.id, 'stratum.audit.entry', { n: 2 })
  await send()
  const [off] = await sql('SELECT enabled, disabled_reason FROM webhook_subscriptions WHERE id = $1', [hook.id])
  assert.deepEqual(off, { enabled: false, disabled_reason: 'gone' })
  const [entry] = await sql(`SELECT actor_label FROM audit_log WHERE org_id = $1 AND action = 'webhook.disabled' ORDER BY id DESC LIMIT 1`, [A.id])
  assert.equal(entry.actor_label, 'stratum')
  assert.equal((await W.emit(db, A.id, 'stratum.audit.entry', { n: 3 })).deliveries.length, 0, 'an off subscription gets nothing')
  answer = 200
  const on = await call('webhooks/[id]', 'PATCH', { as: A.owner, params: { id: hook.id }, body: { enabled: true } })
  assert.equal(on.status, 200)
  assert.equal(on.body.disabled_reason, null)
})

test('a subscription that delivered nothing for five days is turned off', { skip }, async () => {
  answer = 500
  const r = await call('webhooks', 'POST', { as: A.owner, body: { url: `${base}/old`, eventTypes: ['stratum.gateway.unhealthy'] } })
  const id = r.body.webhook.id
  await sql(`UPDATE webhook_subscriptions SET created_at = now() - interval '6 days' WHERE id = $1`, [id])
  await W.emit(db, A.id, 'stratum.gateway.unhealthy', { gateway_id: 'dp_x' })
  for (let i = 0; i < W.MAX_ATTEMPTS; i++) {
    const [d] = await sql(`SELECT next_attempt_at FROM webhook_deliveries WHERE subscription_id = $1`, [id])
    await send(new Date(Math.max(Date.now(), d.next_attempt_at.getTime() + 1000)))
  }
  const [s] = await sql('SELECT enabled, disabled_reason FROM webhook_subscriptions WHERE id = $1', [id])
  assert.deepEqual(s, { enabled: false, disabled_reason: 'failing' })
  answer = 200
  await call('webhooks/[id]', 'DELETE', { as: A.owner, params: { id } })
})

test('rotation: the new secret signs, and the previous one too for a day', { skip }, async () => {
  const r = await call('webhooks/[id]', 'POST', { as: A.owner, params: { id: hook.id }, body: { action: 'rotate-secret' } })
  assert.equal(r.status, 200)
  const fresh = r.body.secret
  assert.notEqual(fresh, secret)
  await drain()
  await W.emit(db, A.id, 'stratum.audit.entry', { n: 4 })
  await send()
  assert.equal(got.length, 1)
  assert.ok(verify(got[0], fresh) && verify(got[0], secret), got[0].headers['webhook-signature'])
  await sql(`UPDATE webhook_subscriptions SET previous_expires_at = now() - interval '1 second' WHERE id = $1`, [hook.id])
  await drain()
  await W.emit(db, A.id, 'stratum.audit.entry', { n: 5 })
  await send()
  assert.ok(verify(got[0], fresh) && !verify(got[0], secret), 'past the day, only the new one')
  secret = fresh
})

test('a test event goes to that subscription only; a delivery can be sent again', { skip }, async () => {
  const other = await call('webhooks', 'POST', { as: A.owner, body: { url: `${base}/other`, eventTypes: ['stratum.audit.entry'] } })
  await drain()
  const t = await call('webhooks/[id]/test', 'POST', { as: A.owner, params: { id: hook.id } })
  assert.equal(t.status, 200, JSON.stringify(t.body))
  await send()
  const tests = got.filter(g => JSON.parse(g.body).type === W.TEST_EVENT)
  assert.equal(tests.length, 1)
  assert.equal(tests[0].path, '/in')
  const list = await call('webhooks/[id]/deliveries', 'GET', { as: A.auditor, params: { id: hook.id }, query: '?limit=2' })
  assert.equal(list.status, 200)
  assert.equal(list.body.deliveries.length, 2)
  assert.ok(list.body.next)
  const page2 = await call('webhooks/[id]/deliveries', 'GET', { as: A.auditor, params: { id: hook.id }, query: `?limit=2&before=${encodeURIComponent(list.body.next)}` })
  assert.ok(!page2.body.deliveries.some(d => list.body.deliveries.some(x => x.id === d.id)), 'no overlap')
  const failed = await call('webhooks/[id]/deliveries', 'GET', { as: A.auditor, params: { id: hook.id }, query: '?status=failed' })
  assert.ok(failed.body.deliveries.length >= 1 && failed.body.deliveries.every(d => d.status === 'failed'))
  await drain()
  const again = await call('webhooks/[id]/deliveries/[deliveryId]', 'POST', { as: A.owner, params: { id: hook.id, deliveryId: failed.body.deliveries[0].id } })
  assert.equal(again.status, 201, JSON.stringify(again.body))
  assert.equal(again.body.delivery.event_id, failed.body.deliveries[0].event_id, 'the same event id')
  await send()
  assert.equal(events().filter(e => e.id === failed.body.deliveries[0].event_id).length, 1)
  assert.equal((await call('webhooks/[id]/deliveries/[deliveryId]', 'POST', { as: A.owner, params: { id: other.body.webhook.id, deliveryId: failed.body.deliveries[0].id } })).status, 404, 'not another webhook\'s')
  await call('webhooks/[id]', 'DELETE', { as: A.owner, params: { id: other.body.webhook.id } })
})

test('replicas: each delivery is sent once', { skip }, async () => {
  await drain()
  const run = randomUUID()
  for (let i = 0; i < 6; i++) await W.emit(db, A.id, 'stratum.audit.entry', { run, i })
  await Promise.all([send(), send(), send()])
  // Each of them once (whatever else the other tests left due).
  const mine = events().filter(e => e.data.run === run).map(e => e.data.i).sort()
  assert.deepEqual(mine, [0, 1, 2, 3, 4, 5])
})

test('gateways: told once when one stops syncing, and once when it is back', { skip }, async () => {
  await call('webhooks/[id]', 'PATCH', { as: A.owner, params: { id: hook.id }, body: { eventTypes: ['stratum.gateway.unhealthy', 'stratum.gateway.recovered'] } })
  const gw = `dp_${randomBytes(6).toString('hex')}`
  await sql(`INSERT INTO data_plane_instances (id, org_id, name, sync_token_hash, last_seen_at) VALUES ($1, $2, 'gw-w', $3, now() - interval '20 minutes')`,
    [gw, A.id, randomBytes(8).toString('hex')])
  await drain()
  await W.checkGateways(db)
  await W.checkGateways(db)
  await send()
  assert.deepEqual(got.map(g => JSON.parse(g.body).type), ['stratum.gateway.unhealthy'])
  assert.equal(JSON.parse(got[0].body).data.gateway_id, gw)
  await sql(`UPDATE data_plane_instances SET last_seen_at = now() WHERE id = $1`, [gw])
  await drain()
  await W.checkGateways(db)
  await W.checkGateways(db)
  await send()
  assert.deepEqual(got.map(g => JSON.parse(g.body).type), ['stratum.gateway.recovered'])
})

test('an alert that fires is an event', { skip }, async () => {
  await call('webhooks/[id]', 'PATCH', { as: A.owner, params: { id: hook.id }, body: { eventTypes: ['stratum.alert.triggered'] } })
  const [pol] = await sql(`INSERT INTO policies (org_id, name, monthly_token_quota) VALUES ($1, 'q', 1000) RETURNING id`, [A.id])
  const [team] = await sql(`INSERT INTO teams (org_id, name, policy_id) VALUES ($1, 'Datos', $2) RETURNING id`, [A.id, pol.id])
  await sql(`INSERT INTO alerts (org_id, team_id, alert_type, threshold_pct, channel, destination) VALUES ($1, $2, 'quota', 80, 'email', 'ops@example.com')`, [A.id, team.id])
  await sql(`INSERT INTO request_logs (org_id, team_id, provider, model_id, tokens_input, tokens_output, status_code) VALUES ($1, $2, 'openai', 'm', 800, 100, 200)`, [A.id, team.id])
  const { evaluateAlerts, alertConfig } = await import('../lib/alert-delivery.js')
  await drain()
  await evaluateAlerts(db, { cfg: { ...alertConfig({}), smtpUrl: null }, log: { error() {}, warn() {}, log() {} } })
  await send()
  const e = got.map(g => JSON.parse(g.body)).find(x => x.type === 'stratum.alert.triggered' && x.data.team_id === team.id)
  assert.ok(e, got.map(g => g.body).join('\n'))
  assert.equal(e.data.alert_type, 'quota')
  assert.equal(e.data.used, 900)
  assert.equal(e.data.limit, 1000)
  assert.equal(e.data.pct, 90)
})

test('the console refuses private addresses even behind a name', { skip }, async () => {
  const saved = process.env.STRATUM_WEBHOOK_ALLOW_NETWORKS
  delete process.env.STRATUM_WEBHOOK_ALLOW_NETWORKS
  try {
    const r = await W.post(`http://localhost:${receiver.address().port}/x`, {}, '{}')
    assert.match(r.error, /private address/)
    const ip = await W.post(`http://127.0.0.1:${receiver.address().port}/x`, {}, '{}')
    assert.match(ip.error, /private address/)
  } finally {
    process.env.STRATUM_WEBHOOK_ALLOW_NETWORKS = saved
  }
})

test('every event received above is as the contract describes it', { skip }, async () => {
  const { readFileSync } = await import('node:fs')
  const { check } = await import('./openapi-check.mjs')
  const spec = JSON.parse(readFileSync(new URL('../openapi/v1.json', import.meta.url), 'utf8'))
  const seen = new Set()
  // Leaves out what the tests above made up with W.emit.
  const madeUp = (d) => ['x', 'n', 'run'].some(k => k in d) || d.gateway_id === 'dp_x'
  for (const e of everything.map(b => JSON.parse(b))) {
    if (madeUp(e.data)) continue
    const op = spec.webhooks[e.type]?.post
    assert.ok(op, `${e.type} is not in the contract's webhooks`)
    assert.deepEqual(check(spec, op.requestBody.content['application/json'].schema, e, e.type), [])
    seen.add(e.type)
  }
  for (const t of ['stratum.user.created', 'stratum.audit.entry', 'stratum.gateway.unhealthy', 'stratum.gateway.recovered',
    'stratum.alert.triggered', 'stratum.webhook.test']) assert.ok(seen.has(t), t)
})
