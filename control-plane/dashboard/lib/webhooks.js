/**
 * lib/webhooks.js — events of an organization POSTed to the URLs it
 * subscribes (migration 057, docs/console/webhooks.md).
 *
 * Each event is signed as Standard Webhooks says (webhook-id,
 * webhook-timestamp, webhook-signature: HMAC-SHA256 of id.timestamp.body
 * with the subscription's whsec_ secret), and its body has the shape of a
 * CloudEvent (specversion, id, source, type, time, data), so any of their
 * libraries reads it. emit() only writes the deliveries, in the same
 * transaction as what caused them; deliverDue() sends them, from any
 * replica (FOR UPDATE SKIP LOCKED), and retries for about a day.
 *
 * Never to a private address (loopback, private networks, link-local and
 * the clouds' metadata service), checked on the address the connection
 * uses, after DNS: STRATUM_WEBHOOK_ALLOW_NETWORKS lists the ones that may
 * (CIDRs). https only, unless STRATUM_WEBHOOK_ALLOW_HTTP=true. Redirects are
 * not followed.
 */
import { randomBytes, createHmac, randomUUID } from 'node:crypto'
import http from 'node:http'
import https from 'node:https'
import dns from 'node:dns'
import net from 'node:net'
import { encryptSecret, decryptSecret, secretHint } from './secrets.js'
import { HttpError } from './http-error.js'
import { L, M, tr } from './i18n.js'
import { FORMATS, REGIONS, PAGING, PAIRS, KEY_RE, endpoint, eventAllowed, redactUrl, render, FORMAT_LABEL } from './webhook-destinations.js'

// What an organization may subscribe to, and what each one says.
export const EVENT_TYPES = tr({
  'stratum.alert.triggered':        M('Una alerta de presupuesto o de cuota llegó a su umbral.'),
  'stratum.limit.exhausted':        M('Un equipo o la organización agotó su presupuesto o su cuota del mes, y los gateways rechazan sus pedidos.'),
  'stratum.policy.violation':       M('Pedidos rechazados por la política (modelo no permitido, datos sensibles…), sumados por minuto.'),
  'stratum.default_model.degraded': M('El modelo predeterminado de una política dejó de funcionar como está configurado.'),
  'stratum.default_model.recovered': M('El modelo predeterminado de una política volvió a funcionar.'),
  'stratum.model.retiring':         M('Un modelo que la organización usa o permite se retira pronto.'),
  'stratum.gateway.unhealthy':      M('Un gateway lleva más de 10 minutos sin sincronizar con la consola.'),
  'stratum.gateway.recovered':      M('Un gateway volvió a sincronizar.'),
  'stratum.user.created':           M('Se dio de alta una persona.'),
  'stratum.user.pending':           M('Alguien entró con el SSO de la organización y espera aprobación.'),
  'stratum.user.deactivated':       M('Se desactivó a una persona.'),
  'stratum.audit.entry':            M('Cada entrada de la auditoría de la consola (para un SIEM sin conector).'),
})
export const TEST_EVENT = 'stratum.webhook.test'

// Seconds to wait after each failed attempt (Standard Webhooks' schedule):
// eight attempts over about 27 hours.
export const RETRY_DELAYS_S = [5, 300, 1800, 7200, 18000, 36000, 36000]
export const MAX_ATTEMPTS = RETRY_DELAYS_S.length + 1
export const TIMEOUT_MS = 10_000
export const BATCH = 20
// A subscription that has delivered nothing for this long is turned off.
export const DISABLE_AFTER_DAYS = 5
export const KEEP_DAYS = 30
export const ROTATION_HOURS = 24

// ── Secrets and signatures ────────────────────────────────────────────────

export const newSecret = () => `whsec_${randomBytes(24).toString('base64')}`
const secretKey = (secret) => Buffer.from(secret.replace(/^whsec_/, ''), 'base64')

