'use client'
// Herramientas MCP (lib/mcp.js, ADR-0016): the MCP servers agents reach
// through the gateway at /mcp/<name>, with the credential kept here. Which
// tools each team may call is in its policy.

import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import Modal, { Field, Input, Select, Btn } from '../../components/Modal'
import { usePermissions } from '../../components/usePermissions'
import GatewayGroupsPicker, { groupNames } from '../../components/GatewayGroupsPicker'
import { L } from '../../lib/i18n.js'
import { scopesFor } from '../../lib/google-scopes.js'
import Connectors from './Connectors.jsx'

const ago = (t) => {
  const m = Math.max(0, Math.round((Date.now() - new Date(t)) / 60_000))
  return m < 1 ? L('hace un momento') : m < 60 ? L('hace {m} min', { m }) : m < 1440 ? L('hace {v1} h', { v1: Math.round(m / 60) }) : L('hace {v1} días', { v1: Math.round(m / 1440) })
}

// What the server offers, as a gateway listed it (tools/list; the console
// never calls the servers). "Solo lee" is what the server says: a hint.
function Tools({ s }) {
  if (!s.tools_at) return <div className="text-xs text-subtle mt-1">{L('Ningún gateway informó sus herramientas todavía.')}</div>
  if (s.tools_error) return <div className="text-xs text-warn mt-1" data-testid="mcp-tools-error">{L('No se pudieron listar sus herramientas ({tools_at}): {tools_error}', { tools_at: ago(s.tools_at), tools_error: s.tools_error })}</div>
  const tools = s.tools ?? []
  return (
    <details className="text-xs mt-1" data-testid="mcp-tools">
      <summary className="cursor-pointer text-muted">{tools.length === 1 ? L('1 herramienta') : L('{n} herramientas', { n: tools.length })} {L('· vistas')} {ago(s.tools_at)}</summary>
      <ul className="mt-1 flex flex-col gap-0.5">
        {tools.map(t => (
          <li key={t.name}>
            <span className="font-mono text-strong">{t.name}</span>
            {t.read_only && <span className="ml-1 text-subtle">{L('· el servidor dice que solo lee')}</span>}
            {t.description && <span className="text-muted"> — {t.description}</span>}
          </li>
        ))}
      </ul>
    </details>
  )
}

