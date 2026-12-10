/**
 * lib/webhook-destinations.js — what a webhook's request looks like when
 * the subscription is not a plain signed webhook (migration 058,
 * docs/console/webhooks.md#destinations).
 *
 *   pagerduty  Events API v2: trigger, and resolve when the event says it
 *              is over (a gateway back, a default model working again).
 *              The routing key is the subscription's secret.
 *   opsgenie   Alert API: create, and close by alias. The API key is the
 *              secret. It keeps working after Opsgenie moves to Jira
 *              Service Management (Atlassian keeps the alert API).
 *   teams      A Workflows webhook ("When a Teams webhook request is
 *              received"): an Adaptive Card. The workflow's URL, with its
 *              sig=, is the secret.
 *
 * Each event is told in words in the organization's language, with a key
 * that groups what belongs together (the same gateway, the same policy) so
 * the paging tool updates one incident instead of opening one per event.
 */
import { L, M, tr } from './i18n.js'

export const FORMATS = ['standard', 'pagerduty', 'opsgenie', 'teams']
export const FORMAT_LABEL = tr({
  standard: M('Webhook firmado (Standard Webhooks)'),
  pagerduty: 'PagerDuty',
  opsgenie: M('Opsgenie o Jira Service Management'),
  teams: 'Microsoft Teams (Workflows)',
})
export const REGIONS = ['us', 'eu']
export const PAGING = new Set(['pagerduty', 'opsgenie'])

const ENDPOINT = {
  pagerduty: { us: 'https://events.pagerduty.com/v2/enqueue', eu: 'https://events.eu.pagerduty.com/v2/enqueue' },
  opsgenie: { us: 'https://api.opsgenie.com/v2/alerts', eu: 'https://api.eu.opsgenie.com/v2/alerts' },
}
export const endpoint = (format, region = 'us') => ENDPOINT[format]?.[region] ?? null

// What is not for a paging tool or a channel: one request per audit entry
// is a SIEM's job; people created, waiting or deactivated are not incidents.
const NOT_FOR = {
  pagerduty: new Set(['stratum.audit.entry', 'stratum.user.created', 'stratum.user.pending', 'stratum.user.deactivated']),
  opsgenie: new Set(['stratum.audit.entry', 'stratum.user.created', 'stratum.user.pending', 'stratum.user.deactivated']),
  teams: new Set(['stratum.audit.entry']),
}
export const eventAllowed = (format, type) => !NOT_FOR[format]?.has(type)

// A paging tool closes what an event opened only if it gets both.
export const PAIRS = {
  'stratum.gateway.unhealthy': 'stratum.gateway.recovered',
  'stratum.default_model.degraded': 'stratum.default_model.recovered',
}

/** A key a person types (PagerDuty's routing key, Opsgenie's API key). */
export const KEY_RE = /^[A-Za-z0-9_-]{20,100}$/

/** A Teams workflow URL without its credential, to show it. */
export function redactUrl(raw) {
  try {
    const u = new URL(raw)
    for (const k of ['sig', 'code']) if (u.searchParams.has(k)) u.searchParams.set(k, '***')
    return u.toString()
  } catch {
    return ''
  }
}

// ── The event, in words ───────────────────────────────────────────────────

const money = (n) => `US$ ${Number(n).toFixed(2)}`
const count = (n, locale) => Number(n).toLocaleString(locale === 'en' ? 'en-US' : 'es-UY')
const month = (iso) => String(iso ?? '').slice(0, 7)

const REASON = tr({
  no_policy: M('sin política'),
  team_disabled: M('equipo desactivado'),
  provider_not_allowed: M('proveedor no permitido'),
  model_not_allowed: M('modelo no permitido'),
  sensitive_data_detected: M('datos sensibles'),
  agent_model_mismatch: M('modelo distinto al del agente'),
  model_disabled: M('modelo apagado'),
  guardrail_blocked: M('bloqueado por un guardrail'),
  guardrail_blocked_output: M('respuesta retenida por un guardrail'),
})

/**
 * { title, severity: critical|error|warning|info, key, resolve, facts:
 * [[name, value]], path } for an event. `key` groups events of the same
 * thing; `resolve` says the thing is over.
 */