/** One signature, as webhook-signature carries it: v1,<base64 HMAC-SHA256>. */
export function sign(secret, id, timestamp, body) {
  return `v1,${createHmac('sha256', secretKey(secret)).update(`${id}.${timestamp}.${body}`).digest('base64')}`
}

// ── Where it may go ───────────────────────────────────────────────────────

const BLOCKED = new net.BlockList()
for (const [a, p] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['224.0.0.0', 4], ['240.0.0.0', 4],
]) BLOCKED.addSubnet(a, p, 'ipv4')
for (const [a, p] of [['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8], ['64:ff9b::', 96]]) BLOCKED.addSubnet(a, p, 'ipv6')

function allowList(env) {
  const list = new net.BlockList()
  for (const raw of (env.STRATUM_WEBHOOK_ALLOW_NETWORKS ?? '').split(',').map(s => s.trim()).filter(Boolean)) {
    const [addr, bits] = raw.split('/')
    const type = net.isIPv6(addr) ? 'ipv6' : 'ipv4'
    if (!net.isIP(addr)) continue
    list.addSubnet(addr, Number(bits ?? (type === 'ipv4' ? 32 : 128)), type)
  }
  return list
}

/** Whether the console may send to this address (an IP). */
export function addressAllowed(address, env = process.env) {
  let a = address
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(a)
  if (mapped) a = mapped[1]
  const type = net.isIPv6(a) ? 'ipv6' : 'ipv4'
  if (!BLOCKED.check(a, type)) return true
  return allowList(env).check(a, type)
}

export const allowHttp = (env = process.env) => env.STRATUM_WEBHOOK_ALLOW_HTTP === 'true'

/**
 * Why a URL cannot be a subscription's, in words, or null. Names are
 * checked again on every delivery, after DNS.
 */
export function urlProblem(raw, env = process.env) {
  let u
  try {
    u = new URL(String(raw ?? '').trim())
  } catch {
    return M('No es una URL.')
  }
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && allowHttp(env))) return M('Tiene que ser https://.')
  if (String(raw).length > 2000) return M('La URL es demasiado larga.')
  const host = u.hostname.replace(/^\[|\]$/g, '')
  if (net.isIP(host) && !addressAllowed(host, env)) return M('Es una dirección privada: la consola no envía a la red interna.')
  if (['localhost', 'metadata.google.internal'].includes(host.toLowerCase())) return M('Es una dirección privada: la consola no envía a la red interna.')
  return null
}

class Blocked extends Error {
  constructor(address) {
    super(`${address} is a private address (STRATUM_WEBHOOK_ALLOW_NETWORKS)`)
    this.code = 'EBLOCKED'
  }
}

// dns.lookup, refusing private addresses: the check is on what the socket
// connects to, so a name that resolves elsewhere later does not get in.
function guardedLookup(hostname, options, callback) {
  dns.lookup(hostname, options, (err, address, family) => {
    if (err) return callback(err)
    if (Array.isArray(address)) {
      const bad = address.find(a => !addressAllowed(a.address))
      return bad ? callback(new Blocked(bad.address)) : callback(null, address)
    }
    if (!addressAllowed(address)) return callback(new Blocked(address))
    callback(null, address, family)
  })
}

/** POSTs `body`: { status } or { error }. Never follows a redirect. */
export function post(url, headers, body, { timeoutMs = TIMEOUT_MS } = {}) {
  return new Promise((resolve) => {
    let u
    try {
      u = new URL(url)
    } catch {
      return resolve({ error: 'not a URL' })
    }
    const host = u.hostname.replace(/^\[|\]$/g, '')
    if (net.isIP(host) && !addressAllowed(host)) return resolve({ error: new Blocked(host).message })
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && allowHttp())) return resolve({ error: 'https only' })
    const mod = u.protocol === 'https:' ? https : http
    const req = mod.request(u, {
      method: 'POST',
      headers: { ...headers, 'content-length': Buffer.byteLength(body) },
      lookup: guardedLookup,
      agent: false,
      timeout: timeoutMs,
    }, (res) => {
      // A little of the answer, for the log; the rest is not read.
      let seen = 0
      res.on('data', (c) => { seen += c.length; if (seen > 4096) res.destroy() })
      res.on('end', () => resolve({ status: res.statusCode }))
      res.on('close', () => resolve({ status: res.statusCode }))
      res.on('error', () => resolve({ status: res.statusCode }))
    })
    const deadline = setTimeout(() => req.destroy(new Error(`no answer in ${timeoutMs / 1000} s`)), timeoutMs)
    req.on('timeout', () => req.destroy(new Error(`no answer in ${timeoutMs / 1000} s`)))
    req.on('error', (err) => resolve({ error: err.message }))
    req.on('close', () => clearTimeout(deadline))
    req.end(body)
  })
}

