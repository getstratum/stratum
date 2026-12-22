'use client'

import { useState, useEffect, useCallback } from 'react'
import Modal, { Field, Input, Select, Btn } from '../../components/Modal'
import { ignoresModelSwitch, olderThan, MODEL_SWITCH_SINCE } from '../../lib/gateway-version'
import { formatInterval, formatUs, nf } from '../../lib/format'
import { MIN_CPUS, BUSY_SHARE } from '../../lib/gateway-resources'
import { L, tr, M } from '../../lib/i18n.js'

const API = '/api/internal/instances'
const GROUPS = '/api/gateway-groups'
const GENERAL = '00000000-0000-0000-0000-000000000000'

const STATUS = tr({
  online:   { label: M('Sincronizado'), cls: 'text-ok' },
  stale:    { label: M('Atrasado'),     cls: 'text-warn' },
  offline:  { label: M('Sin contacto'), cls: 'text-err' },
  never:    { label: M('Nunca se conectó'), cls: 'text-subtle' },
  disabled: { label: M('Dado de baja'), cls: 'text-subtle' },
})

function ago(seconds) {
  if (seconds == null) return '—'
  if (seconds < 60) return L('hace {seconds} s', { seconds })
  if (seconds < 3600) return L('hace {v1} min', { v1: Math.floor(seconds / 60) })
  if (seconds < 86400) return L('hace {v1} h', { v1: Math.floor(seconds / 3600) })
  return L('hace {v1} d', { v1: Math.floor(seconds / 86400) })
}

const oldTitle = () => L('No rechaza los modelos apagados en Modelos: hace falta {version} o posterior.', { version: MODEL_SWITCH_SINCE })

// Versions a gateway's replicas run, oldest first; old ones in amber.
function Versions({ versions }) {
  if (!versions?.length) return '—'
  const sorted = [...versions].sort((a, b) => (olderThan(a, b) ? -1 : olderThan(b, a) ? 1 : a.localeCompare(b)))
  return (
    <span className="flex flex-wrap gap-x-2 gap-y-0.5">
      {sorted.map(v => ignoresModelSwitch(v)
        ? <span key={v} className="text-warn whitespace-nowrap" title={oldTitle()}>{v}</span>
        : <span key={v} className="whitespace-nowrap">{v}</span>)}
    </span>
  )
}

// The gateway's own time per request in the last hour (migration 075,
// gateways 1.4), against the target decided on 2026-12-21: p50 under 1 ms
// and p99 under 3 ms.
const OVERHEAD_P50_US = 1000
const OVERHEAD_P99_US = 3000

function Overhead({ gw }) {
  if (!gw.overhead_n) return <span className="text-subtle">—</span>
  const over = gw.overhead_p50_us > OVERHEAD_P50_US || gw.overhead_p99_us > OVERHEAD_P99_US
  return (
    <span className={over ? 'text-warn font-semibold' : 'text-muted'}
          title={L('{n} pedidos. p50: la mitad tardó menos; p99: 99 de cada 100 tardaron menos.', { n: nf(gw.overhead_n) })}>
      {L('p50 {p50} · p99 {p99}', { p50: formatUs(gw.overhead_p50_us), p99: formatUs(gw.overhead_p99_us) })}
      {over && <span className="block text-xs font-normal">{L('Por encima de la meta')}</span>}
    </span>
  )
}

// What the replicas run on and are taking (migration 076, gateways 1.4).
const CAPACITY_NOTE = {
  turning_away: { cls: 'text-err font-semibold', note: () => L('Rechazó pedidos por estar al límite') },
  under_minimum: { cls: 'text-warn font-semibold', note: () => L('Menos CPU que el mínimo ({min} por réplica)', { min: nf(MIN_CPUS, 2) }) },
  busy: { cls: 'text-warn font-semibold', note: () => L('Por encima del {pct} % de su capacidad', { pct: Math.round(BUSY_SHARE * 100) }) },
}