export function describe(event, { locale = 'es' } = {}) {
  const d = event.data ?? {}
  const who = d.team ? L('El equipo {team}', { team: d.team }) : L('La organización')
  const what = (kind) => (kind === 'budget' ? L('presupuesto del mes') : L('cuota de tokens del mes'))
  const amount = (n, unit) => (unit === 'usd' ? money(n) : L('{n} tokens', { n: count(n, locale) }))
  switch (event.type) {
    case 'stratum.alert.triggered':
      return {
        title: L('{who} llegó al {pct} % de su {what}', { who, pct: d.pct, what: what(d.alert_type) }),
        severity: 'warning',
        key: `alert:${d.alert_id}:${d.threshold_pct}:${month(event.time)}`,
        facts: [[L('Usado'), amount(d.used, d.unit)], [L('Límite'), amount(d.limit, d.unit)], [L('Umbral'), `${d.threshold_pct} %`]],
        path: '/teams',
      }
    case 'stratum.limit.exhausted':
      return {
        title: L('{who} agotó su {what}: los gateways rechazan sus pedidos hasta el mes que viene', { who, what: what(d.limit) }),
        severity: 'error',
        key: `limit:${d.team_id ?? 'organization'}:${d.limit}:${d.month}`,
        facts: [[L('Mes'), d.month], [L('Primer pedido rechazado'), d.first_refused_at]],
        path: '/teams',
      }
    case 'stratum.policy.violation': {
      const top = (d.refusals ?? []).slice(0, 5)
      return {
        title: L('{n} pedidos rechazados por la política en el último minuto', { n: count(d.total, locale) }),
        severity: 'warning',
        // One incident an hour, which each minute adds to.
        key: `policy-violation:${String(d.until ?? event.time).slice(0, 13)}`,
        facts: top.map(r => [`${r.team ?? L('Sin equipo')} · ${REASON[r.reason] ?? r.reason}`, count(r.count, locale)]),
        path: '/logs',
      }
    }
    case 'stratum.default_model.degraded':
      return {
        title: L('El modelo predeterminado de la política {policy} ({model}) no funciona como está configurado', { policy: d.policy, model: d.default_model }),
        severity: d.state === 'unusable' ? 'critical' : 'error',
        key: `default-model:${d.policy_id}`,
        facts: d.detail ? [[L('Qué pasa'), d.detail]] : [],
        path: '/policy',
      }
    case 'stratum.default_model.recovered':
      return {
        title: L('El modelo predeterminado de la política {policy} volvió a funcionar', { policy: d.policy }),
        severity: 'info', key: `default-model:${d.policy_id}`, resolve: true, facts: [], path: '/policy',
      }
    case 'stratum.model.retiring':
      return {
        title: L('{model} se retira en {days} días ({date})', { model: d.name ?? `${d.provider}/${d.model_id}`, days: d.days, date: d.deprecated_on }),
        severity: d.stage === 'week' ? 'warning' : 'info',
        key: `retiring:${d.provider}/${d.model_id}:${d.stage}`,
        facts: [[L('Políticas'), (d.policies ?? []).join(', ') || '—'], [L('Equipos'), (d.teams ?? []).join(', ') || '—']],
        path: '/models',
      }
    case 'stratum.gateway.unhealthy':
      return {
        title: L('El gateway {name} lleva más de 10 minutos sin sincronizar con la consola', { name: d.name }),
        severity: 'critical', key: `gateway:${d.gateway_id}`,
        facts: [[L('Última vez'), d.last_seen_at]], path: '/gateways',
      }
    case 'stratum.gateway.recovered':
      return {
        title: L('El gateway {name} volvió a sincronizar', { name: d.name }),
        severity: 'info', key: `gateway:${d.gateway_id}`, resolve: true, facts: [], path: '/gateways',
      }
    case 'stratum.user.created':
      return { title: L('Se dio de alta a {email}', { email: d.email ?? d.user_id }), severity: 'info', key: null, facts: [[L('Por'), d.by]], path: '/users' }
    case 'stratum.user.pending':
      return { title: L('{email} entró con SSO y espera aprobación', { email: d.email ?? d.user_id }), severity: 'info', key: null, facts: [], path: '/users' }
    case 'stratum.user.deactivated':
      return { title: L('Se desactivó a {email}', { email: d.email ?? d.user_id }), severity: 'info', key: null, facts: [[L('Por'), d.by]], path: '/users' }
    case 'stratum.audit.entry':
      return { title: L('Auditoría: {action} por {actor}', { action: d.action, actor: d.actor ?? '—' }), severity: 'info', key: null, facts: [], path: '/audit' }
    case 'stratum.webhook.test':
      return {
        title: L('Prueba de Stratum: este destino recibe los eventos de la organización'),
        severity: 'info', key: `test:${event.id}`, facts: [], path: '/webhooks',
      }
    default:
      return { title: event.type, severity: 'info', key: null, facts: [], path: '/audit' }
  }
}