function ServerModal({ server, groups = [], onClose, onSaved }) {
  const editing = Boolean(server)
  // Gateway groups it is available in (ADR-0030); null: every group.
  const [where, setWhere] = useState(server?.gateway_groups ?? null)
  const [form, setForm] = useState({
    name: server?.name ?? '',
    description: server?.description ?? '',
    url: server?.url ?? '',
    authKind: server?.auth_kind ?? 'header',
    authHeader: server?.auth_header ?? L('Authorization'),
    secret: '',
    githubAppId: server?.github_app_id ?? '',
    githubInstallationId: server?.github_installation_id ?? '',
    githubApiUrl: server?.github_api_url ?? '',
    privateKey: '',
    googleKey: '',
    googleScopes: (server?.google_scopes ?? []).join('\n'),
    googleSubject: server?.google_subject ?? '',
    personScopes: (server?.person_scopes ?? []).join('\n'),
    enabled: server?.enabled ?? true,
    alwaysOn: server?.always_on ?? false,
  })
  const app = form.authKind === 'github_app'
  const wasApp = server?.auth_kind === 'github_app'
  const google = form.authKind === 'google_sa'
  const wasGoogle = server?.auth_kind === 'google_sa'
  const person = form.authKind === 'sso_person'
  const wasPerson = server?.auth_kind === 'sso_person'
  const managed = Boolean(server?.connector_id)
  const proposed = scopesFor(form.url)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const set = (k, v) => setForm(f => {
    const next = { ...f, [k]: v }
    // A Google server's scopes, proposed when none were typed.
    if ((k === 'authKind' || k === 'url') && next.authKind === 'google_sa' && !next.googleScopes.trim()) next.googleScopes = (scopesFor(next.url) ?? []).join('\n')
    if ((k === 'authKind' || k === 'url') && next.authKind === 'sso_person' && !next.personScopes.trim()) next.personScopes = (scopesFor(next.url) ?? []).join('\n')
    return next
  })

  async function save() {
    setSaving(true); setError('')
    const body = { description: form.description, url: form.url, enabled: form.enabled, alwaysOn: form.alwaysOn }
    if (!editing) body.name = form.name
    if (groups.length > 1 && JSON.stringify(where) !== JSON.stringify(server?.gateway_groups ?? null)) body.gatewayGroups = where
    if (managed) {
      // A connector's server (ADR-0028): only what is the organization's;
      // the description only when written here (it then wins over the connector's).
      delete body.url
      if (form.description === (server.description ?? '')) delete body.description
    } else if (app) {
      // A GitHub App (ADR-0025): its ids, and its key if one was pasted
      // (empty, the kept one stays).
      Object.assign(body, { authKind: 'github_app', githubAppId: form.githubAppId, githubInstallationId: form.githubInstallationId,
        githubApiUrl: form.githubApiUrl || null })
      if (form.privateKey) body.privateKey = form.privateKey
    } else if (google) {
      // A Google service account (ADR-0026): its scopes and mailbox, and its
      // key if one was pasted (empty, the kept one stays).
      Object.assign(body, { authKind: 'google_sa', googleScopes: form.googleScopes, googleSubject: form.googleSubject.trim() || null })
      if (form.googleKey) body.googleKey = form.googleKey
    } else if (person) {
      // Each person's own account, given at sign-in (ADR-0027): no secret here.
      Object.assign(body, { authKind: 'sso_person', personScopes: form.personScopes })
    } else {
      if (wasApp || wasGoogle || wasPerson) body.authKind = 'header'
      // A value typed now replaces the kept one; empty, the kept one stays
      // (under another header, if that changed).
      if (form.secret) Object.assign(body, { authHeader: form.authHeader, secret: form.secret })
      else if (editing && server.secret_hint && !wasApp && !wasGoogle && !wasPerson && form.authHeader !== server.auth_header) body.authHeader = form.authHeader
    }
    const res = await fetch(editing ? `/api/mcp-servers/${server.id}` : '/api/mcp-servers', {
      method: editing ? 'PATCH' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    })
    const data = await res.json().catch(() => ({}))
    setSaving(false)
    if (!res.ok) return setError(data.message ?? L('No se pudo guardar.'))
    onSaved()
  }

  async function detach() {
    setSaving(true); setError('')
    const res = await fetch(`/api/mcp-servers/${server.id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ detach: true }),
    })
    const data = await res.json().catch(() => ({}))
    setSaving(false)
    if (!res.ok) return setError(data.message ?? L('No se pudo guardar.'))
    onSaved()
  }

  async function forget() {
    setSaving(true); setError('')
    const res = await fetch(`/api/mcp-servers/${server.id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ secret: null, authHeader: null }),
    })
    const data = await res.json().catch(() => ({}))
    setSaving(false)
    if (!res.ok) return setError(data.message ?? L('No se pudo guardar.'))
    onSaved()
  }

  return (
    <Modal title={editing ? L('Servidor MCP {name}', { name: server.name }) : L('Nuevo servidor MCP')} onClose={onClose} width="max-w-xl">
      <div className="space-y-4">
        {!editing && (
          <Field label={L('Nombre')} hint={L('Los agentes lo usan en la dirección /mcp/nombre del gateway. Minúsculas, números y guiones; no cambia después.')}>
            <Input id="mcp-name" value={form.name} onChange={e => set('name', e.target.value.toLowerCase())} placeholder="tickets" autoFocus />
          </Field>
        )}
        <Field label={L('Para qué es')} hint={L('Opcional.')}>
          <Input id="mcp-description" value={form.description} onChange={e => set('description', e.target.value)} placeholder={L('Crear y buscar tickets de soporte')} />
        </Field>
        {managed ? (
          <div className="bg-raised rounded-lg px-3 py-2 text-xs space-y-1" data-testid="mcp-managed">
            <p className="text-default">{L('Lo maneja el conector {connector}: su dirección, la cuenta de cada persona como credencial y sus scopes vienen de él y se actualizan con tu aprobación.', { connector: server.connector_id })}</p>
            <p className="font-mono text-muted break-all">{server.url}</p>
            <p className="text-muted">{L('Si escribes una descripción, queda la tuya; vacía, vuelve la del conector.')}</p>
            <button type="button" className="text-accent-text underline underline-offset-2" disabled={saving} onClick={detach} data-testid="mcp-detach">
              {L('Desvincular: pasa a ser un servidor común, como está, y deja de actualizarse')}
            </button>
          </div>
        ) : (
        <>
        <Field label="URL" hint={L('El endpoint Streamable HTTP del servidor, como lo alcanza el gateway desde tu red. La consola nunca lo llama.')}>
          <Input id="mcp-url" value={form.url} onChange={e => set('url', e.target.value)} placeholder={L('https://mcp.tickets.interno/mcp')} />
        </Field>
        <Field label={L('Credencial')}>
          <Select id="mcp-auth-kind" value={form.authKind} onChange={e => set('authKind', e.target.value)}>
            <option value="header">{L('Un encabezado y su valor')}</option>
            <option value="github_app">{L('GitHub App')}</option>
            <option value="google_sa">{L('Cuenta de servicio de Google (delegación de todo el dominio)')}</option>
            <option value="sso_person">{L('La cuenta de cada persona (la del ingreso con SSO)')}</option>
          </Select>
        </Field>
        {person ? (
          <div className="space-y-3" data-testid="mcp-person">
            <p className="text-xs text-muted">{L('Cada persona usa su propia cuenta: al entrar con el SSO de la organización, el proveedor le pide permiso para sus datos una sola vez, y el gateway usa ese permiso en su nombre. Sirve con Gmail de cualquier cuenta, sin delegación de todo el dominio. Los scopes tienen que estar también en Ingreso con SSO → Pedir también acceso a los datos de la persona. Un agente sin persona no lo usa. Necesita gateways 1.4.')}</p>
            <Field label={L('Scopes')} hint={L('Uno por línea: los que necesita este servidor. Quien entró antes de que se pidieran vuelve a entrar para darlos.')}>
              <textarea id="mcp-person-scopes" rows={4} spellCheck={false}
                className="w-full bg-card border border-border-strong rounded-md px-3 py-2 font-mono text-xs text-strong placeholder-subtle focus:outline-none focus:ring-2 focus:ring-accent-text/30 focus:border-accent-text"
                value={form.personScopes} onChange={e => set('personScopes', e.target.value)} placeholder="https://www.googleapis.com/auth/gmail.readonly" />
            </Field>
            {proposed && form.personScopes.trim() !== proposed.join('\n') && (
              <button type="button" className="text-xs text-accent-text hover:underline" data-testid="mcp-person-propose"
                onClick={() => setForm(f => ({ ...f, personScopes: proposed.join('\n') }))}>
                {L('Usar los scopes que pide este servidor de Google')}
              </button>
            )}
          </div>
        ) : google ? (
          <div className="space-y-3" data-testid="mcp-google">
            <p className="text-xs text-muted">{L('Para Gmail, Drive, Calendar y los demás servidores MCP de Google Workspace. El gateway firma con la clave de la cuenta de servicio y le pide a Google un token para la persona de cada pedido, por su email: el agente actúa como esa persona. Solo para quienes entraron con el SSO de la organización, con Exigir SSO encendido. Necesita gateways 1.3.')}</p>
            {wasGoogle && server.google_client_id && (
              <p className="text-xs text-default" data-testid="mcp-google-client">
                {L('ID de cliente para autorizar en la consola de administración de Google (Seguridad → Controles de API → Delegación de todo el dominio):')}{' '}
                <code className="font-mono text-strong select-all">{server.google_client_id}</code>
              </p>
            )}
            <Field label={L('Clave de la cuenta de servicio')} hint={wasGoogle && server.secret_hint
              ? L('Guardada: {email} ({secret_hint}). Vacío: queda la guardada.', { email: server.google_client_email, secret_hint: server.secret_hint })
              : L('El archivo JSON que descargaste de Google Cloud (IAM → Cuentas de servicio → Claves), completo. Se guarda cifrada.')}>
              <textarea id="mcp-google-key" rows={4} autoComplete="off" spellCheck={false}
                className="w-full bg-card border border-border-strong rounded-md px-3 py-2 font-mono text-xs text-strong placeholder-subtle focus:outline-none focus:ring-2 focus:ring-accent-text/30 focus:border-accent-text"
                value={form.googleKey} onChange={e => set('googleKey', e.target.value)} placeholder='{"type": "service_account", …}' />
            </Field>
            <Field label={L('Scopes')} hint={L('Uno por línea: los mismos que delegaste a la cuenta de servicio. Si falta uno, Google rechaza el token.')}>
              <textarea id="mcp-google-scopes" rows={4} spellCheck={false}
                className="w-full bg-card border border-border-strong rounded-md px-3 py-2 font-mono text-xs text-strong placeholder-subtle focus:outline-none focus:ring-2 focus:ring-accent-text/30 focus:border-accent-text"
                value={form.googleScopes} onChange={e => set('googleScopes', e.target.value)} placeholder="https://www.googleapis.com/auth/gmail.readonly" />
            </Field>
            {proposed && form.googleScopes.trim() !== proposed.join('\n') && (
              <button type="button" className="text-xs text-accent-text hover:underline" data-testid="mcp-google-propose"
                onClick={() => setForm(f => ({ ...f, googleScopes: proposed.join('\n') }))}>
                {L('Usar los scopes que pide este servidor de Google')}
              </button>
            )}
            <Field label={L('Buzón para agentes sin persona')} hint={L('Opcional. Un agente que llama sin actuar para una persona usa este buzón; vacío, sus llamadas se rechazan. Listar las herramientas no necesita ninguno.')}>
              <Input id="mcp-google-subject" type="email" value={form.googleSubject} onChange={e => set('googleSubject', e.target.value)} placeholder="asistente@acme.com" />
            </Field>
          </div>
        ) : app ? (
          <div className="space-y-3" data-testid="mcp-github-app">
            <p className="text-xs text-muted">{L('El gateway firma con la clave de la App, le pide a GitHub el token de la instalación y lo renueva antes de que venza (dura una hora). Los agentes nunca lo ven. Necesita gateways 1.1.')}</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Field label={L('ID de la App')}>
                <Input id="mcp-gh-app" inputMode="numeric" value={form.githubAppId} onChange={e => set('githubAppId', e.target.value.trim())} placeholder="123456" />
              </Field>
              <Field label={L('ID de la instalación')} hint={L('En la configuración de la App instalada, el número al final de la dirección.')}>
                <Input id="mcp-gh-installation" inputMode="numeric" value={form.githubInstallationId} onChange={e => set('githubInstallationId', e.target.value.trim())} placeholder="7890123" />
              </Field>
            </div>
            <Field label={L('Clave privada')} hint={wasApp && server.secret_hint
              ? L('Guardada: {secret_hint}. Vacío: queda la guardada.', { secret_hint: server.secret_hint })
              : L('El archivo .pem que descargaste de la App, completo. Se guarda cifrada.')}>
              <textarea id="mcp-gh-key" rows={4} autoComplete="off" spellCheck={false}
                className="w-full bg-card border border-border-strong rounded-md px-3 py-2 font-mono text-xs text-strong placeholder-subtle focus:outline-none focus:ring-2 focus:ring-accent-text/30 focus:border-accent-text"
                value={form.privateKey} onChange={e => set('privateKey', e.target.value)} placeholder="-----BEGIN RSA PRIVATE KEY-----" />
            </Field>
            <Field label={L('API de GitHub')} hint={L('Solo con GitHub Enterprise Server, por ejemplo https://github.acme.com/api/v3. Vacío: github.com.')}>
              <Input id="mcp-gh-api" value={form.githubApiUrl} onChange={e => set('githubApiUrl', e.target.value)} placeholder="https://api.github.com" />
            </Field>
          </div>
        ) : (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <Field label={L('Encabezado')} hint={L('Donde va la credencial.')}>
            <Input id="mcp-header" value={form.authHeader} onChange={e => set('authHeader', e.target.value)} placeholder={L('Authorization')} />
          </Field>
          <div className="sm:col-span-2">
            <Field label={L('Valor')} hint={editing && server.secret_hint
              ? L('Guardado: {secret_hint}. Vacío: queda el guardado.', { secret_hint: server.secret_hint })
              : L('Opcional. Se guarda cifrado y solo lo usa el gateway; los agentes nunca lo ven.')}>
              <Input id="mcp-secret" type="password" autoComplete="off" value={form.secret} onChange={e => set('secret', e.target.value)} placeholder={L('Bearer …')} />
            </Field>
          </div>
        </div>
        )}
        </>
        )}
        <label className="flex items-center gap-2 text-sm text-default">
          <input type="checkbox" className="accent-accent-text" checked={form.enabled} onChange={e => set('enabled', e.target.checked)} />
          {L('Encendido: los gateways lo sirven')}
        </label>
        <label className="flex items-start gap-2 text-sm text-default">
          <input type="checkbox" className="accent-accent-text mt-1" checked={form.alwaysOn} onChange={e => set('alwaysOn', e.target.checked)} data-testid="mcp-always-on" />
          <span>
            {L('Siempre disponible en las aplicaciones')}
            <span className="block text-xs text-muted">{L('El chat del portal lo ofrece sin que la persona lo elija, y el modelo lo abre cuando le piden algo de él (por ejemplo, Gmail al pedir que mande un mail). La política de cada equipo sigue decidiendo si puede usarlo. Necesita gateways 1.3.')}</span>
          </span>
        </label>
        <GatewayGroupsPicker groups={groups} value={where} onChange={setWhere} />
        {error && <p role="alert" className="text-xs text-err bg-err-light rounded-lg px-3 py-2">{error}</p>}
        <div className="flex flex-wrap justify-end gap-2 pt-1">
          {editing && server.secret_hint && !wasApp && !wasGoogle && !wasPerson && <Btn variant="secondary" disabled={saving} onClick={forget}>{L('Quitar la credencial')}</Btn>}
          <Btn variant="secondary" onClick={onClose}>{L('Cancelar')}</Btn>
          <Btn disabled={saving || !form.url || (!editing && !form.name)
            || (app && (!form.githubAppId || !form.githubInstallationId || (!wasApp && !form.privateKey)))
            || (google && (!form.googleScopes.trim() || (!wasGoogle && !form.googleKey)))
            || (person && !form.personScopes.trim()) || (where != null && !where.length)} onClick={save}>{saving ? L('Guardando…') : L('Guardar')}</Btn>
        </div>
      </div>
    </Modal>
  )
}