// ── Events ────────────────────────────────────────────────────────────────

export const newEventId = () => `evt_${randomUUID().replace(/-/g, '')}`

/** The CloudEvent an event is sent as. */
export function envelope({ id, orgId, type, data, subject = null, time = new Date() }) {
  return {
    specversion: '1.0',
    id,
    source: `urn:stratum:organization:${orgId}`,
    type,
    time: time.toISOString(),
    datacontenttype: 'application/json',
    ...(subject ? { subject: String(subject) } : {}),
    data,
  }
}

/**
 * Queues an event for every enabled subscription of the organization that
 * takes its type (or only for `only`). Returns { eventId, deliveries } (the
 * ids queued). Inside a transaction it is part of it: an event of something
 * rolled back is not sent.
 */
export async function emit(db, orgId, type, data, { subject = null, only = null } = {}) {
  if (!orgId) return { eventId: null, deliveries: [] }
  const id = newEventId()
  const payload = envelope({ id, orgId, type, data, subject })
  const { rows } = await db.query(`
    INSERT INTO webhook_deliveries (org_id, subscription_id, event_id, event_type, payload)
    SELECT $1, s.id, $2, $3, $4::jsonb FROM webhook_subscriptions s
     WHERE s.org_id = $1 AND s.enabled
       AND ($5::uuid IS NOT NULL AND s.id = $5 OR $5::uuid IS NULL AND $3 = ANY(s.event_types))
    RETURNING id`,
    [orgId, id, type, JSON.stringify(payload), only])
  if (rows.length) kick()
  return { eventId: id, deliveries: rows.map(r => r.id) }
}

/** Events an audit entry stands for: the entry itself, and people created or deactivated. */
export async function emitForAudit(db, row) {
  if (!row?.org_id) return
  const entry = {
    id: String(row.id), at: row.at, actor: row.actor_label, actor_role: row.actor_role, action: row.action,
    target_type: row.target_type, target_id: row.target_id, result: row.result, ip: row.ip, details: row.details ?? {},
  }
  await emit(db, row.org_id, 'stratum.audit.entry', entry, { subject: row.action })
  if (row.result !== 'ok') return
  const d = row.details ?? {}
  // Approving someone who signed in with SSO is when they are given access.
  if (row.action === 'user.create' || row.action === 'user.approve') {
    await emit(db, row.org_id, 'stratum.user.created', {
      user_id: row.target_id, email: d.email ?? null, role: d.role ?? null, team_id: d.teamId ?? null, by: row.actor_label,
    }, { subject: row.target_id })
  }
  if (row.action === 'user.pending') {
    await emit(db, row.org_id, 'stratum.user.pending', { user_id: row.target_id, email: d.email ?? null }, { subject: row.target_id })
  }
  if (row.action === 'user.update' && d.isActive === false) {
    await emit(db, row.org_id, 'stratum.user.deactivated', { user_id: row.target_id, email: d.email ?? null, by: row.actor_label }, { subject: row.target_id })
  }
}

// Deliveries are sent soon after they are queued, not at the next round.
let kicker = null
export function onQueued(fn) { kicker = fn }
function kick() { if (kicker) setImmediate(kicker) }
export const kickNow = kick

