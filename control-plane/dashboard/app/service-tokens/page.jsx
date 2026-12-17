'use client'

// Service tokens: the console's API for automation (lib/service-tokens.js):
// scripts, Terraform, an identity bridge that provisions people.

import { useState, useEffect, useCallback } from 'react'
import Modal, { Field, Input, Btn } from '../../components/Modal'
import { usePermissions } from '../../components/usePermissions'
import { L, intlLocale } from '../../lib/i18n.js'
import { SCOPE_LABEL } from '../../components/scopeLabels.js'


const ago = (t) => {
  const s = (Date.now() - new Date(t).getTime()) / 1000
  if (s < 3600) return L('hace {v} min', { v: Math.max(1, Math.round(s / 60)) })
  if (s < 86400) return L('hace {v} h', { v: Math.round(s / 3600) })
  return L('hace {v} días', { v: Math.round(s / 86400) })
}

const day = (t) => (t ? new Date(t).toLocaleDateString(intlLocale(), { day: 'numeric', month: 'short', year: 'numeric' }) : '—')

function Reveal({ token, value, onClose }) {
  const [copied, setCopied] = useState(false)
  async function copy() {
    try {
      await navigator.clipboard.writeText(value)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch { /* stays selectable */ }
  }
  return (
    <Modal title={L('Token «{name}»', { name: token.name })} onClose={onClose} width="max-w-md">
      <div className="space-y-4">
        <p className="text-sm text-muted">
          {L('Es la única vez que se muestra. Guárdalo en el gestor de secretos de la automatización que lo va a usar: va en el encabezado')} <code className="font-mono">Authorization: Bearer …</code>.
        </p>
        <div className="flex gap-2">
          <code data-testid="revealed-token" className="flex-1 bg-app border border-border rounded-md px-3 py-2 font-mono text-xs text-strong break-all select-all">{value}</code>
          <button type="button" onClick={copy}
            className="flex-shrink-0 min-h-[40px] bg-card border border-border-strong rounded-md px-3 text-xs text-strong">
            {copied ? L('Copiado') : L('Copiar')}
          </button>
        </div>
        <Btn variant="secondary" onClick={onClose} className="w-full">{L('Ya lo guardé, cerrar')}</Btn>
      </div>
    </Modal>
  )
}

function NewToken({ scopes, choices, onSave, onClose }) {
  const [name, setName] = useState('')
  const [picked, setPicked] = useState([])
  const [days, setDays] = useState(90)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const toggle = (s) => setPicked(p => (p.includes(s) ? p.filter(x => x !== s) : [...p, s]))

  async function submit() {
    setSaving(true); setError('')
    try {
      const res = await fetch('/api/service-tokens', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, scopes: picked, expiresInDays: days }),
      })
      const d = await res.json()
      if (!res.ok) { setError(d.message ?? L('No se pudo crear.')); return }
      onSave(d)
    } catch { setError(L('No se pudo conectar con la consola.')) }
    finally { setSaving(false) }
  }

  return (
    <Modal title={L('Nuevo token de servicio')} onClose={onClose}>
      <div className="space-y-4">
        <Field label={L('Nombre *')} hint={L('Lo que lo usa: aparece así en Auditoría, como «token:nombre».')}>
          <Input value={name} onChange={e => setName(e.target.value)} placeholder="terraform" autoFocus />
        </Field>
        <fieldset className="space-y-1.5">
          <legend className="text-xs font-medium text-default mb-1">{L('Permisos *')}</legend>
          <div className="max-h-64 overflow-y-auto space-y-1.5 pr-1">
            {scopes.map(s => (
              <label key={s} className="flex items-start gap-2.5 text-sm text-default">
                <input type="checkbox" className="mt-0.5 h-4 w-4" checked={picked.includes(s)} onChange={() => toggle(s)} />
                <span>{SCOPE_LABEL[s] ?? s} <code className="text-xs text-muted font-mono">{s}</code></span>
              </label>
            ))}
          </div>
        </fieldset>
        <Field label={L('Vence en')}>
          <select value={days} onChange={e => setDays(Number(e.target.value))}
            className="w-full h-10 bg-raised border border-border rounded-md px-3 text-sm text-strong">
            {choices.map(d => <option key={d} value={d}>{L('{d} días', { d })}</option>)}
          </select>
        </Field>
        {error && <p role="alert" className="text-xs text-err">{error}</p>}
        <div className="flex gap-2 pt-1">
          <Btn variant="secondary" onClick={onClose} className="flex-1">{L('Cancelar')}</Btn>
          <Btn onClick={submit} disabled={saving || !name.trim() || !picked.length} className="flex-1">
            {saving ? L('Creando…') : L('Crear token')}
          </Btn>
        </div>
      </div>
    </Modal>
  )
}

