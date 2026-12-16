'use client'

// Webhooks: the organization's events POSTed to URLs, signed
// (lib/webhooks.js, docs/console/webhooks.md).

import { useState, useEffect, useCallback, Fragment } from 'react'
import Modal, { Field, Input, Btn } from '../../components/Modal'
import { usePermissions } from '../../components/usePermissions'
import { L, tr, intlLocale, M } from '../../lib/i18n.js'

const STATUS = tr({
  pending: M('pendiente'), sending: M('enviando'), delivered: M('entregado'), failed: M('falló'),
})
const STATUS_CLS = { pending: 'text-warn', sending: 'text-warn', delivered: 'text-ok', failed: 'text-err' }
const OFF_REASON = tr({
  gone: M('el receptor respondió 410: ya no existe'),
  failing: M('no entregó nada en 5 días'),
})

const when = (t) => (t ? new Date(t).toLocaleString(intlLocale(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—')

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

function Secret({ title, value, onClose }) {
  const [copied, setCopied] = useState(false)
  async function copy() {
    try {
      await navigator.clipboard.writeText(value)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch { /* stays selectable */ }
  }
  return (
    <Modal title={title} onClose={onClose} width="max-w-md">
      <div className="space-y-4">
        <p className="text-sm text-muted">
          {L('Es la única vez que se muestra. El receptor lo usa para verificar la firma de cada envío (encabezado webhook-signature, como dice Standard Webhooks).')}
        </p>
        <div className="flex gap-2">
          <code data-testid="webhook-secret" className="flex-1 bg-app border border-border rounded-md px-3 py-2 font-mono text-xs text-strong break-all select-all">{value}</code>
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

const PAGING = ['pagerduty', 'opsgenie']

function Editor({ hook, types, formats, onSave, onClose }) {
  const [format, setFormat] = useState(hook?.format ?? 'standard')
  const [url, setUrl] = useState(hook?.format === 'standard' ? hook.url : '')
  const [region, setRegion] = useState(hook?.region ?? 'us')
  const [key, setKey] = useState('')
  const [description, setDescription] = useState(hook?.description ?? '')
  const [picked, setPicked] = useState(hook?.event_types ?? [])
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const toggle = (t) => setPicked(p => (p.includes(t) ? p.filter(x => x !== t) : [...p, t]))
  const paging = PAGING.includes(format)
  // Each destination takes its own events: no audit entries to a pager.
  const offered = types.filter(t => !t.formats || t.formats.includes(format))
  const events = picked.filter(t => offered.some(o => o.type === t))
  const ready = events.length && (
    format === 'standard' ? url.trim() : format === 'teams' ? (hook || url.trim()) : (hook || key.trim()))

  async function submit() {
    setSaving(true); setError('')
    const body = { description, eventTypes: events }
    if (!hook) body.format = format
    if (format === 'standard' || (format === 'teams' && url.trim())) body.url = url
    if (paging) {
      body.region = region
      if (key.trim()) body.key = key.trim()
    }
    const r = hook
      ? await send(`/api/webhooks/${hook.id}`, 'PATCH', body)
      : await send('/api/webhooks', 'POST', body)
    setSaving(false)
    if (!r.ok) { setError(r.message); return }
    onSave(r.data)
  }

  const keep = hook ? L('Vacío: queda la que está.') : ''
  return (
    <Modal title={hook ? L('Editar webhook') : L('Nuevo webhook')} onClose={onClose}>
      <div className="space-y-4">
        {hook ? null : (
          <Field label={L('Destino')}>
            <select value={format} onChange={e => setFormat(e.target.value)}
              className="w-full h-10 bg-raised border border-border rounded-md px-3 text-sm text-strong">
              {formats.map(f => <option key={f.format} value={f.format}>{f.label}</option>)}
            </select>
          </Field>
        )}
        {format === 'standard' && (
          <Field label={L('URL *')} hint={L('https:// en una dirección pública. Cada evento llega por POST, firmado.')}>
            <Input value={url} onChange={e => setUrl(e.target.value)} placeholder="https://hooks.example.com/stratum" autoFocus />
          </Field>
        )}
        {format === 'teams' && (
          <Field label={hook ? L('URL nueva del flujo de trabajo') : L('URL del flujo de trabajo *')}
            hint={`${L('En el canal de Teams: Flujos de trabajo, con el desencadenador «When a Teams webhook request is received». La URL lleva su firma (sig=): se guarda cifrada y no se vuelve a mostrar.')} ${keep}`}>
            <Input type="password" autoComplete="off" value={url} onChange={e => setUrl(e.target.value)} placeholder="https://….logic.azure.com/workflows/…" />
          </Field>
        )}
        {paging && <>
          <Field label={L('Región')}>
            <select value={region} onChange={e => setRegion(e.target.value)}
              className="w-full h-10 bg-raised border border-border rounded-md px-3 text-sm text-strong">
              <option value="us">{L('Estados Unidos')}</option>
              <option value="eu">{L('Unión Europea')}</option>
            </select>
          </Field>
          <Field label={format === 'pagerduty' ? (hook ? L('Integration Key nueva') : L('Integration Key *')) : (hook ? L('API key nueva') : L('API key *'))}
            hint={`${format === 'pagerduty'
              ? L('En PagerDuty: el servicio → Integraciones → Events API v2.')
              : L('En Opsgenie o Jira Service Management: una integración de tipo API.')} ${L('Se guarda cifrada y no se vuelve a mostrar.')} ${keep}`}>
            <Input type="password" autoComplete="off" value={key} onChange={e => setKey(e.target.value)} />
          </Field>
        </>}
        <Field label={L('Descripción')}>
          <Input value={description} onChange={e => setDescription(e.target.value)} placeholder={L('Por ejemplo: ServiceNow, SIEM, guardia')} />
        </Field>
        <fieldset className="space-y-1.5">
          <legend className="text-xs font-medium text-default mb-1">{L('Eventos *')}</legend>
          {paging && <p className="text-xs text-muted">{L('Lo que se recupera (un gateway que vuelve, un modelo que vuelve a funcionar) cierra lo que se abrió: va con su evento.')}</p>}
          <div className="max-h-72 overflow-y-auto space-y-2 pr-1">
            {offered.map(t => (
              <label key={t.type} className="flex items-start gap-2.5 text-sm text-default">
                <input type="checkbox" className="mt-0.5 h-4 w-4" checked={picked.includes(t.type)} onChange={() => toggle(t.type)} />
                <span className="min-w-0">
                  <code className="text-xs font-mono text-strong break-all">{t.type}</code>
                  <span className="block text-xs text-muted">{t.description}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        {error && <p role="alert" className="text-xs text-err">{error}</p>}
        <div className="flex gap-2 pt-1">
          <Btn variant="secondary" onClick={onClose} className="flex-1">{L('Cancelar')}</Btn>
          <Btn onClick={submit} disabled={saving || !ready} className="flex-1">
            {saving ? L('Guardando…') : hook ? L('Guardar') : L('Crear webhook')}
          </Btn>
        </div>
      </div>
    </Modal>
  )
}

function Deliveries({ hook, canManage }) {
  const [rows, setRows] = useState(null)
  const [next, setNext] = useState(null)
  const [status, setStatus] = useState('')
  const [open, setOpen] = useState(null)
  const [note, setNote] = useState('')

  const load = useCallback(async (before = null) => {
    const q = new URLSearchParams({ limit: '25' })
    if (status) q.set('status', status)
    if (before) q.set('before', before)
    const r = await send(`/api/webhooks/${hook.id}/deliveries?${q}`, 'GET')
    if (!r.ok) { setRows([]); setNote(r.message); return }
    setRows(prev => (before ? [...(prev ?? []), ...r.data.deliveries] : r.data.deliveries))
    setNext(r.data.next)
  }, [hook.id, status])
  useEffect(() => { load() }, [load])
  // While something is on its way, the first page follows it.
  const waiting = rows?.some(d => d.status === 'pending' || d.status === 'sending')
  useEffect(() => {
    if (!waiting) return undefined
    const t = setTimeout(() => load(), 3000)
    return () => clearTimeout(t)
  }, [waiting, rows, load])

  async function resend(d) {
    const r = await send(`/api/webhooks/${hook.id}/deliveries/${d.id}`, 'POST')
    setNote(r.ok ? L('Se va a enviar de nuevo, con el mismo id de evento.') : r.message)
    if (r.ok) setTimeout(() => load(), 1500)
  }

  return (
    <div className="px-5 pb-5 space-y-3" data-testid="webhook-deliveries">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-muted">{L('Entregas de los últimos 30 días')}</span>
        <select value={status} onChange={e => setStatus(e.target.value)} aria-label={L('Estado')}
          className="h-8 bg-raised border border-border rounded-md px-2 text-xs text-strong">
          <option value="">{L('Todas')}</option>
          <option value="pending">{STATUS.pending}</option>
          <option value="delivered">{STATUS.delivered}</option>
          <option value="failed">{STATUS.failed}</option>
        </select>
        <button type="button" onClick={() => load()} className="text-xs text-accent-text hover:underline">{L('Actualizar')}</button>
        {note && <span role="status" className="text-xs text-muted">{note}</span>}
      </div>
      {!rows ? <p className="text-sm text-muted">{L('Cargando…')}</p>
        : rows.length === 0 ? <p className="text-sm text-muted">{L('Todavía no se envió nada.')}</p>
          : (
            <div className="overflow-x-auto border border-border rounded-lg">
              <table className="w-full text-xs">
                <thead className="bg-raised text-muted">
                  <tr>
                    <th className="text-left font-medium px-3 py-2">{L('Cuándo')}</th>
                    <th className="text-left font-medium px-3 py-2">{L('Evento')}</th>
                    <th className="text-left font-medium px-3 py-2">{L('Estado')}</th>
                    <th className="text-left font-medium px-3 py-2">{L('Intentos')}</th>
                    <th className="text-left font-medium px-3 py-2">{L('Respuesta')}</th>
                    <th className="px-3 py-2" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {rows.map(d => (
                    <Fragment key={d.id}>
                      <tr data-testid="webhook-delivery">
                        <td className="px-3 py-2 whitespace-nowrap text-default">{when(d.created_at)}</td>
                        <td className="px-3 py-2 font-mono text-strong">{d.event_type}</td>
                        <td className={`px-3 py-2 font-medium ${STATUS_CLS[d.status] ?? ''}`}>
                          {STATUS[d.status] ?? d.status}
                          {d.next_attempt_at && <span className="block font-normal text-muted">{L('próximo intento {when}', { when: when(d.next_attempt_at) })}</span>}
                        </td>
                        <td className="px-3 py-2 text-default">{d.attempts}</td>
                        <td className="px-3 py-2 text-default max-w-[260px] break-words">{d.last_status ?? ''} {d.last_error && d.last_error !== `HTTP ${d.last_status}` ? d.last_error : ''}</td>
                        <td className="px-3 py-2 whitespace-nowrap text-right space-x-2">
                          <button type="button" onClick={() => setOpen(open === d.id ? null : d.id)} className="text-accent-text hover:underline">
                            {open === d.id ? L('Ocultar') : L('Ver')}
                          </button>
                          {canManage && ['failed', 'delivered'].includes(d.status) && (
                            <button type="button" onClick={() => resend(d)} className="text-accent-text hover:underline">{L('Reenviar')}</button>
                          )}
                        </td>
                      </tr>
                      {open === d.id && (
                        <tr>
                          <td colSpan={6} className="px-3 py-2 bg-app">
                            <pre className="text-[11px] font-mono text-default whitespace-pre-wrap break-all">{JSON.stringify(d.payload, null, 2)}</pre>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </div>
          )}
      {next && <button type="button" onClick={() => load(next)} className="text-xs text-accent-text hover:underline">{L('Ver más')}</button>}
    </div>
  )
}

export default function WebhooksPage() {
  const { can } = usePermissions()
  const canManage = can('webhooks.manage')
  const [data, setData] = useState(null)
  const [editing, setEditing] = useState(null) // { hook } or { hook: null } for a new one
  const [secret, setSecret] = useState(null)
  const [open, setOpen] = useState(null)
  const [note, setNote] = useState({})

  const load = useCallback(async () => {
    const r = await send('/api/webhooks', 'GET')
    setData(r.ok ? r.data : { webhooks: [], event_types: [] })
  }, [])
  useEffect(() => { load() }, [load])

  const say = (id, text) => setNote(n => ({ ...n, [id]: text }))

  async function test(h) {
    const r = await send(`/api/webhooks/${h.id}/test`, 'POST')
    say(h.id, r.ok ? L('Prueba en camino: mira las entregas en unos segundos.') : r.message)
    if (r.ok) setOpen(h.id)
  }
  async function toggle(h) {
    const r = await send(`/api/webhooks/${h.id}`, 'PATCH', { enabled: !h.enabled })
    if (!r.ok) say(h.id, r.message)
    load()
  }
  async function rotate(h) {
    if (!window.confirm(L('¿Generar un secreto nuevo? El anterior sigue firmando 24 horas, para que el receptor cambie sin perder eventos.'))) return
    const r = await send(`/api/webhooks/${h.id}`, 'POST', { action: 'rotate-secret' })
    if (r.ok) setSecret({ title: L('Secreto nuevo'), value: r.data.secret })
    else say(h.id, r.message)
    load()
  }
  async function remove(h) {
    if (!window.confirm(L('¿Eliminar el webhook de {url}? Se dejan de enviar sus eventos y se borran sus entregas.', { url: h.url }))) return
    const r = await send(`/api/webhooks/${h.id}`, 'DELETE')
    if (!r.ok) say(h.id, r.message)
    load()
  }

  return (
    <div className="px-4 py-6 md:px-10 md:py-8 max-w-screen-xl space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <h1 className="text-[26px] font-semibold text-strong tracking-tight">{L('Webhooks')}</h1>
          <p className="text-sm text-muted max-w-2xl">
            {L('Avisan a otros sistemas cuando algo pasa en la organización: una alerta, un gateway que deja de sincronizar, cada entrada de la auditoría. Cada evento llega por POST, firmado, o en el formato de PagerDuty, Opsgenie o Microsoft Teams, y se reintenta durante un día si el receptor no lo toma.')}
          </p>
        </div>
        {canManage && data && <Btn onClick={() => setEditing({ hook: null })}>{L('+ Nuevo webhook')}</Btn>}
      </div>

      <div className="bg-card border border-border rounded-card divide-y divide-border">
        {!data ? (
          <p className="px-5 py-8 text-sm text-muted">{L('Cargando…')}</p>
        ) : data.webhooks.length === 0 ? (
          <p className="px-5 py-8 text-sm text-muted">{L('Todavía no hay webhooks.')}</p>
        ) : data.webhooks.map(h => (
          <div key={h.id} data-testid="webhook" className={h.enabled ? '' : 'bg-raised'}>
            <div className="px-5 py-4 flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  {h.format && h.format !== 'standard' && (
                    <span className="text-xs font-medium text-strong border border-border-strong rounded px-1.5 py-0.5">
                      {data.formats?.find(f => f.format === h.format)?.label ?? h.format}
                    </span>
                  )}
                  <code className="text-sm font-mono text-strong break-all">{h.url}</code>
                  {h.enabled
                    ? <span className="text-xs text-ok">{L('● Activo')}</span>
                    : <span className="text-xs text-warn">{L('Apagado')}{h.disabled_reason ? `: ${OFF_REASON[h.disabled_reason] ?? h.disabled_reason}` : ''}</span>}
                </div>
                {h.description && <p className="text-sm text-default">{h.description}</p>}
                <div className="flex flex-wrap gap-1">
                  {h.event_types.map(t => <span key={t} className="text-xs text-default border border-border rounded px-2 py-0.5 font-mono">{t}</span>)}
                </div>
                <div className="text-xs text-muted">
                  {L('Últimas 24 h: {delivered} entregados, {failed} fallidos, {pending} pendientes', h.deliveries_24h)}
                  {' · '}{L('última entrega {when}', { when: when(h.last_success_at) })}
                  {h.secret_hint && <> · {h.format === 'standard' ? L('secreto') : L('clave')} <code className="font-mono">{h.secret_hint}</code></>}
                </div>
                {note[h.id] && <p role="status" className="text-xs text-muted">{note[h.id]}</p>}
              </div>
              <div className="flex flex-wrap gap-1">
                <button type="button" onClick={() => setOpen(open === h.id ? null : h.id)}
                  className="min-h-[36px] px-2.5 rounded-md text-[13px] text-strong hover:bg-raised">{open === h.id ? L('Ocultar entregas') : L('Entregas')}</button>
                {canManage && <>
                  <button type="button" onClick={() => test(h)} disabled={!h.enabled}
                    className="min-h-[36px] px-2.5 rounded-md text-[13px] text-strong hover:bg-raised disabled:opacity-50">{L('Probar')}</button>
                  <button type="button" onClick={() => setEditing({ hook: h })}
                    className="min-h-[36px] px-2.5 rounded-md text-[13px] text-strong hover:bg-raised">{L('Editar')}</button>
                  <button type="button" onClick={() => toggle(h)}
                    className="min-h-[36px] px-2.5 rounded-md text-[13px] text-strong hover:bg-raised">{h.enabled ? L('Apagar') : L('Encender')}</button>
                  {h.format === 'standard' && (
                    <button type="button" onClick={() => rotate(h)}
                      className="min-h-[36px] px-2.5 rounded-md text-[13px] text-strong hover:bg-raised">{L('Rotar secreto')}</button>
                  )}
                  <button type="button" onClick={() => remove(h)}
                    className="min-h-[36px] px-2.5 rounded-md text-[13px] text-err hover:bg-err-light">{L('Eliminar')}</button>
                </>}
              </div>
            </div>
            {open === h.id && <Deliveries hook={h} canManage={canManage} />}
          </div>
        ))}
      </div>

      {editing && data && (
        <Editor hook={editing.hook} types={data.event_types} formats={data.formats ?? []}
          onClose={() => setEditing(null)}
          onSave={(d) => {
            setEditing(null)
            if (d.secret) setSecret({ title: L('Secreto del webhook'), value: d.secret })
            load()
          }} />
      )}
      {secret && <Secret title={secret.title} value={secret.value} onClose={() => setSecret(null)} />}
    </div>
  )
}