// ── Delivering ────────────────────────────────────────────────────────────

const jitter = (s) => Math.round(s * (0.9 + Math.random() * 0.2))

/**
 * Sends what is due: up to BATCH deliveries, at once. A replica takes them
 * for two minutes (status 'sending'); if it dies, another one sends them
 * after that. Returns what happened to each.
 */
export async function deliverDue(db, { now = null, postImpl = post, log = console } = {}) {
  // The database's clock decides what is due (a Date drops the
  // microseconds a delivery was queued with); `now` is for tests.
  const { rows } = await db.query(`
    WITH due AS (
      SELECT id FROM webhook_deliveries
       WHERE status IN ('pending', 'sending') AND next_attempt_at <= COALESCE($1::timestamptz, now())
       ORDER BY next_attempt_at LIMIT $2
       FOR UPDATE SKIP LOCKED)
    UPDATE webhook_deliveries d
       SET status = 'sending', next_attempt_at = COALESCE($1::timestamptz, now()) + interval '2 minutes'
      FROM due WHERE d.id = due.id
    RETURNING d.id, d.org_id, d.subscription_id, d.event_id, d.event_type, d.payload, d.attempts`, [now, BATCH])
  now ??= new Date()
  if (!rows.length) return []
  const { rows: subs } = await db.query(`
    SELECT s.id, s.url, s.enabled, s.format, s.region, s.secret_encrypted, s.previous_secret_encrypted, s.previous_expires_at,
           s.created_at, s.last_success_at, o.name AS org_name, o.locale
      FROM webhook_subscriptions s JOIN organizations o ON o.id = s.org_id WHERE s.id = ANY($1::uuid[])`, [[...new Set(rows.map(r => r.subscription_id))]])
  const byId = new Map(subs.map(s => [s.id, s]))
  return Promise.all(rows.map(d => attempt(db, d, byId.get(d.subscription_id), { now, postImpl, log })))
}

const consoleUrl = () => (process.env.STRATUM_CONSOLE_URL ?? '').trim().replace(/\/+$/, '') || null

/** The request for a delivery: { url, headers, body } or { error }. */
async function requestFor(d, sub, now) {
  const body = JSON.stringify(d.payload)
  if (sub.format && sub.format !== 'standard') {
    let secret
    try {
      secret = decryptSecret(sub.secret_encrypted)
    } catch {
      return { error: 'the key cannot be decrypted (STRATUM_ENCRYPTION_KEY)' }
    }
    const { withLocale } = await import('./locale-server.js')
    return withLocale(sub.locale, () => render(sub.format, d.payload, {
      secret, region: sub.region ?? 'us', org: sub.org_name ?? '', consoleUrl: consoleUrl(), locale: sub.locale,
    }))
  }
  const ts = Math.floor(now.getTime() / 1000)
  let signature
  try {
    signature = sign(decryptSecret(sub.secret_encrypted), d.event_id, ts, body)
    // After a rotation the previous secret signs too, for a day: receivers
    // can switch without losing events.
    if (sub.previous_secret_encrypted && sub.previous_expires_at && new Date(sub.previous_expires_at) > now) {
      signature += ` ${sign(decryptSecret(sub.previous_secret_encrypted), d.event_id, ts, body)}`
    }
  } catch {
    return { error: 'the secret cannot be decrypted (STRATUM_ENCRYPTION_KEY)' }
  }
  return {
    url: sub.url,
    headers: {
      'content-type': 'application/json',
      'user-agent': 'Stratum-Webhooks/1.0',
      'webhook-id': d.event_id,
      'webhook-timestamp': String(ts),
      'webhook-signature': signature,
    },
    body,
  }
}

