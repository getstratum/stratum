'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ResponsiveContainer, BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip } from 'recharts'
import { co2, energy, water, middle, METHOD_URL } from '../../lib/impacts/format'
import { L, tr, intlLocale, M } from '../../lib/i18n.js'
import { tokenColor } from '../../lib/tokens.js'

// Categorical slots in fixed order (validated: adjacent CVD ΔE ≥ 9.1 on the
// light surface). Three are under 3:1 on white, so the table below always
// carries the same numbers. "Otros" is a neutral, never a sixth hue.
// Five series get a color each (chart-1 to chart-5 in app/tokens.css); the rest, chart-other.
const SLOTS = 5
const other = () => tokenColor('chart-other')
const OTHER_KEY = '__otros'

const DIMS = tr([
  { id: 'team',     label: M('Equipos'),     one: M('Equipo') },
  { id: 'agent',    label: M('Agentes'),     one: M('Agente') },
  { id: 'app',      label: M('Aplicaciones'), one: M('Aplicación') },
  { id: 'user',     label: M('Personas'),    one: M('Persona') },
  // The policy that decided each request (gateways 1.4, migration 073).
  { id: 'policy',   label: M('Políticas'),   one: M('Política') },
  // The group of the gateway that served each request (ADR-0030).
  { id: 'gateway_group', label: M('Grupos de gateways'), one: M('Grupo de gateways') },
  { id: 'model',    label: M('Modelos'),     one: M('Modelo') },
  { id: 'provider', label: M('Proveedores'), one: M('Proveedor') },
  { id: 'label',    label: M('Etiquetas'),   one: M('Etiqueta') },
  // Tool calls through the gateway: not models, apart (lib/consumption.js).
  { id: 'mcp',      label: M('MCP'),         one: M('Herramienta MCP') },
])
const dimOf = id => DIMS.find(d => d.id === id)
// Clicking a row narrows to it and groups by the next useful dimension.
const NEXT = { team: 'agent', agent: 'model', app: 'user', user: 'model', policy: 'team', gateway_group: 'agent', model: 'agent', provider: 'model', label: 'user', mcp: 'agent' }
// Within a tool, models and providers are empty (and the other way round).
const APART = { mcp: ['model', 'provider'], model: ['mcp'], provider: ['mcp'] }

const METRICS = tr([
  { id: 'cost',     label: M('Costo') },
  { id: 'requests', label: M('Requests') },
  { id: 'tokens',   label: M('Tokens') },
  { id: 'co2',      label: M('CO2e') },
])

const PERIODS = tr([
  { id: 'month', label: M('Este mes') },
  { id: '7d',    label: M('Últimos 7 días') },
  { id: '30d',   label: M('Últimos 30 días') },
  { id: 'prev',  label: M('Mes pasado') },
])

const iso = d => d.toISOString().slice(0, 10)
function range(period) {
  const now = new Date()
  const y = now.getUTCFullYear(), m = now.getUTCMonth()
  const day = 864e5
  if (period === '7d')  return { from: iso(new Date(now - 6 * day)), to: iso(now) }
  if (period === '30d') return { from: iso(new Date(now - 29 * day)), to: iso(now) }
  if (period === 'prev') return { from: iso(new Date(Date.UTC(y, m - 1, 1))), to: iso(new Date(Date.UTC(y, m, 0))) }
  return { from: iso(new Date(Date.UTC(y, m, 1))), to: iso(now) }
}
function daysBetween(from, to) {
  const out = []
  for (let d = new Date(`${from}T00:00:00Z`); iso(d) <= to; d = new Date(d.getTime() + 864e5)) out.push(iso(d))
  return out
}

