'use client'

import Link from 'next/link'
import { Suspense, useCallback, useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { usePermissions } from '../../components/usePermissions'
import { useNarrow } from '../../components/useNarrow'
import Modal, { Field, Input, Btn } from '../../components/Modal'
import { allowedBy } from '../../lib/catalog'
import { ignoresAliases, ignoresModelSwitch, ALIASES_SINCE, MODEL_SWITCH_SINCE } from '../../lib/gateway-version'
import Aliases from './Aliases'
import { co2, middle, METHOD_URL } from '../../lib/impacts/format'
import { KINDS, KIND_LABELS } from '../../lib/model-kind'
import { CAPABILITIES, CAPABILITY_LABELS } from '../../lib/model-capabilities'
import { L, intlLocale } from '../../lib/i18n.js'

// Estimated emissions per 1,000 output tokens: the middle, the range on hover.
function Intensity({ impact }) {
  if (!impact) return <span className="text-muted" title={L('Este modelo no tiene estimación (propio, local o fuera de los datos de EcoLogits)')}>—</span>
  const r = impact.gwp_g
  return <span title={r.min === r.max ? undefined : L('Entre {min} y {max}', { min: co2(r.min), max: co2(r.max) })}>{co2(middle(r))}</span>
}

const perMillion = v => {
  const n = parseFloat(v) * 1000
  return v != null && Number.isFinite(n) ? n.toLocaleString(intlLocale(), { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—'
}
const fmtDate = v => (v ? new Date(v).toLocaleDateString(intlLocale(), { day: 'numeric', month: 'short', year: 'numeric' }) : '')

// The price an organization pays: its own when it set one, the list price otherwise.
function Price({ list, own }) {
  if (own == null) return <span>{perMillion(list)}</span>
  return (
    <span title={list != null ? L('Lista: {price}', { price: perMillion(list) }) : L('Sin precio de lista')}>
      <span className="font-semibold text-strong">{perMillion(own)}</span>
      {list != null && <span className="block text-xs text-muted line-through">{perMillion(list)}</span>}
    </span>
  )
}

function PriceModal({ model, onClose, onSaved }) {
  const toM = v => (v == null ? '' : String(Math.round(parseFloat(v) * 1000 * 1e6) / 1e6))
  const [input, setInput] = useState(toM(model.org_cost_per_1k_input_tokens))
  const [output, setOutput] = useState(toM(model.org_cost_per_1k_output_tokens))
  // Images and transcriptions also have a price per unit (ADR-0018).
  const unit = model.kind === 'image' ? { field: 'per_image', own: 'org_cost_per_image', list: 'cost_per_image', label: L('Por imagen (US$)') }
    : model.kind === 'transcription' ? { field: 'per_audio_minute', own: 'org_cost_per_audio_minute', list: 'cost_per_audio_minute', label: L('Por minuto de audio (US$)') }
    : null
  const [perUnit, setPerUnit] = useState(unit && model[unit.own] != null ? String(parseFloat(model[unit.own])) : '')
  // The prompt cache (migration 052): only for models that chat.
  const cache = !unit
  const [cacheWrite, setCacheWrite] = useState(toM(model.org_cost_per_1k_cache_write_tokens))
  const [cacheRead, setCacheRead] = useState(toM(model.org_cost_per_1k_cache_read_tokens))
  // Claude, at Anthropic or on Google Cloud: the same multipliers.
  const anthropic = model.provider === 'anthropic' || /^claude/i.test(model.model_id ?? '')
  const cacheHint = (list, factor) => list != null ? L('Lista: {price}', { price: perMillion(list) })
    : anthropic ? L('Vacío: {factor} × la entrada, como cobra Anthropic', { factor }) : L('Vacío: el precio de entrada')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  async function save(values) {
    setSaving(true); setError('')
    const res = await fetch('/api/models', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: model.provider, model_id: model.model_id, ...values }),
    })
    const data = await res.json().catch(() => ({}))
    setSaving(false)
    if (!res.ok) return setError(data.message ?? L('No se pudo guardar.'))
    onSaved()
  }
  const num = v => (v.trim() === '' ? null : Number(v.replace(',', '.')))

  return (
    <Modal title={L('Precio de {display_name}', { display_name: model.display_name })} onClose={onClose}>
      <div className="space-y-4">
        <p className="text-sm text-muted">
          {L('Lo que paga tu organización, si negoció otro precio. Los requests nuevos se cuestan con él; los ya registrados no cambian.')}
          {model.source === 'provider' && L(' Este modelo no está en el catálogo: sin un precio, sus requests quedan como «Sin precio» y no suman al costo.')}
        </p>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Field label={L('Entrada (US$ por millón)')} hint={model.cost_per_1k_input_tokens != null ? L('Lista: {price}', { price: perMillion(model.cost_per_1k_input_tokens) }) : L('Sin precio de lista')}>
            <Input inputMode="decimal" value={input} onChange={e => setInput(e.target.value)} />
          </Field>
          <Field label={L('Salida (US$ por millón)')} hint={model.cost_per_1k_output_tokens != null ? L('Lista: {price}', { price: perMillion(model.cost_per_1k_output_tokens) }) : L('Sin precio de lista')}>
            <Input inputMode="decimal" value={output} onChange={e => setOutput(e.target.value)} />
          </Field>
          {cache && (
            <>
              <Field label={L('Caché escrito (US$ por millón)')} hint={cacheHint(model.cost_per_1k_cache_write_tokens, '1,25')}>
                <Input inputMode="decimal" value={cacheWrite} onChange={e => setCacheWrite(e.target.value)} />
              </Field>
              <Field label={L('Caché leído (US$ por millón)')} hint={cacheHint(model.cost_per_1k_cache_read_tokens, '0,1')}>
                <Input inputMode="decimal" value={cacheRead} onChange={e => setCacheRead(e.target.value)} />
              </Field>
            </>
          )}
          {unit && (
            <Field label={unit.label} hint={model[unit.list] != null ? L('Lista: US$ {price}', { price: parseFloat(model[unit.list]) }) : L('Sin precio de lista. Se suma al de los tokens, si el proveedor los informa.')}>
              <Input inputMode="decimal" value={perUnit} onChange={e => setPerUnit(e.target.value)} />
            </Field>
          )}
        </div>
        {error && <p className="text-xs text-err bg-err-light rounded-lg px-3 py-2">{error}</p>}
        <div className="flex flex-wrap justify-end gap-2 pt-1">
          {(model.org_cost_per_1k_input_tokens != null || model.org_cost_per_1k_output_tokens != null || (unit && model[unit.own] != null)
            || model.org_cost_per_1k_cache_write_tokens != null || model.org_cost_per_1k_cache_read_tokens != null) && (
            <Btn variant="secondary" disabled={saving} onClick={() => save({ input_per_mtok: null, output_per_mtok: null,
              ...(unit ? { [unit.field]: null } : { cache_write_per_mtok: null, cache_read_per_mtok: null }) })}>{L('Volver al de lista')}</Btn>
          )}
          <Btn variant="secondary" onClick={onClose}>{L('Cancelar')}</Btn>
          <Btn disabled={saving} onClick={() => save({ input_per_mtok: num(input), output_per_mtok: num(output),
            ...(unit ? { [unit.field]: num(perUnit) } : { cache_write_per_mtok: num(cacheWrite), cache_read_per_mtok: num(cacheRead) }) })}>{saving ? L('Guardando…') : L('Guardar')}</Btn>
        </div>
      </div>
    </Modal>
  )
}

