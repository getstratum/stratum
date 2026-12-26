/**
 * lib/provider-signals.js — provider signals (migration 078, ADR-0033).
 *
 * What the organization says about a provider config ahead of a failure
 * (an incident, a maintenance window): for its models, or one of them,
 * "avoid" (it goes after the other targets of each route, for new
 * conversations) or "out" (routes leave it out), until a time, and why.
 * Gateways get the ones in force with each sync and drop each at its end.
 *
 * A signal only reorders what a route and the team's policy already allow:
 * never a provider the route does not name, never past ZDR or "no
 * training". With every target out, a route keeps its own order.
 */

import { createHash } from 'node:crypto'
import { badRequest, conflict, notFound } from './route.js'
import { L } from './i18n.js'

export const STATES = ['avoid', 'out']
export const MAX_MINUTES = 30 * 24 * 60 // a month at most: a longer one is a configuration, not a signal
export const MAX_ACTIVE = 100
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,199}$/

export const SIGNAL_COLUMNS = `s.id, s.provider_config_id, pc.display_name AS config_name, pc.provider, s.model, s.state, s.reason,
  s.source, s.host, s.starts_at, s.until, s.created_by, s.ended_at, s.ended_by,
  (s.ended_at IS NULL AND s.until > now()) AS active`

/** A signal as an administrator sends it, checked. `now` is for tests. */
export function parseSignal(body, now = new Date()) {
  const config = typeof body?.provider_config_id === 'string' ? body.provider_config_id.trim() : ''
  if (!config) throw badRequest(L('Elige la configuración del proveedor.'))
  if (!STATES.includes(body?.state)) throw badRequest(L('Estado inválido: avoid u out.'))
  const reason = typeof body?.reason === 'string' ? body.reason.trim() : ''
  if (!reason || reason.length > 500) throw badRequest(L('Escribe el motivo (hasta 500 caracteres): queda en el registro.'))
  let model = null
  if (body?.model != null && body.model !== '') {
    if (typeof body.model !== 'string' || !MODEL_RE.test(body.model.trim())) throw badRequest(L('Modelo inválido.'))
    model = body.model.trim()
  }
  let until
  if (body?.minutes != null) {
    if (!Number.isInteger(body.minutes) || body.minutes < 1 || body.minutes > MAX_MINUTES) throw badRequest(L('La duración va de 1 minuto a 30 días.'))
    until = new Date(now.getTime() + body.minutes * 60_000)
  } else {
    until = new Date(typeof body?.until === 'string' ? body.until : NaN)
    if (Number.isNaN(until.getTime()) || until <= now || until.getTime() - now.getTime() > MAX_MINUTES * 60_000) {
      throw badRequest(L('«Hasta» tiene que ser una fecha de los próximos 30 días.'))
    }
  }
  return { config, model, state: body.state, reason, until }
}

/** The config, of the organization and not revoked: its name and provider, for the record. */
export async function signalConfig(db, orgId, id) {
  const { rows: [pc] } = await db.query(
    'SELECT id, display_name, provider FROM provider_configs WHERE id = $1 AND org_id = $2 AND NOT revoked', [id, orgId])
  if (!pc) throw notFound(L('No existe esa configuración de proveedor.'))
  return pc
}

export async function assertRoom(db, orgId) {
  const { rows: [{ n }] } = await db.query(
    'SELECT count(*)::int AS n FROM provider_signals WHERE org_id = $1 AND ended_at IS NULL AND until > now()', [orgId])
  if (n >= MAX_ACTIVE) throw conflict(L('Ya hay {n} señales activas: termina alguna primero.', { n }))
}

// ── The gateways' own, by latency (migration 079) ──────────────────────────

const LAT_ID_RE = /^lat-[0-9a-f]{8}-[0-9]{1,9}$/
const EXT_ID_RE = /^ext-[^|;\s]{1,48}$/
const CONFIG_RE = /^[A-Za-z0-9_-]{1,100}$/
const HOST_RE = /^[A-Za-z0-9._-]{1,128}$/
const MAX_REPORTED = 20

/**
 * X-Stratum-Signals (gateways 1.4): a replica's own signals in force, as
 * `host=<host>;s=<id>|<config>|<model>|<state>|<until unix>|<reason>|<source>`:
 * by latency (lat-…, avoid, two hours at most) or from the outside source
 * it was given (ext-…, avoid or out, a day at most; migration 080). What
 * does not read as one is left out; [] when nothing does. `now` is for tests.
 */
export function parseReported(header, now = new Date()) {
  if (typeof header !== 'string' || !header || header.length > 8192) return { host: null, signals: [] }
  let host = null
  const signals = []
  for (const part of header.split(';')) {
    const eq = part.indexOf('=')
    if (eq < 0) continue
    const k = part.slice(0, eq).trim()
    const v = part.slice(eq + 1).trim()
    if (k === 'host') {
      if (HOST_RE.test(v)) host = v
      continue
    }
    if (k !== 's' || signals.length >= MAX_REPORTED) continue
    const [id, config, model, state, until, reason = '', source = 'latency'] = v.split('|')
    const at = Number(until) * 1000
    const external = source === 'external'
    const ok = external
      ? EXT_ID_RE.test(id ?? '') && STATES.includes(state) && at <= now.getTime() + 24 * 3600_000
      : source === 'latency' && LAT_ID_RE.test(id ?? '') && state === 'avoid' && at <= now.getTime() + 2 * 3600_000
    if (!ok || !CONFIG_RE.test(config ?? '') || (model && !MODEL_RE.test(model)) || !Number.isFinite(at) || at <= now.getTime()) continue
    signals.push({ id, config, model: model || null, state, source, until: new Date(at), reason: reason.slice(0, 200) || source })
  }
  return { host, signals }
}

/**
 * Keeps a replica's signals: a new one is inserted, one seen before gets its
 * later end, and one it no longer reports ends now (the replica dropped
 * it: its source cleared it). Only of configs of the instance's
 * organization. Called on every sync, with or without the header.
 */
export async function recordReported(db, instance, header) {
  const { host, signals } = parseReported(header ?? '')
  const ids = []
  for (const s of signals) {
    // An outside source's id is per replica: two replicas report the same signal.
    const key = s.source === 'external' ? `ext-${createHash('sha256').update(`${s.id}@${instance.id}`).digest('hex').slice(0, 40)}` : s.id
    ids.push(key)
    await db.query(
      `INSERT INTO provider_signals (org_id, provider_config_id, model, state, reason, source, until, instance_id, host, external_id)
       SELECT $1, pc.id, $3, $4, $5, $10, $6, $7, $8, $9
         FROM provider_configs pc WHERE pc.id = $2 AND pc.org_id = $1
       ON CONFLICT (org_id, external_id) WHERE external_id IS NOT NULL
       DO UPDATE SET until = GREATEST(provider_signals.until, EXCLUDED.until), reason = EXCLUDED.reason, state = EXCLUDED.state,
                     -- Back after it ended: a new start, which Alertas tells (migration 083).
                     starts_at = CASE WHEN provider_signals.ended_at IS NOT NULL THEN now() ELSE provider_signals.starts_at END,
                     ended_at = NULL, ended_by = NULL`,
      [instance.org_id, s.config, s.model, s.state, s.reason, s.until, instance.id, host, key, s.source])
  }
  await db.query(
    `UPDATE provider_signals SET ended_at = now(), ended_by = 'gateway'
      WHERE org_id = $1 AND instance_id = $2 AND source IN ('latency', 'external')
        AND ended_at IS NULL AND until > now() AND NOT (external_id = ANY($3::text[]))`,
    [instance.org_id, instance.id, ids])
}
