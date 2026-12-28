'use client'

import { useState, useEffect, useCallback } from 'react'
import Link from 'next/link'
import Modal, { Field, Input, Btn } from '../../components/Modal'
import GatewayGroupsPicker, { groupNames } from '../../components/GatewayGroupsPicker'
import { allowedBy } from '../../lib/catalog'
import { formatInterval } from '../../lib/format'
import { L, tr, intlLocale, M } from '../../lib/i18n.js'

const API = '/api/internal/providers'

// ── Claude on Google Cloud (ADR-0032) ──────────────────────────────────────
const GOOGLE = new Set(['vertex', 'anthropic-gcp'])
const AWS = new Set(['bedrock'])

/** Claude in Amazon Bedrock: its AWS region (ADR-0035). */
function AwsFields({ form, set }) {
  return (
    <Field label={L('Región de AWS')} hint={L('Donde quedan los datos, por ejemplo us-east-1 o eu-west-1. Los modelos disponibles cambian según la región.')}>
      <Input value={form.region} onChange={e => set('region', e.target.value)} placeholder="us-east-1" data-testid="provider-aws-region" />
    </Field>
  )
}

/** A Bedrock API key, an IAM access key as JSON, or none: the gateways' own AWS identity. */
function AwsKey({ value, onChange, label, current }) {
  const hint = current
    ? L('Actual: {api_key_hint}. Vacío = no cambia. Una API key de Bedrock o una clave de acceso de IAM en JSON.', { api_key_hint: current })
    : L('Una API key de Bedrock, o una clave de acceso de IAM en JSON: {"access_key_id": "…", "secret_access_key": "…"}. Vacío: los gateways firman con la identidad de AWS con la que corren (rol de la tarea o del pod, rol de IAM de su cuenta de servicio), sin claves. Necesita el permiso bedrock-mantle:CreateInference.')
  return (
    <Field label={label} hint={hint}>
      <textarea value={value} onChange={e => onChange(e.target.value)} rows={3} spellCheck={false} autoComplete="off"
                data-testid="provider-aws-key" aria-label={label}
                className="w-full bg-card border border-border rounded-md px-3 py-2 text-xs font-mono text-strong focus:outline-none focus:ring-2 focus:ring-accent-text" />
    </Field>
  )
}

/** extra_config of Claude on Google Cloud, from the form. */
function googleExtra(kind, form) {
  return kind === 'vertex'
    ? { project_id: form.projectId.trim(), location: form.location.trim() || 'global' }
    : { project_id: form.projectId.trim(), workspace_id: form.workspaceId.trim() }
}

/** The project and where: Vertex AI's location, or the Claude workspace. */
function GoogleFields({ kind, form, set }) {
  return (
    <>
      <Field label={L('Proyecto de Google Cloud')} hint={L('El ID del proyecto, no su nombre.')}>
        <Input value={form.projectId} onChange={e => set('projectId', e.target.value)} placeholder="mi-proyecto-123" data-testid="provider-gcp-project" />
      </Field>
      {kind === 'vertex' ? (
        <Field label={L('Ubicación')} hint={L('global (recomendada), us o eu para que los datos queden en esa zona, o una región como us-east5. Los modelos más nuevos están solo en global, us y eu.')}>
          <Input value={form.location} onChange={e => set('location', e.target.value)} placeholder="global" data-testid="provider-gcp-location" />
        </Field>
      ) : (
        <Field label={L('Workspace de Claude')} hint={L('Su ID (wrkspc_…), en la Claude Console que se abre desde Google Cloud.')}>
          <Input value={form.workspaceId} onChange={e => set('workspaceId', e.target.value)} placeholder="wrkspc_01…" data-testid="provider-gcp-workspace" />
        </Field>
      )}
    </>
  )
}

/** The service account's key, or none: the gateway's own on Google Cloud. */
function GoogleKey({ kind, value, onChange, label, current }) {
  const role = kind === 'vertex' ? 'Agent Platform User (roles/aiplatform.user)' : 'Claude User (roles/claude.user)'
  const hint = current
    ? L('Actual: {api_key_hint}. Vacío = no cambia. El JSON de una cuenta de servicio con el rol {role}.', { api_key_hint: current, role })
    : L('El JSON de una cuenta de servicio con el rol {role}. Vacío: los gateways usan la cuenta de servicio con la que corren en Google Cloud (Workload Identity), sin claves.', { role })
  return (
    <Field label={label} hint={hint}>
      <textarea value={value} onChange={e => onChange(e.target.value)} rows={4} spellCheck={false} autoComplete="off"
                data-testid="provider-gcp-key" aria-label={label}
                className="w-full bg-card border border-border rounded-md px-3 py-2 text-xs font-mono text-strong focus:outline-none focus:ring-2 focus:ring-accent-text" />
    </Field>
  )
}

