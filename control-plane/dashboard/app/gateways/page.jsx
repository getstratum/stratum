'use client'

import { useState, useEffect, useCallback } from 'react'
import Modal, { Field, Input, Btn } from '../../components/Modal'
import { ignoresModelSwitch, olderThan, MODEL_SWITCH_SINCE } from '../../lib/gateway-version'
import { formatInterval } from '../../lib/format'
import { L, tr, M } from '../../lib/i18n.js'

const API = '/api/internal/instances'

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

function Copy({ text }) {
  const [done, setDone] = useState(false)
  return (
    <button
      type="button"
      onClick={async () => {
        try { await navigator.clipboard.writeText(text); setDone(true); setTimeout(() => setDone(false), 1500) } catch {}
      }}
      className="text-xs text-accent hover:text-accent-hover"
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
          {L('El sync token se muestra una sola vez. Guardalo ahora en el gestor de secretos del gateway.')}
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

function RegisterModal({ onClose, onDone }) {
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  async function save() {
    setSaving(true); setError('')
    const res = await fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }) })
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
        {error && <p className="text-xs text-err bg-err-light rounded-lg px-3 py-2">{error}</p>}
        <div className="flex justify-end gap-2">
          <Btn variant="secondary" onClick={onClose}>{L('Cancelar')}</Btn>
          <Btn onClick={save} disabled={saving || !name.trim()}>{saving ? L('Registrando…') : L('Registrar')}</Btn>
        </div>
      </div>
    </Modal>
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

  const load = useCallback(async () => {
    const res = await fetch(API)
    const body = await res.json().catch(() => ({}))
    if (!res.ok) setError(body.message ?? L('No se pudieron cargar los gateways.'))
    else setData(body)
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
            ? L('{name} corre una versión anterior a {version}: sigue sirviendo los modelos apagados en Modelos. Actualizalo para que los rechace.',
                { name: outdated[0].name, version: MODEL_SWITCH_SINCE })
            : L('{names} corren una versión anterior a {version}: siguen sirviendo los modelos apagados en Modelos. Actualizalos para que los rechacen.',
                { names: outdated.map(g => g.name).join(', '), version: MODEL_SWITCH_SINCE })}
        </p>
      )}

      <div className="relative bg-card border border-border rounded-[10px] overflow-x-auto" tabIndex={0} role="region" aria-label={L('Gateways')}>
        {loading ? (
          <p className="p-6 text-sm text-muted">{L('Cargando…')}</p>
        ) : data.instances.length === 0 ? (
          <p className="p-8 text-sm text-muted">{L('Todavía no hay gateways registrados.')}</p>
        ) : (
          <table className="stack w-full min-w-[900px] text-sm">
            <thead>
              <tr className="text-left text-xs uppercase tracking-wide text-muted border-b border-border">
                <th className="px-5 py-3 font-semibold">{L('Gateway')}</th>
                <th className="px-4 py-3 font-semibold">{L('Estado')}</th>
                <th className="px-4 py-3 font-semibold whitespace-nowrap">{L('Última sincronización')}</th>
                <th className="px-4 py-3 font-semibold">{L('Versión')}</th>
                <th className="px-4 py-3 font-semibold">{L('Configuración')}</th>
                <th className="px-4 py-3 font-semibold whitespace-nowrap">{L('Último uso reportado')}</th>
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
                    <td className={`px-4 py-3.5 text-xs font-semibold whitespace-nowrap ${st.cls}`}>● {st.label}</td>
                    <td className="px-4 py-3.5 text-muted">{ago(gw.seconds_since_sync)}</td>
                    <td className="px-4 py-3.5 text-muted tabular">
                      <Versions versions={gw.versions} />
                    </td>
                    <td className="px-4 py-3.5 text-muted">
                      {gw.last_version == null || gw.status === 'never' ? '—' : <>v{gw.last_version} {current ? <span className="text-ok">{L('(actual)')}</span> : <span className="text-warn">{L('(actual: v{current_version})', { current_version: data.current_version })}</span>}</>}
                    </td>
                    <td className="px-4 py-3.5 text-muted">{ago(gw.seconds_since_usage)}</td>
                    <td className="px-5 py-3.5">
                      {canManage && !gw.disabled && (
                        <div className="flex justify-end gap-1">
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

      {modal?.register && <RegisterModal onClose={() => setModal(null)} onDone={r => { setModal({ token: r }); load() }} />}
      {modal?.token && <TokenModal result={modal.token} cpUrl={cpUrl} onClose={() => setModal(null)} />}
    </div>
  )
}
