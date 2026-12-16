'use client'
// Guardrails (lib/guardrails.js, ADR-0024): external services the gateway
// asks about what goes to a model and what comes back. Which ones each team
// uses, and whether they block or only record, is in its policy.

import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import Modal, { Field, Input, Select, Btn } from '../../components/Modal'
import { usePermissions } from '../../components/usePermissions'
import GatewayGroupsPicker, { groupNames } from '../../components/GatewayGroupsPicker'
import { KINDS } from '../../lib/guardrail-kinds.js'
import { L, M, tr } from '../../lib/i18n.js'

const SETTING_LABELS = tr({
  region: M('Región'),
  guardrail_id: M('ID del guardrail'),
  guardrail_version: M('Versión'),
  severity: M('Severidad desde la que marca'),
  project_id: M('Proyecto'),
  model: M('Modelo'),
})
const SETTING_PLACEHOLDERS = { region: 'us-east-1', guardrail_id: 'abc123def456', guardrail_version: 'DRAFT', project_id: 'project-1234567890', model: 'meta-llama/Llama-Guard-4-12B' }

function GuardrailModal({ guardrail, groups = [], onClose, onSaved }) {
  const editing = Boolean(guardrail)
  // Gateway groups it is available in (ADR-0030); null: every group.
  const [where, setWhere] = useState(guardrail?.gateway_groups ?? null)
  const [form, setForm] = useState({
    name: guardrail?.name ?? '',
    kind: guardrail?.kind ?? 'azure_prompt_shields',
    description: guardrail?.description ?? '',
    url: guardrail?.url ?? '',
    secret: '',
    settings: guardrail?.settings ?? {},
    timeoutMs: guardrail?.timeout_ms ?? 2000,
    failClosed: guardrail?.fail_closed ?? false,
    enabled: guardrail?.enabled ?? true,
  })
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const set = (k, v) => setForm(f => ({ ...f, [k]: v }))
  const kind = KINDS[form.kind]

  async function save() {
    setSaving(true); setError('')
    const body = {
      description: form.description, url: form.url || null, settings: form.settings,
      timeoutMs: Number(form.timeoutMs), failClosed: form.failClosed, enabled: form.enabled,
    }
    if (!editing) Object.assign(body, { name: form.name, kind: form.kind })
    if (groups.length > 1 && JSON.stringify(where) !== JSON.stringify(guardrail?.gateway_groups ?? null)) body.gatewayGroups = where
    // A value typed now replaces the kept one; empty, the kept one stays.
    if (form.secret) body.secret = form.secret
    const res = await fetch(editing ? `/api/guardrails/${guardrail.id}` : '/api/guardrails', {
      method: editing ? 'PATCH' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    })
    const data = await res.json().catch(() => ({}))
    setSaving(false)
    if (!res.ok) return setError(data.message ?? L('No se pudo guardar.'))
    onSaved()
  }

  return (
    <Modal title={editing ? L('Guardrail {name}', { name: guardrail.name }) : L('Nuevo guardrail')} onClose={onClose} width="max-w-xl">
      <div className="space-y-4">
        {!editing && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Field label={L('Nombre')} hint={L('Lo usan las políticas. Minúsculas, números y guion bajo; no cambia después.')}>
              <Input id="guardrail-name" value={form.name} onChange={e => set('name', e.target.value.toLowerCase())} placeholder="escudo" autoFocus />
            </Field>
            <Field label={L('Servicio')}>
              <Select id="guardrail-kind" value={form.kind} onChange={e => setForm(f => ({ ...f, kind: e.target.value, settings: {} }))}>
                {Object.keys(KINDS).map(k => <option key={k} value={k}>{KINDS[k].label}</option>)}
              </Select>
            </Field>
          </div>
        )}
        <div className="text-xs bg-raised rounded-lg px-3 py-2 space-y-1" data-testid="guardrail-kind-info">
          <p className="text-default">{kind.checks}</p>
          <p className="text-muted">{L('El texto va a:')} <span className="text-strong">{kind.goesTo}</span></p>
          {kind.stages.length === 1 && <p className="text-muted">{L('Solo revisa lo que se envía al modelo, no sus respuestas.')}</p>}
        </div>
        <Field label={L('Para qué es')} hint={L('Opcional.')}>
          <Input id="guardrail-description" value={form.description} onChange={e => set('description', e.target.value)} placeholder={L('Inyección de instrucciones en los documentos')} />
        </Field>
        <Field label={kind.url === 'required' ? 'URL' : L('URL (opcional)')} hint={kind.urlHint}>
          <Input id="guardrail-url" value={form.url} onChange={e => set('url', e.target.value)} />
        </Field>
        {kind.settings.length > 0 && (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {kind.settings.map(([key, required]) => (
              <Field key={key} label={required ? SETTING_LABELS[key] : L('{label} (opcional)', { label: SETTING_LABELS[key] })}>
                {key === 'severity' ? (
                  <Select value={form.settings.severity ?? '4'} onChange={e => set('settings', { ...form.settings, severity: e.target.value })}>
                    <option value="2">{L('Baja (2)')}</option>
                    <option value="4">{L('Media (4)')}</option>
                    <option value="6">{L('Alta (6)')}</option>
                  </Select>
                ) : (
                  <Input value={form.settings[key] ?? ''} placeholder={SETTING_PLACEHOLDERS[key]}
                         onChange={e => set('settings', { ...form.settings, [key]: e.target.value })} />
                )}
              </Field>
            ))}
          </div>
        )}
        <Field label={L('Credencial')} hint={editing && guardrail.secret_hint
          ? L('Guardada: {secret_hint}. Vacío: queda la guardada.', { secret_hint: guardrail.secret_hint })
          : `${kind.secretHint} ${L('Se guarda cifrada y solo la usa el gateway.')}`}>
          <Input id="guardrail-secret" type="password" autoComplete="off" value={form.secret} onChange={e => set('secret', e.target.value)} />
        </Field>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-end">
          <Field label={L('Espera (ms)')} hint={L('Cuánto espera el gateway su respuesta. Se suma al tiempo de cada pedido.')}>
            <Input type="number" min="100" max="30000" step="100" value={form.timeoutMs} onChange={e => set('timeoutMs', e.target.value)} />
          </Field>
          <Field label={L('Si no responde')}>
            <Select value={form.failClosed ? 'closed' : 'open'} onChange={e => set('failClosed', e.target.value === 'closed')}>
              <option value="open">{L('El pedido sigue, marcado guardrail_skipped')}</option>
              <option value="closed">{L('El pedido se rechaza (503)')}</option>
            </Select>
          </Field>
        </div>
        <label className="flex items-center gap-2 text-sm text-default">
          <input type="checkbox" className="accent-accent-text" checked={form.enabled} onChange={e => set('enabled', e.target.checked)} />
          {L('Encendido: las políticas que lo usan lo aplican')}
        </label>
        <GatewayGroupsPicker groups={groups} value={where} onChange={setWhere} />
        {error && <p role="alert" className="text-xs text-err bg-err-light rounded-lg px-3 py-2">{error}</p>}
        <div className="flex flex-wrap justify-end gap-2 pt-1">
          <Btn variant="secondary" onClick={onClose}>{L('Cancelar')}</Btn>
          <Btn disabled={saving || (!editing && !form.name)} onClick={save}>{saving ? L('Guardando…') : L('Guardar')}</Btn>
        </div>
      </div>
    </Modal>
  )
}