function Badge({ tone, children }) {
  const tones = {
    ok:   'bg-ok-light text-ok',
    warn: 'bg-warn-light text-warn',
    err:  'bg-err-light text-err',
    info: 'bg-accent-light text-accent-text',
    none: 'bg-nav text-default',
  }
  return <span className={`inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ${tones[tone]}`}>{children}</span>
}

function Models() {
  const params = useSearchParams()
  const { can } = usePermissions()
  const [catalog, setCatalog]       = useState([])
  const [policies, setPolicies]     = useState([])
  const [configured, setConfigured] = useState(null) // null: this role cannot list providers
  const [loading, setLoading]       = useState(true)
  const [filter, setFilter]         = useState('all')
  const [kindFilter, setKindFilter] = useState('all')
  const [query, setQuery]           = useState('')
  const [checks, setChecks]         = useState({}) // provider → result of the connection test
  const [feed, setFeed]             = useState(null)
  const [refreshing, setRefreshing] = useState(false)
  const [pricing, setPricing]       = useState(null)
  const [busy, setBusy]             = useState('')
  const [outdated, setOutdated]     = useState([])
  const [aliases, setAliases]       = useState([])
  const [noAliases, setNoAliases]   = useState([]) // gateways that do not know routes
  const [retiring, setRetiring]     = useState([]) // models the organization uses that retire soon

  const load = useCallback(async () => {
    const [m, pol, prov, cat, gws, al, ret] = await Promise.all([
      fetch('/api/models').then(r => (r.ok ? r.json() : [])).catch(() => []),
      fetch('/api/policies').then(r => (r.ok ? r.json() : [])).catch(() => []),
      fetch('/api/internal/providers').then(r => (r.ok ? r.json() : null)).catch(() => null),
      fetch('/api/models/catalog').then(r => (r.ok ? r.json() : null)).catch(() => null),
      fetch('/api/internal/instances').then(r => (r.ok ? r.json() : null)).catch(() => null),
      fetch('/api/model-aliases').then(r => (r.ok ? r.json() : null)).catch(() => null),
      fetch('/api/models/retiring').then(r => (r.ok ? r.json() : null)).catch(() => null),
    ])
    setRetiring(ret?.models ?? [])
    setAliases(al?.aliases ?? [])
    setNoAliases((gws?.instances ?? []).filter(g => !g.disabled && g.versions?.some(ignoresAliases)))
    setCatalog(Array.isArray(m) ? m : [])
    setFeed(cat)
    // Gateways whose replicas include a release that ignores the off switch
    // (only for roles that can see gateways).
    setOutdated((gws?.instances ?? []).filter(g => !g.disabled && g.versions?.some(ignoresModelSwitch)))
    setPolicies(Array.isArray(pol) ? pol : [])
    setConfigured(prov ? prov.providers.filter(p => p.enabled) : null)
    setLoading(false)
  }, [])

  useEffect(() => { load() }, [load])
  // ?provider= follows the address, also when arriving from another link.
  useEffect(() => { setFilter(params.get('provider') || 'all') }, [params])

  const providers = useMemo(() => [...new Set(catalog.map(m => m.provider))].sort(), [catalog])
  const kinds = useMemo(() => KINDS.filter(k => catalog.some(m => m.kind === k)), [catalog])
  const connected = id => configured?.find(c => c.provider === id)

  async function verify(conn) {
    setChecks(c => ({ ...c, [conn.provider]: { pending: true } }))
    const res = await fetch('/api/internal/providers/test', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: conn.id }),
    })
    const data = await res.json().catch(() => ({}))
    setChecks(c => ({ ...c, [conn.provider]: data }))
    if (data.ok) load() // the models it listed outside the catalog now appear
  }

  async function refreshFeed() {
    setRefreshing(true)
    const res = await fetch('/api/models/catalog', { method: 'POST' })
    const data = await res.json().catch(() => ({}))
    setRefreshing(false)
    if (data.state) setFeed(data.state)
    load()
  }

  // What kind of model it is for the organization; null: as the catalog,
  // the provider or its ID say (lib/model-kind.js).
  async function setKind(m, kind) {
    setBusy(`${m.provider}/${m.model_id}`)
    await fetch('/api/models', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: m.provider, model_id: m.model_id, kind }),
    }).catch(() => {})
    setBusy('')
    load()
  }

  // Whether it reads images or calls tools, for the organization; null: as
  // the catalog, the provider or its ID say (lib/model-capabilities.js).
  async function setCapability(m, cap, value) {
    setBusy(`${m.provider}/${m.model_id}`)
    await fetch('/api/models', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: m.provider, model_id: m.model_id, [cap]: value }),
    }).catch(() => {})
    setBusy('')
    load()
  }

  async function toggle(m) {
    setBusy(`${m.provider}/${m.model_id}`)
    await fetch('/api/models', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: m.provider, model_id: m.model_id, enabled: !m.enabled }),
    }).catch(() => {})
    setBusy('')
    load()
  }

  const rows = catalog
    .filter(m => filter === 'all' || m.provider === filter)
    .filter(m => kindFilter === 'all' || m.kind === kindFilter)
    .filter(m => {
      const q = query.trim().toLowerCase()
      return !q || [m.model_id, m.display_name, ...(m.aliases ?? [])].some(s => s.toLowerCase().includes(q))
    })

  function status(m) {
    if (configured && !connected(m.provider)) return <Badge tone="none">{L('Proveedor sin conectar')}</Badge>
    if (m.source === 'provider') return <Badge tone="ok">{L('En tu cuenta')}</Badge>
    const check = checks[m.provider]
    if (!check?.ids) return <Badge tone="none">{L('Sin verificar')}</Badge>
    const ids = new Set(check.ids)
    return [m.model_id, ...(m.aliases ?? [])].some(id => ids.has(id))
      ? <Badge tone="ok">{L('En tu cuenta')}</Badge>
      : <Badge tone="warn">{L('No está en tu cuenta')}</Badge>
  }

  const chip = (id, label) => (
    <button
      key={id}
      type="button"
      onClick={() => setFilter(id)}
      aria-pressed={filter === id}
      className={`min-h-[36px] px-3 rounded-full text-[13px] border ${
        filter === id ? 'bg-ink border-ink text-on-ink' : 'bg-card border-border-strong text-strong hover:bg-raised'
      }`}
    >
      {label}
    </button>
  )

  const narrow = useNarrow()
  // The cells of a model's row: in the table, or in its card on a phone.
  const nameCell = (m) => (
    <>
      <div className="font-medium text-strong">{m.display_name}</div>
      <div className="font-mono text-xs text-default">{m.model_id}</div>
      {(m.aliases ?? []).length > 0 && (
        <div className="text-xs text-muted">{L('también')} <span className="font-mono">{m.aliases.join(', ')}</span></div>
      )}
      <div className="flex flex-wrap gap-1 mt-1">
        {m.source === 'provider' && <Badge tone="info">{L('Fuera del catálogo')}</Badge>}
        {m.deprecated_on && <Badge tone="warn">{L('Se retira el {deprecated_on}', { deprecated_on: fmtDate(m.deprecated_on) })}</Badge>}
      </div>
    </>
  )
  const kindCell = (m) => (
    <>
      {can('models.manage') ? (
        <>
          <label htmlFor={`kind-${m.provider}-${m.model_id}`} className="sr-only">{L('Tipo de {display_name}', { display_name: m.display_name })}</label>
          <select id={`kind-${m.provider}-${m.model_id}`} value={m.org_kind ?? ''}
                  disabled={busy === `${m.provider}/${m.model_id}`}
                  onChange={e => setKind(m, e.target.value || null)}
                  title={m.org_kind ? L('Elegido por tu organización') : L('Según el catálogo, lo que dijo el proveedor o su ID')}
                  className="h-8 px-2 rounded border border-border bg-card text-xs text-strong">
            <option value="">{L('Automático: {v1}', { v1: KIND_LABELS[m.auto_kind ?? m.kind] })}</option>
            {KINDS.map(k => <option key={k} value={k}>{KIND_LABELS[k]}</option>)}
          </select>
        </>
      ) : (
        <span>{KIND_LABELS[m.kind] ?? m.kind}</span>
      )}
      {m.kind === 'chat' && (
        <div className="flex flex-col gap-1 mt-1" data-testid="model-capabilities">
          {CAPABILITIES.map(c => {
            const own = m[`org_${c}`]
            const auto = m.auto_capabilities?.[c]
            return can('models.manage') ? (
              <label key={c} className="flex items-center gap-1 text-xs text-muted">
                {CAPABILITY_LABELS[c]}
                <select value={own === true ? 'yes' : own === false ? 'no' : ''}
                        aria-label={`${CAPABILITY_LABELS[c]}: ${m.display_name}`}
                        disabled={busy === `${m.provider}/${m.model_id}`}
                        onChange={e => setCapability(m, c, e.target.value === '' ? null : e.target.value === 'yes')}
                        title={own === null || own === undefined ? L('Según el catálogo, lo que dijo el proveedor o su ID') : L('Elegido por tu organización')}
                        className="h-7 px-1 rounded border border-border bg-card text-xs text-strong">
                  <option value="">{auto ? L('Automático: sí') : L('Automático: no')}</option>
                  <option value="yes">{L('Sí')}</option>
                  <option value="no">{L('No')}</option>
                </select>
              </label>
            ) : m.capabilities?.[c] ? <Badge key={c} tone="info">{CAPABILITY_LABELS[c]}</Badge> : null
          })}
        </div>
      )}
    </>
  )
  const allowedCell = (m, allowing) => (
    <>
      {m.enabled === false
        ? <span className="text-muted">{L('Nadie: está apagado')}</span>
        : allowing.length === 0
          ? <span className="text-muted">{L('Ninguna política')}</span>
          : allowing.length === 1 ? allowing[0].name : L('{length} políticas', { length: allowing.length })}
    </>
  )
  const orgCell = (m) => (
    <>
      {can('models.manage') ? (
        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button" role="switch" aria-checked={m.enabled !== false}
            aria-label={L('{display_name} en tu organización', { display_name: m.display_name })}
            onClick={() => toggle(m)} disabled={busy === `${m.provider}/${m.model_id}`}
            className={`text-xs font-semibold px-2 py-1 rounded ${m.enabled !== false ? 'text-ok hover:bg-raised' : 'text-subtle hover:bg-raised'}`}
          >
            {m.enabled !== false ? L('● Encendido') : L('○ Apagado')}
          </button>
          <button type="button" onClick={() => setPricing(m)} className="text-xs text-accent-text hover:underline px-2 py-1 rounded hover:bg-raised">
            {L('Precio')}
          </button>
        </div>
      ) : (
        <span className={`text-xs font-semibold ${m.enabled !== false ? 'text-ok' : 'text-subtle'}`}>
          {m.enabled !== false ? L('● Encendido') : L('○ Apagado')}
        </span>
      )}
    </>
  )
  return (
    <div className="px-4 py-6 md:px-10 md:py-8 max-w-screen-xl space-y-5">
      <header className="space-y-1 max-w-3xl">
        <h1 className="text-[26px] font-semibold text-strong tracking-tight">{L('Modelos')}</h1>
        <p className="text-sm text-muted">
          {L('El catálogo, con precios de lista para estimar costos. Un pedido puede usar el ID de un modelo o cualquiera de sus alias, o una ruta de tu organización (')}<code className="font-mono">{L('stratum/nombre')}</code>{L('). Qué modelos puede usar cada equipo lo decide su')} <Link href="/policy" className="text-accent-text hover:underline underline underline-offset-2">{L('política')}</Link>{L('; un modelo apagado aquí no lo puede usar nadie de la organización.')}
        </p>
        {feed && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted pt-1">
            {!feed.feed_url ? (
              <span>{L('Catálogo sin actualización automática (STRATUM_MODEL_CATALOG_URL=off).')}</span>
            ) : feed.applied_at ? (
              <span>{L('Catálogo del')} {fmtDate(`${feed.feed_updated}T12:00:00`)}{L(', revisado el')} {fmtDate(feed.checked_at)}.</span>
            ) : (
              <span>{L('El catálogo todavía no se revisó.')}</span>
            )}
            {feed.error && <span className="text-err">{L('No se pudo revisar ({error}); sigue el catálogo anterior.', { error: feed.error })}</span>}
            {feed.feed_url && can('models.manage') && (
              <button type="button" onClick={refreshFeed} disabled={refreshing} className="text-accent-text hover:underline disabled:opacity-50">
                {refreshing ? L('Revisando…') : L('Revisar ahora')}
              </button>
            )}
          </div>
        )}
        {retiring.length > 0 && (
          <div role="status" className="text-sm text-warn bg-warn-light rounded-lg px-3 py-2 mt-2 space-y-1" data-testid="models-retiring">
            <p className="font-semibold">
              {retiring.length === 1 ? L('Un modelo que usa tu organización se retira') : L('{length} modelos que usa tu organización se retiran', { length: retiring.length })}{L(': después de esa fecha el proveedor rechaza sus pedidos.')}
            </p>
            <ul className="list-disc pl-5">
              {retiring.map(m => (
                <li key={`${m.provider}/${m.model_id}`}>
                  <span className="font-mono">{m.model_id}</span>{' '}
                  {m.days < 0 ? L('se retiró el {v1}', { v1: fmtDate(`${m.deprecated_on}T12:00:00`) }) : (m.days === 1 ? L('se retira el {date} (en 1 día)', { date: fmtDate(`${m.deprecated_on}T12:00:00`) }) : L('se retira el {date} (en {days} días)', { date: fmtDate(`${m.deprecated_on}T12:00:00`), days: m.days }))}
                  {m.policies.length > 0 && <> · {L('políticas: {list}', { list: m.policies.join(', ') })}</>}
                  {m.routes.length > 0 && <> · {L('rutas: {list}', { list: m.routes.map(r => `stratum/${r}`).join(', ') })}</>}
                  {m.used > 0 && <> · {L('{n} pedidos en 30 días', { n: m.used })}</>}
                </li>
              ))}
            </ul>
          </div>
        )}
        {outdated.length > 0 && (
          <p role="status" className="text-sm text-warn bg-warn-light rounded-lg px-3 py-2 mt-2">
            {outdated.length === 1
              ? L('{name} usa una versión anterior a {version} y no rechaza los modelos apagados aquí.', { name: outdated[0].name, version: MODEL_SWITCH_SINCE })
              : L('{names} usan una versión anterior a {version} y no rechazan los modelos apagados aquí.', { names: outdated.map(g => g.name).join(', '), version: MODEL_SWITCH_SINCE })}{' '}
            <Link href="/gateways" className="underline">{L('Ver gateways')}</Link>
          </p>
        )}
      </header>

      {!loading && (
        <>
          <Aliases aliases={aliases} catalog={catalog} configured={configured} policies={policies}
                   canManage={can('models.manage')} onChanged={load} />
          {aliases.length > 0 && noAliases.length > 0 && (
            <p role="status" className="text-sm text-warn bg-warn-light rounded-lg px-3 py-2">
              {noAliases.length === 1
                ? L('{name} usa una versión anterior a {version}: rechaza los pedidos a una ruta.', { name: noAliases[0].name, version: ALIASES_SINCE })
                : L('{names} usan una versión anterior a {version}: rechazan los pedidos a una ruta.', { names: noAliases.map(g => g.name).join(', '), version: ALIASES_SINCE })}{' '}
              <Link href="/gateways" className="underline">{L('Ver gateways')}</Link>
            </p>
          )}
        </>
      )}

      {configured && configured.length > 0 && can('providers.manage') && (
        <section aria-labelledby="verify" className="bg-card border border-border rounded-card px-5 py-4 space-y-3">
          <div className="space-y-1">
            <h2 id="verify" className="text-sm font-semibold text-strong">{L('Verificar con el proveedor')}</h2>
            <p className="text-sm text-muted">
              {L('Consulta la lista de modelos de tu cuenta con la credencial guardada. Solo para proveedores en su dirección por defecto: los demás se prueban desde un gateway.')}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {configured.map(c => (
              <button
                key={c.id}
                type="button"
                onClick={() => verify(c)}
                disabled={!c.testable || checks[c.provider]?.pending}
                title={c.testable ? undefined : L('Con una dirección propia se prueba desde un gateway')}
                className="min-h-[40px] px-3 rounded-md border border-border-strong bg-card text-sm text-strong hover:bg-raised disabled:opacity-50"
              >
                {checks[c.provider]?.pending ? L('Consultando {display_name}…', { display_name: c.display_name }) : c.display_name}
              </button>
            ))}
          </div>
          {Object.entries(checks).filter(([, c]) => c && !c.pending && !c.ok).map(([p, c]) => (
            <p key={p} role="status" className="text-xs text-err bg-err-light rounded-md px-3 py-2">{p}: {c.message}</p>
          ))}
        </section>
      )}

      <div className="flex flex-wrap items-center gap-2.5">
        <label htmlFor="model-search" className="sr-only">{L('Buscar modelo')}</label>
        <input
          id="model-search"
          type="search"
          value={query}
          onChange={e => setQuery(e.target.value)}
          placeholder={L('Buscar modelo')}
          className="flex-1 basis-56 max-w-xs h-10 px-3 rounded-md border border-border-strong bg-card text-sm text-strong placeholder-subtle"
        />
        <div role="group" aria-label={L('Proveedor')} className="flex flex-wrap gap-1.5">
          {chip('all', 'Todos')}
          {providers.map(p => chip(p, p))}
        </div>
        {kinds.length > 1 && (
          <>
            <label htmlFor="model-kind" className="sr-only">{L('Tipo de modelo')}</label>
            <select id="model-kind" value={kindFilter} onChange={e => setKindFilter(e.target.value)}
                    className="h-9 px-3 rounded-md border border-border-strong bg-card text-sm text-strong">
              <option value="all">{L('Todos los tipos')}</option>
              {kinds.map(k => <option key={k} value={k}>{KIND_LABELS[k]}</option>)}
            </select>
          </>
        )}
      </div>

      <section className="bg-card border border-border rounded-card overflow-x-auto" tabIndex={0} aria-label={L('Modelos')}>
        {loading ? (
          <p className="p-6 text-sm text-muted">{L('Cargando…')}</p>
        ) : rows.length === 0 ? (
          <p className="p-6 text-sm text-muted">{L('Ningún modelo coincide.')}</p>
        ) : narrow ? (
          <ul className="divide-y divide-border text-sm">
            {rows.map(m => {
              const allowing = policies.filter(p => allowedBy(p, m))
              return (
                <li key={`${m.provider}/${m.model_id}`} className="px-4 py-3.5 flex flex-col gap-2">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 break-words">{nameCell(m)}</div>
                    <span className="text-xs text-muted shrink-0">{m.provider}</span>
                  </div>
                  <div>{kindCell(m)}</div>
                  <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs">
                    <div><dt className="text-muted">{L('Entrada US$/M')}</dt><dd className="tabular"><Price list={m.cost_per_1k_input_tokens} own={m.org_cost_per_1k_input_tokens} /></dd></div>
                    <div><dt className="text-muted">{L('Salida US$/M')}</dt><dd className="tabular"><Price list={m.cost_per_1k_output_tokens} own={m.org_cost_per_1k_output_tokens} /></dd></div>
                    <div><dt className="text-muted">{L('CO2e / 1k tok.')}</dt><dd className="tabular"><Intensity impact={m.impact_per_1k} /></dd></div>
                    <div><dt className="text-muted">{L('Estado')}</dt><dd>{status(m)}</dd></div>
                    <div className="col-span-2"><dt className="text-muted">{L('Permitido en')}</dt><dd>{allowedCell(m, allowing)}</dd></div>
                  </dl>
                  <div>{orgCell(m)}</div>
                </li>
              )
            })}
          </ul>
        ) : (
          <table className="w-full min-w-[1180px] text-sm tabular">
            <thead>
              <tr className="text-left text-xs uppercase tracking-wide text-muted border-b border-border">
                <th className="px-5 py-3 font-semibold">{L('Modelo')}</th>
                <th className="px-3 py-3 font-semibold">{L('Proveedor')}</th>
                <th className="px-3 py-3 font-semibold">{L('Tipo')}</th>
                <th className="px-3 py-3 font-semibold text-right">{L('Entrada US$/M')}</th>
                <th className="px-3 py-3 font-semibold text-right">{L('Salida US$/M')}</th>
                <th className="px-3 py-3 font-semibold text-right">
                  <a href={METHOD_URL} target="_blank" rel="noreferrer" className="hover:text-strong" title={L('Emisiones estimadas por cada 1.000 tokens de salida (EcoLogits)')}>{L('CO2e / 1k tok.')}</a>
                </th>
                <th className="px-3 py-3 font-semibold">{L('Estado')}</th>
                <th className="px-3 py-3 font-semibold">{L('Permitido en')}</th>
                <th className="px-5 py-3 font-semibold">{L('En tu organización')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(m => {
                const allowing = policies.filter(p => allowedBy(p, m))
                return (
                  <tr key={`${m.provider}/${m.model_id}`} className="border-b border-border last:border-0 align-top">
                    <td className="px-5 py-3">{nameCell(m)}</td>
                    <td className="px-3 py-3">{m.provider}</td>
                    <td className="px-3 py-3 whitespace-nowrap">{kindCell(m)}</td>
                    <td className="px-3 py-3 text-right"><Price list={m.cost_per_1k_input_tokens} own={m.org_cost_per_1k_input_tokens} /></td>
                    <td className="px-3 py-3 text-right"><Price list={m.cost_per_1k_output_tokens} own={m.org_cost_per_1k_output_tokens} /></td>
                    <td className="px-3 py-3 text-right tabular whitespace-nowrap"><Intensity impact={m.impact_per_1k} /></td>
                    <td className="px-3 py-3">{status(m)}</td>
                    <td className="px-3 py-3" title={allowing.map(p => p.name).join(', ') || undefined}>{allowedCell(m, allowing)}</td>
                    <td className="px-5 py-3">{orgCell(m)}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
      </section>

      {pricing && <PriceModal model={pricing} onClose={() => setPricing(null)} onSaved={() => { setPricing(null); load() }} />}

      <p className="text-xs text-muted max-w-3xl">
        {L('Un precio en negrita es el que negoció tu organización (tachado, el de lista). Precios de lista por millón de tokens (entrada y salida, tramo más corto cuando el precio depende del largo del prompt). El costo es una estimación: tokens que informa el proveedor × precio vigente al registrar el request; no incluye impuestos, créditos ni descuentos.')}
      </p>
    </div>
  )
}

export default function ModelsPage() {
  return (
    <Suspense fallback={<p className="px-4 py-6 md:px-10 md:py-8 text-sm text-muted">{L('Cargando…')}</p>}>
      <Models />
    </Suspense>
  )
}