async function attempt(db, d, sub, { now, postImpl, log }) {
  if (!sub || !sub.enabled) {
    await db.query(`UPDATE webhook_deliveries SET status = 'failed', last_error = 'the subscription is off' WHERE id = $1`, [d.id])
    return { id: d.id, ok: false, error: 'off' }
  }
  const request = await requestFor(d, sub, now)
  const r = request.error ? request : await postImpl(request.url, request.headers, request.body)
  const attempts = d.attempts + 1
  const ok = r.status >= 200 && r.status < 300
  if (ok) {
    await db.query(`
      UPDATE webhook_deliveries SET status = 'delivered', attempts = $2, last_status = $3, last_error = NULL,
             last_attempt_at = $4, delivered_at = $4 WHERE id = $1`, [d.id, attempts, r.status, now])
    await db.query('UPDATE webhook_subscriptions SET last_success_at = $2 WHERE id = $1', [sub.id, now])
    return { id: d.id, ok: true, status: r.status }
  }
  const error = r.error ?? `HTTP ${r.status}`
  // 410 Gone: the receiver says the endpoint is no more.
  const gone = r.status === 410
  const last = attempts >= MAX_ATTEMPTS || gone
  await db.query(`
    UPDATE webhook_deliveries SET status = $2, attempts = $3, last_status = $4, last_error = $5, last_attempt_at = $6,
           next_attempt_at = $7 WHERE id = $1`,
    [d.id, last ? 'failed' : 'pending', attempts, r.status ?? null, String(error).slice(0, 300), now,
     last ? now : new Date(now.getTime() + jitter(RETRY_DELAYS_S[attempts - 1]) * 1000)])
  await db.query('UPDATE webhook_subscriptions SET last_failure_at = $2 WHERE id = $1', [sub.id, now])
  const since = new Date(sub.last_success_at ?? sub.created_at)
  if (gone || (last && now - since > DISABLE_AFTER_DAYS * 86_400_000)) {
    await disable(db, d.org_id, sub.id, gone ? 'gone' : 'failing', log)
  }
  return { id: d.id, ok: false, status: r.status, error, last }
}

async function disable(db, orgId, id, reason, log) {
  const { rowCount } = await db.query(
    `UPDATE webhook_subscriptions SET enabled = false, disabled_reason = $2, updated_at = now() WHERE id = $1 AND enabled`, [id, reason])
  if (!rowCount) return
  log.warn?.(`[webhooks] subscription ${id} turned off: ${reason}`)
  const { audit } = await import('./audit.js')
  await audit(db, { orgId, actor: 'stratum', action: 'webhook.disabled', targetType: 'webhook', targetId: id, details: { reason } })
}

// ── Gateways that stopped syncing ─────────────────────────────────────────

export const UNHEALTHY_MIN = 10

/** Tells once when a gateway stops syncing, and once when it is back. */
export async function checkGateways(db) {
  const { rows: down } = await db.query(`
    UPDATE data_plane_instances SET unhealthy_since = now()
     WHERE NOT disabled AND unhealthy_since IS NULL AND last_seen_at IS NOT NULL
       AND last_seen_at < now() - make_interval(mins => $1)
    RETURNING id, org_id, name, last_seen_at`, [UNHEALTHY_MIN])
  for (const g of down) {
    await emit(db, g.org_id, 'stratum.gateway.unhealthy', { gateway_id: g.id, name: g.name, last_seen_at: g.last_seen_at }, { subject: g.id })
  }
  const { rows: back } = await db.query(`
    WITH b AS (
      SELECT id, unhealthy_since FROM data_plane_instances
       WHERE unhealthy_since IS NOT NULL AND (disabled OR last_seen_at > unhealthy_since)
       FOR UPDATE SKIP LOCKED)
    UPDATE data_plane_instances i SET unhealthy_since = NULL FROM b WHERE i.id = b.id
    RETURNING i.id, i.org_id, i.name, i.disabled, i.last_seen_at, b.unhealthy_since`)
  for (const g of back) {
    if (g.disabled) continue
    await emit(db, g.org_id, 'stratum.gateway.recovered', {
      gateway_id: g.id, name: g.name, last_seen_at: g.last_seen_at, unhealthy_since: g.unhealthy_since,
    }, { subject: g.id })
  }
  return { down: down.length, back: back.filter(g => !g.disabled).length }
}

