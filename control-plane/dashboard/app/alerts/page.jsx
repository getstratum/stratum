'use client'

import { useState, useEffect, useCallback } from 'react'
import Modal, { Field, Input, Select, Btn } from '../../components/Modal'
import { usePermissions } from '../../components/usePermissions'
import { formatDateTime } from '../../lib/format'
import { L, tr, M } from '../../lib/i18n.js'

const ALERT_TYPES = tr([
  { value: 'quota',  label: M('Cuota de tokens del mes') },
  { value: 'budget', label: M('Presupuesto del mes (US$)') },
  { value: 'default_model', label: M('El modelo predeterminado no funciona como está configurado') },
  { value: 'model_retiring', label: M('Un modelo que usa el equipo se retira') },
  // The organization's, with no team (migration 083).
  { value: 'provider_signal', label: M('Una señal de proveedor saca o manda al final de las rutas una configuración'), org: true },
  { value: 'gateway_capacity', label: M('Un gateway rechaza pedidos o está cerca de su capacidad'), org: true },
])
const ORG_TYPES = new Set(ALERT_TYPES.filter(a => a.org).map(a => a.value))
// Alerts without a threshold: they tell about an event, not a share of the month.
const NO_THRESHOLD = new Set(['default_model', 'model_retiring', ...ORG_TYPES])
const TYPE_LABEL = tr({ quota: M('Cuota de tokens'), budget: M('Presupuesto'), policy_violation: M('Pedido rechazado por la política'),
  default_model: M('Modelo predeterminado'), model_retiring: M('Modelo que se retira'),
  provider_signal: M('Señal de proveedor'), gateway_capacity: M('Capacidad de los gateways') })

const CHANNELS = tr([
  { value: 'email', label: M('Email') },
  { value: 'slack', label: M('Slack (webhook)') },
])
const CHANNEL_LABEL = { email: 'Email', slack: 'Slack' }

const THRESHOLDS = [50, 70, 80, 90, 100]