export default function McpPage() {
  const { can } = usePermissions()
  const canManage = can('providers.manage')
  const [servers, setServers] = useState(null)
  const [editing, setEditing] = useState(null)
  const [error, setError] = useState('')

  const [groups, setGroups] = useState([])

  const load = useCallback(async () => {
    const res = await fetch('/api/mcp-servers').catch(() => null)
    const data = res?.ok ? await res.json() : { servers: [] }
    setServers(data.servers)
    const g = await fetch('/api/gateway-groups').then(r => (r.ok ? r.json() : null)).catch(() => null)
    setGroups(g?.groups ?? [])
  }, [])
  useEffect(() => { load() }, [load])

  async function toggle(s) {
    await fetch(`/api/mcp-servers/${s.id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: !s.enabled }),
    }).catch(() => {})
    load()
  }
  async function remove(s) {
    setError('')
    const res = await fetch(`/api/mcp-servers/${s.id}`, { method: 'DELETE' })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) return setError(data.message ?? L('No se pudo borrar.'))
    load()
  }

  return (
    <div className="px-4 py-6 md:px-10 md:py-8 max-w-screen-xl space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1 max-w-3xl">
          <h1 className="text-[26px] font-semibold text-strong tracking-tight">{L('Herramientas MCP')}</h1>
          <p className="text-sm text-muted">
            {L('Los servidores MCP que los agentes usan a través del gateway, en')} <code className="font-mono text-default">{L('/mcp/nombre')}</code>{L(', con su propia key de Stratum. La credencial de cada servidor queda aquí: los agentes no la ven. Qué herramientas puede llamar cada equipo lo dice su')} <Link href="/policy" className="text-accent-text hover:underline underline underline-offset-2">{L('política')}</Link>{L('; sin herramientas en la política, ninguna. Cada llamada queda en Requests, también las rechazadas y los intentos de un equipo que no puede usar el servidor.')}
          </p>
        </div>
        {canManage && <Btn onClick={() => setEditing({})}>{L('+ Nuevo servidor')}</Btn>}
      </header>
      {error && <p role="alert" className="text-sm text-err bg-err-light rounded-lg px-3 py-2">{error}</p>}

      <Connectors canInstall={can('sso.manage')} servers={servers} onChanged={load} />

      <section className="bg-card border border-border rounded-card overflow-x-auto" tabIndex={0} aria-label={L('Servidores MCP')} data-testid="mcp-servers">
        {servers === null ? (
          <p className="p-6 text-sm text-muted">{L('Cargando…')}</p>
        ) : servers.length === 0 ? (
          <p className="p-6 text-sm text-muted">{L('Todavía no hay servidores MCP.')}</p>
        ) : (
          <table className="stack w-full min-w-[860px] text-sm">
            <thead>
              <tr className="text-left text-xs uppercase tracking-wide text-muted border-b border-border">
                <th className="px-5 py-3 font-semibold">{L('Servidor')}</th>
                <th className="px-3 py-3 font-semibold">URL</th>
                <th className="px-3 py-3 font-semibold">{L('Credencial')}</th>
                <th className="px-3 py-3 font-semibold">{L('Permitido en')}</th>
                <th className="px-5 py-3 font-semibold">{L('Estado')}</th>
              </tr>
            </thead>
            <tbody>
              {servers.map(s => (
                <tr key={s.id} className="border-b border-border last:border-0 align-top" data-testid="mcp-server">
                  <td className="px-5 py-3">
                    <div className="font-mono text-strong">/mcp/{s.name}{s.always_on && <span className="ml-2 font-sans text-xs text-muted" data-testid="mcp-always-on-badge">{L('· siempre disponible')}</span>}{s.connector_id && <span className="ml-2 font-sans text-xs text-muted" data-testid="mcp-connector-badge">{L('· del conector {connector}', { connector: s.connector_id })}</span>}</div>
                    {s.description && <div className="text-xs text-muted">{s.description}</div>}
                    {groups.length > 1 && s.gateway_groups && <div className="text-xs text-muted" data-testid="mcp-groups">{L('Grupos de gateways: {names}', { names: groupNames(s.gateway_groups, groups) })}</div>}
                    <Tools s={s} />
                  </td>
                  <td className="px-3 py-3 font-mono text-xs text-default break-all max-w-[280px]">{s.url}</td>
                  <td className="px-3 py-3 text-xs">
                    {s.auth_kind === 'sso_person'
                      ? <span className="text-default">{L('La cuenta de cada persona · {n} scopes', { n: s.person_scopes?.length ?? 0 })}</span>
                      : s.auth_kind === 'google_sa'
                      ? <span className="text-default">{L('Cuenta de servicio de Google · {n} scopes', { n: s.google_scopes?.length ?? 0 })}<br /><span className="font-mono text-muted break-all">{s.google_client_email}</span></span>
                      : s.auth_kind === 'github_app'
                      ? <span className="text-default">{L('GitHub App {app} · instalación {installation}', { app: s.github_app_id, installation: s.github_installation_id })}<br /><span className="font-mono text-muted">{s.secret_hint}</span></span>
                      : s.secret_hint ? <span className="font-mono text-default">{s.auth_header}: {s.secret_hint}</span> : <span className="text-muted">{L('Sin credencial')}</span>}
                  </td>
                  <td className="px-3 py-3 text-xs">
                    {s.policies.length ? s.policies.join(', ') : <span className="text-muted">{L('Ninguna política')}</span>}
                  </td>
                  <td className="px-5 py-3">
                    <div className="flex flex-wrap items-center gap-1">
                      {canManage ? (
                        <>
                          <button type="button" role="switch" aria-checked={s.enabled} aria-label={L('{name} encendido', { name: s.name })} onClick={() => toggle(s)}
                                  className={`text-xs font-semibold px-2 py-1 rounded ${s.enabled ? 'text-ok hover:bg-raised' : 'text-subtle hover:bg-raised'}`}>
                            {s.enabled ? L('● Encendido') : L('○ Apagado')}
                          </button>
                          <button type="button" onClick={() => setEditing(s)} className="text-xs text-accent-text hover:underline px-2 py-1 rounded hover:bg-raised">{L('Editar')}</button>
                          <button type="button" onClick={() => remove(s)} aria-label={L('Borrar {name}', { name: s.name })} className="text-xs text-err px-2 py-1 rounded hover:bg-err-light">{L('Borrar')}</button>
                        </>
                      ) : (
                        <span className={`text-xs font-semibold ${s.enabled ? 'text-ok' : 'text-subtle'}`}>{s.enabled ? L('● Encendido') : L('○ Apagado')}</span>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <p className="text-xs text-muted max-w-3xl">
        {L('Un agente se conecta como a cualquier servidor MCP por HTTP: la dirección del gateway más')} <code className="font-mono">{L('/mcp/nombre')}</code>{L(', y su key de Stratum en')} <code className="font-mono">Authorization: Bearer</code>{L('. El gateway le muestra solo las herramientas que su política permite y rechaza las demás con un resultado que el modelo puede leer. Gateways 0.7 o posterior.')}
      </p>

      {editing && (
        <ServerModal server={editing.id ? editing : null} groups={groups} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); load() }} />
      )}
    </div>
  )
}