// ── What the gateways refused ─────────────────────────────────────────────

// A refusal because a monthly limit ran out: [scope, limit].
export const LIMIT_REASONS = {
  budget_exceeded: ['team', 'budget'],
  quota_exceeded: ['team', 'quota'],
  org_budget_exceeded: ['organization', 'budget'],
  org_quota_exceeded: ['organization', 'quota'],
}
// Refusals by the policy (lib/consumption.js's POLICY_REASONS, but the
// limits, which have their own event and would refuse everything until the
// month ends, and a suspended organization, which is the operator's).
export const VIOLATION_REASONS = [
  'no_policy', 'team_disabled', 'provider_not_allowed', 'model_not_allowed',
  'sensitive_data_detected', 'agent_model_mismatch', 'model_disabled',
  'guardrail_blocked', 'guardrail_blocked_output',
]
export const REFUSAL_REASONS = [...Object.keys(LIMIT_REASONS), ...VIOLATION_REASONS]

/**
 * Takes the refusals of a batch of usage the console just stored (new rows
 * only: [{ team_id, reason, at }]). A limit that ran out is told once a
 * month for each team (or the organization); refusals by policy are added
 * up for flushRefusals(). Nothing happens without a subscription to them.
 */
export async function noteRefusals(db, orgId, refused) {
  if (!refused?.length) return
  const { rows: [want] } = await db.query(`
    SELECT bool_or('stratum.limit.exhausted' = ANY(event_types)) AS limits,
           bool_or('stratum.policy.violation' = ANY(event_types)) AS violations
      FROM webhook_subscriptions WHERE org_id = $1 AND enabled`, [orgId])
  if (want?.limits) {
    const first = new Map()
    for (const r of refused) {
      const l = LIMIT_REASONS[r.reason]
      if (!l) continue
      const at = new Date(r.at)
      const scopeKey = l[0] === 'team' ? r.team_id ?? '' : ''
      const k = `${l[0]}:${scopeKey}:${l[1]}:${at.toISOString().slice(0, 7)}`
      if (!first.has(k) || first.get(k).at > at) first.set(k, { ...r, at, scope: l[0], limit: l[1] })
    }
    for (const [k, r] of first) {
      const month = r.at.toISOString().slice(0, 7)
      const { rows: claimed } = await db.query(`
        INSERT INTO webhook_notices (org_id, kind, key, period) VALUES ($1, 'limit.exhausted', $2, $3)
        ON CONFLICT DO NOTHING RETURNING 1`, [orgId, k.slice(0, k.lastIndexOf(':')), month])
      if (!claimed.length) continue
      const team = r.scope === 'team' && r.team_id
        ? (await db.query('SELECT id, name FROM teams WHERE id = $1 AND org_id = $2', [r.team_id, orgId])).rows[0]
        : null
      await emit(db, orgId, 'stratum.limit.exhausted', {
        scope: r.scope, team_id: team?.id ?? null, team: team?.name ?? null, limit: r.limit,
        reason: r.reason, month, first_refused_at: r.at.toISOString(),
      }, { subject: team?.id ?? orgId })
    }
  }
  if (want?.violations) {
    const tally = new Map()
    for (const r of refused) {
      if (!VIOLATION_REASONS.includes(r.reason)) continue
      const k = `${r.team_id ?? ''}\u0000${r.reason}`
      const at = new Date(r.at)
      const t = tally.get(k) ?? { team: r.team_id ?? '', reason: r.reason, count: 0, first: at, last: at }
      t.count++
      if (at < t.first) t.first = at
      if (at > t.last) t.last = at
      tally.set(k, t)
    }
    if (!tally.size) return
    const v = [...tally.values()]
    await db.query(`
      INSERT INTO webhook_refusals (org_id, team_key, reason, count, first_at, last_at)
      SELECT $1, t.team, t.reason, t.count, t.first, t.last
        FROM unnest($2::text[], $3::text[], $4::int[], $5::timestamptz[], $6::timestamptz[]) AS t(team, reason, count, first, last)
      ON CONFLICT (org_id, team_key, reason) DO UPDATE
        SET count = webhook_refusals.count + EXCLUDED.count,
            first_at = LEAST(webhook_refusals.first_at, EXCLUDED.first_at),
            last_at = GREATEST(webhook_refusals.last_at, EXCLUDED.last_at)`,
    [orgId, v.map(x => x.team), v.map(x => x.reason), v.map(x => x.count), v.map(x => x.first), v.map(x => x.last)])
  }
}

