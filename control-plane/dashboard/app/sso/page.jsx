'use client'

// Signing in with the organization's identity provider (lib/sso.js):
// Google Workspace, or any OpenID Connect provider (Microsoft Entra ID,
// Okta...). Only Owners change it; Admins and Auditors see it.

import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import { Field, Input, Btn } from '../../components/Modal'
import { usePermissions } from '../../components/usePermissions'
import { L, tr, M } from '../../lib/i18n.js'
import { GOOGLE_SCOPES } from '../../lib/google-scopes.js'

// Gmail, Drive, Calendar, Docs, Sheets, Slides and Tasks: the scopes of
// Google's MCP servers, for the people's own accounts (ADR-0027).
const ALL_GOOGLE = [...new Set(Object.values(GOOGLE_SCOPES).flat())].sort()
const isGoogleIssuer = (f) => f.kind === 'google' || /^https:\/\/accounts\.google\.com\/?$/.test(f.issuer.trim())

const KINDS = tr([
  { id: 'google', label: M('Google Workspace') },
  { id: 'oidc', label: M('Otro proveedor (OpenID Connect)') },
])

export default function SsoPage() {
  const { can, ready } = usePermissions()
  const canManage = can('sso.manage')
  const [data, setData] = useState(null)
  const [form, setForm] = useState(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [connectors, setConnectors] = useState([])

  const load = useCallback(async () => {
    const res = await fetch('/api/sso')
    const d = res.ok ? await res.json() : { provider: null, callbackUrl: null }
    setData(d)
    // Connectors this provider can install (ADR-0028).
    const c = await fetch('/api/connectors').then(r => (r.ok ? r.json() : null)).catch(() => null)
    setConnectors((c?.connectors ?? []).filter(x => x.ssoMatches && !x.installed))
    const p = d.provider
    setForm({
      kind: p?.kind ?? 'google', issuer: p?.kind === 'oidc' ? p.issuer : '', clientId: p?.clientId ?? '',
      clientSecret: '', domains: (p?.domains ?? []).join(', '), enforce: p?.enforce ?? false, enabled: p?.enabled ?? true,
      provision: p?.provision ?? 'none', dataScopes: (p?.dataScopes ?? []).join('\n'),
    })
  }, [])
  useEffect(() => { load() }, [load])

  const set = (k, v) => setForm(f => ({ ...f, [k]: v }))

  async function save() {
    setSaving(true); setError(''); setNotice('')
    try {
      const res = await fetch('/api/sso', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          kind: form.kind, issuer: form.kind === 'oidc' ? form.issuer : undefined, clientId: form.clientId,
          clientSecret: form.clientSecret || undefined,
          domains: form.domains.split(/[\s,]+/).map(s => s.trim()).filter(Boolean),
          enforce: form.enforce, enabled: form.enabled, provision: form.provision,
          dataScopes: form.dataScopes.split(/[\s,]+/).filter(Boolean),
        }),
      })
      const d = await res.json()
      if (!res.ok) { setError(d.message ?? L('No se pudo guardar.')); return }
      setNotice(L('Guardado. Pruébalo desde otra ventana antes de exigirlo.'))
      await load()
    } catch { setError(L('No se pudo conectar con la consola.')) }
    finally { setSaving(false) }
  }

  async function remove() {
    if (!window.confirm(L('¿Quitar el ingreso con SSO? Todas las personas vuelven a entrar con su contraseña.'))) return
    await fetch('/api/sso', { method: 'DELETE' })
    setNotice('Quitado.')
    await load()
  }

  if (!data || !form || !ready) return <div className="px-4 py-6 md:px-10 md:py-8 text-sm text-muted">{L('Cargando…')}</div>
  const p = data.provider

  return (
    <div className="px-4 py-6 md:px-10 md:py-8 max-w-3xl space-y-6">
      <div className="space-y-1">
        <h1 className="text-[26px] font-semibold text-strong tracking-tight">{L('Ingreso con SSO')}</h1>
        <p className="text-sm text-muted">
          {L('Las personas entran a la consola y a las aplicaciones (como el portal de chat) con la cuenta de la organización. Solo entra quien ya está en Usuarios con ese correo: nadie se crea al ingresar. El segundo factor es el del proveedor: exígelo ahí (en Google Workspace, la verificación en 2 pasos).')}
        </p>
      </div>

      {!data.callbackUrl ? (
        <p role="status" className="text-sm text-warn bg-warn-light rounded-card px-4 py-3">
          {L('Falta la dirección pública de la consola: define')} <code className="font-mono">STRATUM_CONSOLE_URL</code> {L('(https).')}
        </p>
      ) : (
        <div className="bg-card border border-border rounded-card px-5 py-4 text-sm space-y-1">
          <div className="text-muted">{L('Dirección de retorno, para registrar en el proveedor:')}</div>
          <code className="font-mono text-strong break-all select-all" data-testid="sso-callback">{data.callbackUrl}</code>
        </div>
      )}

      {p && (
        <p className="text-sm" data-testid="sso-state">
          {p.enabled ? L('Activo para {domains}', { domains: p.domains.join(', ') }) : L('Apagado para {domains}', { domains: p.domains.join(', ') })}
          {p.enforce ? L(', y la contraseña ya no sirve (salvo para los Owners).') : L('; la contraseña sigue sirviendo.')}
          {p.provision === 'pending' ? L(' Quien entra sin estar en Usuarios espera aprobación.') : ''}
          {p.dataScopes?.length ? L(' Al entrar, cada persona da acceso a sus datos ({n} permisos).', { n: p.dataScopes.length }) : ''}
        </p>
      )}

      {connectors.map(c => (
        <p key={c.id} className="text-sm bg-accent-light rounded-card px-4 py-3" data-testid="sso-connector">
          {L('Con este proveedor puedes instalar {name}: sus aplicaciones (correo, agenda, archivos…) quedan listas con la cuenta de cada persona.', { name: c.name })}{' '}
          <Link href="/mcp" className="text-accent-text underline underline-offset-2">{L('Instalarlo en Herramientas MCP')}</Link>
        </p>
      ))}

      <fieldset disabled={!canManage || saving} className="bg-card border border-border rounded-card p-5 space-y-4">
        <Field label={L('Proveedor')}>
          <select value={form.kind} onChange={e => set('kind', e.target.value)}
            className="w-full h-10 bg-raised border border-border rounded-md px-3 text-sm text-strong">
            {KINDS.map(k => <option key={k.id} value={k.id}>{k.label}</option>)}
          </select>
        </Field>
        {form.kind === 'google' ? (
          <p className="text-xs text-muted">
            {L('En Google Cloud (un proyecto de tu organización): APIs y servicios → Pantalla de consentimiento (tipo Interno) → Credenciales → ID de cliente de OAuth, tipo Aplicación web, con la dirección de retorno de arriba. Solo entran cuentas de Google Workspace de los dominios de abajo.')}
          </p>
        ) : (
          <Field label={L('Emisor (issuer)')} hint={L('Su configuración tiene que estar en <emisor>/.well-known/openid-configuration.')}>
            <Input value={form.issuer} onChange={e => set('issuer', e.target.value)}
              placeholder="https://login.microsoftonline.com/<tenant>/v2.0" />
          </Field>
        )}
        <Field label={L('Client ID')}>
          <Input value={form.clientId} onChange={e => set('clientId', e.target.value)} />
        </Field>
        <Field label={L('Client secret')} hint={p ? L('Guardado ({clientSecretHint}). Déjalo vacío para no cambiarlo.', { clientSecretHint: p.clientSecretHint }) : L('Se guarda cifrado.')}>
          <Input type="password" value={form.clientSecret} onChange={e => set('clientSecret', e.target.value)} autoComplete="off" />
        </Field>
        <Field label={L('Dominios')} hint={L('Los del correo de las personas, separados por comas: acme.com, acme.com.uy. Un correo público (gmail.com, outlook.com…) solo se acepta con la consola en localhost, para probar.')}>
          <Input value={form.domains} onChange={e => set('domains', e.target.value)} placeholder="acme.com" />
        </Field>
        <Field label={L('Quien entra y todavía no está en Usuarios')}
          hint={form.provision === 'pending'
            ? L('Queda en Usuarios sin acceso ni equipo, hasta que un Owner o un Admin apruebe su ingreso y le asigne un equipo. Mientras tanto no usa la consola, las aplicaciones ni los gateways.')
            : L('No entra: hay que dar de alta a la persona o invitarla antes.')}>
          <select value={form.provision} onChange={e => set('provision', e.target.value)} data-testid="sso-provision"
            className="w-full h-10 bg-raised border border-border rounded-md px-3 text-sm text-strong">
            <option value="none">{L('No entra')}</option>
            <option value="pending">{L('Queda pendiente de aprobación')}</option>
          </select>
        </Field>
        <Field label={L('Pedir también acceso a los datos de la persona')}
          hint={L('Scopes, uno por línea. Al entrar, el proveedor le pide a cada persona permiso para estos datos (su correo, sus archivos, su calendario), una sola vez. Los servidores MCP con la credencial «La cuenta de cada persona» los usan en su nombre. Vacío: solo se pide entrar, y quien ya dio permiso lo pierde. El proveedor tiene que ser el dueño de los datos: Google directamente, no a través de otro proveedor como Auth0.')}>
          <textarea value={form.dataScopes} onChange={e => set('dataScopes', e.target.value)} rows={4} data-testid="sso-data-scopes"
            className="w-full bg-raised border border-border rounded-md px-3 py-2 text-xs font-mono text-strong"
            placeholder="https://www.googleapis.com/auth/gmail.readonly" />
          {isGoogleIssuer(form) && (
            <button type="button" className="mt-1.5 text-xs text-accent-text hover:underline" data-testid="sso-google-scopes"
              onClick={() => set('dataScopes', ALL_GOOGLE.join('\n'))}>
              {L('Proponer los de Google Workspace (Gmail, Drive, Calendar, Docs, Sheets, Slides, Tasks)')}
            </button>
          )}
        </Field>
        <label className="flex items-start gap-2.5 text-sm text-default">
          <input type="checkbox" className="mt-0.5 h-4 w-4" checked={form.enabled} onChange={e => set('enabled', e.target.checked)} />
          <span>{L('Activo')}</span>
        </label>
        <label className="flex items-start gap-2.5 text-sm text-default">
          <input type="checkbox" className="mt-0.5 h-4 w-4" checked={form.enforce} onChange={e => set('enforce', e.target.checked)} />
          <span>
            {L('Exigir SSO')}
            <span className="block text-xs text-muted mt-0.5">
              {L('La contraseña deja de servir para esos dominios, en la consola y en las aplicaciones. Los Owners la conservan, con su segundo factor, para entrar si el proveedor falla.')}
            </span>
          </span>
        </label>
        {error && <p role="alert" className="text-xs text-err">{error}</p>}
        {notice && <p role="status" className="text-xs text-muted">{notice}</p>}
        {canManage && (
          <div className="flex flex-wrap gap-2 pt-1">
            <Btn onClick={save} disabled={saving}>{saving ? L('Guardando…') : L('Guardar')}</Btn>
            {p && <Btn variant="secondary" onClick={remove}>{L('Quitar')}</Btn>}
          </div>
        )}
      </fieldset>
    </div>
  )
}
