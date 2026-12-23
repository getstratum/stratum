'use client'

import { useState } from 'react'
import { formatCost, formatDateTime, formatMs, formatUs, nf } from '../lib/format'
import { useNarrow } from './useNarrow'
import { typeLabel } from '../lib/sensitive'
import { L, tr, M } from '../lib/i18n.js'
import PolicyVersion from './PolicyVersion'

function StatusBadge({ code }) {
  if (!code) return <span className="text-subtle text-xs">—</span>
  const ok = code >= 200 && code < 300
  return (
    <span className={`text-xs font-semibold px-2 py-0.5 rounded-full tabular
      ${ok ? 'bg-ok-light text-ok' : 'bg-err-light text-err'}`}>
      {code}
    </span>
  )
}

function ProviderBadge({ provider }) {
  return (
    <span className="text-xs text-default border border-border rounded px-2 py-0.5 whitespace-nowrap">
      {provider}
    </span>
  )
}

function TraceBar({ label, ms, total, color, text }) {
  const raw = total > 0 ? (ms / total) * 100 : 0
  const pct = total > 0 ? Math.max(2, Math.round(raw)) : 0
  // A sliver (the gateway's own time is often microseconds): not "2 %".
  const shown = raw > 0 && raw < 1 ? '< 1' : Math.round(raw)
  return (
    <div className="flex items-center gap-3">
      <div className="w-16 text-xs text-muted text-right flex-shrink-0">{label}</div>
      <div className="flex-1 h-1.5 bg-app rounded-full overflow-hidden">
        <div className={`h-full rounded-full ${color}`} style={{ width: `${pct}%` }} />
      </div>
      <div className="w-16 text-xs text-muted tabular text-right flex-shrink-0">{text ?? formatMs(ms)}</div>
      <div className="w-10 text-xs text-subtle tabular text-right flex-shrink-0">{shown} %</div>
    </div>
  )
}

// Labels that say something went differently from usual, for whoever reads
// the row (the gateway sets them; the application's own go as they came).
const NOTED_LABELS = tr({
  decision_skipped: M('Los servicios de decisión no contestaron a tiempo: el pedido siguió sin su decisión.'),
  tool_approved: M('Una persona aprobó esta llamada en el portal.'),
})

// What decided the request (migration 073): its policy at that version,
// whether it changed since, and the decision services' rules.
function Rules({ log }) {
  const [open, setOpen] = useState(false)
  const services = Array.isArray(log.decision_versions) ? log.decision_versions : []
  if (!log.policy_id && !services.length) return null
  const kept = log.policy_id && log.policy_version_at
  const changed = log.policy_current_version != null && log.policy_version != null && log.policy_current_version > log.policy_version
  const gone = log.policy_id && log.policy_current_version == null
  return (
    <span className="flex flex-wrap items-center gap-1.5 text-muted min-w-0" data-testid="request-rules"
          title={log.config_version ? L('Configuración del gateway: versión {config_version}.', { config_version: log.config_version }) : undefined}>
      {log.policy_id && (
        <>
          {L('Política')} <span className="text-strong">{log.policy_name ?? '—'}</span>
          {kept && <span>{L('del {at}', { at: formatDateTime(log.policy_version_at) })}</span>}
          {changed && <span className="rounded px-1.5 py-0.5 bg-warn-light text-warn" data-testid="policy-changed">{L('cambió después')}</span>}
          {gone && <span className="rounded px-1.5 py-0.5 bg-warn-light text-warn">{L('borrada después')}</span>}
          {kept && (
            <button type="button" onClick={e => { e.stopPropagation(); setOpen(true) }}
                    className="text-accent-text hover:underline">{L('Ver reglas')}</button>
          )}
        </>
      )}
      {services.length > 0 && (
        <span title={L('La versión de sus reglas que dijo cada servicio de decisión.')}>
          {log.policy_id && ' · '}{L('Servicios de decisión')}{' '}
          {services.map(v => <code key={v} className="font-mono rounded px-1.5 py-0.5 bg-app text-default mr-1">{v}</code>)}
        </span>
      )}
      {open && <PolicyVersion policyId={log.policy_id} version={log.policy_version} onClose={() => setOpen(false)} />}
    </span>
  )
}