/**
 * Sends what was added up since the last round, one event per organization
 * (stratum.policy.violation), and starts again. Run every minute.
 */
export async function flushRefusals(db) {
  const client = db.connect ? await db.connect() : db
  try {
    await client.query('BEGIN')
    const { rows } = await client.query(`
      DELETE FROM webhook_refusals RETURNING org_id, team_key, reason, count, first_at, last_at`)
    const byOrg = new Map()
    for (const r of rows) byOrg.set(r.org_id, [...(byOrg.get(r.org_id) ?? []), r])
    const teamIds = [...new Set(rows.map(r => r.team_key).filter(Boolean))]
    const names = new Map(teamIds.length
      ? (await client.query('SELECT id::text, name FROM teams WHERE id::text = ANY($1::text[])', [teamIds])).rows.map(t => [t.id, t.name])
      : [])
    for (const [orgId, list] of byOrg) {
      list.sort((a, b) => b.count - a.count)
      await emit(client, orgId, 'stratum.policy.violation', {
        since: new Date(Math.min(...list.map(r => r.first_at))).toISOString(),
        until: new Date(Math.max(...list.map(r => r.last_at))).toISOString(),
        total: list.reduce((n, r) => n + r.count, 0),
        refusals: list.slice(0, 50).map(r => ({
          team_id: r.team_key || null, team: names.get(r.team_key) ?? null, reason: r.reason, count: r.count,
        })),
      })
    }
    await client.query('COMMIT')
    return byOrg.size
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    throw err
  } finally {
    if (client !== db) client.release()
  }
}

/** Deliveries older than KEEP_DAYS go. */
export async function prune(db) {
  const { rowCount } = await db.query(`DELETE FROM webhook_deliveries WHERE created_at < now() - make_interval(days => $1)`, [KEEP_DAYS])
  await db.query(`DELETE FROM webhook_notices WHERE created_at < now() - interval '400 days'`)
  return rowCount
}

// ── Subscriptions ─────────────────────────────────────────────────────────

export const COLUMNS = `s.id, s.format, s.region, s.url, s.description, s.event_types, s.secret_hint, s.enabled, s.disabled_reason,
  s.last_success_at, s.last_failure_at, s.previous_expires_at AS previous_secret_expires_at,
  s.created_by, s.created_at, s.updated_at`

// What a subscription's delivery counts of the last day, and a delivery's columns.
export const STATS = `(SELECT json_build_object(
    'delivered', count(*) FILTER (WHERE d.status = 'delivered'),
    'failed', count(*) FILTER (WHERE d.status = 'failed'),
    'pending', count(*) FILTER (WHERE d.status IN ('pending', 'sending')))
   FROM webhook_deliveries d WHERE d.subscription_id = s.id AND d.created_at > now() - interval '24 hours') AS deliveries_24h`

export const DELIVERY_COLUMNS = `d.id, d.event_id, d.event_type, d.status, d.attempts, d.last_status, d.last_error,
  d.last_attempt_at, CASE WHEN d.status IN ('pending', 'sending') THEN d.next_attempt_at END AS next_attempt_at,
  d.delivered_at, d.created_at, d.payload`

