'use client'

// Machine clients: OAuth 2.0 client credentials for the API v1
// (lib/machine-clients.js, docs/console/api-v1.md).

import { useState, useEffect, useCallback } from 'react'
import Modal, { Field, Input, Btn } from '../../components/Modal'
import { usePermissions } from '../../components/usePermissions'
import { L, tr, intlLocale, M } from '../../lib/i18n.js'
import { SCOPE_LABEL } from '../../components/scopeLabels.js'

const METHOD = tr({
  client_secret: M('Secreto'),
  private_key_jwt: M('Clave pública (private_key_jwt)'),
})

const day = (t) => (t ? new Date(t).toLocaleDateString(intlLocale(), { day: 'numeric', month: 'short', year: 'numeric' }) : '—')

async function send(url, method, body) {
  try {
    const res = await fetch(url, {
      method, headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined,
    })
    const d = await res.json().catch(() => ({}))
    return res.ok ? { ok: true, data: d } : { ok: false, message: d.message ?? L('No se pudo.') }
  } catch {
    return { ok: false, message: L('No se pudo conectar con la consola.') }
  }
}

function Copyable({ value, testid }) {
  const [copied, setCopied] = useState(false)
  async function copy() {
    try {
      await navigator.clipboard.writeText(value)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch { /* stays selectable */ }
  }
  return (
    <div className="flex gap-2">
      <code data-testid={testid} className="flex-1 min-w-0 bg-app border border-border rounded-md px-3 py-2 font-mono text-xs text-strong break-all select-all">{value}</code>
      <button type="button" onClick={copy}
        className="flex-shrink-0 min-h-[40px] bg-card border border-border-strong rounded-md px-3 text-xs text-strong">
        {copied ? L('Copiado') : L('Copiar')}
      </button>
    </div>
  )
}

function Reveal({ client, secret, onClose }) {
  return (
    <Modal title={L('Cliente «{name}»', { name: client.name })} onClose={onClose} width="max-w-md">
      <div className="space-y-4">
        <p className="text-xs font-medium text-default">client_id</p>
        <Copyable value={client.client_id} testid="revealed-client-id" />
        {secret && <>
          <p className="text-sm text-muted">
            {L('El secreto se muestra solo esta vez. Guárdalo en el gestor de secretos de la integración: con el client_id, pide tokens de acceso de 15 minutos.')}
          </p>
          <Copyable value={secret} testid="revealed-client-secret" />
        </>}
        <Btn variant="secondary" onClick={onClose} className="w-full">{secret ? L('Ya lo guardé, cerrar') : L('Cerrar')}</Btn>
      </div>
    </Modal>
  )
}

function Editor({ client, scopes, onSave, onClose }) {
  const [name, setName] = useState(client?.name ?? '')
  const [method, setMethod] = useState(client?.auth_method ?? 'client_secret')
  const [keys, setKeys] = useState('')
  const [picked, setPicked] = useState(client?.scopes ?? [])
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const toggle = (s) => setPicked(p => (p.includes(s) ? p.filter(x => x !== s) : [...p, s]))
  const ready = name.trim() && picked.length && (client || method === 'client_secret' || keys.trim())

  async function submit() {
    setSaving(true); setError('')
    const body = { name, scopes: picked }
    if (!client) body.authMethod = method
    if (method === 'private_key_jwt' && keys.trim()) body.publicKeys = keys
    const r = client
      ? await send(`/api/machine-clients/${client.id}`, 'PATCH', body)
      : await send('/api/machine-clients', 'POST', body)
    setSaving(false)
    if (!r.ok) { setError(r.message); return }
    onSave(r.data)
  }

  return (
    <Modal title={client ? L('Editar cliente OAuth') : L('Nuevo cliente OAuth')} onClose={onClose}>
      <div className="space-y-4">
        <Field label={L('Nombre *')} hint={L('Lo que lo usa: aparece así en Auditoría, como «client:nombre».')}>
          <Input value={name} onChange={e => setName(e.target.value)} placeholder="terraform" autoFocus />
        </Field>
        {!client && (
          <fieldset className="space-y-1.5">
            <legend className="text-xs font-medium text-default mb-1">{L('Cómo se autentica')}</legend>
            {['client_secret', 'private_key_jwt'].map(m => (
              <label key={m} className="flex items-start gap-2.5 text-sm text-default">
                <input type="radio" name="auth-method" className="mt-0.5 h-4 w-4" checked={method === m} onChange={() => setMethod(m)} />
                <span>{METHOD[m]}</span>
              </label>
            ))}
          </fieldset>
        )}
        {method === 'private_key_jwt' && (
          <Field label={client ? L('Claves públicas nuevas') : L('Clave pública *')}
            hint={`${L('PEM, JWK o un JWK set; RSA de 2048 bits o más, o EC P-256; hasta 3, para rotarlas sin cortes. La privada no sale de donde corre el cliente.')}${client ? ` ${L('Vacío: quedan las que están.')}` : ''}`}>
            <textarea value={keys} onChange={e => setKeys(e.target.value)} rows={5} spellCheck={false}
              placeholder="-----BEGIN PUBLIC KEY-----"
              className="w-full bg-raised border border-border rounded-md px-3 py-2 text-xs font-mono text-strong" />
          </Field>
        )}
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
        {error && <p role="alert" className="text-xs text-err">{error}</p>}
        <div className="flex gap-2 pt-1">
          <Btn variant="secondary" onClick={onClose} className="flex-1">{L('Cancelar')}</Btn>
          <Btn onClick={submit} disabled={saving || !ready} className="flex-1">
            {saving ? L('Guardando…') : client ? L('Guardar') : L('Crear cliente')}
          </Btn>
        </div>
      </div>
    </Modal>
  )
}

export default function MachineClientsPage() {
  const { can } = usePermissions()
  const canManage = can('tokens.manage')
  const [data, setData] = useState(null)
  const [editing, setEditing] = useState(null) // { client } or { client: null }
  const [reveal, setReveal] = useState(null)
  const [note, setNote] = useState({})

  const load = useCallback(async () => {
    const r = await send('/api/machine-clients', 'GET')
    setData(r.ok ? r.data : { clients: [], scopes: [] })
  }, [])
  useEffect(() => { load() }, [load])

  async function rotate(c) {
    if (!window.confirm(L('¿Generar un secreto nuevo para «{name}»? El anterior sigue funcionando 24 horas, para cambiarlo sin cortes.', { name: c.name }))) return
    const r = await send(`/api/machine-clients/${c.id}`, 'POST', { action: 'rotate-secret' })
    if (r.ok) setReveal({ client: c, secret: r.data.secret })
    else setNote(n => ({ ...n, [c.id]: r.message }))
    load()
  }
  async function revoke(c) {
    if (!window.confirm(L('¿Revocar «{name}»? Sus tokens de acceso dejan de funcionar ya.', { name: c.name }))) return
    const r = await send(`/api/machine-clients/${c.id}`, 'DELETE')
    if (!r.ok) setNote(n => ({ ...n, [c.id]: r.message }))
    load()
  }

  return (
    <div className="px-4 py-6 md:px-10 md:py-8 max-w-screen-xl space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <h1 className="text-[26px] font-semibold text-strong tracking-tight">{L('Clientes OAuth')}</h1>
          <p className="text-sm text-muted max-w-2xl">
            {L('Para integraciones que piden su propio token con OAuth 2.0 (client credentials): Terraform, ServiceNow, Okta Workflows. Cada token dura 15 minutos y tiene solo los permisos que le des; revocar un cliente o quitarle un permiso corta sus tokens al instante.')}
          </p>
        </div>
        {canManage && data?.issuer && <Btn onClick={() => setEditing({ client: null })}>{L('+ Nuevo cliente')}</Btn>}
      </div>

      {data && (data.tokenEndpoint ? (
        <div className="bg-card border border-border rounded-[10px] px-5 py-4 space-y-2">
          <p className="text-xs font-medium text-default">{L('Endpoint de tokens')}</p>
          <Copyable value={data.tokenEndpoint} testid="token-endpoint" />
          <p className="text-xs text-muted">
            {L('grant_type=client_credentials, con el secreto (Basic o en el formulario) o con una aserción firmada con la clave del cliente. El token va en')} <code className="font-mono">Authorization: Bearer …</code> {L('contra')} <code className="font-mono">/api/v1</code>.
          </p>
        </div>
      ) : (
        <p role="status" className="text-sm text-warn">{L('OAuth necesita la dirección pública de la consola: configura STRATUM_CONSOLE_URL (en el chart, console.publicUrl).')}</p>
      ))}

      <div className="bg-card border border-border rounded-[10px] divide-y divide-border">
        {!data ? (
          <p className="px-5 py-8 text-sm text-muted">{L('Cargando…')}</p>
        ) : data.clients.length === 0 ? (
          <p className="px-5 py-8 text-sm text-muted">{L('Todavía no hay clientes.')}</p>
        ) : data.clients.map(c => (
          <div key={c.id} data-testid="machine-client" className={`px-5 py-4 flex flex-wrap items-start justify-between gap-3 ${c.revoked_at ? 'bg-raised' : ''}`}>
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-semibold text-strong">{c.name}</span>
                <code className="text-xs font-mono text-muted break-all">{c.client_id}</code>
                <span className="text-xs text-default border border-border rounded px-1.5 py-0.5">{METHOD[c.auth_method]}</span>
                {c.revoked_at && <span className="text-xs text-warn">{L('revocado')}</span>}
              </div>
              <div className="flex flex-wrap gap-1">
                {c.scopes.map(s => <span key={s} className="text-xs text-default border border-border rounded px-2 py-0.5 font-mono">{s}</span>)}
              </div>
              <div className="text-xs text-muted">
                {L('Creado el')} {day(c.created_at)}{c.created_by_email ? ' ' + L('por {email}', { email: c.created_by_email }) : ''} ·
                {c.last_used_at ? L(' último token el {when}', { when: day(c.last_used_at) }) : L(' nunca usado')}
                {c.secret_hint && <> · {L('secreto')} <code className="font-mono">{c.secret_hint}</code></>}
                {c.public_keys?.length ? <> · {L('claves')} <code className="font-mono break-all">{c.public_keys.map(k => k.kid).join(', ')}</code></> : null}
              </div>
              {note[c.id] && <p role="status" className="text-xs text-err">{note[c.id]}</p>}
            </div>
            {canManage && !c.revoked_at && (
              <div className="flex flex-wrap gap-1">
                <button type="button" onClick={() => setEditing({ client: c })}
                  className="min-h-[36px] px-2.5 rounded-md text-[13px] text-strong hover:bg-raised">{L('Editar')}</button>
                {c.auth_method === 'client_secret' && (
                  <button type="button" onClick={() => rotate(c)}
                    className="min-h-[36px] px-2.5 rounded-md text-[13px] text-strong hover:bg-raised">{L('Rotar secreto')}</button>
                )}
                <button type="button" onClick={() => revoke(c)}
                  className="min-h-[36px] px-2.5 rounded-md text-[13px] text-err hover:bg-err-light">{L('Revocar')}</button>
              </div>
            )}
          </div>
        ))}
      </div>

      {editing && data && (
        <Editor client={editing.client} scopes={data.scopes}
          onClose={() => setEditing(null)}
          onSave={(d) => {
            setEditing(null)
            if (!editing.client) setReveal({ client: d.client, secret: d.secret })
            load()
          }} />
      )}
      {reveal && <Reveal client={reveal.client} secret={reveal.secret} onClose={() => setReveal(null)} />}
    </div>
  )
}