// ── The request ───────────────────────────────────────────────────────────

const clip = (s, n) => (String(s).length > n ? `${String(s).slice(0, n - 1)}…` : String(s))
const PRIORITY = { critical: 'P1', error: 'P2', warning: 'P3', info: 'P5' }
const COLOR = { critical: 'Attention', error: 'Attention', warning: 'Warning', info: 'Default' }

/** Opsgenie's details: a map of strings. */
function details(data) {
  const out = {}
  for (const [k, v] of Object.entries(data ?? {}).slice(0, 30)) {
    if (v === null || v === undefined) continue
    out[k] = clip(typeof v === 'object' ? JSON.stringify(v) : v, 1000)
  }
  return out
}

/**
 * The request for an event: { url, headers, body (a string) }. `secret` is
 * the subscription's, decrypted; `org` its organization's name.
 */
export function render(format, event, { secret, region = 'us', org = '', consoleUrl = null, locale = 'es' }) {
  const t = describe(event, { locale })
  const link = consoleUrl ? `${consoleUrl}${t.path}` : null
  const title = `Stratum${org ? ` · ${org}` : ''}: ${t.title}`
  const json = { 'content-type': 'application/json', 'user-agent': 'Stratum-Webhooks/1.0' }

  if (format === 'pagerduty') {
    const key = clip(t.key ?? event.id, 255)
    const body = t.resolve
      ? { routing_key: secret, event_action: 'resolve', dedup_key: key }
      : {
        routing_key: secret,
        event_action: 'trigger',
        dedup_key: key,
        payload: {
          summary: clip(title, 1024),
          source: clip(`stratum${org ? `:${org}` : ''}`, 255),
          severity: t.severity,
          timestamp: event.time,
          component: event.subject ?? undefined,
          group: org || undefined,
          class: event.type,
          custom_details: event.data,
        },
        client: 'Stratum',
        ...(link ? { client_url: link, links: [{ href: link, text: L('Abrir la consola') }] } : {}),
      }
    return { url: endpoint('pagerduty', region), headers: json, body: JSON.stringify(body) }
  }

  if (format === 'opsgenie') {
    const base = endpoint('opsgenie', region)
    const alias = clip(t.key ?? event.id, 512)
    const headers = { ...json, authorization: `GenieKey ${secret}` }
    if (t.resolve) {
      return {
        url: `${base}/${encodeURIComponent(alias)}/close?identifierType=alias`,
        headers,
        body: JSON.stringify({ source: 'Stratum', note: clip(t.title, 25000) }),
      }
    }
    const description = [t.title, ...t.facts.map(([k, v]) => `${k}: ${v}`), ...(link ? [link] : [])].join('\n')
    return {
      url: base,
      headers,
      body: JSON.stringify({
        message: clip(title, 130),
        alias,
        description: clip(description, 15000),
        details: details(event.data),
        entity: clip(event.subject ?? org ?? '', 512) || undefined,
        priority: PRIORITY[t.severity],
        source: 'Stratum',
        tags: ['stratum', event.type],
      }),
    }
  }

  if (format === 'teams') {
    const card = {
      $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
      type: 'AdaptiveCard',
      version: '1.2',
      msteams: { width: 'full' },
      body: [
        { type: 'TextBlock', text: `Stratum${org ? ` · ${org}` : ''}`, size: 'Small', isSubtle: true, wrap: true },
        { type: 'TextBlock', text: t.resolve ? `✓ ${t.title}` : t.title, weight: 'Bolder', size: 'Medium', wrap: true, color: t.resolve ? 'Good' : COLOR[t.severity] },
        ...(t.facts.length ? [{ type: 'FactSet', facts: t.facts.map(([title, value]) => ({ title: String(title), value: String(value ?? '—') })) }] : []),
      ],
      ...(link ? { actions: [{ type: 'Action.OpenUrl', title: L('Abrir la consola'), url: link }] } : {}),
    }
    return {
      url: secret,
      headers: json,
      body: JSON.stringify({
        type: 'message',
        attachments: [{ contentType: 'application/vnd.microsoft.card.adaptive', contentUrl: null, content: card }],
      }),
    }
  }
  throw new Error(`unknown format ${format}`)
}
