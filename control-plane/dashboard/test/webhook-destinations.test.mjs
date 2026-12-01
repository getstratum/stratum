// Webhooks to PagerDuty, Opsgenie and Microsoft Teams, and the events of
// what the gateways refused (migration 058, lib/webhook-destinations.js,
// lib/webhooks.js, docs/console/webhooks.md).
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'

const url = process.env.DATABASE_URL
const skip = url ? false : 'DATABASE_URL not set'
process.env.STRATUM_ENCRYPTION_KEY ??= 'ab'.repeat(32)
process.env.STRATUM_CONSOLE_URL = 'https://console.example.com'

const W = await import('../lib/webhooks.js')
const D = await import('../lib/webhook-destinations.js')
const { withLocale } = await import('../lib/locale-server.js')
const { NextRequest } = await import('next/server.js')
const { check } = await import('./openapi-check.mjs')
const spec = JSON.parse(readFileSync(new URL('../openapi/v1.json', import.meta.url), 'utf8'))

const PD_KEY = 'R0ut1ngK3yR0ut1ngK3yR0ut1ngK3y12'
const OG_KEY = 'f2c4a6b8-0d1e-4f3a-9b7c-5e6d7f8a9b0c'
const TEAMS = 'https://prod-01.westus.logic.azure.com:443/workflows/abc/triggers/manual/paths/invoke?api-version=2016-06-01&sp=%2Ftriggers%2Fmanual%2Frun&sv=1.0&sig=S3cr3tS1gnatur3'

const event = (type, data, extra = {}) => W.envelope({ id: W.newEventId(), orgId: '00000000-0000-0000-0000-0000000000aa', type, data, ...extra })

test('PagerDuty: a trigger with a key that groups, and a resolve for what is over', () => {
  const down = event('stratum.gateway.unhealthy', { gateway_id: 'dp_1', name: 'edge-1', last_seen_at: '2026-12-01T10:00:00Z' }, { subject: 'dp_1' })
  const r = withLocale('es', () => D.render('pagerduty', down, { secret: PD_KEY, region: 'eu', org: 'Acme', consoleUrl: 'https://c.example.com' }))
  assert.equal(r.url, 'https://events.eu.pagerduty.com/v2/enqueue')
  const b = JSON.parse(r.body)
  assert.equal(b.routing_key, PD_KEY)
  assert.equal(b.event_action, 'trigger')
  assert.equal(b.dedup_key, 'gateway:dp_1')
  assert.equal(b.payload.severity, 'critical')
  assert.match(b.payload.summary, /^Stratum · Acme: El gateway edge-1 lleva más de 10 minutos/)
  assert.equal(b.payload.class, 'stratum.gateway.unhealthy')
  assert.equal(b.payload.timestamp, down.time)
  assert.deepEqual(b.payload.custom_details, down.data)
  assert.equal(b.links[0].href, 'https://c.example.com/gateways')
  const back = event('stratum.gateway.recovered', { gateway_id: 'dp_1', name: 'edge-1' })
  const rb = JSON.parse(D.render('pagerduty', back, { secret: PD_KEY }).body)
  assert.deepEqual(rb, { routing_key: PD_KEY, event_action: 'resolve', dedup_key: 'gateway:dp_1' })
  assert.equal(D.render('pagerduty', back, { secret: PD_KEY }).url, 'https://events.pagerduty.com/v2/enqueue')
})