export default function GuardrailsPage() {
  const { can } = usePermissions()
  const canManage = can('providers.manage')
  const [guardrails, setGuardrails] = useState(null)
  const [editing, setEditing] = useState(null)
  const [error, setError] = useState('')

  const [groups, setGroups] = useState([])

  const load = useCallback(async () => {
    const res = await fetch('/api/guardrails').catch(() => null)
    const data = res?.ok ? await res.json() : { guardrails: [] }
    setGuardrails(data.guardrails)
    const g = await fetch('/api/gateway-groups').then(r => (r.ok ? r.json() : null)).catch(() => null)
    setGroups(g?.groups ?? [])
  }, [])
  useEffect(() => { load() }, [load])

  async function toggle(g) {
    await fetch(`/api/guardrails/${g.id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: !g.enabled }),
    }).catch(() => {})
    load()
  }
  async function remove(g) {
    setError('')
    const res = await fetch(`/api/guardrails/${g.id}`, { method: 'DELETE' })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) return setError(data.message ?? L('No se pudo borrar.'))
    load()
  }

  return (
    <div className="px-4 py-6 md:px-10 md:py-8 max-w-screen-xl space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1 max-w-3xl">
          <h1 className="text-[26px] font-semibold text-strong tracking-tight">{L('Guardrails')}</h1>
          <p className="text-sm text-muted">
            {L('Servicios que revisan lo que se envía a los modelos y lo que responden: ataques a las instrucciones, contenido dañino, temas prohibidos. El gateway los consulta en cada pedido de los equipos cuya')} <Link href="/policy" className="text-accent-text hover:underline underline underline-offset-2">{L('política')}</Link>{L(' los usa, después de ocultar los datos sensibles. Es el único lugar donde el texto sale hacia un tercero: cada uno dice adónde va. Llama Guard en tus servidores lo mantiene adentro.')}
          </p>
        </div>
        {canManage && <Btn onClick={() => setEditing({})}>{L('+ Nuevo guardrail')}</Btn>}
      </header>
      {error && <p role="alert" className="text-sm text-err bg-err-light rounded-lg px-3 py-2">{error}</p>}

      <section className="bg-card border border-border rounded-card overflow-x-auto" tabIndex={0} aria-label={L('Guardrails')} data-testid="guardrails">
        {guardrails === null ? (
          <p className="p-6 text-sm text-muted">{L('Cargando…')}</p>
        ) : guardrails.length === 0 ? (
          <p className="p-6 text-sm text-muted">{L('Todavía no hay guardrails.')}</p>
        ) : (
          <table className="stack w-full min-w-[860px] text-sm">
            <thead>
              <tr className="text-left text-xs uppercase tracking-wide text-muted border-b border-border">
                <th className="px-5 py-3 font-semibold">{L('Guardrail')}</th>
                <th className="px-3 py-3 font-semibold">{L('Adónde va el texto')}</th>
                <th className="px-3 py-3 font-semibold">{L('Si no responde')}</th>
                <th className="px-3 py-3 font-semibold">{L('Lo usan')}</th>
                <th className="px-5 py-3 font-semibold">{L('Estado')}</th>
              </tr>
            </thead>
            <tbody>
              {guardrails.map(g => (
                <tr key={g.id} className="border-b border-border last:border-0 align-top" data-testid="guardrail">
                  <td className="px-5 py-3">
                    <div className="font-mono text-strong">{g.name}</div>
                    <div className="text-xs text-muted">{KINDS[g.kind]?.label ?? g.kind}</div>
                    {g.description && <div className="text-xs text-muted">{g.description}</div>}
                    {groups.length > 1 && g.gateway_groups && <div className="text-xs text-muted" data-testid="guardrail-groups">{L('Grupos de gateways: {names}', { names: groupNames(g.gateway_groups, groups) })}</div>}
                  </td>
                  <td className="px-3 py-3 text-xs text-default max-w-[280px]">
                    <div>{KINDS[g.kind]?.goesTo}</div>
                    {g.url && <div className="font-mono text-muted break-all">{g.url}</div>}
                  </td>
                  <td className="px-3 py-3 text-xs">
                    {g.fail_closed ? <span className="text-warn">{L('Rechaza (503)')}</span> : <span className="text-muted">{L('Deja pasar')}</span>}
                    <div className="text-subtle">{L('espera {ms} ms', { ms: g.timeout_ms })}</div>
                  </td>
                  <td className="px-3 py-3 text-xs">
                    {g.policies.length ? g.policies.join(', ') : <span className="text-muted">{L('Ninguna política')}</span>}
                  </td>
                  <td className="px-5 py-3">
                    <div className="flex flex-wrap items-center gap-1">
                      {canManage ? (
                        <>
                          <button type="button" role="switch" aria-checked={g.enabled} aria-label={L('{name} encendido', { name: g.name })} onClick={() => toggle(g)}
                                  className={`text-xs font-semibold px-2 py-1 rounded ${g.enabled ? 'text-ok hover:bg-raised' : 'text-subtle hover:bg-raised'}`}>
                            {g.enabled ? L('● Encendido') : L('○ Apagado')}
                          </button>
                          <button type="button" onClick={() => setEditing(g)} className="text-xs text-accent-text hover:underline px-2 py-1 rounded hover:bg-raised">{L('Editar')}</button>
                          <button type="button" onClick={() => remove(g)} aria-label={L('Borrar {name}', { name: g.name })} className="text-xs text-err px-2 py-1 rounded hover:bg-err-light">{L('Borrar')}</button>
                        </>
                      ) : (
                        <span className={`text-xs font-semibold ${g.enabled ? 'text-ok' : 'text-subtle'}`}>{g.enabled ? L('● Encendido') : L('○ Apagado')}</span>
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
        {L('Apagar uno lo deja de aplicar en todas las políticas con la próxima sincronización: la salida si su servicio falla y rechaza todo. Cada pedido que marca queda en Requests (guardrail_flagged, o rechazado con guardrail_blocked) con el nombre del guardrail, nunca el texto. Gateways 1.1 o posterior.')}
      </p>

      {editing && (
        <GuardrailModal guardrail={editing.id ? editing : null} groups={groups} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); load() }} />
      )}
    </div>
  )
}