const nf = (v, digits = 0) => Number(v ?? 0).toLocaleString(intlLocale(), { minimumFractionDigits: digits, maximumFractionDigits: digits })
function usd(v) {
  const n = Number(v ?? 0)
  if (n === 0) return L('US$ 0')
  if (n < 0.01) return `US$ ${n.toLocaleString(intlLocale(), { maximumSignificantDigits: 2 })}`
  return `US$ ${nf(n, 2)}`
}
function tokens(v) {
  const n = Number(v ?? 0)
  if (n >= 1e6) return `${nf(n / 1e6, 1)} M`
  if (n >= 1e3) return `${nf(n / 1e3, 1)} k`
  return nf(n)
}
// The cache's net can be negative: writes that cost more than reads saved.
const signedUsd = v => (Number(v ?? 0) < 0 ? `− ${usd(-Number(v))}` : usd(v))
// From a console before 1.5 (or a test's answer) a row may have none.
const NO_CACHE = { read_tokens: 0, write_tokens: 0, saved: 0, extra: 0, net: 0 }
const cacheOf = r => r?.cache ?? NO_CACHE
const usedCache = c => c.read_tokens + c.write_tokens > 0
const ms = v => (v == null ? '—' : v >= 1000 ? `${nf(v / 1000, 1)} s` : `${nf(v)} ms`)
const pct = (a, b) => (b ? `${nf((a / b) * 100, a / b < 0.1 ? 1 : 0)} %` : '—')
const metricText = (metric, v) => (metric === 'cost' ? usd(v) : metric === 'tokens' ? tokens(v) : metric === 'co2' ? co2(v) : nf(v))

/** A group's emissions: the middle of its range, its range, and what lacks an estimate. */
function Emissions({ impact }) {
  if (!impact.gwp_g) return <span className="text-muted" title={L('Ningún modelo de este grupo tiene estimación')}>{impact.missing ? L('sin dato') : '—'}</span>
  const { min, max } = impact.gwp_g
  return (
    <span title={L('Entre {min} y {max}', { min: co2(min), max: co2(max) }) + (impact.missing ? L(' · {missing} requests sin dato', { missing: nf(impact.missing) }) : '')}>
      {co2(middle(impact.gwp_g))}{impact.missing > 0 && <span className="text-muted">*</span>}
    </span>
  )
}
function ago(t) {
  if (!t) return '—'
  const s = (Date.now() - new Date(t).getTime()) / 1000
  if (s < 90) return L('hace un momento')
  if (s < 3600) return L('hace {v1} min', { v1: Math.round(s / 60) })
  if (s < 86400) return L('hace {v1} h', { v1: Math.round(s / 3600) })
  return new Date(t).toLocaleDateString(intlLocale(), { day: 'numeric', month: 'short' })
}

function Tile({ label, value, note, tone }) {
  return (
    <div className={`flex flex-col gap-1.5 p-[18px] rounded-card border ${tone === 'warn' ? 'bg-warn-tile border-warn-tile-border' : 'bg-card border-border'}`}>
      <span className="text-[13px] text-muted">{label}</span>
      <span className="text-[26px] font-semibold text-strong tabular">{value}</span>
      {note && <span className={`text-xs ${tone === 'warn' ? 'text-warn' : 'text-muted'}`}>{note}</span>}
    </div>
  )
}

function ChartTooltip({ active, payload, label, metric, names }) {
  if (!active || !payload?.length) return null
  const rows = payload.filter(p => p.value > 0).reverse()
  const total = payload.reduce((a, p) => a + (p.value || 0), 0)
  return (
    <div className="bg-card border border-border rounded-lg px-3 py-2.5 shadow-dropdown text-xs space-y-1 min-w-[180px]">
      <div className="font-semibold text-strong">{new Date(`${label}T00:00:00Z`).toLocaleDateString(intlLocale(), { day: 'numeric', month: 'short', timeZone: 'UTC' })}</div>
      {rows.map(p => (
        <div key={p.dataKey} className="flex items-center justify-between gap-4">
          <span className="flex items-center gap-1.5 text-default"><span className="w-2.5 h-2.5 rounded-sm" style={{ background: p.fill }} />{names[p.dataKey]}</span>
          <span className="text-strong tabular">{metricText(metric, p.value)}</span>
        </div>
      ))}
      <div className="flex justify-between gap-4 border-t border-border pt-1"><span className="text-muted">{L('Total')}</span><span className="text-strong tabular">{metricText(metric, total)}</span></div>
    </div>
  )
}