// ─── Create modal ─────────────────────────────────────────────────────────────
function AlertModal({ teams, delivery, orgWide, onSave, onClose }) {
  const [form, setForm] = useState({
    teamId:       '',
    alertType:    'quota',
    thresholdPct: 80,
    channel:      'email',
    destination:  '',
  })
  const [saving, setSaving] = useState(false)
  const [error,  setError]  = useState('')

  const set = (k, v) => setForm(f => ({ ...f, [k]: v }))
  const forOrg = ORG_TYPES.has(form.alertType)
  // Only who manages the whole organization's alerts sees its types.
  const types = ALERT_TYPES.filter(a => orgWide || !a.org)

  async function submit() {
    if ((!forOrg && !form.teamId) || !form.destination) {
      setError(L('El equipo y el destino son obligatorios.'))
      return
    }
    setSaving(true); setError('')
    try {
      const res  = await fetch('/api/alerts', {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify(form),
      })
      const data = await res.json()
      if (!res.ok) { setError(data.message ?? data.error ?? L('No se pudo guardar.')); return }
      onSave(data)
    } catch { setError(L('No se pudo conectar con la consola.')) }
    finally { setSaving(false) }
  }

  return (
    <Modal title={L('Nueva alerta')} onClose={onClose}>
      <div className="space-y-4">
        {forOrg ? (
          <Field label={L('Equipo')}>
            <p className="text-sm text-default py-2">{L('Toda la organización')}</p>
          </Field>
        ) : (
          <Field label={L('Equipo')}>
            <Select value={form.teamId} onChange={e => set('teamId', e.target.value)}>
              <option value="">{L('Elige un equipo…')}</option>
              {teams.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
            </Select>
          </Field>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Field label={L('Avisar cuando')}>
            <Select value={form.alertType} onChange={e => set('alertType', e.target.value)} data-testid="alert-type">
              {types.map(a => <option key={a.value} value={a.value}>{a.label}</option>)}
            </Select>
          </Field>
          {!NO_THRESHOLD.has(form.alertType) && (
            <Field label={L('Umbral')}>
              <Select value={form.thresholdPct} onChange={e => set('thresholdPct', parseInt(e.target.value))}>
                {THRESHOLDS.map(t => <option key={t} value={t}>{t} %</option>)}
              </Select>
            </Field>
          )}
        </div>

        <Field label={L('Canal')}>
          <Select value={form.channel} onChange={e => set('channel', e.target.value)}>
            {CHANNELS.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
          </Select>
        </Field>

        <Field
          label={form.channel === 'email' ? L('Dirección de email') : L('URL del webhook de Slack')}
          hint={form.channel === 'slack'
            ? L('En Slack: tu espacio de trabajo → Apps → Incoming Webhooks. Este control plane envía solo a {v1}.', { v1: (delivery?.webhook_hosts ?? ['hooks.slack.com']).join(', ') })
            : delivery && !delivery.email
              ? L('Una persona o una lista del equipo. Atención: este control plane todavía no tiene email configurado (STRATUM_SMTP_URL).')
              : L('Una persona o una lista del equipo.')}
        >
          <Input
            type={form.channel === 'email' ? 'email' : 'url'}
            placeholder={form.channel === 'email'
              ? 'finanzas@empresa.com'
              : 'https://hooks.slack.com/services/...'}
            value={form.destination}
            onChange={e => set('destination', e.target.value)}
          />
        </Field>

        {/* Preview */}
        {forOrg && form.destination && (
          <div className="bg-raised border border-border rounded-md p-3 text-sm text-muted" data-testid="alert-preview">
            {form.alertType === 'provider_signal'
              ? L('Cuando una señal de proveedor lleve una configuración, o uno de sus modelos, al final de las rutas o fuera de ellas (a mano, por latencia o desde la fuente externa), avisar por')
              : L('Cuando un gateway rechace pedidos por capacidad o atienda más del 80 % de lo que puede, avisar, como mucho cada seis horas por gateway, por')}{' '}
            {CHANNEL_LABEL[form.channel]} {L('a')}{' '}
            <span className="text-strong font-mono break-all">{form.destination.length > 40 ? form.destination.slice(0, 40) + '…' : form.destination}</span>.
          </div>
        )}
        {form.teamId && form.destination && form.alertType === 'model_retiring' && (
          <div className="bg-raised border border-border rounded-md p-3 text-sm text-muted">
            {L('Cuando un modelo que la política de')}{' '}
            <span className="text-strong">{teams.find(t => t.id === form.teamId)?.name ?? '—'}</span> {L('nombra, o que el equipo usó en los últimos 30 días, se retire en un mes y otra vez en una semana, avisar por')} {CHANNEL_LABEL[form.channel]} {L('a')}{' '}
            <span className="text-strong font-mono break-all">{form.destination.length > 40 ? form.destination.slice(0, 40) + '…' : form.destination}</span>{L('. Owners, Admins y el responsable del equipo ya reciben estos avisos por email.')}
          </div>
        )}
        {form.teamId && form.destination && form.alertType === 'default_model' && (
          <div className="bg-raised border border-border rounded-md p-3 text-sm text-muted">
            {L('Cuando el modelo predeterminado de la política de')}{' '}
            <span className="text-strong">{teams.find(t => t.id === form.teamId)?.name ?? '—'}</span> {L('no se pueda usar o esté usando su segundo modelo, y cuando vuelva a funcionar, avisar por')} {CHANNEL_LABEL[form.channel]} {L('a')}{' '}
            <span className="text-strong font-mono break-all">{form.destination.length > 40 ? form.destination.slice(0, 40) + '…' : form.destination}</span>{L('. Owners, Admins y el responsable del equipo ya reciben estos avisos por email.')}
          </div>
        )}
        {form.teamId && form.destination && !NO_THRESHOLD.has(form.alertType) && (
          <div className="bg-raised border border-border rounded-md p-3 text-sm text-muted">
            {L('Cuando')} <span className="text-strong">{teams.find(t => t.id === form.teamId)?.name ?? '—'}</span> {L('llegue al')} <span className="text-strong tabular">{form.thresholdPct} %</span> {L('de su')}{' '}
            {form.alertType === 'quota' ? L('cuota de tokens') : L('presupuesto')} {L('del mes, avisar por')}{' '}
            {CHANNEL_LABEL[form.channel]} {L('a')}{' '}
            <span className="text-strong font-mono break-all">{form.destination.length > 40 ? form.destination.slice(0, 40) + '…' : form.destination}</span>.
          </div>
        )}

        {error && <p role="alert" className="text-sm text-err">{error}</p>}
        <div className="flex gap-2 pt-1">
          <Btn variant="secondary" onClick={onClose} className="flex-1">{L('Cancelar')}</Btn>
          <Btn onClick={submit} disabled={saving} className="flex-1">
            {saving ? L('Guardando…') : L('Crear alerta')}
          </Btn>
        </div>
      </div>
    </Modal>
  )
}

// ─── Alert row ────────────────────────────────────────────────────────────────
const monthOf = d => new Date(d).toISOString().slice(0, 7)

function AlertRow({ alert, canManage, onToggle, onDelete, onReset, onTest, testing, testResult }) {
  // One message per alert and month (UTC, like the usage it measures).
  const firedThisMonth = alert.last_fired_at && monthOf(alert.last_fired_at) === monthOf(Date.now())
  const action = 'min-h-[36px] px-2.5 rounded-md text-[13px] text-accent-text hover:bg-accent-light whitespace-nowrap'

  return (
    <tr className={!alert.is_active ? 'bg-raised' : ''}>
      <td className="px-4 py-3 text-sm text-strong font-medium">{alert.team_name ?? L('Toda la organización')}</td>
      <td className="px-4 py-3 text-sm text-default">{TYPE_LABEL[alert.alert_type] ?? alert.alert_type}</td>
      <td className="px-4 py-3 text-sm text-strong tabular text-right">{NO_THRESHOLD.has(alert.alert_type) ? '—' : `${alert.threshold_pct} %`}</td>
      <td className="px-4 py-3 text-sm text-default">{CHANNEL_LABEL[alert.channel] ?? alert.channel}</td>
      <td className="px-4 py-3 text-xs text-muted font-mono max-w-[240px] truncate" title={alert.destination}>
        {alert.destination}
      </td>
      <td className="px-4 py-3 text-sm">
        <div className="whitespace-nowrap">
          {alert.last_fired_at
            ? <span className={`tabular ${firedThisMonth ? 'text-warn' : 'text-muted'}`}>{formatDateTime(alert.last_fired_at)}</span>
            : <span className="text-subtle">{L('Nunca')}</span>}
          {!alert.is_active && <span className="text-xs text-warn ml-2">{L('desactivada')}</span>}
        </div>
        {alert.last_error && (
          <div className="text-xs text-err mt-0.5 min-w-[180px] max-w-[260px]" title={alert.last_error}>{L('No se pudo enviar: {last_error}', { last_error: alert.last_error })}
          </div>
        )}
        {testResult && (
          <div role="status" className={`text-xs mt-0.5 min-w-[180px] max-w-[260px] ${testResult.ok ? 'text-ok' : 'text-err'}`}>
            {testResult.ok ? L('Prueba enviada.') : testResult.message}
          </div>
        )}
      </td>
      {canManage && (
        <td className="px-4 py-2">
          <div className="flex items-center gap-1 justify-end">
            <button type="button" onClick={() => onTest(alert)} disabled={testing} className={`${action} disabled:opacity-50`}
                    title={L('Envía un mensaje de prueba ahora')}>
              {testing ? L('Enviando…') : L('Probar')}
            </button>
            {firedThisMonth && !NO_THRESHOLD.has(alert.alert_type) && (
              <button type="button" onClick={() => onReset(alert)} className={action}
                      title={L('Permite que vuelva a avisar este mes')}>
                {L('Reiniciar')}
              </button>
            )}
            <button type="button" onClick={() => onToggle(alert)} className={action}>
              {alert.is_active ? L('Desactivar') : L('Activar')}
            </button>
            <button type="button" onClick={() => onDelete(alert)} className={`${action} !text-err hover:!bg-err-light`}>
              {L('Eliminar')}
            </button>
          </div>
        </td>
      )}
    </tr>
  )
}

// ─── Main page ────────────────────────────────────────────────────────────────
export default function AlertsPage() {
  const { can, scope } = usePermissions()
  const canManage = can('alerts.manage')
  const [alerts,  setAlerts]  = useState([])
  const [teams,   setTeams]   = useState([])
  const [loading, setLoading] = useState(true)
  const [modal,   setModal]   = useState(false)
  const [delivery, setDelivery] = useState(null)
  const [testing, setTesting] = useState('')
  const [tests,   setTests]   = useState({})

  const load = useCallback(async () => {
    setLoading(true)
    const [a, t, d] = await Promise.all([
      fetch('/api/alerts').then(r => (r.ok ? r.json() : [])),
      fetch('/api/teams').then(r => (r.ok ? r.json() : [])),
      fetch('/api/alerts/delivery').then(r => (r.ok ? r.json() : null)).catch(() => null),
    ])
    setAlerts(Array.isArray(a) ? a : []); setTeams(Array.isArray(t) ? t : []); setDelivery(d); setLoading(false)
  }, [])

  useEffect(() => { load() }, [load])

  async function toggle(alert) {
    await fetch(`/api/alerts/${alert.id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ isActive: !alert.is_active }),
    })
    load()
  }

  async function del(alert) {
    if (!window.confirm(alert.team_name ? L('¿Eliminar la alerta de {team}?', { team: alert.team_name }) : L('¿Eliminar la alerta de toda la organización?'))) return
    await fetch(`/api/alerts/${alert.id}`, { method: 'DELETE' })
    load()
  }

  async function test(alert) {
    setTesting(alert.id)
    const res = await fetch(`/api/alerts/${alert.id}/test`, { method: 'POST' }).catch(() => null)
    const body = res ? await res.json().catch(() => ({})) : { message: L('No se pudo conectar con la consola.') }
    setTests(t => ({ ...t, [alert.id]: res?.ok ? { ok: true } : { ok: false, message: body.message ?? L('No se pudo enviar.') } }))
    setTesting('')
  }

  async function reset(alert) {
    await fetch(`/api/alerts/${alert.id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ resetFired: true }),
    })
    load()
  }

  return (
    <div className="px-4 py-6 md:px-10 md:py-8 max-w-screen-xl space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <h1 className="text-[26px] font-semibold text-strong tracking-tight">{L('Alertas')}</h1>
          <p className="text-sm text-muted">
            {L('Avisos para cuando un equipo se acerca a su cuota de tokens o a su presupuesto del mes.')}
          </p>
        </div>
        {canManage && <Btn onClick={() => setModal(true)}>{L('+ Nueva alerta')}</Btn>}
      </div>

      {delivery && !delivery.email && alerts.some(a => a.channel === 'email' && a.is_active) && (
        <div role="status" className="bg-warn-light border border-warn/30 rounded-md px-4 py-3 text-sm text-warn">
          {L('Hay alertas por email, pero este control plane no tiene un servidor de correo configurado (STRATUM_SMTP_URL): no van a salir hasta que se configure.')}
        </div>
      )}
      {delivery && delivery.interval_s === 0 && (
        <div role="status" className="bg-warn-light border border-warn/30 rounded-md px-4 py-3 text-sm text-warn">
          {L('La revisión de alertas está apagada en este control plane (STRATUM_ALERTS_INTERVAL_S=0).')}
        </div>
      )}

      {loading ? (
        <p className="text-sm text-muted">{L('Cargando…')}</p>
      ) : alerts.length === 0 ? (
        <div className="bg-card border border-border rounded-card px-8 py-14 text-center space-y-1">
          <div className="text-sm font-medium text-strong">{L('Todavía no hay alertas')}</div>
          <div className="text-sm text-muted">
            {teams.length === 0
              ? L('Primero hace falta un equipo: las alertas se definen por equipo.')
              : L('Define a partir de qué porcentaje avisar y a quién.')}
          </div>
        </div>
      ) : (
        <div className="bg-card border border-border rounded-card overflow-x-auto" tabIndex={0} role="region" aria-label={L('Alertas')}>
          <table className="stack w-full min-w-[900px]">
            <thead>
              <tr className="text-xs text-muted uppercase tracking-wider bg-raised border-b border-border">
                <th className="px-4 py-3 text-left font-semibold">{L('Equipo')}</th>
                <th className="px-4 py-3 text-left font-semibold">{L('Sobre')}</th>
                <th className="px-4 py-3 text-right font-semibold">{L('Umbral')}</th>
                <th className="px-4 py-3 text-left font-semibold">{L('Canal')}</th>
                <th className="px-4 py-3 text-left font-semibold">{L('Destino')}</th>
                <th className="px-4 py-3 text-left font-semibold whitespace-nowrap">{L('Último aviso')}</th>
                {canManage && <th className="px-4 py-3" />}
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {alerts.map(alert => (
                <AlertRow
                  key={alert.id}
                  alert={alert}
                  canManage={canManage}
                  onToggle={toggle}
                  onDelete={del}
                  onReset={reset}
                  onTest={test}
                  testing={testing === alert.id}
                  testResult={tests[alert.id]}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}

      <section className="bg-card border border-border rounded-card p-5 space-y-3">
        <h2 className="text-sm font-semibold text-strong">{L('Cómo funcionan')}</h2>
        <div className="grid gap-5 md:grid-cols-3 text-sm text-muted">
          <div className="space-y-1">
            <div className="text-strong font-medium">{L('1. Elige el umbral')}</div>
            {L('Un porcentaje de la cuota de tokens o del presupuesto del equipo. Con 80 % suele haber tiempo de actuar.')}
          </div>
          <div className="space-y-1">
            <div className="text-strong font-medium">{L('2. Elige el canal')}</div>
            {L('Email a una persona o lista, o Slack a un canal por webhook. Un equipo puede tener varias alertas.')}
          </div>
          <div className="space-y-1">
            <div className="text-strong font-medium">{L('3. El aviso')}</div>
            {L('El control plane revisa el consumo cada')} {delivery ? Math.round(delivery.interval_s / 60) || 5 : 5} {L('minutos y avisa una vez por mes por alerta, al llegar al umbral. Probar envía un mensaje ahora. Las de modelo predeterminado avisan cuando empieza el problema, como mucho una vez por día, y cuando se resuelve.')}{' '}
            {L('Las de señales de proveedor avisan una vez por señal, cuando empieza; las de capacidad, como mucho cada seis horas por gateway. Las dos son de toda la organización.')}
          </div>
        </div>
      </section>

      {modal && (
        <AlertModal
          teams={teams}
          delivery={delivery}
          orgWide={scope('alerts.manage') === 'org'}
          onSave={() => { setModal(false); load() }}
          onClose={() => setModal(false)}
        />
      )}
    </div>
  )
}
