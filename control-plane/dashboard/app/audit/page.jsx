'use client'

import { useState, useEffect, useCallback } from 'react'
import { L, tr, intlLocale, M } from '../../lib/i18n.js'

// What each recorded action means, in the console's language. Unknown
// actions are shown as recorded.
const ACTIONS = tr({
  'session.login':          M('Inicio de sesión'),
  'permission.denied':      M('Intento sin permiso'),
  'user.create':            M('Creó una persona'),
  'user.update':            M('Modificó una persona'),
  'user.pending':           M('Entró con SSO y espera aprobación'),
  'user.approve':           M('Aprobó a una persona que entró con SSO'),
  'user.reject':            M('Rechazó a una persona que entró con SSO'),
  'user.key.rotate':        M('Rotó la API key de una persona'),
  'user.key.revoke':        M('Revocó la API key de una persona'),
  'user.password.change':   M('Cambió su contraseña'),
  'user.password.reset':    M('Reseteó una contraseña (CLI)'),
  'session.password_ok':    M('Contraseña correcta; falta el segundo paso'),
  'mfa.setup':              M('Empezó a configurar la verificación en dos pasos'),
  'mfa.enable':             M('Activó la verificación en dos pasos'),
  'mfa.disable':            M('Desactivó la verificación en dos pasos'),
  'mfa.recovery_codes':     M('Generó códigos de recuperación nuevos'),
  'user.mfa.reset':         M('Reinició la verificación en dos pasos de una persona'),
  'owner.bootstrap':        M('Creó o restauró un Owner (CLI)'),
  'org.suspend':            M('Suspendió la organización'),
  'org.resume':             M('Reactivó la organización'),
  'org.limits':             M('Cambió el plan de la organización'),
  'org.create':             M('Creó la organización'),
  'org.invite':             M('Invitó al Owner (Administración de Stratum)'),
  'invitation.create':      M('Invitó a una persona'),
  'invitation.revoke':      M('Anuló una invitación'),
  'invitation.accept':      M('Aceptó una invitación'),
  'org.delete':             M('Marcó la organización para borrar'),
  'org.undelete':           M('Canceló el borrado de la organización'),
  'agent.create':           M('Creó un agente'),
  'agent.update':           M('Modificó un agente'),
  'agent.key.rotate':       M('Rotó la key de un agente'),
  'agent.key.revoke':       M('Revocó la key de un agente'),
  'team.create':            M('Creó un equipo'),
  'team.update':            M('Modificó un equipo'),
  'team.delete':            M('Eliminó un equipo'),
  'policy.create':          M('Creó una política'),
  'policy.update':          M('Modificó una política'),
  'policy.delete':          M('Borró una política'),
  'alert.create':           M('Creó una alerta'),
  'alert.update':           M('Modificó una alerta'),
  'alert.delete':           M('Borró una alerta'),
  'provider.create':        M('Agregó un proveedor'),
  'provider.replace':       M('Reemplazó un proveedor'),
  'provider.update':        M('Modificó un proveedor'),
  'provider.revoke':        M('Revocó un proveedor'),
  'provider.test':          M('Probó la conexión de un proveedor'),
  'gateway.register':       M('Registró un gateway'),
  'gateway.token.rotate':   M('Rotó el token de un gateway'),
  'gateway.disable':        M('Dio de baja un gateway'),
  'app.create':             M('Registró una aplicación'),
  'app.update':             M('Modificó una aplicación'),
  'app.secret.rotate':      M('Generó un secreto nuevo para una aplicación'),
  'app.revoke':             M('Dio de baja una aplicación'),
  'app.login':              M('Ingreso a una aplicación'),
  'app.logout':             M('Cerró sesión en la consola y las aplicaciones'),
  'app.password_ok':        M('Contraseña correcta en una aplicación; falta el segundo paso'),
  'usage_report.read':      M('Una aplicación pidió un reporte de consumo'),
  'history.request':        M('Pidió leer el historial de una persona'),
  'history.approve':        M('Aprobó leer el historial de una persona'),
  'history.deny':           M('Rechazó leer el historial de una persona'),
  'history.revoke':         M('Revocó el acceso a un historial'),
  'history.read':           M('Leyó una conversación de otra persona'),
  'sso.update':             M('Configuró el ingreso con SSO'),
  'service_token.create':   M('Creó un token de servicio'),
  'service_token.revoke':   M('Revocó un token de servicio'),
  'sso.delete':             M('Quitó el ingreso con SSO'),
  'machine_client.create':  M('Creó un cliente OAuth'),
  'machine_client.update':  M('Modificó un cliente OAuth'),
  'machine_client.secret.rotate': M('Rotó el secreto de un cliente OAuth'),
  'machine_client.revoke':  M('Revocó un cliente OAuth'),
  'machine_client.token':   M('Un cliente OAuth pidió un token de acceso'),
  'webhook.create':         M('Creó un webhook'),
  'webhook.update':         M('Modificó un webhook'),
  'webhook.delete':         M('Eliminó un webhook'),
  'webhook.secret.rotate':  M('Rotó el secreto de un webhook'),
  'webhook.delivery.resend': M('Reenvió un evento de un webhook'),
  'webhook.disabled':       M('Apagó un webhook que no entrega'),
})

const RESULT = tr({
  ok:     { label: M('Hecho'),     cls: 'text-ok' },
  denied: { label: M('Rechazado'), cls: 'text-err' },
  failed: { label: M('Fallido'),   cls: 'text-warn' },
})

const ROLE = tr({ owner: M('Owner'), admin: M('Admin'), team_manager: M('Gestor/a de equipo'), auditor: M('Auditor/a') })

