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

import { badRequest, conflict, notFound } from './route.js'
import { L } from './i18n.js'

export const STATES = ['avoid', 'out']
export const MAX_MINUTES = 30 * 24 * 60 // a month at most: a longer one is a configuration, not a signal
export const MAX_ACTIVE = 100
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,199}$/

export const SIGNAL_COLUMNS = `s.id, s.provider_config_id, pc.display_name AS config_name, pc.provider, s.model, s.state, s.reason,
  s.source, s.starts_at, s.until, s.created_by, s.ended_at, s.ended_by,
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