async function send(url, method, body) {
  const res = await fetch(url, {
    method, headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const data = await res.json().catch(() => ({}))
  return { ok: res.ok, data }
}

function fmtDate(v) {
  return v ? new Date(v).toLocaleDateString(intlLocale(), { day: 'numeric', month: 'short' }) : ''
}

function TestResult({ result }) {
  if (!result) return null
  return (
    <p role="status" className={`text-xs rounded-lg px-3 py-2 ${result.ok ? 'text-ok bg-ok-light' : 'text-err bg-err-light'}`}>
      {result.message}
      {result.ok && result.models != null && L(' {models} modelos disponibles.', { models: result.models })}
      {result.ms > 0 && ` (${result.ms} ms)`}
    </p>
  )
}

// ── Provider picker: search, category and free tier ───────────────────────
const CATEGORIES = tr([
  ['all', M('Todos')], ['lab', M('Laboratorios')], ['inference', M('Inferencia')], ['cloud', M('Nubes')],
  ['regional', M('Regionales')], ['router', M('Routers')], ['self', M('Propios')],
])
const CATEGORY_LABEL = Object.fromEntries(CATEGORIES)
const hostOf = (url) => { try { return new URL(url).host } catch { return '' } }

function ProviderPicker({ presets, value, onChange }) {
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState('all')
  const [freeOnly, setFreeOnly] = useState(false)
  const q = query.trim().toLowerCase()
  const options = [
    ...presets,
    { id: 'custom', label: L('Custom (compatible con OpenAI)'), category: 'self', free: false, base: null },
  ].filter(p => (category === 'all' || p.category === category) && (!freeOnly || p.free) &&
    (!q || p.label.toLowerCase().includes(q) || p.id.includes(q) || hostOf(p.base).includes(q)))
  // Counts follow the free-tier filter, so a chip never promises more than it shows.
  const pool = presets.filter(p => !freeOnly || p.free)
  const counts = Object.fromEntries(CATEGORIES.map(([c]) => [c,
    (c === 'all' ? pool.length : pool.filter(p => p.category === c).length) + (!freeOnly && (c === 'all' || c === 'self') ? 1 : 0)]))

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <input
          type="search" value={query} onChange={e => setQuery(e.target.value)} aria-label={L('Buscar proveedor')}
          placeholder={L('Buscar proveedor…')}
          className="flex-1 min-w-[12rem] h-9 px-3 rounded-md border border-border bg-card text-sm focus:outline-none focus:ring-2 focus:ring-accent-text"
        />
        <label className="flex items-center gap-1.5 text-xs text-muted">
          <input type="checkbox" checked={freeOnly} onChange={e => setFreeOnly(e.target.checked)} /> {L('Con plan gratis')}
        </label>
      </div>
      <div className="flex flex-wrap gap-1" role="group" aria-label={L('Categoría')}>
        {CATEGORIES.map(([c, label]) => (
          <button
            key={c} type="button" onClick={() => setCategory(c)} aria-pressed={category === c}
            className={`text-xs px-2.5 py-1 rounded-full border ${category === c ? 'bg-ink text-on-ink border-ink' : 'border-border text-muted hover:text-default'}`}
          >
            {label} <span className="tabular opacity-70">{counts[c]}</span>
          </button>
        ))}
      </div>
      <ul className="max-h-60 overflow-y-auto border border-border rounded-md divide-y divide-border" aria-label={L('Proveedores')}>
        {options.length === 0 && <li className="px-3 py-3 text-xs text-muted">{L('Ninguno coincide.')}</li>}
        {options.map(p => (
          <li key={p.id}>
            <button
              type="button" onClick={() => onChange(p.id)} aria-pressed={value === p.id}
              className={`w-full text-left px-3 py-2 flex items-center justify-between gap-3 ${value === p.id ? 'bg-accent-light' : 'hover:bg-raised'}`}
            >
              <span className="min-w-0">
                <span className="block text-sm font-medium text-strong truncate">{p.label}</span>
                <span className="block text-xs text-muted truncate">
                  {CATEGORY_LABEL[p.category]}{p.base ? ` · ${hostOf(p.base)}` : p.id === 'custom' ? L(' · cualquier endpoint') : L(' · dirección propia')}
                </span>
              </span>
              {p.free && <span className="shrink-0 text-[11px] font-semibold text-ok">{L('Plan gratis')}</span>}
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}

// ── Add (or replace) a provider ─────────────────────────────────────────────
function AddModal({ presets, existing, groups, onClose, onSaved }) {
  const [form, setForm] = useState({ kind: 'anthropic', customName: '', displayName: '', baseUrl: '', apiVersion: '', apiKey: '',
    projectId: '', location: 'global', workspaceId: '', region: 'us-east-1' })
  // With gateway groups (ADR-0030), a provider may have another
  // configuration, for other groups; null: every group.
  const [where, setWhere] = useState(null)
  // With one already: replace it, add another for other groups, or add
  // another that only routes reach (migration 077).
  const [mode, setMode] = useState('replace')
  const [error, setError]   = useState('')
  const [saving, setSaving] = useState(false)
  const [test, setTest]     = useState(null)
  const set = (k, v) => { setForm(f => ({ ...f, [k]: v })); setTest(null) }

  const custom   = form.kind === 'custom'
  const preset   = presets.find(p => p.id === form.kind)
  const provider = custom ? `custom-${form.customName.trim().toLowerCase()}` : form.kind
  const needsUrl = custom || !preset?.base
  const already  = existing.filter(p => p.provider === provider)
  const canAdd   = groups.length > 1
  const onlyRoutes = already.length > 0 && mode === 'routes'
  const adding   = already.length > 0 && (mode !== 'replace' || already.length > 1)
  const replaces = !adding && already[0]
  const testable = !custom && preset?.testable && !form.baseUrl

  function payload() {
    return {
      provider,
      display_name: form.displayName || undefined,
      base_url: form.baseUrl || undefined,
      api_key: form.apiKey || undefined,
      ...(form.kind === 'azure' ? { extra_config: { api_version: form.apiVersion } } : {}),
      ...(GOOGLE.has(form.kind) ? { extra_config: googleExtra(form.kind, form) } : {}),
      ...(AWS.has(form.kind) ? { extra_config: { region: form.region.trim() || 'us-east-1' } } : {}),
      ...(canAdd ? { gateway_groups: where } : {}),
      ...(adding ? { add: true } : {}),
      ...(onlyRoutes ? { routes_only: true } : {}),
    }
  }

  async function runTest() {
    setTest({ ok: true, message: L('Probando…'), ms: 0 })
    const { data } = await send(`${API}/test`, 'POST', { provider, api_key: form.apiKey })
    setTest(data.message ? data : { ok: false, message: L('No se pudo probar.'), ms: 0 })
  }

  async function save() {
    setSaving(true); setError('')
    const { ok, data } = await send(API, 'POST', payload())
    setSaving(false)
    if (!ok) return setError(data.message ?? L('No se pudo guardar.'))
    onSaved()
  }

  return (
    <Modal title={L('Agregar proveedor')} onClose={onClose}>
      <div className="space-y-4">
        <Field label={L('Proveedor')}>
          <ProviderPicker presets={presets} value={form.kind} onChange={v => set('kind', v)} />
        </Field>
        {preset && (preset.docs || preset.category === 'router') && (
          <div className="text-xs text-muted space-y-1">
            {preset.docs && (
              <p>
                <a href={preset.docs} target="_blank" rel="noopener noreferrer" className="text-accent-text hover:underline">
                  {preset.google ? L('Cuentas de servicio en Google Cloud ↗') : preset.aws ? L('API keys de Amazon Bedrock ↗') : L('Conseguir una API key de {label} ↗', { label: preset.label })}
                </a>
              </p>
            )}
            {preset.google && (
              <p>{form.kind === 'vertex'
                ? L('Claude en Vertex AI lo opera Google: sirve como respaldo si falla la API de Anthropic, y puede dejar los datos en EE. UU. o la UE. Solo atiende pedidos en formato de Anthropic (Messages).')
                : L('La API de Claude que opera Anthropic, facturada por Google Cloud Marketplace. Solo atiende pedidos en formato de Anthropic (Messages).')}</p>
            )}
            {preset.aws && (
              <p>{L('Claude en Amazon Bedrock lo opera AWS: sirve como respaldo si falla la API de Anthropic, con los datos en la región que elijas. Solo atiende pedidos en formato de Anthropic (Messages), sin lotes ni Files API.')}</p>
            )}
            {preset.category === 'router' && (
              <p className="text-warn bg-warn-light rounded-lg px-3 py-2">
                {L('Un router revende acceso a modelos de otros proveedores: los datos pasan también por él. Revisa sus términos antes de habilitarlo.')}
              </p>
            )}
          </div>
        )}
        {custom && (
          <Field label={L('Nombre corto')} hint={L('Los clientes lo usan como modelo "{provider}/<modelo>". Minúsculas, números y guiones.', { provider })}>
            <Input value={form.customName} onChange={e => set('customName', e.target.value)} placeholder={L('vllm-interno')} />
          </Field>
        )}
        <Field label={L('Nombre visible')}>
          <Input value={form.displayName} onChange={e => set('displayName', e.target.value)} placeholder={custom ? L('vLLM interno') : preset?.label} />
        </Field>
        <Field
          label={needsUrl ? L('URL base') : L('URL base (opcional)')}
          hint={needsUrl
            ? L('La resuelven los gateways, no la consola: puede ser una dirección interna de tu red.')
            : preset?.google
              ? L('Por defecto, la de Google para la ubicación. Cámbiala solo para un endpoint privado (Private Service Connect).')
              : preset?.aws
              ? L('Por defecto, la de Bedrock para la región. Cámbiala solo para un endpoint privado (PrivateLink).')
              : L('Por defecto {v1}. Cámbiala solo para pasar por un proxy corporativo.', { v1: preset?.base })}
        >
          <Input value={form.baseUrl} onChange={e => set('baseUrl', e.target.value)} placeholder={needsUrl ? 'http://vllm.interno:8000' : preset?.base} />
        </Field>
        {form.kind === 'azure' && (
          <Field label={L('API version')} hint={L('Por ejemplo 2024-10-21')}>
            <Input value={form.apiVersion} onChange={e => set('apiVersion', e.target.value)} placeholder="2024-10-21" />
          </Field>
        )}
        {GOOGLE.has(form.kind) && <GoogleFields kind={form.kind} form={form} set={set} />}
        {AWS.has(form.kind) && <AwsFields form={form} set={set} />}
        {GOOGLE.has(form.kind) ? (
          <GoogleKey kind={form.kind} value={form.apiKey} onChange={v => set('apiKey', v)} label={L('Clave de la cuenta de servicio (opcional)')} />
        ) : AWS.has(form.kind) ? (
          <AwsKey value={form.apiKey} onChange={v => set('apiKey', v)} label={L('Credencial (opcional)')} />
        ) : (
          <Field label={preset?.keyRequired === false || custom ? L('API key (opcional)') : L('API key')} hint={L('Se guarda cifrada. Después solo vas a ver sus últimos 4 caracteres.')}>
            <Input type="password" autoComplete="off" value={form.apiKey} onChange={e => set('apiKey', e.target.value)} />
          </Field>
        )}

        {already.length > 0 && (
          <div className="space-y-1.5 text-sm text-default">
            {already.length === 1 && (
              <label className="flex items-center gap-2">
                <input type="radio" name="provider-mode" checked={!adding} onChange={() => setMode('replace')} />
                {L('Reemplazar {name}', { name: already[0].display_name })}
              </label>
            )}
            {canAdd && (
              <label className="flex items-center gap-2">
                <input type="radio" name="provider-mode" checked={adding && !onlyRoutes} onChange={() => setMode('groups')} data-testid="provider-add-another" />
                {L('Agregar otra configuración, para otros grupos de gateways')}
              </label>
            )}
            <label className="flex items-start gap-2">
              <input type="radio" name="provider-mode" className="mt-1" checked={onlyRoutes} onChange={() => setMode('routes')} data-testid="provider-add-routes-only" />
              <span>
                {L('Agregar otra configuración, solo para rutas')}
                <span className="block text-xs text-muted mt-0.5">{L('Por ejemplo, otra región o cuenta del mismo proveedor, como respaldo en una ruta. Los pedidos a {provider}/… siguen yendo a la configuración de siempre.', { provider })}</span>
              </span>
            </label>
          </div>
        )}
        <GatewayGroupsPicker groups={groups} value={where} onChange={setWhere}
          hint={adding && !onlyRoutes ? L('Cada grupo usa una sola configuración por proveedor: elige grupos donde las otras no estén.') : null} />
        {replaces && (
          <p className="text-xs text-warn bg-warn-light rounded-lg px-3 py-2">{L('Ya hay una configuración de {provider_label}: guardar la reemplaza (los gateways usan una por proveedor).', { provider_label: replaces.provider_label })}</p>
        )}
        <TestResult result={test} />
        {error && <p className="text-xs text-err bg-err-light rounded-lg px-3 py-2">{error}</p>}

        <div className="flex flex-wrap justify-end gap-2 pt-1">
          {testable && <Btn variant="secondary" onClick={runTest} disabled={!form.apiKey}>{L('Probar conexión')}</Btn>}
          <Btn variant="secondary" onClick={onClose}>{L('Cancelar')}</Btn>
          <Btn onClick={save} disabled={saving || (custom && !form.customName.trim()) || (where != null && !where.length)}>
            {saving ? L('Guardando…') : replaces ? L('Reemplazar') : L('Guardar')}
          </Btn>
        </div>
      </div>
    </Modal>
  )
}

// ── Edit name, address, credential ─────────────────────────────────────────
function EditModal({ provider, groups, onClose, onSaved }) {
  const [where, setWhere] = useState(provider.gateway_groups ?? null)
  const [form, setForm] = useState({
    displayName: provider.display_name, baseUrl: provider.base_url ?? '',
    apiVersion: provider.extra_config?.api_version ?? '', apiKey: '',
    zdr: !!provider.zdr, noTraining: !!provider.no_training, note: provider.data_terms_note ?? '',
    routesOnly: !!provider.routes_only,
    projectId: provider.extra_config?.project_id ?? '', location: provider.extra_config?.location ?? 'global',
    workspaceId: provider.extra_config?.workspace_id ?? '', region: provider.extra_config?.region ?? 'us-east-1', dropKey: false,
  })
  const google = GOOGLE.has(provider.provider)
  const aws = AWS.has(provider.provider)
  const [error, setError]   = useState('')
  const [saving, setSaving] = useState(false)
  const set = (k, v) => setForm(f => ({ ...f, [k]: v }))

  async function save() {
    const body = {}
    if (form.displayName !== provider.display_name) body.display_name = form.displayName
    if (form.baseUrl !== (provider.base_url ?? '')) body.base_url = form.baseUrl || null
    if (provider.provider === 'azure' && form.apiVersion !== (provider.extra_config?.api_version ?? '')) {
      body.extra_config = { api_version: form.apiVersion }
    }
    if (google) {
      const extra = googleExtra(provider.provider, form)
      if (Object.entries(extra).some(([k, v]) => v !== (provider.extra_config?.[k] ?? (k === 'location' ? 'global' : '')))) body.extra_config = extra
      if (form.dropKey) body.api_key = '' // the gateways' own account from now on
    }
    if (aws) {
      const region = form.region.trim() || 'us-east-1'
      if (region !== (provider.extra_config?.region ?? 'us-east-1')) body.extra_config = { region }
      if (form.dropKey) body.api_key = '' // the gateways' own AWS identity from now on
    }
    if (form.apiKey) body.api_key = form.apiKey
    if (form.zdr !== !!provider.zdr) body.zdr = form.zdr
    if (form.noTraining !== !!provider.no_training) body.no_training = form.noTraining
    if (form.note.trim() !== (provider.data_terms_note ?? '')) body.data_terms_note = form.note.trim() || null
    if (JSON.stringify(where) !== JSON.stringify(provider.gateway_groups ?? null)) body.gateway_groups = where
    if (form.routesOnly !== !!provider.routes_only) body.routes_only = form.routesOnly
    if (!Object.keys(body).length) return onClose()
    setSaving(true); setError('')
    const { ok, data } = await send(`${API}?id=${provider.id}`, 'PATCH', body)
    setSaving(false)
    if (!ok) return setError(data.message ?? L('No se pudo guardar.'))
    onSaved()
  }

  return (
    <Modal title={L('Editar {name}', { name: provider.display_name })} onClose={onClose}>
      <div className="space-y-4">
        <Field label={L('Nombre visible')}>
          <Input value={form.displayName} onChange={e => set('displayName', e.target.value)} />
        </Field>
        <Field label={L('URL base')} hint={provider.default_base_url ? L('Vacía = {default_base_url}', { default_base_url: provider.default_base_url }) : L('Obligatoria para este proveedor.')}>
          <Input value={form.baseUrl} onChange={e => set('baseUrl', e.target.value)} placeholder={provider.default_base_url ?? ''} />
        </Field>
        {provider.provider === 'azure' && (
          <Field label={L('API version')}>
            <Input value={form.apiVersion} onChange={e => set('apiVersion', e.target.value)} />
          </Field>
        )}
        {google && <GoogleFields kind={provider.provider} form={form} set={set} />}
        {aws && <AwsFields form={form} set={set} />}
        <GatewayGroupsPicker groups={groups} value={where} onChange={setWhere} />
        <label className="flex items-start gap-2.5 text-sm text-default">
          <input type="checkbox" className="accent-accent-text mt-0.5" checked={form.routesOnly} data-testid="provider-routes-only"
                 onChange={e => set('routesOnly', e.target.checked)} />
          <span>
            {L('Solo para rutas')}
            <span className="block text-xs text-muted mt-0.5">{L('Solo la usan las rutas que la eligen (Modelos → Rutas). Los pedidos a {provider}/… van a otra configuración de este proveedor.', { provider: provider.provider })}</span>
          </span>
        </label>
        <fieldset className="space-y-2" data-testid="provider-data-terms">
          <legend className="block text-xs font-semibold text-muted uppercase tracking-wide">{L('Qué promete el proveedor sobre los datos')}</legend>
          <p className="text-xs text-subtle">
            {L('Lo que dice el acuerdo de tu organización con este proveedor. Stratum no puede verificarlo: es lo que declaras, y las políticas pueden exigirlo.')}
          </p>
          <label className="flex items-start gap-2.5 text-sm text-default">
            <input type="checkbox" className="accent-accent-text mt-0.5" checked={form.zdr} data-testid="provider-zdr"
                   onChange={e => set('zdr', e.target.checked)} />
            <span>
              {L('Sin retención de datos (ZDR)')}
              <span className="block text-xs text-muted mt-0.5">{L('El proveedor no guarda los pedidos ni las respuestas, tampoco para revisar abusos.')}</span>
            </span>
          </label>
          <label className="flex items-start gap-2.5 text-sm text-default">
            <input type="checkbox" className="accent-accent-text mt-0.5" checked={form.noTraining} data-testid="provider-no-training"
                   onChange={e => set('noTraining', e.target.checked)} />
            <span>
              {L('Sin entrenamiento')}
              <span className="block text-xs text-muted mt-0.5">{L('El proveedor no usa los datos de tu organización para entrenar modelos.')}</span>
            </span>
          </label>
          <Field label={L('Respaldo')} hint={L('Contrato, fecha o enlace que lo respalda. Lo ven quienes administran la organización.')}>
            <Input value={form.note} maxLength={500} data-testid="provider-terms-note" onChange={e => set('note', e.target.value)} />
          </Field>
          {provider.data_terms_updated_by && (
            <p className="text-xs text-muted">{L('Última vez: {by} · {at}', { by: provider.data_terms_updated_by, at: fmtDate(provider.data_terms_updated_at) })}</p>
          )}
        </fieldset>
        {google ? (
          <>
            <GoogleKey kind={provider.provider} value={form.apiKey} onChange={v => set('apiKey', v)} label={L('Reemplazar la clave de la cuenta de servicio')}
                       current={provider.api_key_hint} />
            {provider.api_key_hint && (
              <label className="flex items-center gap-2 text-sm text-default">
                <input type="checkbox" checked={form.dropKey} onChange={e => set('dropKey', e.target.checked)} disabled={!!form.apiKey} />
                {L('Quitar la clave y usar la cuenta de servicio de los gateways')}
              </label>
            )}
          </>
        ) : aws ? (
          <>
            <AwsKey value={form.apiKey} onChange={v => set('apiKey', v)} label={L('Reemplazar la credencial')} current={provider.api_key_hint} />
            {provider.api_key_hint && (
              <label className="flex items-center gap-2 text-sm text-default">
                <input type="checkbox" checked={form.dropKey} onChange={e => set('dropKey', e.target.checked)} disabled={!!form.apiKey} />
                {L('Quitar la credencial y usar la identidad de AWS de los gateways')}
              </label>
            )}
          </>
        ) : (
          <Field label={L('Reemplazar la API key')} hint={provider.api_key_hint ? L('Actual: {api_key_hint}. Vacío = no cambia.', { api_key_hint: provider.api_key_hint }) : L('Vacío = no cambia.')}>
            <Input type="password" autoComplete="off" value={form.apiKey} onChange={e => set('apiKey', e.target.value)} />
          </Field>
        )}
        {error && <p className="text-xs text-err bg-err-light rounded-lg px-3 py-2">{error}</p>}
        <div className="flex justify-end gap-2 pt-1">
          <Btn variant="secondary" onClick={onClose}>{L('Cancelar')}</Btn>
          <Btn onClick={save} disabled={saving || (where != null && !where.length)}>{saving ? L('Guardando…') : L('Guardar y publicar a gateways')}</Btn>
        </div>
      </div>
    </Modal>
  )
}

// ── Provider signals (migration 078, ADR-0033) ─────────────────────────────
const SIGNAL_STATE = tr({ avoid: M('Al final de las rutas'), out: M('Fuera de las rutas') })
const DURATIONS = tr([
  [30, M('30 minutos')], [60, M('1 hora')], [240, M('4 horas')], [1440, M('1 día')], [10080, M('7 días')],
])

function SignalModal({ provider, models, onClose, onSaved }) {
  const [form, setForm] = useState({ state: 'avoid', model: '', minutes: 60, reason: '' })
  const [error, setError]   = useState('')
  const [saving, setSaving] = useState(false)
  const set = (k, v) => setForm(f => ({ ...f, [k]: v }))

  async function save() {
    setSaving(true); setError('')
    const { ok, data } = await send('/api/provider-signals', 'POST', {
      provider_config_id: provider.id, state: form.state, model: form.model.trim() || null,
      minutes: Number(form.minutes), reason: form.reason,
    })
    setSaving(false)
    if (!ok) return setError(data.message ?? L('No se pudo guardar.'))
    onSaved()
  }

  return (
    <Modal title={L('Señal para {name}', { name: provider.display_name })} onClose={onClose}>
      <div className="space-y-4">
        <p className="text-xs text-subtle">
          {L('Para un incidente o un mantenimiento: cambia el orden de las rutas que usan esta configuración, sin esperar a que falle. Nunca agrega un proveedor que la ruta no tenga, y si todos sus modelos quedan fuera, la ruta sigue en su orden. Los pedidos a {provider}/… sin ruta no cambian.', { provider: provider.provider })}
        </p>
        <fieldset className="space-y-2">
          <legend className="block text-xs font-semibold text-muted uppercase tracking-wide">{L('Qué hacer')}</legend>
          <label className="flex items-start gap-2.5 text-sm text-default">
            <input type="radio" name="signal-state" className="mt-1" checked={form.state === 'avoid'} onChange={() => set('state', 'avoid')} data-testid="signal-avoid" />
            <span>{SIGNAL_STATE.avoid}
              <span className="block text-xs text-muted mt-0.5">{L('Las conversaciones nuevas van primero a los otros modelos de la ruta. Las que están en curso siguen aquí, donde tienen su caché, salvo que falle.')}</span>
            </span>
          </label>
          <label className="flex items-start gap-2.5 text-sm text-default">
            <input type="radio" name="signal-state" className="mt-1" checked={form.state === 'out'} onChange={() => set('state', 'out')} data-testid="signal-out" />
            <span>{SIGNAL_STATE.out}
              <span className="block text-xs text-muted mt-0.5">{L('Ningún pedido de una ruta va aquí mientras dure.')}</span>
            </span>
          </label>
        </fieldset>
        <Field label={L('Modelo (opcional)')} hint={L('Vacío: todos los modelos de esta configuración.')}>
          <Input value={form.model} onChange={e => set('model', e.target.value)} list="signal-models" placeholder={models[0] ?? ''} data-testid="signal-model" />
          <datalist id="signal-models">{models.map(m => <option key={m} value={m} />)}</datalist>
        </Field>
        <Field label={L('Durante')}>
          <select value={form.minutes} onChange={e => set('minutes', e.target.value)} data-testid="signal-duration"
                  className="w-full bg-card border border-border rounded-md px-3 h-9 text-sm text-strong">
            {DURATIONS.map(([m, label]) => <option key={m} value={m}>{label}</option>)}
          </select>
        </Field>
        <Field label={L('Motivo')} hint={L('Queda en el registro, con tu nombre.')}>
          <Input value={form.reason} maxLength={500} onChange={e => set('reason', e.target.value)} placeholder={L('Incidente del proveedor, mantenimiento…')} data-testid="signal-reason" />
        </Field>
        {error && <p className="text-xs text-err bg-err-light rounded-lg px-3 py-2">{error}</p>}
        <div className="flex justify-end gap-2 pt-1">
          <Btn variant="secondary" onClick={onClose}>{L('Cancelar')}</Btn>
          <Btn onClick={save} disabled={saving || !form.reason.trim()}>{saving ? L('Guardando…') : L('Guardar y publicar a gateways')}</Btn>
        </div>
      </div>
    </Modal>
  )
}

/** The signals in force, and the last ones that ended; the switch of the gateways' own. */
function Signals({ signals, latencyOn, onLatency, canManage, interval, onEnded }) {
  const active = signals.filter(s => s.active)
  const past = signals.filter(s => !s.active)
  async function end(s) {
    if (!window.confirm(L('¿Terminar la señal para {name}? Las rutas vuelven a su orden en {interval} como máximo.', { name: s.config_name, interval: formatInterval(interval) }))) return
    const { ok, data } = await send(`/api/provider-signals?id=${s.id}`, 'DELETE')
    if (!ok) window.alert(data.message ?? L('No se pudo terminar.'))
    onEnded()
  }
  // Shown at once; back as it was if the console refuses it.
  async function toggleLatency(on) {
    onLatency(on)
    const { ok, data } = await send('/api/provider-signals/settings', 'PATCH', { latency_signals: on })
    if (!ok) {
      onLatency(!on)
      window.alert(data.message ?? L('No se pudo cambiar.'))
    }
  }
  const by = (s) => s.source === 'latency'
    ? L('por latencia, gateway {host}', { host: s.host ?? '?' })
    : s.source === 'external'
      ? L('fuente externa, gateway {host}', { host: s.host ?? '?' })
      : (s.created_by ?? '—')
  return (
    <section className="mb-6" aria-labelledby="signals-title" data-testid="provider-signals">
      <div className="flex flex-wrap items-start justify-between gap-3 mb-2">
        <h2 id="signals-title" className="text-sm font-semibold text-strong">{L('Señales de proveedor')}</h2>
        <label className="flex items-start gap-2 text-xs text-default max-w-md">
          <input type="checkbox" className="accent-accent-text mt-0.5" checked={latencyOn} disabled={!canManage}
                 onChange={e => toggleLatency(e.target.checked)} data-testid="latency-signals" />
          <span>
            {L('Señal automática por latencia')}
            <span className="block text-muted mt-0.5">{L('Cada gateway pone al final de sus rutas, por 10 minutos, un modelo que en los últimos 5 minutos tarda más del doble que en la hora anterior, y al menos 3 segundos más.')}</span>
          </span>
        </label>
      </div>
      {active.length === 0 ? (
        <p className="text-xs text-muted">{L('Ninguna activa.')}</p>
      ) : (
        <ul className="bg-card border border-border rounded-card divide-y divide-border">
          {active.map(s => (
            <li key={s.id} className="px-4 py-3 flex flex-wrap items-start justify-between gap-3 text-sm" data-testid="provider-signal">
              <div className="min-w-0">
                <div className="text-strong">
                  <span className={`font-semibold ${s.state === 'out' ? 'text-err' : 'text-warn'}`}>{SIGNAL_STATE[s.state]}</span>
                  {' · '}{s.config_name}{s.model ? <> · <code className="text-xs">{s.model}</code></> : <span className="text-muted">{L(' · todos sus modelos')}</span>}
                </div>
                <div className="text-xs text-muted mt-0.5">
                  {L('Hasta {until} · {reason} · {by}', { until: fmtDate(s.until), reason: s.reason, by: by(s) })}
                </div>
              </div>
              {canManage && s.source === 'manual' && <Btn variant="secondary" onClick={() => end(s)}>{L('Terminar')}</Btn>}
            </li>
          ))}
        </ul>
      )}
      {past.length > 0 && (
        <details className="mt-2 text-xs text-muted">
          <summary className="cursor-pointer">{L('Últimas terminadas ({n})', { n: past.length })}</summary>
          <ul className="mt-2 space-y-1">
            {past.map(s => (
              <li key={s.id}>
                {SIGNAL_STATE[s.state]} · {s.config_name}{s.model ? ` · ${s.model}` : ''} · {fmtDate(s.starts_at)} → {fmtDate(s.ended_at ?? s.until)}
                {s.ended_by ? L(' (la terminó {by})', { by: s.ended_by }) : ''} · {s.reason}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  )
}

// ── Page ───────────────────────────────────────────────────────────────────
export default function ProvidersPage() {
  const [providers, setProviders] = useState([])
  const [presets, setPresets]     = useState([])
  const [canManage, setCanManage] = useState(false)
  const [loading, setLoading]     = useState(true)
  const [error, setError]         = useState('')
  const [modal, setModal]         = useState(null)
  const [tests, setTests]         = useState({})
  const [catalog, setCatalog]     = useState([])
  const [policies, setPolicies]   = useState([])
  const [interval, setInterval_]  = useState(30)
  const [groups, setGroups]       = useState([])
  const [signals, setSignals]     = useState([])
  const [latencyOn, setLatencyOn] = useState(true)

  const load = useCallback(async () => {
    const res = await fetch(API)
    const data = await res.json().catch(() => ({}))
    if (!res.ok) { setError(data.message ?? L('No se pudieron cargar los proveedores.')); setLoading(false); return }
    setProviders(data.providers); setPresets(data.presets); setInterval_(data.sync_interval_s ?? 30); setLoading(false)
    const [m, pol, g, sig] = await Promise.all([
      fetch('/api/models').then(r => (r.ok ? r.json() : [])).catch(() => []),
      fetch('/api/policies').then(r => (r.ok ? r.json() : [])).catch(() => []),
      fetch('/api/gateway-groups').then(r => (r.ok ? r.json() : null)).catch(() => null),
      fetch('/api/provider-signals').then(r => (r.ok ? r.json() : null)).catch(() => null),
    ])
    setCatalog(Array.isArray(m) ? m : []); setPolicies(Array.isArray(pol) ? pol : []); setGroups(g?.groups ?? [])
    setSignals(sig?.signals ?? []); setLatencyOn(sig?.latency_signals !== false)
  }, [])

  // A provider's models: in the catalog (with a list price), listed by the
  // provider when it was tested (no price), and how many some policy allows.
  function modelsOf(provider) {
    const list = catalog.filter(m => m.provider === provider)
    return {
      catalog: list.filter(m => m.source !== 'provider').length,
      listed: list.filter(m => m.source === 'provider').length,
      allowed: list.filter(m => policies.some(pol => allowedBy(pol, m))).length,
    }
  }

  useEffect(() => {
    load()
    fetch('/api/session').then(r => r.json()).then(me => setCanManage(me.permissions?.['providers.manage'] === 'org')).catch(() => {})
  }, [load])

  async function toggle(p) {
    const { ok, data } = await send(`${API}?id=${p.id}`, 'PATCH', { enabled: !p.enabled })
    if (!ok) window.alert(data.message ?? L('No se pudo cambiar.'))
    load()
  }

  async function revoke(p) {
    if (!window.confirm(L('¿Revocar {display_name}? Los gateways dejan de usarlo en {interval} como máximo y la credencial se descarta.', { display_name: p.display_name, interval: formatInterval(interval) }))) return
    const { ok, data } = await send(`${API}?id=${p.id}`, 'DELETE')
    if (!ok) window.alert(data.message ?? L('No se pudo revocar.'))
    load()
  }

  async function test(p) {
    setTests(t => ({ ...t, [p.id]: { ok: true, message: L('Probando…'), ms: 0 } }))
    const { data } = await send(`${API}/test`, 'POST', { id: p.id })
    setTests(t => ({ ...t, [p.id]: data.message ? data : { ok: false, message: L('No se pudo probar.'), ms: 0 } }))
    if (data.ok) load() // the models it listed count in Modelos now
  }

  const done = () => { setModal(null); load() }

  return (
    <div className="px-4 py-6 md:px-10 md:py-8 max-w-6xl">
      <div className="flex flex-wrap items-end justify-between gap-4 mb-6">
        <div className="max-w-2xl">
          <h1 className="text-[26px] font-semibold text-strong tracking-tight">{L('Proveedores')}</h1>
          <p className="text-sm text-muted mt-1">{L('Las credenciales se cifran en el control plane y llegan cifradas a los gateways, que las usan en {interval} como máximo. Nadie puede volver a verlas: solo reemplazarlas.', { interval: formatInterval(interval) })}</p>
        </div>
        {canManage && <Btn onClick={() => setModal({ add: true })}>{L('Agregar proveedor')}</Btn>}
      </div>

      {error && <p className="text-sm text-err bg-err-light rounded-lg px-4 py-3 mb-4">{error}</p>}

      <Signals signals={signals} latencyOn={latencyOn} onLatency={setLatencyOn} canManage={canManage} interval={interval} onEnded={load} />

      <div className="relative bg-card border border-border rounded-card overflow-x-auto" tabIndex={0} role="region" aria-label={L('Proveedores')}>
        {loading ? (
          <p className="p-6 text-sm text-muted">{L('Cargando…')}</p>
        ) : providers.length === 0 ? (
          <div className="p-8 text-sm text-muted">
            {L('Todavía no hay proveedores.')} {canManage ? L('Agrega uno para que los gateways puedan atender requests.') : ''}
          </div>
        ) : (
          <table className="stack w-full min-w-[980px] text-sm">
            <thead>
              <tr className="text-left text-xs uppercase tracking-wide text-muted border-b border-border">
                <th className="px-5 py-3 font-semibold">{L('Conexión')}</th>
                <th className="px-4 py-3 font-semibold">{L('Credencial')}</th>
                <th className="px-4 py-3 font-semibold">{L('Dirección')}</th>
                <th className="px-4 py-3 font-semibold">{L('Modelos')}</th>
                {groups.length > 1 && <th className="px-4 py-3 font-semibold">{L('Grupos')}</th>}
                <th className="px-4 py-3 font-semibold">{L('Estado')}</th>
                <th className="px-5 py-3"><span className="sr-only">{L('Acciones')}</span></th>
              </tr>
            </thead>
            <tbody>
              {providers.map(p => (
                <tr key={p.id} className="border-b border-border last:border-0 align-top">
                  <td className="px-5 py-3.5">
                    <div className="font-semibold text-strong">{p.display_name}</div>
                    <div className="text-xs text-muted">
                      {p.routes_only
                        ? <>{p.provider_label} {L('· solo en las rutas que la eligen')}</>
                        : <>{p.provider_label} {L('· modelo')} <code>{p.provider}/…</code></>}
                    </div>
                    {p.routes_only && (
                      <div className="flex flex-wrap gap-1 mt-1.5">
                        <span className="text-xs border border-border rounded px-1.5 py-0.5 text-default" data-testid="provider-routes-only-badge">{L('Solo para rutas')}</span>
                      </div>
                    )}
                    {(p.zdr || p.no_training) && (
                      <div className="flex flex-wrap gap-1 mt-1.5" data-testid="provider-terms" title={p.data_terms_note ?? undefined}>
                        {p.zdr && <span className="text-xs border border-border rounded px-1.5 py-0.5 text-default">{L('Sin retención (ZDR)')}</span>}
                        {p.no_training && <span className="text-xs border border-border rounded px-1.5 py-0.5 text-default">{L('Sin entrenamiento')}</span>}
                      </div>
                    )}
                  </td>
                  <td className="px-4 py-3.5">
                    <code className="text-xs">{p.api_key_hint ?? (p.key_updated_at ? L('sin credencial') : L('configurada'))}</code>
                    {p.key_updated_by && <div className="text-xs text-muted">{p.key_updated_by} · {fmtDate(p.key_updated_at)}</div>}
                  </td>
                  <td className="px-4 py-3.5 text-xs text-muted break-all">
                    {p.base_url ?? <span>{L('por defecto')}</span>}
                  </td>
                  <td className="px-4 py-3.5 text-xs">
                    {(() => {
                      const n = modelsOf(p.provider)
                      return n.catalog + n.listed === 0 ? (
                        <span className="text-muted">{L('Fuera del catálogo: sin precios')}</span>
                      ) : (
                        <div className="space-y-0.5">
                          {n.catalog > 0 && <div className="text-strong tabular">{L('{catalog} en el catálogo', { catalog: n.catalog })}</div>}
                          {n.listed > 0 && (
                            <div className={`tabular ${n.catalog ? 'text-muted' : 'text-strong'}`}
                                 title={L('Los que listó la prueba de conexión y el catálogo no tiene: ponéles precio en Modelos para que cuenten en el costo.')}>
                              {L('{listed} del proveedor, sin precio', { listed: n.listed })}</div>
                          )}
                          <div className="text-muted tabular">{n.allowed === 1 ? L('1 permitido por alguna política') : L('{n} permitidos por alguna política', { n: n.allowed })}</div>
                          <Link href={`/models?provider=${encodeURIComponent(p.provider)}`} className="text-accent-text hover:underline">{L('Ver modelos')}</Link>
                        </div>
                      )
                    })()}
                  </td>
                  {groups.length > 1 && (
                    <td className="px-4 py-3.5 text-xs text-muted" data-testid="provider-groups">{groupNames(p.gateway_groups, groups)}</td>
                  )}
                  <td className="px-4 py-3.5">
                    <span className={`text-xs font-semibold ${p.enabled ? 'text-ok' : 'text-subtle'}`}>
                      {p.enabled ? L('● Habilitado') : L('○ Deshabilitado')}
                    </span>
                    {tests[p.id] && <div className="mt-2 max-w-xs"><TestResult result={tests[p.id]} /></div>}
                  </td>
                  <td className="px-5 py-3.5">
                    {canManage && (
                      <div className="flex flex-wrap justify-end gap-1">
                        {p.testable && (
                          <button onClick={() => test(p)} className="text-xs text-accent-text hover:underline px-2 py-1 rounded hover:bg-raised">{L('Probar')}</button>
                        )}
                        <button onClick={() => setModal({ edit: p })} className="text-xs text-muted hover:text-default px-2 py-1 rounded hover:bg-raised">{L('Editar')}</button>
                        {p.enabled && (
                          <button onClick={() => setModal({ signal: p })} className="text-xs text-muted hover:text-default px-2 py-1 rounded hover:bg-raised"
                                  aria-label={L('Señal para {name}', { name: p.display_name })}>{L('Señal')}</button>
                        )}
                        <button onClick={() => toggle(p)} className="text-xs text-muted hover:text-default px-2 py-1 rounded hover:bg-raised">
                          {p.enabled ? L('Deshabilitar') : L('Habilitar')}
                        </button>
                        <button onClick={() => revoke(p)} className="text-xs text-err px-2 py-1 rounded hover:bg-raised">{L('Revocar')}</button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <p className="text-xs text-subtle mt-4 max-w-2xl">
        {L('Los clientes eligen el proveedor con')} <code>{L('"model": "proveedor/modelo"')}</code>{L(', por ejemplo')} <code>anthropic/claude-haiku-4-5</code>{L('. Con un solo proveedor configurado, el nombre del modelo alcanza.')}
      </p>

      {modal?.add && <AddModal presets={presets} existing={providers} groups={groups} onClose={() => setModal(null)} onSaved={done} />}
      {modal?.edit && <EditModal provider={modal.edit} groups={groups} onClose={() => setModal(null)} onSaved={done} />}
      {modal?.signal && (
        <SignalModal provider={modal.signal} models={catalog.filter(m => m.provider === modal.signal.provider).map(m => m.model_id).filter(Boolean)}
                     onClose={() => setModal(null)} onSaved={done} />
      )}
    </div>
  )
}