function Capacity({ r }) {
  if (!r) return <span className="text-subtle">—</span>
  const flag = CAPACITY_NOTE[r.state]
  return (
    <span className={flag?.cls ?? 'text-muted'}
          title={L('{replicas} réplicas, {cpus} CPU en total. Límite por segundo: {max}.', {
            replicas: r.replicas, cpus: nf(r.cpus_total, 2), max: r.max_rps ? nf(r.max_rps) : L('ninguno'),
          })}>
      {L('{rps} de {cap} pedidos/s', { rps: nf(r.rps, 1), cap: nf(r.capacity_rps) })}
      <span className="block text-xs font-normal">
        {L('{n} × {cpus} CPU', { n: r.replicas, cpus: nf(r.cpus_min, 2) })}{flag ? ` · ${flag.note()}` : ''}
      </span>
    </span>
  )
}

function Copy({ text }) {
  const [done, setDone] = useState(false)
  return (
    <button
      type="button"
      onClick={async () => {
        try { await navigator.clipboard.writeText(text); setDone(true); setTimeout(() => setDone(false), 1500) } catch {}
      }}
      className="text-xs text-accent-text hover:underline"
    >
      {done ? L('Copiado') : L('Copiar')}
    </button>
  )
}

// A labelled read-only value (not a form field: it holds a copy button).
function Value({ label, children }) {
  return (
    <div className="space-y-1.5">
      <div className="text-xs font-semibold text-muted uppercase tracking-wide">{label}</div>
      {children}
    </div>
  )
}

// Shown once, after registering or rotating: the token is not stored anywhere readable.
function TokenModal({ result, cpUrl, onClose }) {
  const env = `STRATUM_CP_URL=${cpUrl}\nSTRATUM_INSTANCE_ID=${result.id}\nSTRATUM_SYNC_TOKEN=${result.sync_token}`
  return (
    <Modal title={L('Credenciales de {name}', { name: result.name })} onClose={onClose} width="max-w-2xl">
      <div className="space-y-4">
        <p className="text-xs text-warn bg-warn-light rounded-lg px-3 py-2">
          {L('El sync token se muestra una sola vez. Guárdalo ahora en el gestor de secretos del gateway.')}
        </p>
        <Value label={L('Instance ID')}>
          <div className="flex items-center gap-3"><code data-testid="instance-id" className="text-sm break-all">{result.id}</code><Copy text={result.id} /></div>
        </Value>
        <Value label={L('Sync token')}>
          <div className="flex items-center gap-3"><code data-testid="sync-token" className="text-sm break-all">{result.sync_token}</code><Copy text={result.sync_token} /></div>
        </Value>
        <Value label={L('Variables de entorno del gateway')}>
          <div className="relative">
            <pre className="text-xs bg-raised border border-border rounded-lg p-3 overflow-x-auto">{env}</pre>
            <div className="absolute top-2 right-3"><Copy text={env} /></div>
          </div>
        </Value>
        <div className="flex justify-end"><Btn onClick={onClose}>{L('Ya lo guardé')}</Btn></div>
      </div>
    </Modal>
  )
}

// A Select straight inside a Field, so its label names it.
const groupOptions = (groups) => groups.map(g => <option key={g.id} value={g.id}>{g.name}</option>)

function RegisterModal({ groups, onClose, onDone }) {
  const [name, setName] = useState('')
  const [group, setGroup] = useState(GENERAL)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  async function save() {
    setSaving(true); setError('')
    const res = await fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, ...(group !== GENERAL ? { gateway_group_id: group } : {}) }) })
    const data = await res.json().catch(() => ({}))
    setSaving(false)
    if (!res.ok) return setError(data.message ?? L('No se pudo registrar.'))
    onDone(data)
  }

  return (
    <Modal title={L('Registrar gateway')} onClose={onClose}>
      <div className="space-y-4">
        <Field label={L('Nombre')} hint={L('Para reconocerlo en la consola: dónde corre, por ejemplo ar-prod o pc-local.')}>
          <Input value={name} onChange={e => setName(e.target.value)} placeholder="ar-prod" autoFocus />
        </Field>
        {groups.length > 1 && (
          <Field label={L('Grupo')} hint={L('Recibe solo los agentes y proveedores de su grupo.')}>
            <Select value={group} onChange={e => setGroup(e.target.value)} data-testid="gateway-group-select">{groupOptions(groups)}</Select>
          </Field>
        )}
        {error && <p className="text-xs text-err bg-err-light rounded-lg px-3 py-2">{error}</p>}
        <div className="flex justify-end gap-2">
          <Btn variant="secondary" onClick={onClose}>{L('Cancelar')}</Btn>
          <Btn onClick={save} disabled={saving || !name.trim()}>{saving ? L('Registrando…') : L('Registrar')}</Btn>
        </div>
      </div>
    </Modal>
  )
}