test('Opsgenie: an alert with its alias and priority; closed by alias; in the organization\'s language', () => {
  const bad = event('stratum.default_model.degraded', { policy_id: 'p1', policy: 'Ingeniería', default_model: 'openai/gpt-x', state: 'unusable', detail: 'no key' })
  const r = withLocale('en', () => D.render('opsgenie', bad, { secret: OG_KEY, org: 'Acme', locale: 'en' }))
  assert.equal(r.url, 'https://api.opsgenie.com/v2/alerts')
  assert.equal(r.headers.authorization, `GenieKey ${OG_KEY}`)
  const b = JSON.parse(r.body)
  assert.equal(b.alias, 'default-model:p1')
  assert.equal(b.priority, 'P1')
  assert.ok(b.message.length <= 130)
  assert.match(b.message, /^Stratum · Acme: The default model of the policy Ingeniería/)
  assert.equal(b.details.state, 'unusable')
  assert.deepEqual(b.tags, ['stratum', 'stratum.default_model.degraded'])
  const ok = event('stratum.default_model.recovered', { policy_id: 'p1', policy: 'Ingeniería', default_model: 'openai/gpt-x', state: 'ok', detail: null })
  const c = D.render('opsgenie', ok, { secret: OG_KEY, region: 'eu' })
  assert.equal(c.url, 'https://api.eu.opsgenie.com/v2/alerts/default-model%3Ap1/close?identifierType=alias')
  assert.equal(JSON.parse(c.body).source, 'Stratum')
})

test('Teams: an Adaptive Card to the workflow\'s URL; the URL shown without its sig', () => {
  const e = event('stratum.policy.violation', {
    since: '2026-12-01T10:00:00Z', until: '2026-12-01T10:00:50Z', total: 7,
    refusals: [{ team_id: null, team: 'Datos', reason: 'sensitive_data_detected', count: 5 }, { team_id: null, team: null, reason: 'model_not_allowed', count: 2 }],
  })
  const r = withLocale('es', () => D.render('teams', e, { secret: TEAMS, org: 'Acme', consoleUrl: 'https://c.example.com' }))
  assert.equal(r.url, TEAMS)
  const b = JSON.parse(r.body)
  assert.equal(b.type, 'message')
  const att = b.attachments[0]
  assert.equal(att.contentType, 'application/vnd.microsoft.card.adaptive')
  assert.equal(att.content.type, 'AdaptiveCard')
  assert.equal(att.content.version, '1.2')
  assert.match(att.content.body[1].text, /^7 pedidos rechazados por la política/)
  assert.deepEqual(att.content.body[2].facts[0], { title: 'Datos · datos sensibles', value: '5' })
  assert.equal(att.content.body[2].facts[1].title, 'Sin equipo · modelo no permitido')
  assert.equal(att.content.actions[0].url, 'https://c.example.com/logs')
  assert.equal(D.redactUrl(TEAMS).includes('S3cr3t'), false)
  assert.match(D.redactUrl(TEAMS), /sig=\*\*\*$/)
})

test('every event can be told in both languages', () => {
  for (const type of [...Object.keys(W.EVENT_TYPES), W.TEST_EVENT]) {
    for (const locale of ['es', 'en']) {
      const t = withLocale(locale, () => D.describe(event(type, { team: 'T', pct: 80, refusals: [], total: 0, name: 'g', policy: 'p' }), { locale }))
      assert.ok(t.title && t.title !== type, `${type} ${locale}`)
      assert.ok(['critical', 'error', 'warning', 'info'].includes(t.severity))
    }
  }
})

// ── With a database ───────────────────────────────────────────────────────

