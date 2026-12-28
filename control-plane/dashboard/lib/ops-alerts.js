/**
 * lib/ops-alerts.js — alerts for what happens to providers and gateways
 * (migration 083), organization-wide:
 *
 *   provider_signal   — a provider signal started (ADR-0033): a
 *                       configuration, or one of its models, went to the end
 *                       of the routes or out of them, by hand, by latency or
 *                       from an outside source. Once per signal and start.
 *   gateway_capacity  — a gateway turns requests away, or takes more than
 *                       80 % of its capacity (migration 076). At most every
 *                       six hours per gateway and state.
 *
 * Only to the alerts of these types: nobody gets them unasked. Several
 * replicas claim each notice in ops_notices, so one sends it.
 */

import { alertConfig, deliver } from './alert-delivery.js'
import { summarizeResources } from './gateway-resources.js'
import { L } from './i18n.js'
import { recipientLocale, withLocale } from './locale-server.js'

export const OPS_TYPES = ['provider_signal', 'gateway_capacity']

// A signal older than this when first seen is not news: an alert set up
// today does not tell about last week's.
const SIGNAL_NEWS_MIN = 60
// The share of its capacity above which a gateway is told about (the chart's
// StratumGatewayNearCapacity uses the same).
export const NEAR_SHARE = 0.8
const CAPACITY_EVERY_H = 6

const STATE = { avoid: () => L('al final de las rutas'), out: () => L('fuera de las rutas') }
const SOURCE = { manual: () => L('a mano'), latency: () => L('por latencia'), external: () => L('desde la fuente externa') }

/** The signals that started recently and are still in force. */
async function newSignals(db, orgId) {
  const { rows } = await db.query(`
    SELECT s.id::text, s.state, s.reason, s.source, s.model, s.host, s.until, s.starts_at, s.created_by,
           pc.provider, COALESCE(NULLIF(pc.display_name, ''), pc.provider) AS config_name
      FROM provider_signals s
      JOIN provider_configs pc ON pc.id = s.provider_config_id AND pc.org_id = s.org_id
     WHERE s.org_id = $1 AND s.ended_at IS NULL AND s.until > now()
       AND s.starts_at > now() - make_interval(mins => $2)
     ORDER BY s.starts_at`, [orgId, SIGNAL_NEWS_MIN])
  return rows
}

/** Gateways turning requests away or above NEAR_SHARE of their capacity. */
async function busyGateways(db, orgId) {
  const { rows } = await db.query(`
    SELECT i.id::text, i.name, g.name AS group_name, i.gateway_resources
      FROM data_plane_instances i
      LEFT JOIN gateway_groups g ON g.id = i.gateway_group_id
     WHERE i.org_id = $1 AND NOT i.disabled AND i.last_seen_at > now() - interval '15 minutes'`, [orgId])
  const out = []
  for (const r of rows) {
    const res = summarizeResources(r.gateway_resources)
    if (!res) continue
    const state = res.turned_away > 0 ? 'turning_away'
      : res.capacity_rps > 0 && res.rps > res.capacity_rps * NEAR_SHARE ? 'near_capacity'
      : null
    if (state) out.push({ id: r.id, name: r.name, group: r.group_name, ...res, state })
  }
  return out
}

export function signalMessage(orgName, s, { consoleUrl = null } = {}) {
  const target = s.model ? `${s.config_name} · ${s.model}` : s.config_name
  const subject = L('[Stratum] {target}: {state}', { target, state: STATE[s.state]?.() ?? s.state })
  const lines = [
    L('Una señal de proveedor de {orgName} lleva {target} {state}, {source}.', { orgName, target, state: STATE[s.state]?.() ?? s.state, source: SOURCE[s.source]?.() ?? s.source }),
    L('Motivo: {reason}', { reason: s.reason }),
    L('Hasta: {until} (UTC).', { until: new Date(s.until).toISOString().slice(0, 16).replace('T', ' ') }),
  ]
  if (s.host) lines.push(L('Gateway que la aplica: {host}.', { host: s.host }))
  lines.push(s.state === 'out'
    ? L('Las rutas usan sus otros modelos; si todos quedan fuera, la ruta sigue en su orden.')
    : L('Las conversaciones nuevas van primero a los otros modelos de cada ruta.'))
  if (consoleUrl) lines.push(L('Proveedores: {url}', { url: `${consoleUrl}/providers` }))
  return { subject, text: lines.join('\n') }
}