// A group's name and what it is for: create or edit (ADR-0030).
function GroupModal({ group, onClose, onDone }) {
  const [name, setName] = useState(group?.name ?? '')
  const [description, setDescription] = useState(group?.description ?? '')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  async function save() {
    setSaving(true); setError('')
    const res = await fetch(group ? `${GROUPS}?id=${group.id}` : GROUPS, {
      method: group ? 'PATCH' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, description }),
    })
    const data = await res.json().catch(() => ({}))
    setSaving(false)
    if (!res.ok) return setError(data.message ?? L('No se pudo guardar.'))
    onDone()
  }
  return (
    <Modal title={group ? L('Editar grupo') : L('Nuevo grupo de gateways')} onClose={onClose}>
      <div className="space-y-4">
        {!group && (
          <p className="text-sm text-muted">
            {L('Los gateways de un grupo reciben solo sus agentes, las políticas de los equipos de esos agentes y los proveedores, servidores MCP y guardrails disponibles en él. Las personas siguen en General.')}
          </p>
        )}
        <Field label={L('Nombre')}>
          <Input value={name} onChange={e => setName(e.target.value)} placeholder={L('Críticas')} autoFocus data-testid="group-name" />
        </Field>
        <Field label={L('Para qué es')} hint={L('Opcional: qué cargas van ahí, dónde corren sus gateways.')}>
          <Input value={description} onChange={e => setDescription(e.target.value)} data-testid="group-description" />
        </Field>
        {error && <p className="text-xs text-err bg-err-light rounded-lg px-3 py-2">{error}</p>}
        <div className="flex justify-end gap-2">
          <Btn variant="secondary" onClick={onClose}>{L('Cancelar')}</Btn>
          <Btn onClick={save} disabled={saving || !name.trim()} data-testid="group-save">{saving ? L('Guardando…') : L('Guardar')}</Btn>
        </div>
      </div>
    </Modal>
  )
}

