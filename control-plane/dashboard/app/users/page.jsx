'use client'

import { useState, useEffect, useCallback } from 'react'
import Modal, { Field, Input, Select, Btn } from '../../components/Modal'
import { usePermissions } from '../../components/usePermissions'
import { useNarrow } from '../../components/useNarrow'
import { L, tr, intlLocale, M, LANGUAGE_NAMES } from '../../lib/i18n.js'

const ROLES = ['member', 'team_manager', 'auditor', 'admin', 'owner']
const ROLE_LABEL = tr({
  owner: M('Owner'), admin: M('Admin'), team_manager: M('Gestor/a de equipo'), auditor: M('Auditor/a'), member: M('Miembro'),
})

// ── API key one-time reveal ───────────────────────────────────────────────────
function ApiKeyReveal({ apiKey, onClose }) {
  const [copied, setCopied] = useState(false)
  return (
    <Modal title={L('API key generada')} onClose={onClose} width="max-w-md">
      <div className="space-y-4">
        <p className="text-xs text-warn bg-warn-light border border-warn-tile-border rounded-lg px-3 py-2">
          {L('⚠ Esta es la única vez que se muestra esta key. Cópiala ahora.')}
        </p>
        <div className="flex gap-2 items-center">
          <code data-testid="revealed-key" className="flex-1 bg-raised border border-border rounded-lg px-3 py-2.5 text-xs text-accent-text font-mono break-all">
            {apiKey}
          </code>
          <button
            onClick={() => { navigator.clipboard.writeText(apiKey); setCopied(true); setTimeout(() => setCopied(false), 2000) }}
            className="flex-shrink-0 bg-ink hover:bg-ink-hover text-on-ink rounded-lg px-3 py-2 text-xs font-semibold transition-colors"
          >
            {copied ? '✓' : L('Copiar')}
          </button>
        </div>
        <Btn variant="secondary" onClick={onClose} className="w-full">{L('Ya la guardé, cerrar')}</Btn>
      </div>
    </Modal>
  )
}