function RequestFacts({ log }) {
  const labels = Array.isArray(log.labels) ? log.labels : []
  const secs = log.audio_seconds != null ? Math.round(parseFloat(log.audio_seconds)) : 0
  const sensitive = Array.isArray(log.pii_types) ? log.pii_types : []
  const cacheW = Number(log.tokens_cache_write ?? 0)
  const cacheR = Number(log.tokens_cache_read ?? 0)
  const origin = log.client_ip || log.user_agent
  const rules = log.policy_id || log.decision_versions?.length
  if (!log.error_message && !labels.length && !log.images && !secs && !sensitive.length && !cacheW && !cacheR && !origin && !log.gateway_name && !rules) return null
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs mb-3" data-testid="request-facts">
      {log.error_message && (
        <span className="text-muted">
          {L('Motivo')} <code className="font-mono text-strong">{log.error_message}</code>
        </span>
      )}
      {origin && (
        <span className="text-muted min-w-0 break-all" data-testid="request-origin"
              title={L('De dónde vino el pedido: la dirección del cliente y el programa que dijo ser (User-Agent), según el gateway.')}>
          {L('Origen')} {log.client_ip && <code className="font-mono text-strong">{log.client_ip}</code>}
          {log.client_ip && log.user_agent && ' · '}
          {log.user_agent && <span className="text-strong">{log.user_agent}</span>}
        </span>
      )}
      {log.provider_config_id && (
        <span className="text-muted" data-testid="request-provider-config" title={L('La configuración del proveedor que respondió (Proveedores), con su nombre de hoy.')}>
          {L('Configuración')} <span className="text-strong">{log.provider_config_name ?? L('borrada')}</span>
        </span>
      )}
      {log.gateway_name && (
        <span className="text-muted" data-testid="request-gateway" title={L('El gateway que lo atendió, y su grupo de hoy.')}>
          {L('Gateway')} <span className="text-strong">{log.gateway_name}</span>
          {log.gateway_group_name && <> · <span className="text-strong">{log.gateway_group_name}</span></>}
        </span>
      )}
      <Rules log={log} />
      {(cacheW > 0 || cacheR > 0) && (
        <span className="text-muted" data-testid="request-cache"
              title={L('Parte de la entrada que el proveedor guardó o leyó de su caché de prompts; cada parte se cobra a su precio (Modelos).')}>
          {L('De la entrada, caché:')} <span className="text-strong tabular">{nf(cacheW)}</span> {L('escritos ·')} <span className="text-strong tabular">{nf(cacheR)}</span> {L('leídos')}
        </span>
      )}
      {log.images > 0 && <span className="text-muted">{L('Imágenes')} <span className="text-strong tabular">{log.images}</span></span>}
      {secs > 0 && (
        <span className="text-muted">{L('Audio')} <span className="text-strong tabular">{Math.floor(secs / 60)}:{String(secs % 60).padStart(2, '0')}</span></span>
      )}
      {sensitive.length > 0 && (
        <span className="flex flex-wrap items-center gap-1.5 text-muted" data-testid="request-sensitive"
              title={L('Lo que la política de PII y DLP encontró en el pedido: según la política, quedó registrado, se ocultó o frenó el pedido.')}>
          {L('Datos sensibles')}
          {sensitive.map(t => <span key={t} className="rounded px-1.5 py-0.5 bg-warn-light text-warn">{typeLabel(t)}</span>)}
        </span>
      )}
      {labels.length > 0 && (
        <span className="flex flex-wrap items-center gap-1.5 text-muted">
          {L('Etiquetas')}
          {labels.map(l => (
            <span key={l} title={NOTED_LABELS[l]}
                  className={`font-mono rounded px-1.5 py-0.5 ${l === 'decision_skipped' ? 'bg-warn-light text-warn' : 'bg-app text-default'}`}>
              {l}
            </span>
          ))}
        </span>
      )}
    </div>
  )
}

// What the gateway itself added (migration 075, gateways 1.4), next to the
// provider's time; the rest is decision services, guardrails, the network
// and the stream.
function Overhead({ log }) {
  const total = log.latency_ms ?? 0
  const own = log.overhead_us / 1000
  const provider = log.provider_ms ?? 0
  const other = Math.max(0, total - provider - own)
  return (
    <div className="max-w-lg space-y-2.5" data-testid="request-overhead">
      <div className="text-xs text-muted mb-3">
        {L('Stratum')} <span className="font-semibold text-strong tabular">{formatUs(log.overhead_us)}</span>
        {' · '}{L('proveedor')} <span className="tabular">{formatMs(provider)}</span>
        {' · '}{L('total')} <span className="tabular">{formatMs(total)}</span>
      </div>
      <TraceBar label={L('Stratum')}   ms={own}      total={total} color="bg-accent-text" text={formatUs(log.overhead_us)} />
      <TraceBar label={L('Proveedor')} ms={provider} total={total} color="bg-accent-text/30" />
      {other > 2 && <TraceBar label={L('Otro')} ms={other} total={total} color="bg-border" />}
      <p className="text-xs text-subtle">{L('Stratum: lo que tardó el gateway en revisar el pedido y pasar la respuesta. No cuenta el proveedor, los servicios de decisión, los guardrails ni la red.')}</p>
    </div>
  )
}