// Moves a gateway to another group: its next sync drops what was the old
// group's.
function MoveModal({ gateway, groups, onClose, onDone }) {
  const [group, setGroup] = useState(gateway.gateway_group_id ?? GENERAL)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  async function save() {
    setSaving(true); setError('')
    const res = await fetch(`${API}?id=${gateway.id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'move', gateway_group_id: group === GENERAL ? null : group }),
    })
    const data = await res.json().catch(() => ({}))
    setSaving(false)
    if (!res.ok) return setError(data.message ?? L('No se pudo mover.'))
    onDone()
  }
  return (
    <Modal title={L('Mover {name}', { name: gateway.name })} onClose={onClose}>
      <div className="space-y-4">
        <Field label={L('Grupo')} hint={L('En su próxima sincronización recibe lo del grupo nuevo y deja lo del anterior.')}>
          <Select value={group} onChange={e => setGroup(e.target.value)} data-testid="gateway-group-move">{groupOptions(groups)}</Select>
        </Field>
        {error && <p className="text-xs text-err bg-err-light rounded-lg px-3 py-2">{error}</p>}
        <div className="flex justify-end gap-2">
          <Btn variant="secondary" onClick={onClose}>{L('Cancelar')}</Btn>
          <Btn onClick={save} disabled={saving} data-testid="move-save">{saving ? L('Moviendo…') : L('Mover')}</Btn>
        </div>
      </div>
    </Modal>
  )
}

// What each group holds (ADR-0030); with only General, a line that says
// what groups are for.
function Groups({ groups, canManage, onNew, onEdit, onDelete }) {
  if (groups.length <= 1) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4 text-sm text-muted">
        <p className="max-w-2xl">{L('Todos los gateways están en General y reciben todo. Un grupo aparte deja a un agente y sus proveedores solo en sus propios gateways.')}</p>
        {canManage && <Btn variant="secondary" onClick={onNew} data-testid="group-new">{L('Nuevo grupo')}</Btn>}
      </div>
    )
  }
  return (
    <section className="mb-6" aria-label={L('Grupos de gateways')}>
      <div className="flex items-center justify-between gap-3 mb-3">
        <h2 className="text-sm font-semibold text-strong">{L('Grupos')}</h2>
        {canManage && <Btn variant="secondary" onClick={onNew} data-testid="group-new">{L('Nuevo grupo')}</Btn>}
      </div>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {groups.map(g => (
          <div key={g.id} className="bg-card border border-border rounded-card p-4 flex flex-col gap-2" data-testid="gateway-group">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="font-semibold text-strong truncate">{g.name}</div>
                {g.description && <p className="text-xs text-muted">{g.description}</p>}
                {g.general && <p className="text-xs text-muted">{L('Las personas, y los agentes que no están en otro grupo.')}</p>}
              </div>
              {canManage && !g.general && (
                <div className="flex gap-1 shrink-0">
                  <button onClick={() => onEdit(g)} className="text-xs text-muted hover:text-default px-2 py-1 rounded hover:bg-raised">{L('Editar')}</button>
                  <button onClick={() => onDelete(g)} className="text-xs text-err px-2 py-1 rounded hover:bg-raised">{L('Eliminar')}</button>
                </div>
              )}
            </div>
            <p className="text-xs text-muted tabular">
              {L('{gateways} gateways ({online} sincronizados) · {agents} agentes', { gateways: g.gateways, online: g.gateways_online, agents: g.agents })}
            </p>
            <p className="text-xs text-muted">
              {g.providers.length
                ? L('Proveedores: {names}', { names: g.providers.map(p => p.display_name).join(', ') })
                : <span className="text-warn">{L('Sin proveedores: sus agentes no llegan a ningún modelo.')}</span>}
            </p>
            {g.gateways === 0 && g.agents > 0 && (
              <p className="text-xs text-warn">{L('Tiene agentes y ningún gateway: no tienen dónde correr.')}</p>
            )}
          </div>
        ))}
      </div>
    </section>
  )
}

export default function GatewaysPage() {
  const [data, setData]           = useState({ instances: [], current_version: null })
  const [loading, setLoading]     = useState(true)
  const [error, setError]         = useState('')
  const [canManage, setCanManage] = useState(false)
  const [full, setFull]           = useState(null) // the plan's gateways, reached (ADR-0020)
  const [modal, setModal]         = useState(null)
  const [cpUrl, setCpUrl]         = useState('')
  const [groups, setGroups]       = useState([])

  const load = useCallback(async () => {
    const [res, g] = await Promise.all([fetch(API), fetch(GROUPS)])
    const body = await res.json().catch(() => ({}))
    if (!res.ok) setError(body.message ?? L('No se pudieron cargar los gateways.'))
    else setData(body)
    if (g.ok) setGroups((await g.json().catch(() => ({}))).groups ?? [])
    setLoading(false)
  }, [])

  useEffect(() => {
    load()
    setCpUrl(window.location.origin)
    fetch('/api/session').then(r => r.json()).then(me => {
      setCanManage(me.permissions?.['gateways.manage'] === 'org')
      setFull(me.org?.reached?.gateways ?? null)
    }).catch(() => {})
    const t = setInterval(load, 15000)
    return () => clearInterval(t)
  }, [load])

  const outdated = data.instances.filter(g => !g.disabled && g.versions?.some(ignoresModelSwitch))

  async function rotate(gw) {
    if (!window.confirm(L('¿Generar un sync token nuevo para {name}? El actual deja de funcionar ya: el gateway sigue sirviendo con su última configuración hasta que le cargues el nuevo.', { name: gw.name }))) return
    const res = await fetch(`${API}?id=${gw.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'rotate-token' }) })
    const body = await res.json().catch(() => ({}))
    if (!res.ok) return window.alert(body.message ?? L('No se pudo rotar el token.'))
    setModal({ token: body })
    load()
  }

  async function removeGroup(g) {
    if (!window.confirm(L('¿Eliminar el grupo {name}? Los proveedores, servidores MCP y guardrails que solo estaban en él quedan sin grupo.', { name: g.name }))) return
    const res = await fetch(`${GROUPS}?id=${g.id}`, { method: 'DELETE' })
    if (!res.ok) window.alert((await res.json().catch(() => ({}))).message ?? L('No se pudo eliminar.'))
    load()
  }

  async function disable(gw) {
    if (!window.confirm(L('¿Dar de baja {name}? Su token deja de funcionar: el gateway ya no recibe cambios de configuración.', { name: gw.name }))) return
    const res = await fetch(`${API}?id=${gw.id}`, { method: 'DELETE' })
    if (!res.ok) window.alert((await res.json().catch(() => ({}))).message ?? L('No se pudo dar de baja.'))
    load()
  }

  return (
    <div className="px-4 py-6 md:px-10 md:py-8 max-w-screen-xl">
      <div className="flex flex-wrap items-end justify-between gap-4 mb-6">
        <div className="max-w-2xl">
          <h1 className="text-[26px] font-semibold text-strong tracking-tight">{L('Gateways')}</h1>
          <p className="text-sm text-muted mt-1">{L('Los gateways corren en tu infraestructura y le piden la configuración a este control plane cada {v}. Si el control plane no responde, siguen sirviendo con la última que tienen.', { v: formatInterval(data.sync_interval_s ?? 30) })}</p>
        </div>
        {canManage && <Btn onClick={() => setModal({ register: true })} disabled={!!full} title={full ?? undefined}>{L('Registrar gateway')}</Btn>}
        {canManage && full && <p data-testid="plan-fixed" className="basis-full text-right text-xs text-muted">{canManage && full}</p>}
      </div>

      {error && <p className="text-sm text-err bg-err-light rounded-lg px-4 py-3 mb-4">{error}</p>}

      {outdated.length > 0 && (
        <p role="status" className="text-sm text-warn bg-warn-light rounded-lg px-4 py-3 mb-4">
          {outdated.length === 1
            ? L('{name} usa una versión anterior a {version}: sigue sirviendo los modelos apagados en Modelos. Actualízalo para que los rechace.',
                { name: outdated[0].name, version: MODEL_SWITCH_SINCE })
            : L('{names} usan una versión anterior a {version}: siguen sirviendo los modelos apagados en Modelos. Actualízalos para que los rechacen.',
                { names: outdated.map(g => g.name).join(', '), version: MODEL_SWITCH_SINCE })}
        </p>
      )}

      {!loading && (
        <Groups groups={groups} canManage={canManage} onNew={() => setModal({ group: 'new' })}
          onEdit={g => setModal({ group: g })} onDelete={removeGroup} />
      )}

      <div className="relative bg-card border border-border rounded-card overflow-x-auto" tabIndex={0} role="region" aria-label={L('Gateways')}>
        {loading ? (
          <p className="p-6 text-sm text-muted">{L('Cargando…')}</p>
        ) : data.instances.length === 0 ? (
          <p className="p-8 text-sm text-muted">{L('Todavía no hay gateways registrados.')}</p>
        ) : (
          <table className="stack w-full min-w-[1120px] text-sm">
            <thead>
              <tr className="text-left text-xs uppercase tracking-wide text-muted border-b border-border">
                <th className="px-5 py-3 font-semibold">{L('Gateway')}</th>
                {groups.length > 1 && <th className="px-4 py-3 font-semibold">{L('Grupo')}</th>}
                <th className="px-4 py-3 font-semibold">{L('Estado')}</th>
                <th className="px-4 py-3 font-semibold whitespace-nowrap">{L('Última sincronización')}</th>
                <th className="px-4 py-3 font-semibold">{L('Versión')}</th>
                <th className="px-4 py-3 font-semibold">{L('Configuración')}</th>
                <th className="px-4 py-3 font-semibold whitespace-nowrap">{L('Último uso reportado')}</th>
                <th className="px-4 py-3 font-semibold whitespace-nowrap" title={L('Lo que tardó el gateway mismo en cada pedido de la última hora, sin el proveedor ni los servicios externos. Meta: p50 menor a 1 ms y p99 menor a 3 ms.')}>{L('Sobrecarga (1 h)')}</th>
                <th className="px-4 py-3 font-semibold whitespace-nowrap" title={L('Pedidos por segundo del último minuto contra lo que el gateway puede atender con su propio tiempo dentro de la meta: sus CPU por lo que mide el banco de capacidad.')}>{L('Uso y capacidad')}</th>
                <th className="px-5 py-3"><span className="sr-only">{L('Acciones')}</span></th>
              </tr>
            </thead>
            <tbody>
              {data.instances.map(gw => {
                const st = STATUS[gw.status] ?? STATUS.offline
                const current = gw.last_version != null && data.current_version != null && Number(gw.last_version) >= data.current_version
                return (
                  <tr key={gw.id} className={`border-b border-border last:border-0 ${gw.disabled ? 'bg-raised' : ''}`}>
                    <td className="px-5 py-3.5">
                      <div className="font-semibold text-strong">{gw.name}</div>
                      <code className="text-xs text-muted">{gw.id}</code>
                    </td>
                    {groups.length > 1 && <td className="px-4 py-3.5 text-muted" data-testid="gateway-group-name">{gw.gateway_group_name ?? L('General')}</td>}
                    <td className={`px-4 py-3.5 text-xs font-semibold whitespace-nowrap ${st.cls}`}>● {st.label}</td>
                    <td className="px-4 py-3.5 text-muted">{ago(gw.seconds_since_sync)}</td>
                    <td className="px-4 py-3.5 text-muted tabular">
                      <Versions versions={gw.versions} />
                    </td>
                    <td className="px-4 py-3.5 text-muted">
                      {gw.last_version == null || gw.status === 'never' ? '—' : <>v{gw.last_version} {current ? <span className="text-ok">{L('(actual)')}</span> : <span className="text-warn">{L('(actual: v{current_version})', { current_version: data.current_version })}</span>}</>}
                    </td>
                    <td className="px-4 py-3.5 text-muted">{ago(gw.seconds_since_usage)}</td>
                    <td className="px-4 py-3.5 tabular whitespace-nowrap" data-testid="gateway-overhead"><Overhead gw={gw} /></td>
                    <td className="px-4 py-3.5 tabular whitespace-nowrap" data-testid="gateway-capacity"><Capacity r={gw.resources} /></td>
                    <td className="px-5 py-3.5">
                      {canManage && !gw.disabled && (
                        <div className="flex justify-end gap-1">
                          {groups.length > 1 && <button onClick={() => setModal({ move: gw })} className="text-xs text-muted hover:text-default px-2 py-1 rounded hover:bg-raised whitespace-nowrap">{L('Mover')}</button>}
                          <button onClick={() => rotate(gw)} className="text-xs text-muted hover:text-default px-2 py-1 rounded hover:bg-raised whitespace-nowrap">{L('Rotar token')}</button>
                          <button onClick={() => disable(gw)} className="text-xs text-err px-2 py-1 rounded hover:bg-raised whitespace-nowrap">{L('Dar de baja')}</button>
                        </div>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
      </div>

      {modal?.register && <RegisterModal groups={groups} onClose={() => setModal(null)} onDone={r => { setModal({ token: r }); load() }} />}
      {modal?.group && <GroupModal group={modal.group === 'new' ? null : modal.group} onClose={() => setModal(null)} onDone={() => { setModal(null); load() }} />}
      {modal?.move && <MoveModal gateway={modal.move} groups={groups} onClose={() => setModal(null)} onDone={() => { setModal(null); load() }} />}
      {modal?.token && <TokenModal result={modal.token} cpUrl={cpUrl} onClose={() => setModal(null)} />}
    </div>
  )
}