export default function UsagePage() {
  const [period, setPeriod] = useState('month')
  const [by, setBy]         = useState('team')
  const [filter, setFilter] = useState(null)  // { kind, value }
  const [metric, setMetric] = useState(null)  // null: cost, or requests when nothing has a cost
  const [data, setData]     = useState(null)
  const [error, setError]   = useState('')
  const [ready, setReady]   = useState(false)
  const latest = useRef(0) // only the last request's answer is shown

  // Deep links: /usage?agent=<id> or ?app=<id> (from Agentes), ?team=, ?by=
  useEffect(() => {
    const q = new URLSearchParams(window.location.search)
    for (const d of DIMS) {
      const v = q.get(d.id)
      if (v) { setFilter({ kind: d.id, value: v }); setBy(NEXT[d.id]); break }
    }
    const b = q.get('by')
    if (DIMS.some(d => d.id === b)) setBy(b)
    setReady(true)
  }, [])

  const load = useCallback(async () => {
    const { from, to } = range(period)
    const q = new URLSearchParams({ by, from, to })
    if (filter) q.set(filter.kind, filter.value)
    setError('')
    const mine = ++latest.current
    const res = await fetch(`/api/consumption?${q}`).catch(() => null)
    const body = res ? await res.json().catch(() => ({})) : {}
    if (mine !== latest.current) return // a newer selection is on its way
    if (!res?.ok) { setError(body.message ?? L('No se pudo cargar el consumo.')); setData(null); return }
    setData(body)
    // Keep the address shareable.
    const url = new URL(window.location.href)
    url.search = filter ? `?${filter.kind}=${encodeURIComponent(filter.value)}&by=${by}` : `?by=${by}`
    window.history.replaceState(null, '', url)
  }, [period, by, filter])

  useEffect(() => { if (ready) load() }, [ready, load])

  // A tool call has no tokens nor cost: only how many, with their errors.
  const tools = by === 'mcp'
  const metrics = tools ? METRICS.filter(m => m.id === 'requests') : METRICS
  const shown = tools ? 'requests' : metric ?? (data && data.totals.cost === 0 && data.totals.requests > 0 ? 'requests' : 'cost')

  // Top five groups by the shown metric get a color; the rest stack as "Otros".
  const chart = useMemo(() => {
    if (!data) return null
    const value = r => (shown === 'tokens' ? r.tokens_in + r.tokens_out : shown === 'co2' ? middle(r.impact.gwp_g) ?? 0 : r[shown])
    const ranked = [...data.rows].sort((a, b) => value(b) - value(a))
    const top = ranked.slice(0, SLOTS).filter(r => value(r) > 0).map(r => r.key ?? 'null')
    const names = Object.fromEntries(data.rows.map(r => [r.key ?? 'null', r.label]))
    names[OTHER_KEY] = 'Otros'
    const { from, to } = range(period)
    const days = daysBetween(from, to).map(day => ({ day }))
    const byDay = Object.fromEntries(days.map(d => [d.day, d]))
    let hasOther = false
    for (const d of data.days) {
      const row = byDay[d.day]
      if (!row) continue
      const k = top.includes(d.key ?? 'null') ? d.key ?? 'null' : OTHER_KEY
      if (k === OTHER_KEY) hasOther = true
      row[k] = (row[k] ?? 0) + d[shown]
    }
    const series = [...top, ...(hasOther ? [OTHER_KEY] : [])]
    return { days, series, names, color: k => (k === OTHER_KEY ? other() : tokenColor(`chart-${top.indexOf(k) + 1}`)) }
  }, [data, shown, period])

  const t = data?.totals
  const dims = DIMS.filter(d => d.id !== filter?.kind && !(APART[filter?.kind] ?? []).includes(d.id))

  const tabBtn = (on) => `min-h-[36px] px-3 rounded-md text-[13px] border ${
    on ? 'bg-ink border-ink text-on-ink' : 'bg-card border-border-strong text-strong hover:bg-raised'}`

  return (
    <div className="px-4 py-6 md:px-10 md:py-8 max-w-screen-xl space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <h1 className="text-[26px] font-semibold text-strong tracking-tight">{L('Consumo')}</h1>
          {filter ? (
            <p className="text-sm text-muted">
              {dimOf(filter.kind).one}: <span className="font-semibold text-strong">{data?.filter?.label ?? filter.value}</span>
              {' · '}
              <button type="button" onClick={() => { setFilter(null); setBy(filter.kind) }} className="text-accent-text hover:underline">
                {L('Ver todo')}
              </button>
            </p>
          ) : (
            <p className="text-sm text-muted">{L('Por equipo, agente, aplicación, persona, política, grupo de gateways, modelo, proveedor, etiqueta o herramienta MCP. Haz clic en una fila para ver su detalle.')}</p>
          )}
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <div className="flex flex-col gap-1">
            <label htmlFor="period" className="text-xs text-muted">{L('Período')}</label>
            <select id="period" value={period} onChange={e => setPeriod(e.target.value)}
              className="h-10 px-2.5 rounded-md border border-border-strong bg-card text-sm text-strong">
              {PERIODS.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
            </select>
          </div>
          {/* The period's cost for FinOps tools (lib/focus.js). */}
          <a href={`/api/consumption/focus?${new URLSearchParams(range(period))}`} download data-testid="focus-export"
             title={L('El costo del período en FOCUS 1.4, el formato de FinOps: para Vantage, CloudZero, Cloudability, Finout o tu data warehouse.')}
             className="h-10 inline-flex items-center px-3 rounded-md border border-border-strong bg-card text-sm text-strong hover:bg-raised">
            {L('Exportar FOCUS')}
          </a>
        </div>
      </header>

      <div role="group" aria-label={L('Agrupar por')} className="flex flex-wrap gap-1.5">
        {dims.map(d => (
          <button key={d.id} type="button" aria-pressed={by === d.id} onClick={() => setBy(d.id)} className={tabBtn(by === d.id)}>
            {d.label}
          </button>
        ))}
      </div>

      {error && <p role="alert" className="text-sm text-err bg-err-light rounded-md px-4 py-3">{error}</p>}

      {t && (
        <section aria-label={L('Resumen')} className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(200px,1fr))]">
          {!tools && <Tile label={L('Costo estimado')} value={usd(t.cost)}
            note={t.unpriced
              ? (t.unpriced === 1 ? L('Sin contar 1 request de modelos sin precio: asígnale uno en Modelos') : L('Sin contar {n} requests de modelos sin precio: asígnale uno en Modelos', { n: nf(t.unpriced) }))
              : L('Tokens × precio de lista del catálogo')}
            tone={t.unpriced ? 'warn' : undefined} />}
          <Tile label={tools ? L('Llamadas') : L('Requests')} value={nf(t.requests)}
            note={L('{errors} con error · {blocked} rechazados por política', { errors: pct(t.errors, t.requests), blocked: nf(t.blocked) })}
            tone={t.requests && t.errors / t.requests > 0.05 ? 'warn' : undefined} />
          {!tools && <Tile label={L('Tokens')} value={tokens(t.tokens_in + t.tokens_out)} note={L('{tokens_in} de entrada · {tokens_out} de salida', { tokens_in: tokens(t.tokens_in), tokens_out: tokens(t.tokens_out) })} />}
          {!tools && <Tile label={L('Ahorro por caché')}
            value={usedCache(cacheOf(t)) ? signedUsd(cacheOf(t).net) : L('Sin caché')}
            note={usedCache(cacheOf(t))
              ? L('{saved} ahorrados al leer · {extra} de más al escribir', { saved: usd(cacheOf(t).saved), extra: usd(cacheOf(t).extra) })
              : L('Ningún request del período usó la caché del proveedor')}
            tone={cacheOf(t).net < 0 ? 'warn' : undefined} />}
          <Tile label={L('Latencia p95')} value={ms(t.p95_ms)} note={L('p50 {p50_ms} · de los requests que llegaron al proveedor', { p50_ms: ms(t.p50_ms) })} />
          {!tools && <Tile label={L('Emisiones estimadas')}
            value={t.impact.gwp_g ? `${co2(middle(t.impact.gwp_g))} CO2e` : L('Sin dato')}
            note={t.impact.gwp_g
              ? L('entre {min} y {max} · {v3} · {v4} de agua', { min: co2(t.impact.gwp_g.min), max: co2(t.impact.gwp_g.max), v3: energy(middle(t.impact.energy_wh)), v4: water(middle(t.impact.water_ml)) })
                + (t.impact.missing ? L(' · {missing} requests sin dato', { missing: nf(t.impact.missing) }) : '')
              : t.impact.missing ? L('{missing} requests de modelos sin estimación', { missing: nf(t.impact.missing) }) : L('Sin requests con respuesta')} />}
        </section>
      )}

      {chart && (
        <section aria-labelledby="daily" className="bg-card border border-border rounded-card px-5 md:px-6 py-5 space-y-3.5">
          <div className="flex flex-wrap justify-between items-baseline gap-2.5">
            <h2 id="daily" className="text-base font-semibold text-strong">{METRICS.find(m => m.id === shown).label} {L('por día')}</h2>
            <div role="group" aria-label={L('Medida')} className="flex gap-1.5">
              {metrics.map(m => (
                <button key={m.id} type="button" aria-pressed={shown === m.id} onClick={() => setMetric(m.id)} className={tabBtn(shown === m.id)}>
                  {m.label}
                </button>
              ))}
            </div>
          </div>
          {chart.series.length > 1 && (
            <ul className="flex flex-wrap gap-x-3.5 gap-y-1 text-[13px] text-default" aria-label={L('Referencias')}>
              {chart.series.map(k => (
                <li key={k} className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-sm" style={{ background: chart.color(k) }} aria-hidden="true" />
                  {chart.names[k]}
                </li>
              ))}
            </ul>
          )}
          {chart.series.length === 0 ? (
            <p className="text-sm text-muted py-10 text-center">{L('Sin requests en este período.')}</p>
          ) : (
            <div className="h-[220px]" role="img" aria-label={L('{label} por día, apilado por {v2}. La tabla de abajo tiene los mismos datos.', { label: METRICS.find(m => m.id === shown).label, v2: dimOf(by).one.toLowerCase() })}>
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={chart.days} margin={{ top: 4, right: 4, left: 0, bottom: 0 }} barCategoryGap="20%">
                  <CartesianGrid vertical={false} stroke={tokenColor('chart-grid')} />
                  <XAxis dataKey="day" tickLine={false} axisLine={{ stroke: tokenColor('border-strong') }} tick={{ fontSize: 11, fill: tokenColor('subtle') }}
                    tickFormatter={d => String(Number(d.slice(8, 10)))} interval="preserveStartEnd" minTickGap={8} />
                  <YAxis tickLine={false} axisLine={false} width={64} tick={{ fontSize: 11, fill: tokenColor('subtle') }}
                    tickFormatter={v => metricText(shown, v)} allowDecimals={shown === 'cost' || shown === 'co2'} />
                  <Tooltip cursor={{ fill: tokenColor('chart-grid') }} content={<ChartTooltip metric={shown} names={chart.names} />} />
                  {chart.series.map((k, i) => (
                    <Bar key={k} dataKey={k} stackId="a" fill={chart.color(k)} stroke={tokenColor('card')} strokeWidth={1}
                      radius={i === chart.series.length - 1 ? [4, 4, 0, 0] : 0} isAnimationActive={false} />
                  ))}
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
          <p className="text-xs text-muted">{L('Días en UTC.')}</p>
        </section>
      )}

      {data && (
        <section aria-labelledby="table" tabIndex={0} className="bg-card border border-border rounded-card overflow-x-auto">
          <h2 id="table" className="px-5 pt-[18px] pb-1.5 text-base font-semibold text-strong">{L('Por {v}', { v: dimOf(by).one.toLowerCase() })}</h2>
          {data.rows.length === 0 ? (
            <p className="px-5 pb-5 text-sm text-muted">{L('Sin requests en este período.')}</p>
          ) : (
            <table className="stack w-full min-w-[1000px] text-sm tabular">
              <thead>
                <tr className="text-left text-xs uppercase tracking-wide text-muted">
                  <th className="px-5 py-2.5 font-semibold">{dimOf(by).one}</th>
                  {by === 'app' && <th className="px-3 py-2.5 font-semibold text-right">{L('Personas')}</th>}
                  <th className="px-3 py-2.5 font-semibold text-right">{L('Requests')}</th>
                  <th className="px-3 py-2.5 font-semibold text-right">{L('Con error')}</th>
                  <th className="px-3 py-2.5 font-semibold text-right">{L('Rechazados')}</th>
                  {!tools && <th className="px-3 py-2.5 font-semibold text-right">{L('Tokens ent. / sal.')}</th>}
                  {!tools && <th className="px-3 py-2.5 font-semibold text-right">{L('Costo')}</th>}
                  {!tools && <th className="px-3 py-2.5 font-semibold text-right">{L('Caché (neto)')}</th>}
                  {!tools && <th className="px-3 py-2.5 font-semibold text-right">{L('CO2e est.')}</th>}
                  <th className="px-3 py-2.5 font-semibold text-right">{L('p50 / p95')}</th>
                  <th className="px-5 py-2.5 font-semibold">{L('Último uso')}</th>
                </tr>
              </thead>
              <tbody>
                {data.rows.map(r => {
                  const k = r.key ?? 'null'
                  const swatch = chart?.series.includes(k) ? chart.color(k) : chart?.series.includes(OTHER_KEY) ? other() : null
                  return (
                    <tr key={k} className="border-t border-border">
                      <td className="px-5 py-2.5">
                        <span className="inline-flex items-center gap-2">
                          {swatch && <span className="w-2.5 h-2.5 rounded-sm flex-none" style={{ background: swatch }} aria-hidden="true" />}
                          {r.key ? (
                            <button type="button" onClick={() => { setFilter({ kind: by, value: r.key }); setBy(NEXT[by]) }}
                              className={`text-left text-accent-text hover:underline ${by === 'model' || by === 'label' || by === 'mcp' ? 'font-mono text-[13px]' : ''}`}>
                              {r.label}
                            </button>
                          ) : <span className="text-muted">{r.label}</span>}
                        </span>
                      </td>
                      {by === 'app' && <td className="px-3 py-2.5 text-right">{nf(r.people)}</td>}
                      <td className="px-3 py-2.5 text-right">{nf(r.requests)}</td>
                      <td className={`px-3 py-2.5 text-right ${r.requests && r.errors / r.requests > 0.05 ? 'text-warn font-semibold' : ''}`}>{pct(r.errors, r.requests)}</td>
                      <td className="px-3 py-2.5 text-right">{nf(r.blocked)}</td>
                      {!tools && <td className="px-3 py-2.5 text-right whitespace-nowrap">{tokens(r.tokens_in)} / {tokens(r.tokens_out)}</td>}
                      {!tools && <td className="px-3 py-2.5 text-right whitespace-nowrap">
                        {r.unpriced && r.unpriced === r.requests ? <span className="text-muted">{L('Sin precio')}</span> : usd(r.cost)}
                        {r.unpriced > 0 && r.unpriced < r.requests && (
                          <span className="block text-xs text-warn">{L('+ {unpriced} sin precio', { unpriced: nf(r.unpriced) })}</span>
                        )}
                      </td>}
                      {!tools && <td className={`px-3 py-2.5 text-right whitespace-nowrap ${cacheOf(r).net < 0 ? 'text-warn font-semibold' : ''}`} data-testid="usage-cache-net"
                        title={usedCache(cacheOf(r)) ? L('{saved} ahorrados al leer · {extra} de más al escribir', { saved: usd(cacheOf(r).saved), extra: usd(cacheOf(r).extra) }) : undefined}>
                        {usedCache(cacheOf(r)) ? signedUsd(cacheOf(r).net) : <span className="text-muted">—</span>}
                      </td>}
                      {!tools && <td className="px-3 py-2.5 text-right whitespace-nowrap"><Emissions impact={r.impact} /></td>}
                      <td className="px-3 py-2.5 text-right whitespace-nowrap">{ms(r.p50_ms)} / {ms(r.p95_ms)}</td>
                      <td className="px-5 py-2.5 text-muted whitespace-nowrap">{ago(r.last_at)}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          )}
        </section>
      )}

      {tools && (
        <p className="text-[13px] text-muted max-w-3xl leading-relaxed">
          {L('MCP: cada llamada a una herramienta de un servidor MCP por el gateway, con las que la política o el guard rechazaron. No tiene tokens ni costo propios: lo que gasta es el modelo que la pidió, en Modelos. Los requests de los demás tabs incluyen estas llamadas.')}
        </p>
      )}
      <p className="text-[13px] text-muted max-w-3xl leading-relaxed">
        {L('Agentes: lo que cada agente hace por su cuenta. Aplicaciones: lo que una aplicación hace en nombre de personas (un portal de chat, por ejemplo, con un agente que actúa por personas); ese uso también figura en Personas y en el equipo de cada persona, no en el del agente.')}
      </p>
      <p className="text-[13px] text-muted max-w-3xl leading-relaxed">
        {L('Costo estimado = tokens que informa el proveedor × precio de lista del catálogo vigente al registrar el request. No reemplaza la factura: no incluye impuestos, créditos ni descuentos. Con error: respuestas 4xx y 5xx, incluidos los rechazos por política (modelo o proveedor no permitido, cuota, datos sensibles).')}
      </p>
      <p className="text-[13px] text-muted max-w-3xl leading-relaxed">
        {L('Ahorro por caché: lo que costaron de menos los tokens leídos de la caché del proveedor, menos lo que costaron de más los que se escribieron en ella, contra los mismos tokens al precio de entrada. El gateway pide la caché en cada request; un neto negativo es un grupo cuyos prompts largos casi no se repiten. Con los precios del momento de cada request; los anteriores a la versión 1.4 de la consola no lo tienen.')}
      </p>
      <p className="text-[13px] text-muted max-w-3xl leading-relaxed">
        {L('Emisiones, energía y agua son estimaciones con el método de EcoLogits, a partir del modelo, los tokens de salida y la duración de cada request. Muestran el valor medio; el rango (al pasar el mouse) viene de que los modelos cerrados no publican su tamaño. No incluyen el entrenamiento de los modelos, la red ni los dispositivos. Un modelo sin estimación (propio o local) figura como «sin dato» y lo marca un asterisco, nunca como cero.')}{' '}
        <a href={METHOD_URL} target="_blank" rel="noreferrer" className="text-accent-text hover:underline">{L('Cómo se estima')}</a>
      </p>
    </div>
  )
}