function TraceBody({ log }) {
  if (log.overhead_us != null) {
    return (
      <>
        <RequestFacts log={log} />
        <Overhead log={log} />
      </>
    )
  }
  const auth     = log.auth_ms     ?? 0
  const policy   = log.policy_ms   ?? 0
  const provider = log.provider_ms ?? 0
  const total    = log.latency_ms  ?? 0
  const other    = Math.max(0, total - auth - policy - provider)
  const hasTrace = auth > 0 || policy > 0 || provider > 0

  return (
    <>
        <RequestFacts log={log} />
        {hasTrace ? (
          <div className="max-w-lg space-y-2.5">
            <div className="text-xs text-muted mb-3">
              {L('Traza')} <span className="font-mono text-subtle">{log.trace_id?.slice(0, 8) ?? '—'}</span>
              {' · '}{L('total')} <span className="font-semibold text-strong tabular">{formatMs(total)}</span>
            </div>
            <TraceBar label={L('Auth')}     ms={auth}     total={total} color="bg-accent-text" />
            <TraceBar label={L('Política')}   ms={policy}   total={total} color="bg-accent-text/60" />
            <TraceBar label={L('Proveedor')} ms={provider} total={total} color="bg-accent-text/30" />
            {other > 2 && <TraceBar label={L('Otro')} ms={other} total={total} color="bg-border" />}
          </div>
        ) : (
          <div className="text-xs text-subtle">
            {L('Este pedido no tiene los tiempos por etapa.')}
          </div>
        )}
    </>
  )
}

function TraceDetail({ log }) {
  return (
    <tr className="bg-raised">
      <td colSpan={11} className="px-6 py-4 border-t border-border">
        <TraceBody log={log} />
      </td>
    </tr>
  )
}

function Who({ log }) {
  if (!log.agent_name) return <span className="text-muted" title={L('Persona')}>{log.user_email ?? L('persona')}</span>
  if (!log.user_email) return <span className="text-default" title={L('Agente')}>{log.agent_name}</span>
  return (
    <span title={L('El agente {agent_name}, en nombre de {user_email}', { agent_name: log.agent_name, user_email: log.user_email })}>
      <span className="text-default">{log.agent_name}</span>
      <span className="text-muted">{' '}{L('· por {user_email}', { user_email: log.user_email })}</span>
    </span>
  )
}

function Cost({ log }) {
  return log.cost_usd == null
    ? <span className="text-muted" title={L('El modelo no tiene precio: asigna uno en Modelos para que cuente.')}>{L('Sin precio')}</span>
    : formatCost(log.cost_usd)
}

// On a phone: one card per request, the same facts; a tap opens its trace.
function RequestCards({ logs, expanded, setExpanded }) {
  return (
    <ul className="bg-card border border-border rounded-card divide-y divide-border">
      {logs.map(log => {
        const isOpen = expanded === log.id
        return (
          <li key={log.id}>
            <button type="button" onClick={() => setExpanded(isOpen ? null : log.id)} aria-expanded={isOpen}
                    className="w-full text-left px-4 py-3 flex flex-col gap-1.5 hover:bg-raised">
              <span className="flex items-center justify-between gap-2">
                <span className="text-xs text-muted tabular">{isOpen ? '▾' : '▸'} {formatDateTime(log.created_at, { seconds: true })}</span>
                <StatusBadge code={log.status_code} />
              </span>
              <span className="flex items-center gap-2 min-w-0">
                <ProviderBadge provider={log.provider} />
                <span className="font-mono text-xs text-default truncate">{log.model_id}</span>
              </span>
              <span className="text-xs truncate"><Who log={log} />{log.team_name ? <span className="text-subtle"> · {log.team_name}</span> : null}</span>
              <span className="flex flex-wrap gap-x-3 text-xs text-muted tabular">
                <span>{L('{tokens_input} ent. · {tokens_output} sal.', { tokens_input: nf(log.tokens_input), tokens_output: nf(log.tokens_output) })}</span>
                <span className="text-strong"><Cost log={log} /></span>
                {log.latency_ms ? <span className={log.latency_ms > 3000 ? 'text-warn font-semibold' : ''}>{formatMs(log.latency_ms)}</span> : null}
              </span>
            </button>
            {isOpen && <div className="bg-raised px-4 py-3 border-t border-border"><TraceBody log={log} /></div>}
          </li>
        )
      })}
    </ul>
  )
}