export const MAX_SUBSCRIPTIONS = 20

export function sealed(secret) {
  try {
    return { encrypted: encryptSecret(secret), hint: secretHint(secret) }
  } catch {
    throw new HttpError(500, 'encryption_failed', L('No se pudo cifrar el secreto: revisa STRATUM_ENCRYPTION_KEY.'))
  }
}

const bad = (message) => new HttpError(400, 'bad_request', message)

/**
 * A subscription's fields from a body (camelCase, as the console's routes
 * take them). `current` is the subscription being changed: its format
 * stays. Out: { format, region, url, key (to keep encrypted), description,
 * eventTypes, enabled }, each only when given.
 */
export function webhookFields(body, { create = false, current = null } = {}) {
  const out = {}
  const format = create ? (body.format ?? 'standard') : current?.format ?? 'standard'
  if (create) {
    if (!FORMATS.includes(format)) throw bad(L('format: uno de {v1}.', { v1: FORMATS.join(', ') }))
    out.format = format
  } else if (body.format !== undefined && body.format !== format) {
    throw bad(L('El destino de un webhook no cambia: crea otro.'))
  }
  if (PAGING.has(format)) {
    if (body.url !== undefined && body.url !== null) throw bad(L('{v1} no lleva URL: la consola usa la de su API.', { v1: FORMAT_LABEL[format] }))
    if (create || (body.region !== undefined && body.region !== null)) {
      const region = body.region ?? 'us'
      if (!REGIONS.includes(region)) throw bad(L('region: us o eu.'))
      out.region = region
      out.url = endpoint(format, region)
    }
    if (create || (body.key !== undefined && body.key !== null && body.key !== '')) {
      const key = typeof body.key === 'string' ? body.key.trim() : ''
      if (!KEY_RE.test(key)) throw bad(format === 'pagerduty' ? L('key: la Integration Key del servicio de PagerDuty (Events API v2).') : L('key: la API key de la integración de Opsgenie o Jira Service Management.'))
      out.key = key
    }
  } else {
    if (body.region !== undefined && body.region !== null) throw bad(L('region es solo para PagerDuty y Opsgenie.'))
    if (body.key !== undefined && body.key !== null && body.key !== '') throw bad(L('key es solo para PagerDuty y Opsgenie.'))
    if (create || body.url !== undefined) {
      const problem = urlProblem(body.url)
      if (problem) throw bad(L(problem))
      const url = String(body.url).trim()
      if (format === 'teams') {
        // Its sig= is the credential: kept encrypted, shown without it.
        out.key = url
        out.url = redactUrl(url)
      } else {
        out.url = url
      }
    }
  }
  if (body.description !== undefined && body.description !== null) {
    if (typeof body.description !== 'string') throw bad(L('description tiene que ser texto.'))
    out.description = body.description.trim().slice(0, 300)
  }
  if (create || body.eventTypes !== undefined) {
    const t = body.eventTypes
    if (!Array.isArray(t) || !t.length || t.some(x => typeof x !== 'string' || !Object.hasOwn(EVENT_TYPES, x))) {
      throw bad(L('eventTypes: una lista de tipos de evento de {v1}.', { v1: Object.keys(EVENT_TYPES).join(', ') }))
    }
    const off = t.filter(x => !eventAllowed(format, x))
    if (off.length) throw bad(L('{v1} no recibe {v2}.', { v1: FORMAT_LABEL[format], v2: off.join(', ') }))
    const types = new Set(t)
    // A paging tool closes what it opened only if it hears it is over.
    if (PAGING.has(format)) for (const [open, close] of Object.entries(PAIRS)) if (types.has(open)) types.add(close)
    out.eventTypes = [...types]
  }
  if (body.enabled !== undefined) {
    if (typeof body.enabled !== 'boolean') throw bad(L('enabled tiene que ser true o false.'))
    out.enabled = body.enabled
  }
  return out
}