// ── Reset password modal ──────────────────────────────────────────────────────
function ResetPasswordModal({ user, onClose }) {
  const [password, setPassword] = useState('')
  const [confirm,  setConfirm]  = useState('')
  const [saving,   setSaving]   = useState(false)
  const [error,    setError]    = useState('')
  const [done,     setDone]     = useState(false)

  async function submit() {
    if (!password) return setError(L('Ingresa una contraseña'))
    if (password !== confirm) return setError(L('Las contraseñas no coinciden'))
    if (password.length < 12) return setError(L('Mínimo 12 caracteres'))
    setSaving(true); setError('')
    try {
      const res = await fetch(`/api/users/${user.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ newPassword: password }),
      })
      if (!res.ok) { const d = await res.json(); setError(d.message ?? d.error ?? L('Error')); return }
      setDone(true)
    } catch { setError(L('Error de conexión')) }
    finally { setSaving(false) }
  }

  return (
    <Modal title={L('Nueva contraseña — {name}', { name: user.name })} onClose={onClose} width="max-w-sm">
      {done ? (
        <div className="space-y-4">
          <p className="text-sm text-ok font-medium">{L('✓ Contraseña actualizada correctamente')}</p>
          <Btn onClick={onClose} className="w-full">{L('Cerrar')}</Btn>
        </div>
      ) : (
        <div className="space-y-4">
          <Field label={L('Nueva contraseña')}>
            <Input type="password" placeholder={L('Mínimo 12 caracteres')} value={password}
              onChange={e => setPassword(e.target.value)} autoFocus />
          </Field>
          <Field label={L('Confirmar contraseña')}>
            <Input type="password" placeholder={L('Repetir contraseña')} value={confirm}
              onChange={e => setConfirm(e.target.value)} onKey={e => e.key === 'Enter' && submit()} />
          </Field>
          {error && <p className="text-xs text-err">{error}</p>}
          <div className="flex gap-3">
            <Btn variant="secondary" onClick={onClose} className="flex-1">{L('Cancelar')}</Btn>
            <Btn onClick={submit} disabled={saving} className="flex-1">
              {saving ? L('Guardando…') : L('Guardar contraseña')}
            </Btn>
          </div>
        </div>
      )}
    </Modal>
  )
}

// ── Create / Edit modal ───────────────────────────────────────────────────────
function UserModal({ user, teams, onSave, onClose }) {
  const isEdit = !!user
  const [form, setForm] = useState({
    email:      user?.email   ?? '',
    name:       user?.name    ?? '',
    teamId:     user?.team_id ?? '',
    role:       user?.role    ?? 'member',
    locale:     user?.locale  ?? '',
    password:   '',
    giveApiKey: false,
  })
  const [saving, setSaving] = useState(false)
  const [error,  setError]  = useState('')

  function set(k, v) { setForm(f => ({ ...f, [k]: v })) }

  async function submit() {
    if (!isEdit && !form.email) return setError(L('Email requerido'))
    if (!isEdit && !form.password && !form.giveApiKey)
      return setError(L('El usuario necesita contraseña o API key'))

    setSaving(true); setError('')
    try {
      const url    = isEdit ? `/api/users/${user.id}` : '/api/users'
      const method = isEdit ? 'PATCH' : 'POST'
      const payload = isEdit
        ? { name: form.name, teamId: form.teamId, role: form.role,
            ...((form.locale || null) !== (user.locale ?? null) ? { locale: form.locale || null } : {}) }
        : { email: form.email, name: form.name, teamId: form.teamId,
            role: form.role, password: form.password || null, giveApiKey: form.giveApiKey }

      const res  = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
      const data = await res.json()
      if (!res.ok) { setError(data.message ?? data.error ?? L('Error al guardar')); return }
      onSave(data)
    } catch { setError(L('Error de conexión')) }
    finally { setSaving(false) }
  }

  return (
    <Modal title={isEdit ? L('Editar — {name}', { name: user.name }) : L('Nuevo usuario')} onClose={onClose} width="max-w-lg">
      <div className="space-y-4">
        {!isEdit && (
          <Field label={L('Email *')}>
            <Input type="email" placeholder={L('usuario@empresa.com')} value={form.email}
              onChange={e => set('email', e.target.value)} autoFocus />
          </Field>
        )}

        <Field label={L('Nombre')}>
          <Input placeholder={L('Nombre completo')} value={form.name}
            onChange={e => set('name', e.target.value)} autoFocus={isEdit} />
        </Field>

        <div className="grid grid-cols-2 gap-3">
          <Field label={L('Equipo')}>
            <Select value={form.teamId} onChange={e => set('teamId', e.target.value)}>
              <option value="">{L('Sin equipo')}</option>
              {teams.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
            </Select>
          </Field>
          <Field label={L('Rol')}>
            <Select value={form.role} onChange={e => set('role', e.target.value)}>
              {ROLES.map(r => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
            </Select>
          </Field>
        </div>

        {isEdit && (
          <Field label={L('Idioma')}>
            <Select value={form.locale} onChange={e => set('locale', e.target.value)}>
              <option value="">{L('El de la organización')}</option>
              <option value="es" lang="es">{LANGUAGE_NAMES.es}</option>
              <option value="en" lang="en">{LANGUAGE_NAMES.en}</option>
            </Select>
          </Field>
        )}

        {!isEdit && (
          <div className="border border-border rounded-xl p-4 space-y-3">
            <p className="text-xs font-semibold text-muted uppercase tracking-wide">{L('Tipo de acceso')}</p>

            <div className="space-y-1">
              <label className="text-xs font-medium text-default block mb-1">
                {L('Contraseña (acceso a la consola)')}
              </label>
              <Input type="password" placeholder={L('Dejar vacío si solo usa API key')}
                value={form.password} onChange={e => set('password', e.target.value)} />
            </div>

            <label className="flex items-center gap-2.5 cursor-pointer">
              <input type="checkbox" className="accent-accent-text"
                checked={form.giveApiKey} onChange={e => set('giveApiKey', e.target.checked)} />
              <div>
                <div className="text-sm font-medium text-default">{L('Generar API key')}</div>
                <div className="text-xs text-muted">{L('Para desarrolladores y llamadas directas')}</div>
              </div>
            </label>
          </div>
        )}

        {error && <p className="text-xs text-err">{error}</p>}

        <div className="flex gap-3 pt-1">
          <Btn variant="secondary" onClick={onClose} className="flex-1">{L('Cancelar')}</Btn>
          <Btn onClick={submit} disabled={saving} className="flex-1">
            {saving ? L('Guardando…') : isEdit ? L('Guardar cambios') : L('Crear usuario')}
          </Btn>
        </div>
      </div>
    </Modal>
  )
}

// ── Invite modal ──────────────────────────────────────────────────────────────
// A link that works once, for 72 hours, where the person chooses their own
// password (POST /api/invitations). Sent by email when the console has SMTP;
// the link is shown either way, to pass on another way.
function InviteModal({ teams, onDone, onClose }) {
  const [form, setForm]   = useState({ email: '', teamId: '', role: 'member' })
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState(null)
  const [copied, setCopied] = useState(false)
  function set(k, v) { setForm(f => ({ ...f, [k]: v })) }

  async function submit() {
    if (!form.email) return setError(L('Email requerido'))
    setSaving(true); setError('')
    try {
      const res = await fetch('/api/invitations', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: form.email, role: form.role, teamId: form.teamId || null }),
      })
      const data = await res.json()
      if (!res.ok) { setError(data.message ?? L('No se pudo invitar.')); return }
      setResult(data)
      onDone()
    } catch { setError(L('Error de conexión')) }
    finally { setSaving(false) }
  }

  if (result) {
    return (
      <Modal title={L('Invitación creada')} onClose={onClose} width="max-w-md">
        <div className="space-y-4">
          <p className="text-sm text-default">
            {result.sent
              ? <>{L('Le enviamos el enlace a')} <b>{result.invitation.email}</b>{L('. Si no le llega, pásale este:')}</>
              : <>{L('La consola no tiene email configurado: pásale este enlace a')} <b>{result.invitation.email}</b> {L('por otro medio.')}</>}
          </p>
          <div className="flex gap-2 items-center">
            <code data-testid="invite-link" className="flex-1 bg-raised border border-border rounded-lg px-3 py-2.5 text-xs text-accent-text font-mono break-all">
              {result.link}
            </code>
            <button onClick={() => { navigator.clipboard.writeText(result.link); setCopied(true); setTimeout(() => setCopied(false), 2000) }}
              className="flex-shrink-0 bg-ink hover:bg-ink-hover text-on-ink rounded-lg px-3 py-2 text-xs font-semibold transition-colors">
              {copied ? '✓' : L('Copiar')}
            </button>
          </div>
          <p className="text-xs text-muted">{L('Sirve una sola vez, durante 72 horas. Quien lo abre elige su contraseña.')}</p>
          <Btn variant="secondary" onClick={onClose} className="w-full">{L('Listo')}</Btn>
        </div>
      </Modal>
    )
  }

  return (
    <Modal title={L('Invitar por email')} onClose={onClose} width="max-w-lg">
      <div className="space-y-4">
        <Field label={L('Email *')}>
          <Input type="email" placeholder={L('persona@empresa.com')} value={form.email}
            onChange={e => set('email', e.target.value)} autoFocus />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label={L('Equipo')}>
            <Select value={form.teamId} onChange={e => set('teamId', e.target.value)}>
              <option value="">{L('Sin equipo')}</option>
              {teams.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
            </Select>
          </Field>
          <Field label={L('Rol')}>
            <Select value={form.role} onChange={e => set('role', e.target.value)}>
              {ROLES.map(r => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
            </Select>
          </Field>
        </div>
        <p className="text-xs text-muted">
          {L('Recibe un enlace que sirve una vez, durante 72 horas, para elegir su contraseña. Nadie más la conoce.')}
        </p>
        {error && <p className="text-xs text-err">{error}</p>}
        <div className="flex gap-3 pt-1">
          <Btn variant="secondary" onClick={onClose} className="flex-1">{L('Cancelar')}</Btn>
          <Btn onClick={submit} disabled={saving} className="flex-1">{saving ? L('Invitando…') : L('Invitar')}</Btn>
        </div>
      </div>
    </Modal>
  )
}

// ── Access badges ─────────────────────────────────────────────────────────────
function AccessBadges({ user }) {
  return (
    <div className="flex gap-1.5 flex-wrap">
      {user.has_password && (
        <span className="text-xs bg-accent-light text-accent-text border border-accent-text/20 rounded-full px-2 py-0.5">
          {L('Consola')}{user.has_mfa ? L(' · 2 pasos') : ''}
        </span>
      )}
      {user.has_api_key && (
        <span className="text-xs bg-ok-light text-ok border border-ok/20 rounded-full px-2 py-0.5">
          {L('API key')}
        </span>
      )}
      {user.app_access === false && (
        <span className="text-xs text-subtle border border-border rounded-full px-2 py-0.5"
          title={L('Ninguna aplicación (como un portal de chat) puede actuar en su nombre')}>
          {L('Sin aplicaciones')}
        </span>
      )}
      {!user.has_password && !user.has_api_key && (
        <span className="text-xs text-subtle">{L('Sin acceso')}</span>
      )}
    </div>
  )
}

// ── People who signed in with SSO and wait for approval (migration 065) ──────
function Approvals({ people, teams, canManage, onDone }) {
  const pending  = people.filter(u => u.approval === 'pending')
  const rejected = people.filter(u => u.approval === 'rejected')
  const [showRejected, setShowRejected] = useState(false)
  const [picked,  setPicked]  = useState([])
  const [teamId,  setTeamId]  = useState('')
  const [role,    setRole]    = useState('member')
  const [refusing, setRefusing] = useState(false)
  const [reason,  setReason]  = useState('')
  const [busy,    setBusy]    = useState(false)
  const [error,   setError]   = useState('')

  const shown = showRejected ? [...pending, ...rejected] : pending
  const toggle = (id) => setPicked(p => p.includes(id) ? p.filter(x => x !== id) : [...p, id])
  const allPicked = pending.length > 0 && pending.every(u => picked.includes(u.id))
  const when = (at) => at ? new Date(at).toLocaleString(intlLocale(), { dateStyle: 'short', timeStyle: 'short' }) : ''

  async function decide(action) {
    if (action === 'approve' && !teamId) return setError(L('Elige el equipo de las personas que apruebas.'))
    setBusy(true); setError('')
    try {
      const res = await fetch('/api/users/approvals', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(action === 'approve' ? { action, ids: picked, teamId, role } : { action, ids: picked, reason: reason || null }),
      })
      const d = await res.json()
      if (!res.ok) { setError(d.message ?? L('No se pudo guardar.')); return }
      setPicked([]); setRefusing(false); setReason('')
      onDone()
    } catch { setError(L('Error de conexión')) }
    finally { setBusy(false) }
  }

  return (
    <div className="bg-card border border-border rounded-card mb-4" data-testid="approvals">
      <div className="px-5 pt-4 pb-2 flex flex-wrap items-center gap-x-4 gap-y-1">
        <p className="text-xs font-semibold text-muted uppercase tracking-wide">
          {L('Esperan aprobación ({n})', { n: pending.length })}
        </p>
        <p className="text-xs text-subtle basis-full">
          {L('Entraron con el SSO de la organización y todavía no tienen acceso. Al aprobarlas eliges su equipo.')}
        </p>
        {rejected.length > 0 && (
          <button onClick={() => setShowRejected(v => !v)} data-testid="approvals-show-rejected"
            className="text-xs text-muted hover:text-default underline underline-offset-2">
            {showRejected ? L('Ocultar las rechazadas') : L('Ver las rechazadas ({n})', { n: rejected.length })}
          </button>
        )}
      </div>
      {shown.length > 0 && (
        <ul className="divide-y divide-border">
          {canManage && pending.length > 1 && (
            <li className="px-5 py-2 text-xs text-muted">
              <label className="inline-flex items-center gap-2">
                <input type="checkbox" className="h-4 w-4" checked={allPicked} data-testid="approvals-all"
                  onChange={() => setPicked(allPicked ? picked.filter(id => !pending.some(u => u.id === id)) : [...new Set([...picked, ...pending.map(u => u.id)])])} />
                {L('Todas las pendientes')}
              </label>
            </li>
          )}
          {shown.map(u => (
            <li key={u.id} className="px-5 py-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm" data-testid="approval-row">
              {canManage && (
                <input type="checkbox" className="h-4 w-4" checked={picked.includes(u.id)} onChange={() => toggle(u.id)}
                  aria-label={L('Elegir a {email}', { email: u.email })} />
              )}
              <div className="min-w-0">
                <div className="font-semibold text-strong truncate">{u.name}</div>
                <div className="text-xs text-muted truncate">{u.email}</div>
              </div>
              <span className={`text-xs ${u.approval === 'rejected' ? 'text-err' : 'text-subtle'}`}>
                {u.approval === 'rejected'
                  ? L('Rechazada el {date}', { date: when(u.approval_at) }) + (u.approval_reason ? ` · ${u.approval_reason}` : '')
                  : L('Entró el {date}', { date: when(u.approval_at) })}
              </span>
            </li>
          ))}
        </ul>
      )}
      {canManage && picked.length > 0 && (
        <div className="px-5 py-3 border-t border-border flex flex-wrap items-end gap-3" data-testid="approvals-actions">
          {!refusing ? (
            <>
              <label className="text-xs text-muted flex flex-col gap-1 min-w-[180px]">
                {L('Equipo *')}
                <select value={teamId} onChange={e => setTeamId(e.target.value)} data-testid="approvals-team"
                  className="h-10 bg-raised border border-border rounded-md px-3 text-sm text-strong">
                  <option value="">{L('Elegir…')}</option>
                  {teams.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
              </label>
              <label className="text-xs text-muted flex flex-col gap-1 min-w-[160px]">
                {L('Rol')}
                <select value={role} onChange={e => setRole(e.target.value)} data-testid="approvals-role"
                  className="h-10 bg-raised border border-border rounded-md px-3 text-sm text-strong">
                  <option value="member">{ROLE_LABEL.member}</option>
                  <option value="team_manager">{ROLE_LABEL.team_manager}</option>
                </select>
              </label>
              <Btn onClick={() => decide('approve')} disabled={busy || !teamId} data-testid="approvals-approve">
                {L('Aprobar ({n})', { n: picked.length })}
              </Btn>
              <Btn variant="secondary" onClick={() => { setRefusing(true); setError('') }} disabled={busy} data-testid="approvals-reject">
                {L('Rechazar…')}
              </Btn>
            </>
          ) : (
            <>
              <label className="text-xs text-muted flex flex-col gap-1 flex-1 min-w-[200px]">
                {L('Motivo (opcional, queda en la auditoría)')}
                <input value={reason} onChange={e => setReason(e.target.value)} maxLength={500} data-testid="approvals-reason"
                  className="h-10 bg-raised border border-border rounded-md px-3 text-sm text-strong" />
              </label>
              <Btn variant="danger" onClick={() => decide('reject')} disabled={busy} data-testid="approvals-reject-confirm">
                {L('Rechazar ({n})', { n: picked.length })}
              </Btn>
              <Btn variant="secondary" onClick={() => setRefusing(false)} disabled={busy}>{L('Cancelar')}</Btn>
            </>
          )}
          {error && <p role="alert" className="basis-full text-xs text-err">{error}</p>}
        </div>
      )}
    </div>
  )
}

// ── Main page ─────────────────────────────────────────────────────────────────
export default function UsersPage() {
  const [users,     setUsers]     = useState([])
  const [invites,   setInvites]   = useState([])
  const [teams,     setTeams]     = useState([])
  const [loading,   setLoading]   = useState(true)
  const [modal,     setModal]     = useState(null)   // 'create' | { user } | { reset: user }
  const [revealKey, setRevealKey] = useState(null)
  const [rotating,  setRotating]  = useState(null)
  const [search,    setSearch]    = useState('')
  const [filter,    setFilter]    = useState('all')  // all | active | inactive
  const { can, fixed } = usePermissions()
  const canManage = can('users.manage')
  const full      = fixed('people')
  const canKeys   = can('keys.manage')

  const load = useCallback(async () => {
    setLoading(true)
    const [u, t, i] = await Promise.all([
      fetch('/api/users').then(r => r.json()),
      fetch('/api/teams').then(r => r.json()),
      fetch('/api/invitations').then(r => r.json()).catch(() => []),
    ])
    setUsers(Array.isArray(u) ? u : [])
    setInvites(Array.isArray(i) ? i : [])
    setTeams(Array.isArray(t) ? t : [])
    setLoading(false)
  }, [])

  useEffect(() => { load() }, [load])

  // Who waits for approval (or was refused) is not one of the people yet.
  const waiting = users.filter(u => u.approval)
  const people  = users.filter(u => !u.approval)
  const filtered = people.filter(u => {
    const matchSearch = !search ||
      u.name?.toLowerCase().includes(search.toLowerCase()) ||
      u.email?.toLowerCase().includes(search.toLowerCase()) ||
      u.team_name?.toLowerCase().includes(search.toLowerCase())
    const matchFilter = filter === 'all' ||
      (filter === 'active' && u.is_active) ||
      (filter === 'inactive' && !u.is_active)
    return matchSearch && matchFilter
  })

  async function toggleActive(user) {
    const res = await fetch(`/api/users/${user.id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ isActive: !user.is_active }),
    })
    if (!res.ok) window.alert((await res.json()).message ?? L('No se pudo cambiar el estado.'))
    load()
  }

  async function toggleApps(user) {
    const res = await fetch(`/api/users/${user.id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appAccess: user.app_access === false }),
    })
    if (!res.ok) window.alert((await res.json()).message ?? L('No se pudo cambiar el acceso a aplicaciones.'))
    load()
  }

  async function resetMfa(user) {
    if (!window.confirm(L('¿Reiniciar la verificación en dos pasos de {email}? Sus sesiones terminan; al volver a entrar la configura de nuevo.', { email: user.email }))) return
    const res = await fetch(`/api/users/${user.id}/mfa`, { method: 'DELETE' })
    if (!res.ok) window.alert((await res.json()).message ?? L('No se pudo reiniciar.'))
    load()
  }

  async function revokeKey(user) {
    if (!window.confirm(L('¿Revocar la API key de {email}? Deja de funcionar en todos los gateways en 30 s como máximo.', { email: user.email }))) return
    const res = await fetch(`/api/users/${user.id}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'remove-key' }),
    })
    if (!res.ok) window.alert((await res.json()).message ?? L('No se pudo revocar la key.'))
    load()
  }

  async function rotateKey(user) {
    setRotating(user.id)
    const res  = await fetch(`/api/users/${user.id}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'rotate-key' }),
    })
    const data = await res.json()
    setRotating(null)
    if (!res.ok) window.alert(data.message ?? L('No se pudo rotar la key.'))
    if (data.apiKey) setRevealKey(data.apiKey)
  }

  async function revokeInvite(inv) {
    if (!window.confirm(L('¿Anular la invitación de {email}? El enlace deja de funcionar.', { email: inv.email }))) return
    const res = await fetch(`/api/invitations/${inv.id}`, { method: 'DELETE' })
    if (!res.ok) window.alert((await res.json()).message ?? L('No se pudo anular.'))
    load()
  }

  function handleSave(data) {
    setModal(null)
    if (data.apiKey) setRevealKey(data.apiKey)
    load()
  }

  const narrow = useNarrow()
  // A person's actions: in the table's last column, or under the card on a phone.
  const actions = (user) => (
    <>
      {canManage && (
        <button onClick={() => setModal({ user })}
          className="text-xs text-muted hover:text-default px-2 py-1 rounded hover:bg-raised transition-colors whitespace-nowrap">
          {L('Editar')}
        </button>
      )}
      {canManage && user.has_password && (
        <button onClick={() => setModal({ reset: user })}
          className="text-xs text-muted hover:text-default px-2 py-1 rounded hover:bg-raised transition-colors whitespace-nowrap">
          {L('Nueva contraseña')}
        </button>
      )}
      {canManage && user.has_mfa && (
        <button onClick={() => resetMfa(user)}
          className="text-xs text-muted hover:text-default px-2 py-1 rounded hover:bg-raised transition-colors whitespace-nowrap">
          {L('Reiniciar 2 pasos')}
        </button>
      )}
      {canKeys && user.has_api_key && (
        <button onClick={() => rotateKey(user)}
          disabled={rotating === user.id || !user.is_active}
          className="text-xs text-accent-text hover:underline px-2 py-1 rounded hover:bg-raised transition-colors whitespace-nowrap disabled:opacity-30">
          {rotating === user.id ? '…' : L('Rotar key')}
        </button>
      )}
      {canKeys && user.has_api_key && (
        <button onClick={() => revokeKey(user)}
          className="text-xs text-err hover:text-err px-2 py-1 rounded hover:bg-raised transition-colors whitespace-nowrap">
          {L('Revocar key')}
        </button>
      )}
      {canManage && user.is_active && (
        <button onClick={() => toggleApps(user)}
          title={L('Aplicaciones que actúan en nombre de personas, como un portal de chat')}
          className="text-xs text-muted hover:text-default px-2 py-1 rounded hover:bg-raised transition-colors whitespace-nowrap">
          {user.app_access === false ? L('Permitir aplicaciones') : L('Quitar aplicaciones')}
        </button>
      )}
      {canManage && (
        <button onClick={() => toggleActive(user)}
          className={`text-xs px-2 py-1 rounded hover:bg-raised transition-colors whitespace-nowrap
            ${user.is_active ? 'text-err hover:text-err' : 'text-ok hover:text-ok'}`}>
          {user.is_active ? L('Desactivar') : L('Activar')}
        </button>
      )}
    </>
  )

  return (
    <div className="px-4 py-6 md:px-10 md:py-8 max-w-screen-xl">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-3 mb-6">
        <div>
          <h1 className="text-[26px] font-semibold text-strong tracking-tight">{L('Usuarios')}</h1>
          <p className="text-sm text-muted mt-0.5">
            {L('{length} usuarios · {length2} equipos', { length: people.length, length2: teams.length })}</p>
        </div>
        {canManage && (
          <div className="flex gap-2">
            <Btn variant="secondary" onClick={() => setModal('invite')} disabled={!!full} title={full ?? undefined}>{L('Invitar por email')}</Btn>
            <Btn onClick={() => setModal('create')} disabled={!!full} title={full ?? undefined}>{L('+ Nuevo usuario')}</Btn>
          </div>
        )}
        {canManage && full && <p data-testid="plan-fixed" className="basis-full text-right text-xs text-muted">{canManage && full}</p>}
      </div>

      {/* Open invitations */}
      {invites.length > 0 && (
        <div className="bg-card border border-border rounded-card mb-4" data-testid="invitations">
          <p className="px-5 pt-4 pb-2 text-xs font-semibold text-muted uppercase tracking-wide">{L('Invitaciones pendientes')}</p>
          <ul className="divide-y divide-border">
            {invites.map(inv => (
              <li key={inv.id} className="px-5 py-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
                <span className="font-semibold text-strong">{inv.email}</span>
                <span className="text-xs text-muted">{ROLE_LABEL[inv.role] ?? inv.role}{inv.team_name ? ` · ${inv.team_name}` : ''}</span>
                <span className={`text-xs ${inv.expired ? 'text-err' : 'text-subtle'}`}>
                  {inv.expired ? L('Venció: invita de nuevo') : L('Vence {date}', { date: new Date(inv.expires_at).toLocaleString(intlLocale(), { dateStyle: 'short', timeStyle: 'short' }) })}
                </span>
                <span className="text-xs text-subtle">{L('por {email}', { email: inv.invited_by })}</span>
                {canManage && (
                  <button onClick={() => revokeInvite(inv)}
                    className="ml-auto text-xs text-err hover:text-err px-2 py-1 rounded hover:bg-raised transition-colors">
                    {L('Anular')}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {waiting.length > 0 && <Approvals people={waiting} teams={teams} canManage={canManage} onDone={load} />}

      {/* Filters */}
      <div className="flex flex-wrap gap-3 mb-4">
        <input
          type="search"
          aria-label={L('Buscar personas')}
          placeholder={L('Buscar por nombre, email o equipo…')}
          value={search}
          onChange={e => setSearch(e.target.value)}
          className="flex-1 min-w-[200px] bg-raised border border-border rounded-lg px-3.5 py-2 text-sm text-strong placeholder-subtle focus:outline-none focus:ring-2 focus:ring-accent-text/30 focus:border-accent-text"
        />
        <select
          aria-label={L('Mostrar')}
          value={filter}
          onChange={e => setFilter(e.target.value)}
          className="bg-raised border border-border rounded-lg px-3 py-2 text-sm text-default focus:outline-none focus:ring-2 focus:ring-accent-text/30"
        >
          <option value="all">{L('Todos')}</option>
          <option value="active">{L('Activos')}</option>
          <option value="inactive">{L('Inactivos')}</option>
        </select>
      </div>

      {/* Table; on a phone, one card per person */}
      <div className="relative bg-card border border-border rounded-card overflow-x-auto" tabIndex={0} role="region" aria-label={L('Usuarios')}>
        {loading ? (
          <div className="p-10 text-center text-muted text-sm">{L('Cargando…')}</div>
        ) : filtered.length === 0 ? (
          <div className="p-10 text-center text-subtle text-sm">
            {search ? L('No hay usuarios que coincidan con la búsqueda') : L('No hay usuarios todavía')}
          </div>
        ) : narrow ? (
          <ul className="divide-y divide-border">
            {filtered.map(user => (
              <li key={user.id} className={`px-4 py-3.5 flex flex-col gap-2 ${!user.is_active ? 'bg-raised' : ''}`}>
                <div className="min-w-0">
                  <div className="font-semibold text-strong truncate">{user.name}</div>
                  <div className="text-xs text-muted truncate">{user.email}</div>
                </div>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs">
                  <span className="text-muted">{user.team_name ?? L('Sin equipo')}</span>
                  <span className="bg-raised text-muted border border-border rounded-full px-2 py-0.5">{ROLE_LABEL[user.role] ?? user.role}</span>
                  <span className={`font-semibold ${user.is_active ? 'text-ok' : 'text-subtle'}`}>{user.is_active ? L('● Activo') : L('○ Inactivo')}</span>
                </div>
                <AccessBadges user={user} />
                <div className="flex flex-wrap gap-1 -ml-2">{actions(user)}</div>
              </li>
            ))}
          </ul>
        ) : (
          <table className="w-full min-w-[640px] text-sm">
            <thead>
              <tr className="text-xs text-muted uppercase tracking-wide border-b border-border bg-raised">
                <th className="px-5 py-3 text-left font-semibold">{L('Usuario')}</th>
                <th className="px-5 py-3 text-left font-semibold">{L('Equipo')}</th>
                <th className="px-5 py-3 text-left font-semibold">{L('Rol')}</th>
                <th className="px-5 py-3 text-left font-semibold">{L('Acceso')}</th>
                <th className="px-5 py-3 text-left font-semibold">{L('Estado')}</th>
                <th className="px-5 py-3 text-right font-semibold">{L('Acciones')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {filtered.map(user => (
                <tr key={user.id}
                  className={`hover:bg-raised transition-colors ${!user.is_active ? 'bg-raised' : ''}`}>
                  <td className="px-5 py-3.5">
                    <div className="font-semibold text-strong">{user.name}</div>
                    <div className="text-xs text-muted">{user.email}</div>
                  </td>
                  <td className="px-5 py-3.5 text-muted text-xs">
                    {user.team_name ?? <span className="text-subtle">—</span>}
                  </td>
                  <td className="px-5 py-3.5">
                    <span className="text-xs bg-raised text-muted border border-border rounded-full px-2 py-0.5">
                      {ROLE_LABEL[user.role] ?? user.role}
                    </span>
                  </td>
                  <td className="px-5 py-3.5"><AccessBadges user={user} /></td>
                  <td className="px-5 py-3.5">
                    <span className={`text-xs font-semibold ${user.is_active ? 'text-ok' : 'text-subtle'}`}>
                      {user.is_active ? L('● Activo') : L('○ Inactivo')}
                    </span>
                  </td>
                  <td className="px-5 py-3.5">
                    <div className="flex justify-end gap-1">
                      {actions(user)}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {/* Modals */}
      {modal === 'create'  && <UserModal teams={teams} onSave={handleSave} onClose={() => setModal(null)} />}
      {modal === 'invite'  && <InviteModal teams={teams} onDone={load} onClose={() => setModal(null)} />}
      {modal?.user         && <UserModal user={modal.user} teams={teams} onSave={handleSave} onClose={() => setModal(null)} />}
      {modal?.reset        && <ResetPasswordModal user={modal.reset} onClose={() => { setModal(null); load() }} />}
      {revealKey           && <ApiKeyReveal apiKey={revealKey} onClose={() => setRevealKey(null)} />}
    </div>
  )
}