function describe(e) {
  const d = e.details ?? {}
  const bits = []
  if (d.email) bits.push(d.email)
  if (d.name) bits.push(d.name)
  if (d.provider) bits.push(d.provider)
  if (d.permission) bits.push(`${d.permission} (${d.method} ${d.path})`)
  if (d.method === 'sso') bits.push(L('con SSO'))
  if (Array.isArray(d.domains)) bits.push(d.domains.join(', ') + (d.enforce ? L(' (exigido)') : ''))
  if (d.kind && d.month) bits.push(`${d.kind === 'team' ? L('del equipo') : L('propio')}, ${d.month}`)
  if (d.subject_email) bits.push(L('historial de {email}', { email: d.subject_email }))
  if (d.from && d.to) bits.push(L('{from} a {to}', { from: d.from, to: d.to }))
  if (d.reason) bits.push(d.reason)
  if (d.note) bits.push(d.note)
  if (d.app && d.subject_email) bits.push(L('en {app}', { app: d.app }))
  if (Array.isArray(d.scopes)) bits.push(`${d.scopes.join(', ')}${d.days ? L(', {days} días', { days: d.days }) : ''}`)
  if (Array.isArray(d.changed) && d.changed.length) bits.push(L('cambió: {list}', { list: d.changed.join(', ') }))
  if (d.role?.from) bits.push(L('rol {from} → {to}', { from: d.role.from, to: d.role.to }))
  return bits.join(' · ')
}

export default function AuditPage() {
  const [entries, setEntries] = useState([])
  const [next, setNext]       = useState(null)
  const [filter, setFilter]   = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError]     = useState('')

  const load = useCallback(async (before = null) => {
    setLoading(true)
    const q = new URLSearchParams({ limit: '100' })
    if (filter) q.set('result', filter)
    if (before) q.set('before', before)
    const res = await fetch(`/api/audit?${q}`)
    const data = await res.json().catch(() => ({}))
    setLoading(false)
    if (!res.ok) return setError(data.message ?? L('No se pudo cargar la auditoría.'))
    setError('')
    setEntries(prev => (before ? [...prev, ...data.entries] : data.entries))
    setNext(data.next)
  }, [filter])

  useEffect(() => { load() }, [load])

  return (
    <div className="px-4 py-6 md:px-10 md:py-8 max-w-screen-xl">
      <div className="flex flex-wrap items-end justify-between gap-4 mb-6">
        <div className="max-w-2xl">
          <h1 className="text-[26px] font-semibold text-strong tracking-tight">{L('Auditoría')}</h1>
          <p className="text-sm text-muted mt-1">
            {L('Cada cambio hecho en la consola, cada inicio de sesión y cada intento sin permiso. Nadie puede editar ni borrar estas entradas.')}
          </p>
        </div>
        <div>
          <label htmlFor="result" className="block text-xs font-semibold text-muted mb-1">{L('Resultado')}</label>
          <select id="result" value={filter} onChange={e => setFilter(e.target.value)}
            className="bg-card border border-border rounded-lg px-3 py-2 text-sm">
            <option value="">{L('Todos')}</option>
            <option value="denied">{L('Rechazados')}</option>
            <option value="failed">{L('Fallidos')}</option>
            <option value="ok">{L('Hechos')}</option>
          </select>
        </div>
      </div>

      {error && <p className="text-sm text-err bg-err-light rounded-lg px-4 py-3 mb-4">{error}</p>}

      <div className="bg-card border border-border rounded-xl overflow-x-auto" tabIndex={0} role="region" aria-label={L('Auditoría')}>
        <table className="stack w-full min-w-[900px] text-sm">
          <thead>
            <tr className="text-left text-xs uppercase tracking-wide text-muted border-b border-border">
              <th className="px-5 py-3 font-semibold">{L('Fecha')}</th>
              <th className="px-4 py-3 font-semibold">{L('Quién')}</th>
              <th className="px-4 py-3 font-semibold">{L('Acción')}</th>
              <th className="px-4 py-3 font-semibold">{L('Origen')}</th>
              <th className="px-5 py-3 font-semibold">{L('Resultado')}</th>
            </tr>
          </thead>
          <tbody>
            {entries.map(e => {
              const r = RESULT[e.result] ?? RESULT.ok
              return (
                <tr key={e.id} className={`border-b border-border last:border-0 align-top ${e.result === 'denied' ? 'bg-err-light/40' : ''}`}>
                  <td className="px-5 py-3 whitespace-nowrap text-muted tabular-nums">
                    {new Date(e.at).toLocaleString(intlLocale(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                  </td>
                  <td className="px-4 py-3">
                    <div className="font-medium text-strong">{e.actor_label ?? '—'}</div>
                    <div className="text-xs text-muted">{ROLE[e.actor_role] ?? e.actor_role ?? ''}</div>
                  </td>
                  <td className="px-4 py-3">
                    <div>{ACTIONS[e.action] ?? e.action}</div>
                    <div className="text-xs text-muted break-all">{describe(e)}</div>
                  </td>
                  <td className="px-4 py-3 text-xs text-muted"><code>{e.ip ?? '—'}</code></td>
                  <td className={`px-5 py-3 text-xs font-semibold ${r.cls}`}>{r.label}</td>
                </tr>
              )
            })}
            {!loading && entries.length === 0 && (
              <tr><td colSpan={5} className="px-5 py-8 text-sm text-muted">{L('No hay entradas.')}</td></tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="mt-4 flex justify-center">
        {loading ? <span className="text-sm text-muted">{L('Cargando…')}</span> : next && (
          <button onClick={() => load(next)} className="text-sm text-accent hover:text-accent-hover px-3 py-2">{L('Cargar más')}</button>
        )}
      </div>
    </div>
  )
}