let db, A
const orgs = []
const sql = async (text, params = []) => (await db.query(text, params)).rows
const mods = {}
async function call(path, method, { as, body, params = {} } = {}) {
  mods[path] ??= await import(`../app/api/${path}/route.js`)
  const headers = {}
  if (as) headers.cookie = `stratum_session=${as}`
  if (body !== undefined) headers['content-type'] = 'application/json'
  const req = new NextRequest(`http://console.test/api/${path}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined })
  const res = await mods[path][method](req, { params: Promise.resolve(params) })
  const text = await res.text()
  return { status: res.status, body: text ? JSON.parse(text) : null }
}

before(async () => {
  if (!url) return
  const pg = (await import('pg')).default
  db = new pg.Pool({ connectionString: url, max: 4 })
  const id = randomUUID()
  orgs.push(id)
  await sql(`INSERT INTO organizations (id, name, locale) VALUES ($1, $2, 'en')`, [id, `d-${id.slice(0, 8)}`])
  const [team] = await sql(`INSERT INTO teams (org_id, name) VALUES ($1, 'Datos') RETURNING id`, [id])
  const { hashPassword } = await import('../lib/password.js')
  const email = `owner-${id.slice(0, 8)}@example.com`
  await sql(`INSERT INTO users (org_id, team_id, email, role, password_hash) VALUES ($1, $2, $3, 'owner', $4)`, [id, team.id, email, await hashPassword('correct horse battery')])
  const session = await import('../app/api/session/route.js')
  const res = await session.POST(new NextRequest('http://console.test/api/session', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: 'correct horse battery' }),
  }))
  const cookie = res.cookies.get('stratum_session').value
  await sql('UPDATE console_sessions SET enrollment_only = false WHERE token_hash = $1', [createHash('sha256').update(cookie).digest('hex')])
  const instance = randomUUID()
  await sql('INSERT INTO data_plane_instances (id, org_id, name, sync_token_hash) VALUES ($1, $2, $3, $4)', [`dp_${instance.slice(0, 12)}`, id, 'gw', 'x'])
  A = { id, team: team.id, owner: cookie, instance: { id: `dp_${instance.slice(0, 12)}`, org_id: id } }
})

after(async () => {
  if (!db) return
  await sql('DELETE FROM request_logs WHERE org_id = ANY($1::uuid[])', [orgs])
  await sql('DELETE FROM data_plane_instances WHERE org_id = ANY($1::uuid[])', [orgs])
  await sql('DELETE FROM organizations WHERE id = ANY($1::uuid[])', [orgs])
  await db.end()
  const { closeDb } = await import('../lib/db.js')
  await closeDb()
})

const sent = []
const fake = async (u, headers, body) => { sent.push({ url: u, headers, body: JSON.parse(body) }); return { status: 202 } }
const deliver = async () => {
  while ((await W.deliverDue(db, { postImpl: fake, log: { warn() {}, error() {} } })).length) { /* again */ }
}

let pd, teams
test('destinations: each with what its tool needs, its key never shown', { skip }, async () => {
  const bad = async (body) => (await call('webhooks', 'POST', { as: A.owner, body })).status
  assert.equal(await bad({ format: 'pagerduty', key: 'short', eventTypes: ['stratum.gateway.unhealthy'] }), 400)
  assert.equal(await bad({ format: 'pagerduty', key: PD_KEY, url: 'https://x.example.com', eventTypes: ['stratum.gateway.unhealthy'] }), 400)
  assert.equal(await bad({ format: 'pagerduty', key: PD_KEY, eventTypes: ['stratum.audit.entry'] }), 400, 'not every audit entry to a pager')
  assert.equal(await bad({ format: 'teams', url: 'http://plain.example.com/x', eventTypes: ['stratum.limit.exhausted'] }), 400)
  assert.equal(await bad({ format: 'carrier-pigeon', url: 'https://x.example.com', eventTypes: ['stratum.limit.exhausted'] }), 400)

  const r = await call('webhooks', 'POST', { as: A.owner, body: { format: 'pagerduty', region: 'eu', key: PD_KEY, eventTypes: ['stratum.gateway.unhealthy', 'stratum.limit.exhausted'] } })
  assert.equal(r.status, 201, JSON.stringify(r.body))
  pd = r.body.webhook
  assert.equal(r.body.secret, null)
  assert.equal(pd.format, 'pagerduty')
  assert.equal(pd.region, 'eu')
  assert.equal(pd.url, 'https://events.eu.pagerduty.com/v2/enqueue')
  assert.ok(pd.event_types.includes('stratum.gateway.recovered'), 'what closes it comes with it')
  assert.equal(pd.secret_hint, `…${PD_KEY.slice(-4)}`)

  const t = await call('webhooks', 'POST', { as: A.owner, body: { format: 'teams', url: TEAMS, eventTypes: ['stratum.policy.violation', 'stratum.limit.exhausted'] } })
  assert.equal(t.status, 201, JSON.stringify(t.body))
  teams = t.body.webhook
  assert.equal(teams.secret_hint, null)
  assert.ok(!teams.url.includes('S3cr3t'))

  const list = JSON.stringify((await call('webhooks', 'GET', { as: A.owner })).body)
  for (const s of [PD_KEY, 'S3cr3t']) assert.ok(!list.includes(s), s)
  const audit = JSON.stringify(await sql(`SELECT details FROM audit_log WHERE org_id = $1`, [A.id]))
  for (const s of [PD_KEY, 'S3cr3t']) assert.ok(!audit.includes(s), `${s} in the audit log`)

  // The format stays; a key changes; no rotation of a secret they do not have.
  assert.equal((await call('webhooks/[id]', 'PATCH', { as: A.owner, params: { id: pd.id }, body: { format: 'teams' } })).status, 400)
  assert.equal((await call('webhooks/[id]', 'POST', { as: A.owner, params: { id: pd.id }, body: { action: 'rotate-secret' } })).status, 400)
  const k2 = 'An0th3rK3yAn0th3rK3yAn0th3rK3y99'
  const changed = await call('webhooks/[id]', 'PATCH', { as: A.owner, params: { id: pd.id }, body: { key: k2, region: 'us' } })
  assert.equal(changed.status, 200, JSON.stringify(changed.body))
  assert.equal(changed.body.url, 'https://events.pagerduty.com/v2/enqueue')
  assert.ok(!JSON.stringify(await sql(`SELECT details FROM audit_log WHERE org_id = $1`, [A.id])).includes(k2))
  await call('webhooks/[id]', 'PATCH', { as: A.owner, params: { id: pd.id }, body: { key: PD_KEY } })
})

test('a test reaches each tool in its format, in the organization\'s language', { skip }, async () => {
  sent.length = 0
  for (const h of [pd, teams]) assert.equal((await call('webhooks/[id]/test', 'POST', { as: A.owner, params: { id: h.id } })).status, 200)
  await deliver()
  const toPd = sent.find(s => s.url.includes('pagerduty'))
  assert.equal(toPd.body.routing_key, PD_KEY)
  assert.equal(toPd.body.payload.severity, 'info')
  assert.match(toPd.body.payload.summary, /Stratum test/i)
  const toTeams = sent.find(s => s.url === TEAMS)
  assert.ok(toTeams, 'to the URL with its sig')
  assert.equal(toTeams.body.attachments[0].content.actions[0].url, 'https://console.example.com/webhooks')
  const [d] = await sql(`SELECT status FROM webhook_deliveries WHERE subscription_id = $1`, [pd.id])
  assert.equal(d.status, 'delivered')
})

const record = (reason, extra = {}) => ({
  id: randomUUID(), ts: new Date().toISOString(), key_id: 'agent:x', team_id: A.team, provider: 'openai', model: 'gpt-x',
  status: reason ? (reason.endsWith('exceeded') ? 429 : 403) : 200, reason, stream: false, duration_ms: 1, upstream_ms: 0,
  tokens_in: 0, tokens_out: 0, ...extra,
})

test('a limit that runs out: told once a month, when the gateway starts refusing', { skip }, async () => {
  const { ingest, normalizeRecord } = await import('../lib/usage-ingest.js')
  const batch = (...rs) => ingest(db, A.instance, rs.map(r => normalizeRecord(r)))
  sent.length = 0
  assert.equal(await batch(record(null), record('budget_exceeded'), record('budget_exceeded')), 3)
  await batch(record('budget_exceeded'))
  // The same batch again (the gateway resends): nothing new.
  await deliver()
  const limits = sent.filter(s => s.url.includes('pagerduty') && s.body.payload?.class === 'stratum.limit.exhausted')
  assert.equal(limits.length, 1, JSON.stringify(sent.map(s => s.body)))
  assert.equal(limits[0].body.dedup_key, `limit:${A.team}:budget:${new Date().toISOString().slice(0, 7)}`)
  assert.match(limits[0].body.payload.summary, /The team Datos ran out of its monthly budget/)
  const [ev] = await sql(`SELECT payload FROM webhook_deliveries WHERE subscription_id = $1 AND event_type = 'stratum.limit.exhausted'`, [pd.id])
  assert.deepEqual(check(spec, spec.webhooks['stratum.limit.exhausted'].post.requestBody.content['application/json'].schema, ev.payload), [])
  assert.equal(ev.payload.data.scope, 'team')
  assert.equal(ev.payload.data.reason, 'budget_exceeded')
  // The organization's own limit is another one.
  await batch(record('org_quota_exceeded'))
  const [{ n }] = await sql(`SELECT count(*)::int AS n FROM webhook_deliveries WHERE subscription_id = $1 AND event_type = 'stratum.limit.exhausted'`, [pd.id])
  assert.equal(n, 2)
})

test('refusals by policy: added up as they come, one event a round', { skip }, async () => {
  const { ingest, normalizeRecord } = await import('../lib/usage-ingest.js')
  const batch = (...rs) => ingest(db, A.instance, rs.map(r => normalizeRecord(r)))
  await W.flushRefusals(db)
  sent.length = 0
  await batch(record('sensitive_data_detected'), record('sensitive_data_detected'), record('model_not_allowed'), record('budget_exceeded'))
  await batch(record('sensitive_data_detected', { team_id: null }))
  const tally = await sql('SELECT team_key, reason, count FROM webhook_refusals WHERE org_id = $1 ORDER BY count DESC, reason', [A.id])
  assert.deepEqual(tally.map(t => [t.team_key, t.reason, t.count]), [
    [A.team, 'sensitive_data_detected', 2], [A.team, 'model_not_allowed', 1], ['', 'sensitive_data_detected', 1]])
  assert.equal(await W.flushRefusals(db) >= 1, true)
  assert.equal((await sql('SELECT count(*)::int AS n FROM webhook_refusals WHERE org_id = $1', [A.id]))[0].n, 0)
  await deliver()
  const card = sent.find(s => s.url === TEAMS && /requests refused by policy/.test(s.body.attachments[0].content.body[1].text))
  assert.ok(card, JSON.stringify(sent.map(s => s.body)))
  assert.match(card.body.attachments[0].content.body[1].text, /^4 requests refused/)
  const [ev] = await sql(`SELECT payload FROM webhook_deliveries WHERE subscription_id = $1 AND event_type = 'stratum.policy.violation'`, [teams.id])
  assert.deepEqual(check(spec, spec.webhooks['stratum.policy.violation'].post.requestBody.content['application/json'].schema, ev.payload), [])
  assert.deepEqual(ev.payload.data.refusals[0], { team_id: A.team, team: 'Datos', reason: 'sensitive_data_detected', count: 2 })
  assert.equal(ev.payload.data.total, 4)
  // Nothing to tell: no event.
  assert.equal(await W.flushRefusals(db), 0)
})

test('an organization without such subscriptions keeps no tally', { skip }, async () => {
  await sql('UPDATE webhook_subscriptions SET enabled = false WHERE org_id = $1', [A.id])
  const { ingest, normalizeRecord } = await import('../lib/usage-ingest.js')
  await ingest(db, A.instance, [normalizeRecord(record('model_not_allowed'))])
  assert.equal((await sql('SELECT count(*)::int AS n FROM webhook_refusals WHERE org_id = $1', [A.id]))[0].n, 0)
  await sql('UPDATE webhook_subscriptions SET enabled = true WHERE org_id = $1', [A.id])
})