export default function RequestsLog({ logs }) {
  const [expanded, setExpanded] = useState(null)
  const narrow = useNarrow()

  if (!logs?.length) {
    return (
      <div className="bg-card border border-border rounded-card px-5 py-10 text-center text-muted text-sm">
        {L('Todavía no hay requests. Cuando un cliente llame al gateway, aparecen aquí.')}
      </div>
    )
  }

  if (narrow) return <RequestCards logs={logs} expanded={expanded} setExpanded={setExpanded} />

  return (
    <div className="relative bg-card border border-border rounded-card overflow-x-auto" tabIndex={0} role="region" aria-label={L('Requests')}>
      <table className="w-full min-w-[640px] text-sm">
        <thead>
          <tr className="text-xs text-muted uppercase tracking-wider bg-raised border-b border-border">
            <th className="px-4 py-3 text-left w-6" />
            <th className="px-4 py-3 text-left font-semibold">{L('Fecha')}</th>
            <th className="px-4 py-3 text-left font-semibold">{L('Proveedor')}</th>
            <th className="px-4 py-3 text-left font-semibold">{L('Modelo')}</th>
            <th className="px-4 py-3 text-left font-semibold">{L('Equipo')}</th>
            <th className="px-4 py-3 text-left font-semibold">{L('Quién')}</th>
            <th className="px-4 py-3 text-right font-semibold">{L('Ent.')}</th>
            <th className="px-4 py-3 text-right font-semibold">{L('Sal.')}</th>
            <th className="px-4 py-3 text-right font-semibold">{L('Costo')}</th>
            <th className="px-4 py-3 text-right font-semibold">{L('Latencia')}</th>
            <th className="px-4 py-3 text-center font-semibold">{L('Estado')}</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {logs.map(log => {
            const isOpen = expanded === log.id
            return [
              <tr
                key={log.id}
                className="hover:bg-raised cursor-pointer transition-colors"
                onClick={() => setExpanded(isOpen ? null : log.id)}
              >
                <td className="px-4 py-3.5 text-muted text-xs select-none">
                  {isOpen ? '▾' : '▸'}
                </td>
                <td className="px-4 py-3.5 text-xs text-muted tabular whitespace-nowrap">
                  {formatDateTime(log.created_at, { seconds: true })}
                </td>
                <td className="px-4 py-3.5">
                  <ProviderBadge provider={log.provider} />
                </td>
                <td className="px-4 py-3.5 font-mono text-xs text-default whitespace-nowrap">{log.model_id}</td>
                <td className="px-4 py-3.5 text-xs text-muted">{log.team_name ?? '—'}</td>
                <td className="px-4 py-3.5 text-xs max-w-[220px] truncate">
                  <Who log={log} />
                </td>
                <td className="px-4 py-3.5 text-right text-xs text-muted tabular">{nf(log.tokens_input)}</td>
                <td className="px-4 py-3.5 text-right text-xs text-muted tabular">{nf(log.tokens_output)}</td>
                <td className="px-4 py-3.5 text-right text-xs text-strong tabular whitespace-nowrap">
                  <Cost log={log} />
                </td>
                <td className="px-4 py-3.5 text-right text-xs tabular whitespace-nowrap">
                  {log.latency_ms
                    ? <span className={log.latency_ms > 3000 ? 'text-warn font-semibold' : 'text-muted'}>{formatMs(log.latency_ms)}</span>
                    : <span className="text-subtle">—</span>}
                </td>
                <td className="px-4 py-3.5 text-center">
                  <StatusBadge code={log.status_code} />
                </td>
              </tr>,
              isOpen && <TraceDetail key={`${log.id}-trace`} log={log} />,
            ]
          })}
        </tbody>
      </table>
    </div>
  )
}