export default function ServiceTokensPage() {
  const { can } = usePermissions()
  const canManage = can('tokens.manage')
  const [data, setData] = useState(null)
  const [creating, setCreating] = useState(false)
  const [reveal, setReveal] = useState(null)

  const load = useCallback(async () => {
    const res = await fetch('/api/service-tokens')
    setData(res.ok ? await res.json() : { tokens: [], scopes: [], expiryChoices: [] })
  }, [])
  useEffect(() => { load() }, [load])

  // An app that came to need a scope: added to the token it already has,
  // so nothing changes where the token is kept.
  async function add(t, scope) {
    if (!window.confirm(L('¿Agregarle {scope} a «{name}»? Desde ya puede hacer lo que ese permiso permite.', { scope, name: t.name }))) return
    const res = await fetch(`/api/service-tokens/${t.id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ addScopes: [scope] }),
    })
    if (!res.ok) window.alert((await res.json()).message ?? L('No se pudo agregar.'))
    load()
  }

  async function revoke(t) {
    if (!window.confirm(L('¿Revocar «{name}»? Lo que lo use deja de funcionar ya.', { name: t.name }))) return
    const res = await fetch(`/api/service-tokens/${t.id}`, { method: 'DELETE' })
    if (!res.ok) window.alert((await res.json()).message ?? L('No se pudo revocar.'))
    load()
  }

  const now = Date.now()
  return (
    <div className="px-4 py-6 md:px-10 md:py-8 max-w-screen-xl space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <h1 className="text-[26px] font-semibold text-strong tracking-tight">{L('Tokens de servicio')}</h1>
          <p className="text-sm text-muted max-w-2xl">
            {L('Para automatizar la consola desde scripts, Terraform o un servicio que da de alta personas. Cada token tiene solo los permisos que le des, vence en un año como máximo y queda en Auditoría con su nombre. No inicia sesión, no define contraseñas, no crea Owners ni otros tokens.')}
          </p>
        </div>
        {canManage && data && <Btn onClick={() => setCreating(true)}>{L('+ Nuevo token')}</Btn>}
      </div>

      <div className="bg-card border border-border rounded-card divide-y divide-border">
        {!data ? (
          <p className="px-5 py-8 text-sm text-muted">{L('Cargando…')}</p>
        ) : data.tokens.length === 0 ? (
          <p className="px-5 py-8 text-sm text-muted">{L('Todavía no hay tokens.')}</p>
        ) : data.tokens.map(t => {
          const expired = new Date(t.expires_at).getTime() <= now
          const off = t.revoked_at || expired
          return (
            <div key={t.id} data-testid="service-token" className={`px-5 py-4 flex flex-wrap items-start justify-between gap-3 ${off ? 'bg-raised' : ''}`}>
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-semibold text-strong">{t.name}</span>
                  <code className="text-xs font-mono text-muted">{t.token_prefix}…</code>
                  {t.revoked_at && <span className="text-xs text-warn">{L('revocado')}</span>}
                  {!t.revoked_at && expired && <span className="text-xs text-warn">{L('vencido')}</span>}
                </div>
                <div className="flex flex-wrap gap-1">
                  {t.scopes.map(s => <span key={s} className="text-xs text-default border border-border rounded px-2 py-0.5 font-mono">{s}</span>)}
                </div>
                {!off && t.missing?.map(m => (
                  <div key={m.scope} data-testid="token-missing" className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md bg-warn-light text-warn px-3 py-2 text-xs">
                    <span>
                      {L('Le falta')} <code className="font-mono font-semibold">{m.scope}</code> ({SCOPE_LABEL[m.scope] ?? m.scope}): {m.times === 1
                        ? L('la consola se lo negó una vez, {when}.', { when: ago(m.last_at) })
                        : L('la consola se lo negó {n} veces, la última {when}.', { n: m.times, when: ago(m.last_at) })}
                    </span>
                    {canManage && (
                      <button type="button" onClick={() => add(t, m.scope)} data-testid="token-add-scope"
                        className="min-h-[32px] px-2.5 rounded-md border border-warn bg-card text-warn font-semibold hover:bg-raised">
                        {L('Agregar {scope}', { scope: m.scope })}
                      </button>
                    )}
                  </div>
                ))}
                <div className="text-xs text-muted">
                  {L('Creado el')} {day(t.created_at)}{t.created_by_email ? ' ' + L('por {email}', { email: t.created_by_email }) : ''} {L('· vence el')} {day(t.expires_at)} ·
                  {t.last_used_at ? L(' usado por última vez el {last_used_at}', { last_used_at: day(t.last_used_at) }) : L(' nunca usado')}
                </div>
              </div>
              {canManage && !t.revoked_at && (
                <button type="button" onClick={() => revoke(t)}
                  className="min-h-[36px] px-2.5 rounded-md text-[13px] text-err hover:bg-err-light">{L('Revocar')}</button>
              )}
            </div>
          )
        })}
      </div>

      {creating && data && (
        <NewToken scopes={data.scopes} choices={data.expiryChoices}
          onClose={() => setCreating(false)}
          onSave={(d) => { setCreating(false); setReveal(d); load() }} />
      )}
      {reveal && <Reveal token={reveal.token} value={reveal.value} onClose={() => setReveal(null)} />}
    </div>
  )
}
