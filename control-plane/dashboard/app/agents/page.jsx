'use client'

import Link from 'next/link'
import { useState, useEffect, useCallback } from 'react'
import Modal, { Field, Input, Select, Btn } from '../../components/Modal'
import { usePermissions } from '../../components/usePermissions'
import { formatCost, formatTokens } from '../../lib/format'
import { allowedBy } from '../../lib/catalog'
import { KINDS, KIND_LABELS } from '../../lib/model-kind'
import { L, intlLocale } from '../../lib/i18n.js'

// ─── Results: the agent's tasks (the gateway's ADR-0019) ─────────────────────
const OUTCOME = { resolved: 'Resuelta', escalated: 'Escalada', failed: 'Fallida' }
const OUTCOME_CLS = { resolved: 'text-ok', escalated: 'text-warn', failed: 'text-err' }

function duration(s) {
  if (s === null || s === undefined) return '—'
  if (s < 90) return `${s} s`
  if (s < 5400) return `${Math.round(s / 60)} min`
  return `${Math.round(s / 360) / 10} h`
}
const pct = (v) => (v === null || v === undefined ? '—' : `${v.toLocaleString(intlLocale())} %`)

function Results({ agent }) {
  const t = agent.tasks_30d
  const [open, setOpen] = useState(false)
  const [days, setDays] = useState(30)
  const [detail, setDetail] = useState(null)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!open) return
    let gone = false
    setError('')
    fetch(`/api/agents/${agent.id}/tasks?days=${days}`, { cache: 'no-store' })
      .then(r => (r.ok ? r.json() : Promise.reject(new Error())))
      .then(d => { if (!gone) setDetail(d) })
      .catch(() => { if (!gone) setError(L('No se pudieron cargar las tareas.')) })
    return () => { gone = true }
  }, [open, days, agent.id])

  if (!t) return null
  if (t.closed === 0 && t.open === 0) {
    return (
      <div className="px-5 py-3 border-t border-border text-xs text-muted" data-testid="agent-results">
        {L('Sin tareas informadas en 30 días. Para medir sus resultados, el agente nombra cada tarea con')}{' '}
        <code className="font-mono text-default">X-Stratum-Task</code> {L('y, al terminarla, dice cómo terminó con')}{' '}
        <code className="font-mono text-default">{L('POST /v1/stratum/tasks/<tarea>')}</code>.
      </div>
    )
  }
  const s = detail?.summary ?? t
  return (
    <div className="px-5 py-3 border-t border-border space-y-3" data-testid="agent-results">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="grid grid-cols-2 sm:grid-cols-6 gap-4 flex-1 min-w-0">
          <Metric label={L('Tareas ({v1} días)', { v1: open ? days : 30 })}>{s.closed.toLocaleString(intlLocale())}{s.open > 0 && <span className="text-muted">{' '}{L('· {open} abiertas', { open: s.open })}</span>}</Metric>
          <Metric label={L('Resueltas solo')}><span data-testid="resolution-rate">{pct(s.resolution_rate)}</span></Metric>
          <Metric label={L('Escaladas')}>{pct(s.escalation_rate)}</Metric>
          <Metric label={L('Fallidas')}>{s.failed.toLocaleString(intlLocale())}</Metric>
          <Metric label={L('Costo por tarea')}>{s.cost_per_task === null ? '—' : formatCost(s.cost_per_task)}{s.unpriced_requests > 0 && <span className="text-muted" title={L('Pedidos de modelos sin precio: no suman al costo')}> *</span>}</Metric>
          <Metric label={L('Duración media')}>{duration(s.avg_seconds)}</Metric>
        </div>
        <button type="button" onClick={() => setOpen(o => !o)} className="min-h-[36px] px-2.5 rounded-md text-[13px] text-accent-text hover:bg-accent-light">
          {open ? L('Ocultar tareas') : L('Ver tareas')}
        </button>
      </div>
      {open && (
        <div className="space-y-3 text-sm" data-testid="agent-tasks">
          <div className="flex gap-1">
            {[7, 30, 90].map(d => (
              <button key={d} type="button" onClick={() => setDays(d)}
                      className={`min-h-[32px] px-2.5 rounded-md text-xs border ${days === d ? 'border-accent-text text-accent-text bg-accent-light' : 'border-border text-muted'}`}>
                {L('{d} días', { d })}</button>
            ))}
          </div>
          {error && <p className="text-err text-xs">{error}</p>}
          {detail && (
            <>
              {detail.versions.some(v => v.version) && (
                <div className="overflow-x-auto" tabIndex={0} role="region" aria-label={L('Resultados por versión')}>
                  <div className="text-xs text-muted mb-1">{L('Por versión de sus instrucciones (')}<code className="font-mono">X-Stratum-Agent-Version</code>)</div>
                  <table className="text-xs min-w-[30rem] w-full" data-testid="agent-versions">
                    <thead className="text-muted text-left">
                      <tr><th className="font-normal py-1 pr-3">{L('Versión')}</th><th className="font-normal pr-3 text-right">{L('Tareas')}</th><th className="font-normal pr-3 text-right">{L('Resueltas solo')}</th><th className="font-normal pr-3 text-right">{L('Escaladas')}</th><th className="font-normal pr-3 text-right">{L('Costo por tarea')}</th><th className="font-normal">{L('Desde')}</th></tr>
                    </thead>
                    <tbody>
                      {detail.versions.map(v => (
                        <tr key={v.version ?? '-'} className="border-t border-border">
                          <td className="py-1 pr-3 font-mono text-default">{v.version ?? <span className="text-muted font-sans">{L('sin versión')}</span>}</td>
                          <td className="pr-3 text-right tabular">{v.closed}</td>
                          <td className="pr-3 text-right tabular">{pct(v.resolution_rate)}</td>
                          <td className="pr-3 text-right tabular">{pct(v.escalation_rate)}</td>
                          <td className="pr-3 text-right tabular">{v.cost_per_task === null ? '—' : formatCost(v.cost_per_task)}</td>
                          <td className="text-muted">{new Date(v.first_at).toLocaleDateString(intlLocale(), { day: 'numeric', month: 'short' })}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {detail.reasons.length > 0 && (
                <div>
                  <div className="text-xs text-muted mb-1">{L('Por qué no las resolvió solo')}</div>
                  <ul className="text-xs space-y-0.5">
                    {detail.reasons.map((r, i) => (
                      <li key={i}><span className={OUTCOME_CLS[r.outcome]}>{OUTCOME[r.outcome]}</span> · <code className="font-mono">{r.reason ?? L('sin motivo')}</code> · {r.count}</li>
                    ))}
                  </ul>
                </div>
              )}
              {detail.recent.length > 0 && (
                <div className="overflow-x-auto" tabIndex={0} role="region" aria-label={L('Tareas recientes')}>
                  <table className="text-xs min-w-[34rem] w-full">
                    <thead className="text-muted text-left">
                      <tr><th className="font-normal py-1 pr-3">{L('Tarea')}</th><th className="font-normal pr-3">{L('Cómo terminó')}</th><th className="font-normal pr-3">{L('Cuándo')}</th><th className="font-normal pr-3 text-right">{L('Pedidos')}</th><th className="font-normal pr-3 text-right">{L('Costo')}</th><th className="font-normal text-right">{L('Duración')}</th></tr>
                    </thead>
                    <tbody>
                      {detail.recent.map(r => (
                        <tr key={r.task} className="border-t border-border">
                          <td className="py-1 pr-3 font-mono text-default">{r.task}</td>
                          <td className={`pr-3 ${OUTCOME_CLS[r.outcome]}`}>{OUTCOME[r.outcome]}{r.reason ? <span className="text-muted"> · {r.reason}</span> : null}</td>
                          <td className="pr-3 text-muted">{new Date(r.ended_at).toLocaleString(intlLocale(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</td>
                          <td className="pr-3 text-right tabular">{r.requests}</td>
                          <td className="pr-3 text-right tabular">{r.cost_usd === null ? '—' : formatCost(r.cost_usd)}</td>
                          <td className="text-right tabular">{duration(r.seconds)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {detail.open.length > 0 && (
                <div className="text-xs text-muted">
                  {L('Sin cerrar:')} {detail.open.map(o => o.task).join(', ')}{L('. Si ya terminaron, el agente no está diciendo cómo.')}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  )
}

// ─── One-time key reveal ──────────────────────────────────────────────────────
function KeyReveal({ apiKey, onClose }) {
  const [copied, setCopied] = useState(false)
  async function copy() {
    try {
      await navigator.clipboard.writeText(apiKey)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch { /* the key stays selectable */ }
  }
  return (
    <Modal title={L('Key del agente generada')} onClose={onClose} width="max-w-md">
      <div className="space-y-4">
        <p className="text-sm text-muted">
          {L('Es la única vez que se muestra. Cópiala ahora y guárdala en un lugar seguro.')}
        </p>
        <div className="flex gap-2">
          <code data-testid="revealed-key" className="flex-1 bg-app border border-border rounded-md px-3 py-2 text-xs text-strong font-mono break-all select-all">
            {apiKey}
          </code>
          <button
            type="button"
            onClick={copy}
            className="flex-shrink-0 min-h-[40px] bg-card border border-border-strong rounded-md px-3 text-xs text-strong"
          >
            {copied ? L('Copiada') : L('Copiar')}
          </button>
        </div>
        <div className="bg-raised border border-border rounded-md p-3 text-xs text-muted space-y-1">
          <div>{L('En la configuración del agente:')}</div>
          <code className="text-default font-mono">Authorization: Bearer {apiKey.slice(0, 20)}…</code>
        </div>
        <Btn variant="secondary" onClick={onClose} className="w-full">
          {L('Ya la guardé, cerrar')}
        </Btn>
      </div>
    </Modal>
  )
}

// ─── Create / Edit modal ──────────────────────────────────────────────────────
const GENERAL = '00000000-0000-0000-0000-000000000000'

function AgentModal({ agent, teams, models, aliases = [], canDelegate, groups = [], onSave, onClose }) {
  const isEdit = !!agent
  // Gateway groups (ADR-0030): asked only when there is more than General,
  // and only of whoever manages gateways (groups comes empty otherwise).
  const pickGroup = groups.length > 1
  const [group, setGroup] = useState(agent?.gateway_group_id ?? GENERAL)
  const [form, setForm] = useState({
    name:            agent?.name             ?? '',
    description:     agent?.description      ?? '',
    teamId:          agent?.team_id          ?? '',
    defaultModel:    agent?.default_model    ?? '',
    defaultProvider: agent?.default_provider ?? '',
    delegates:       agent?.delegates        ?? false,
  })
  const [saving, setSaving] = useState(false)
  const [error,  setError]  = useState('')

  const set = (k, v) => setForm(f => ({ ...f, [k]: v }))

  async function submit() {
    if (!form.name.trim()) { setError(L('El nombre es obligatorio.')); return }
    if (!form.teamId) { setError(L('Elige un equipo: el agente trabaja bajo su política.')); return }
    setSaving(true); setError('')
    try {
      const res  = await fetch(
        isEdit ? `/api/agents/${agent.id}` : '/api/agents',
        {
          method:  isEdit ? 'PATCH' : 'POST',
          headers: { 'Content-Type': 'application/json' },
          body:    JSON.stringify({
              ...form,
              defaultModel:    form.defaultModel    || null,
              defaultProvider: form.defaultProvider || null,
              ...(pickGroup ? { gatewayGroupId: group === GENERAL ? null : group } : {}),
            }),
        }
      )
      const data = await res.json()
      if (!res.ok) { setError(data.message ?? data.error ?? L('No se pudo guardar.')); return }
      onSave(data)
    } catch { setError(L('No se pudo conectar con la consola.')) }
    finally { setSaving(false) }
  }

  // Only the models the selected team's policy allows.
  const selectedTeam    = teams.find(t => t.id === form.teamId)
  const availableModels = selectedTeam ? models.filter(m => allowedBy(selectedTeam, m)) : []
  // Routes (Modelos → Rutas) with at least one model the team's policy allows.
  const availableAliases = selectedTeam ? aliases.filter(a => a.targets.some(t => {
    const m = models.find(c => c.provider === t.provider && (c.model_id === t.model || (c.aliases ?? []).includes(t.model)))
    return allowedBy(selectedTeam, m ?? { provider: t.provider, model_id: t.model })
  })) : []
  const value = form.defaultModel ? `${form.defaultProvider}/${form.defaultModel}` : ''

  return (
    <Modal title={isEdit ? L('Editar agente') : L('Nuevo agente')} onClose={onClose}>
      <div className="space-y-4">
        <Field label={L('Nombre *')}>
          <Input
            placeholder={L('Ej.: bot de soporte')}
            value={form.name}
            onChange={e => set('name', e.target.value)}
            autoFocus
          />
        </Field>
        <Field label={L('Descripción')} hint={L('Qué hace este agente.')}>
          <Input
            placeholder={L('Responde tickets de soporte de primer nivel')}
            value={form.description}
            onChange={e => set('description', e.target.value)}
          />
        </Field>
        <Field label={L('Equipo')} hint={L('El agente usa la política del equipo.')}>
          <Select
            value={form.teamId}
            onChange={e => {
              // The new team's policy may allow other models.
              set('teamId', e.target.value)
              set('defaultModel', '')
              set('defaultProvider', '')
            }}
          >
            <option value="" disabled>{L('Elige un equipo')}</option>
            {teams.map(t => (
              <option key={t.id} value={t.id}>
                {t.name} {t.policy_name ? `· ${t.policy_name}` : ''}
              </option>
            ))}
          </Select>
        </Field>

        <Field
          label={L('Modelo fijo')}
          hint={L('Los gateways envían todos los pedidos del agente a este modelo, pida el que pida: cambiándolo aquí cambia para todas sus llamadas. Tiene que estar permitido por la política del equipo. Vacío: el agente elige.')}
        >
          <Select
            value={value}
            disabled={!form.teamId}
            onChange={e => {
              const [provider, ...rest] = e.target.value.split('/')
              set('defaultProvider', e.target.value ? provider : '')
              set('defaultModel',    e.target.value ? rest.join('/') : '')
            }}
          >
            <option value="">
              {!form.teamId ? L('Primero elige un equipo') : L('Ninguno: el agente elige')}
            </option>
            {availableAliases.length > 0 && (
              <optgroup label={L('Rutas')}>
                {availableAliases.map(a => (
                  <option key={a.name} value={`stratum/${a.name}`}>stratum/{a.name}{a.description ? ` · ${a.description}` : ''}</option>
                ))}
              </optgroup>
            )}
            {/* By kind, chat first (lib/model-kind.js): an agent may embed or transcribe too. */}
            {KINDS.map(k => {
              const ofKind = availableModels.filter(m => (m.kind ?? 'chat') === k)
              return ofKind.length > 0 && (
                <optgroup key={k} label={KIND_LABELS[k]}>
                  {ofKind.map(m => (
                    <option key={`${m.provider}/${m.model_id}`} value={`${m.provider}/${m.model_id}`}>
                      {m.display_name} · {m.provider}
                    </option>
                  ))}
                </optgroup>
              )
            })}
            {value && !availableModels.some(m => `${m.provider}/${m.model_id}` === value) &&
              !availableAliases.some(a => `stratum/${a.name}` === value) && (
              <option value={value}>{L('{value} (fuera de la política)', { value })}</option>
            )}
          </Select>
        </Field>
        {form.teamId && availableModels.length === 0 && (
          <p className="text-xs text-warn">{L('La política de este equipo no permite ningún modelo del catálogo.')}</p>
        )}
        {form.defaultModel && (
          <p className="text-xs text-muted">
            {L('El agente puede llamar a')} <code className="text-default font-mono">/v1/chat/completions</code> {L('sin indicar modelo. Un pedido en formato Anthropic (')}<code className="text-default font-mono">/v1/messages</code>{L(') se rechaza si este modelo no es de Anthropic, y al revés.')}
          </p>
        )}

        {pickGroup && (
          <Field label={L('Grupo de gateways')} hint={L('Su key va solo a los gateways de ese grupo, con los proveedores disponibles ahí.')}>
            <Select value={group} onChange={e => setGroup(e.target.value)} data-testid="agent-gateway-group">
              {groups.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
            </Select>
          </Field>
        )}

        {(canDelegate || form.delegates) && (
          <div className="flex items-start gap-2.5 text-sm text-default">
            <input
              id="agent-delegates"
              type="checkbox"
              className="mt-0.5 h-4 w-4"
              checked={form.delegates}
              disabled={!canDelegate}
              aria-describedby="agent-delegates-hint"
              onChange={e => set('delegates', e.target.checked)}
            />
            <div>
              <label htmlFor="agent-delegates">{L('Actúa por personas')}</label>
              <p id="agent-delegates-hint" className="text-xs text-muted mt-0.5">
                {L('Para aplicaciones como un portal de chat: con el header')}{' '}
                <code className="text-default font-mono">X-Stratum-User</code> {L('cada pedido sigue la política del equipo de esa persona y su consumo queda registrado como suyo. La key puede actuar por cualquier persona de la organización: guárdala como un secreto del servidor, nunca en un navegador.')}
              </p>
            </div>
          </div>
        )}

        {!isEdit && (
          <div className="bg-raised border border-border rounded-md p-3 text-xs text-muted">
            {L('Se genera una key con prefijo')} <code className="text-default font-mono">aig_agt_</code>{L(', que se muestra una sola vez.')}
          </div>
        )}

        {error && <p role="alert" className="text-xs text-err">{error}</p>}

        <div className="flex gap-2 pt-1">
          <Btn variant="secondary" onClick={onClose} className="flex-1">{L('Cancelar')}</Btn>
          <Btn onClick={submit} disabled={saving} className="flex-1">
            {saving ? L('Guardando…') : isEdit ? L('Guardar cambios') : L('Crear agente')}
          </Btn>
        </div>
      </div>
    </Modal>
  )
}

// The agent's last request; the console looks back 90 days.
function lastRequest(at) {
  if (!at) return <span className="text-muted">{L('Ninguno en 90 días')}</span>
  const days = Math.floor((Date.now() - new Date(at)) / 86_400_000)
  if (days < 1) return L('Hoy')
  if (days === 1) return L('Ayer')
  return L('Hace {days} días', { days })
}

function Metric({ label, children }) {
  return (
    <div className="min-w-0">
      <div className="text-xs text-muted mb-1">{label}</div>
      <div className="text-sm text-strong tabular">{children}</div>
    </div>
  )
}

// ─── Main page ────────────────────────────────────────────────────────────────
export default function AgentsPage() {
  const { can, scope, fixed } = usePermissions()
  const canManage = can('keys.manage')
  const full      = fixed('agents')
  const canDelegate = scope('keys.manage') === 'org'
  const canGroup = scope('gateways.manage') === 'org'
  const canUsage  = can('usage.read')
  const [agents,    setAgents]    = useState([])
  const [teams,     setTeams]     = useState([])
  const [models,    setModels]    = useState([])
  const [aliases,   setAliases]   = useState([])
  const [groups,    setGroups]    = useState([])
  const [loading,   setLoading]   = useState(true)
  const [modal,     setModal]     = useState(null)
  const [revealKey, setRevealKey] = useState(null)
  const [rotating,  setRotating]  = useState(null)
  // Deactivated agents (by hand, or those of deleted automations) stay for
  // their history; hidden until asked, so hundreds of them do not bury the
  // active ones.
  const [showInactive, setShowInactive] = useState(false)
  const inactive = agents.filter(a => !a.is_active).length
  const shown = showInactive ? agents : agents.filter(a => a.is_active)

  const load = useCallback(async () => {
    setLoading(true)
    const [a, t, m, al] = await Promise.all([
      fetch('/api/agents').then(r => r.json()),
      fetch('/api/teams').then(r => r.json()),
      fetch('/api/models').then(r => r.json()),
      fetch('/api/model-aliases').then(r => (r.ok ? r.json() : null)).catch(() => null),
    ])
    setAgents(a); setTeams(t); setModels(m); setAliases(al?.aliases ?? []); setLoading(false)
  }, [])

  // Gateway groups, for whoever may move agents between them (ADR-0030).
  useEffect(() => {
    if (!canGroup) return
    fetch('/api/gateway-groups').then(r => (r.ok ? r.json() : null)).then(g => setGroups(g?.groups ?? [])).catch(() => {})
  }, [canGroup])

  useEffect(() => { load() }, [load])

  async function toggleActive(agent) {
    await fetch(`/api/agents/${agent.id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ isActive: !agent.is_active }),
    })
    load()
  }

  async function revokeKey(agent) {
    if (!window.confirm(L('¿Revocar la key de {name}? Los gateways dejan de aceptarla en el próximo sync.', { name: agent.name }))) return
    const res = await fetch(`/api/agents/${agent.id}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'remove-key' }),
    })
    if (!res.ok) window.alert((await res.json()).message ?? L('No se pudo revocar la key.'))
    load()
  }

  async function rotateKey(agent) {
    setRotating(agent.id)
    const res  = await fetch(`/api/agents/${agent.id}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'rotate-key' }),
    })
    const data = await res.json()
    setRotating(null)
    if (data.apiKey) setRevealKey(data.apiKey)
  }

  function handleSave(data) {
    setModal(null)
    if (data.apiKey) setRevealKey(data.apiKey)
    load()
  }

  const action = 'min-h-[36px] px-2.5 rounded-md text-[13px] text-accent-text hover:bg-accent-light disabled:opacity-40'

  return (
    <div className="px-4 py-6 md:px-10 md:py-8 max-w-screen-xl space-y-6">

      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <h1 className="text-[26px] font-semibold text-strong tracking-tight">{L('Agentes')}</h1>
          <p className="text-sm text-muted">
            {L('Procesos automáticos (bots, pipelines, flujos) con su propia key, su política y su consumo.')}
          </p>
        </div>
        {canManage && <Btn onClick={() => setModal('create')} disabled={!!full} title={full ?? undefined}>{L('+ Nuevo agente')}</Btn>}
        {canManage && full && <p data-testid="plan-fixed" className="basis-full text-right text-xs text-muted">{canManage && full}</p>}
      </div>

      {loading && <p className="text-sm text-muted">{L('Cargando…')}</p>}

      {!loading && agents.length === 0 && (
        <div className="bg-card border border-border rounded-card px-8 py-14 text-center space-y-1">
          <div className="text-sm font-medium text-strong">{L('Todavía no hay agentes')}</div>
          <div className="text-sm text-muted">
            {L('Cada agente llama al gateway con su key y su consumo se ve aparte del de las personas.')}
          </div>
        </div>
      )}

      {!loading && inactive > 0 && (
        <label className="flex items-center gap-2 text-sm text-muted">
          <input type="checkbox" checked={showInactive} onChange={e => setShowInactive(e.target.checked)} data-testid="agents-show-inactive" />
          {L('Mostrar los desactivados ({n})', { n: inactive })}
        </label>
      )}

      {!loading && agents.length > 0 && shown.length === 0 && (
        <p className="text-sm text-muted">{L('Todos los agentes están desactivados.')}</p>
      )}

      {!loading && shown.length > 0 && (
        <div className="space-y-3">
          {shown.map(agent => (
            <div
              key={agent.id}
              data-testid="agent-row"
              className={`bg-card border border-border rounded-card ${!agent.is_active ? '!bg-raised' : ''}`}
            >
              <div className="px-5 py-4 flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex flex-wrap items-center gap-x-3 gap-y-1.5">
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-strong">{agent.name}</div>
                    {agent.description && <div className="text-xs text-muted mt-0.5">{agent.description}</div>}
                  </div>
                  {agent.team_name && (
                    <span className="text-xs text-default border border-border rounded px-2 py-0.5">{agent.team_name}</span>
                  )}
                  {agent.default_model ? (
                    <span className="text-xs font-mono text-default border border-border rounded px-2 py-0.5" title={L('Todos los pedidos de este agente van a este modelo')}>
                      → {agent.default_provider ? `${agent.default_provider}/` : ''}{agent.default_model}
                    </span>
                  ) : (
                    <span className="text-xs text-muted">{L('el agente elige el modelo')}</span>
                  )}
                  {agent.agent_version && (
                    <span className="text-xs font-mono text-default border border-border rounded px-2 py-0.5" title={L('La versión de sus instrucciones que nombró su último pedido (X-Stratum-Agent-Version)')}>
                      {agent.agent_version}
                    </span>
                  )}
                  {agent.gateway_group_name && (
                    <span className="text-xs text-default border border-border rounded px-2 py-0.5" data-testid="agent-group" title={L('Su key va solo a los gateways de este grupo')}>
                      {L('gateways: {name}', { name: agent.gateway_group_name })}
                    </span>
                  )}
                  {agent.delegates && (
                    <span className="text-xs text-accent-text border border-accent-text/40 rounded px-2 py-0.5" title={L('Su key puede actuar en nombre de personas (X-Stratum-User)')}>
                      {L('actúa por personas')}
                    </span>
                  )}
                  {!agent.is_active && <span className="text-xs text-warn">{L('desactivado')}</span>}
                </div>
                <div className="flex flex-wrap items-center gap-1">
                  {canUsage && (
                    // A key that acts for people is an application in Consumo: its use is theirs.
                    <Link href={`/usage?${agent.delegates ? 'app' : 'agent'}=${agent.id}`} className={`${action} inline-flex items-center`}>{L('Ver consumo')}</Link>
                  )}
                  {canManage && (
                    <>
                      <button type="button" onClick={() => setModal({ agent })} className={action}>{L('Editar')}</button>
                      <button type="button" onClick={() => rotateKey(agent)} disabled={rotating === agent.id} className={action}>
                        {rotating === agent.id ? '…' : L('Rotar key')}
                      </button>
                      {agent.api_key_prefix && (
                        <button type="button" onClick={() => revokeKey(agent)} className={`${action} !text-err hover:!bg-err-light`}>{L('Revocar key')}</button>
                      )}
                      <button type="button" onClick={() => toggleActive(agent)} className={action}>
                        {agent.is_active ? L('Desactivar') : L('Activar')}
                      </button>
                    </>
                  )}
                </div>
              </div>

              <div className="px-5 py-3 border-t border-border grid grid-cols-2 sm:grid-cols-5 gap-4">
                <Metric label={L('Requests del mes')}>{Number(agent.requests_month).toLocaleString(intlLocale())}</Metric>
                <Metric label={L('Tokens')}>{formatTokens(agent.tokens_month)}</Metric>
                <Metric label={L('Costo estimado')}>{formatCost(agent.cost_month)}</Metric>
                <Metric label={L('Último pedido')}>{lastRequest(agent.last_request_at)}</Metric>
                <Metric label={L('Prefijo de la key')}><span className="font-mono text-muted">{agent.api_key_prefix ?? '—'}</span></Metric>
              </div>
              <Results agent={agent} />
            </div>
          ))}
        </div>
      )}

      <section className="bg-card border border-border rounded-card p-5 space-y-3">
        <h2 className="text-sm font-semibold text-strong">{L('Cómo funcionan')}</h2>
        <div className="grid gap-5 md:grid-cols-3 text-sm text-muted">
          <div className="space-y-1">
            <div className="text-strong font-medium">{L('1. Crea el agente')}</div>
            {L('Se genera una key')} <code className="text-default font-mono">aig_agt_</code>{L('. El agente usa la política de su equipo: los mismos modelos permitidos y cuotas.')}
          </div>
          <div className="space-y-1">
            <div className="text-strong font-medium">{L('2. Configúralo')}</div>
            {L('Pon la key en su entorno y apunta la URL base al gateway. Si ya usa los SDK de OpenAI o Anthropic, no hace falta cambiar código.')}
          </div>
          <div className="space-y-1">
            <div className="text-strong font-medium">{L('3. Sigue su consumo')}</div>
            {L('Cada request queda con el agente que lo hizo. En Consumo lo ves por agente, con su evolución, errores y latencia.')}
          </div>
        </div>
      </section>

      {modal === 'create' && <AgentModal teams={teams} models={models} aliases={aliases} canDelegate={canDelegate} groups={groups} onSave={handleSave} onClose={() => setModal(null)} />}
      {modal?.agent && <AgentModal agent={modal.agent} teams={teams} models={models} aliases={aliases} canDelegate={canDelegate} groups={groups} onSave={handleSave} onClose={() => setModal(null)} />}
      {revealKey && <KeyReveal apiKey={revealKey} onClose={() => setRevealKey(null)} />}
    </div>
  )
}