export function capacityMessage(orgName, g, { consoleUrl = null } = {}) {
  const pct = g.capacity_rps > 0 ? Math.round((g.rps / g.capacity_rps) * 100) : null
  const subject = g.state === 'turning_away'
    ? L('[Stratum] El gateway {name} está rechazando pedidos', { name: g.name })
    : L('[Stratum] El gateway {name} está al {pct} % de su capacidad', { name: g.name, pct })
  const lines = [
    g.state === 'turning_away'
      ? L('El gateway {name} de {orgName} rechazó {n} pedidos por capacidad en el último minuto.', { name: g.name, orgName, n: g.turned_away })
      : L('El gateway {name} de {orgName} atiende {rps} pedidos por segundo, el {pct} % de su capacidad ({capacity}).', { name: g.name, orgName, rps: g.rps, pct, capacity: g.capacity_rps }),
    L('Réplicas: {replicas}, con {cpus} CPU en total.', { replicas: g.replicas, cpus: g.cpus_total }),
  ]
  if (g.group) lines.push(L('Grupo: {group}.', { group: g.group }))
  lines.push(L('Más réplicas, o más CPU por réplica, le dan más capacidad. No vuelve a avisar por este gateway en {hours} horas.', { hours: CAPACITY_EVERY_H }))
  if (consoleUrl) lines.push(L('Gateways: {url}', { url: `${consoleUrl}/gateways` }))
  return { subject, text: lines.join('\n') }
}

async function claim(db, orgId, kind, key) {
  const { rowCount } = await db.query(`
    INSERT INTO ops_notices (org_id, kind, key) VALUES ($1, $2, $3)
    ON CONFLICT (org_id, kind, key) DO NOTHING`, [orgId, kind, key])
  return rowCount === 1
}

/**
 * One round. Returns [{ orgId, kind, key, sent, errors }] for what it sent.
 */
export async function evaluateOps(db, { cfg = alertConfig(), deps = {}, log = console, now = new Date() } = {}) {
  const { rows: alerts } = await db.query(`
    SELECT a.id, a.org_id::text, a.alert_type, a.channel, a.destination, o.name AS org_name
      FROM alerts a JOIN organizations o ON o.id = a.org_id
     WHERE a.is_active AND a.alert_type = ANY($1::text[])
       AND o.status = 'active' AND o.delete_after IS NULL`, [OPS_TYPES])
  if (!alerts.length) return []
  const byOrg = new Map()
  for (const a of alerts) {
    if (!byOrg.has(a.org_id)) byOrg.set(a.org_id, { name: a.org_name, provider_signal: [], gateway_capacity: [] })
    byOrg.get(a.org_id)[a.alert_type].push(a)
  }
  const bucket = Math.floor(now.getTime() / (CAPACITY_EVERY_H * 3600_000))
  const results = []
  for (const [orgId, org] of byOrg) {
    const due = []
    if (org.provider_signal.length) {
      for (const s of await newSignals(db, orgId)) {
        const key = `${s.id}@${new Date(s.starts_at).getTime()}`
        if (await claim(db, orgId, 'provider_signal', key)) {
          due.push({ kind: 'provider_signal', key, message: () => signalMessage(org.name, s, { consoleUrl: cfg.consoleUrl }) })
        }
      }
    }
    if (org.gateway_capacity.length) {
      for (const g of await busyGateways(db, orgId)) {
        const key = `${g.id}:${g.state}:${bucket}`
        if (await claim(db, orgId, 'gateway_capacity', key)) {
          due.push({ kind: 'gateway_capacity', key, message: () => capacityMessage(org.name, g, { consoleUrl: cfg.consoleUrl }) })
        }
      }
    }
    for (const d of due) {
      const errors = []
      for (const a of org[d.kind]) {
        try {
          const message = withLocale(await recipientLocale(db, orgId, a.destination), d.message)
          await deliver(a, message, cfg, deps)
          await db.query('UPDATE alerts SET last_fired_at = now(), last_error = NULL, last_error_at = NULL WHERE id = $1', [a.id])
        } catch (err) {
          const reason = String(err?.message ?? err).slice(0, 300)
          errors.push(reason)
          await db.query('UPDATE alerts SET last_error = $2, last_error_at = now() WHERE id = $1', [a.id, reason])
        }
      }
      if (errors.length) log.error?.(`[ops-alerts] ${org.name} ${d.kind}: ${errors.length} of ${org[d.kind].length} not sent: ${errors[0]}`)
      results.push({ orgId, kind: d.kind, key: d.key, sent: org[d.kind].length - errors.length, errors })
    }
  }
  // Old claims: a signal's start or a six-hour window long gone.
  await db.query(`DELETE FROM ops_notices WHERE notified_at < now() - interval '30 days'`)
  return results
}
