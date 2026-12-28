'use client'

import { useState, useEffect, useCallback } from 'react'
import RequestsLog from '../../components/RequestsLog'
import DateFilter  from '../../components/DateFilter'
import { toCSV, downloadCSV, LOG_COLUMNS } from '../../lib/csv'
import { nf } from '../../lib/format'
import { L, tr, M } from '../../lib/i18n.js'

const PROVIDER_FILTER = [
  ['anthropic', 'Anthropic'], ['openai', 'OpenAI'], ['gemini', 'Google Gemini'], ['mistral', 'Mistral'],
  ['groq', 'Groq'], ['deepseek', 'DeepSeek'], ['openrouter', 'OpenRouter'], ['xai', 'xAI'],
  ['together', 'Together AI'], ['azure', 'Azure OpenAI'], ['vertex', 'Claude (Vertex AI)'],
  ['anthropic-gcp', 'Claude (Google Cloud)'], ['bedrock', 'Claude (Amazon Bedrock)'], ['ollama', 'Ollama'],
].map(([slug, label]) => ({ slug, label }))

const STATUS_OPTIONS = tr([
  { value: '',        label: M('Todos') },
  { value: 'success', label: M('Correctos (2xx)') },
  { value: 'error',   label: M('Con error (4xx/5xx)') },
])

const LIMIT_OPTIONS = [50, 100, 200, 500]

function defaultPeriod() {
  const n = new Date()
  return { period: `${n.getFullYear()}-${String(n.getMonth()+1).padStart(2,'0')}` }
}

function buildQuery(filters) {
  const p = new URLSearchParams()
  if (filters.range.period)         p.set('period',   filters.range.period)
  if (filters.range.from)           p.set('from',     filters.range.from)
  if (filters.range.to)             p.set('to',       filters.range.to)
  if (filters.team)                 p.set('team',     filters.team)
  if (filters.provider)             p.set('provider', filters.provider)
  if (filters.group)                p.set('gateway_group', filters.group)
  if (filters.model)                p.set('model',    filters.model)
  if (filters.status)               p.set('status',   filters.status)
  p.set('limit', filters.limit)
  return `?${p.toString()}`
}

export default function LogsPage() {
  const [logs,      setLogs]      = useState([])
  const [teams,     setTeams]     = useState([])
  const [providers, setProviders] = useState([])
  const [groups,    setGroups]    = useState([])
  const [loading,   setLoading]   = useState(true)

  const [filters, setFilters] = useState({
    range:    defaultPeriod(),
    team:     '',
    provider: '',
    group:    '',
    model:    '',
    status:   '',
    limit:    100,
  })

  const [modelInput, setModelInput] = useState('')
  const [modelTimer, setModelTimer] = useState(null)

  const setFilter = (k, v) => setFilters(f => ({ ...f, [k]: v }))

  const load = useCallback(async () => {
    setLoading(true)
    const data = await fetch(`/api/logs${buildQuery(filters)}`).then(r => (r.ok ? r.json() : []))
    setLogs(Array.isArray(data) ? data : [])
    // Providers that show up in requests join the filter, with the slug as label.
    setProviders(ps => {
      const seen = new Set(ps.map(p => p.slug))
      const extra = [...new Set((Array.isArray(data) ? data : []).map(l => l.provider))]
        .filter(slug => slug && !seen.has(slug)).map(slug => ({ slug, label: slug }))
      return extra.length ? [...ps, ...extra] : ps
    })
    setLoading(false)
  }, [filters])

  useEffect(() => { load() }, [load])

  // Load filter options once
  useEffect(() => {
    fetch('/api/teams').then(r => (r.ok ? r.json() : [])).then(setTeams)
    // Gateway groups (ADR-0030), for whoever may read them; with only
    // General there is nothing to filter.
    fetch('/api/gateway-groups').then(r => (r.ok ? r.json() : null)).then(g => setGroups(g?.groups ?? [])).catch(() => {})
    // Provider names as requests record them; every role that reads logs
    // can filter by them, without reading the organization's configuration.
    setProviders(ps => [...PROVIDER_FILTER, ...ps.filter(p => !PROVIDER_FILTER.some(q => q.slug === p.slug))])
  }, [])

  // Debounce model text filter
  function handleModelInput(v) {
    setModelInput(v)
    clearTimeout(modelTimer)
    setModelTimer(setTimeout(() => setFilter('model', v), 400))
  }

  function handleExport() {
    const csv = toCSV(logs, LOG_COLUMNS)
    const ts  = new Date().toISOString().slice(0, 10)
    downloadCSV(csv, `stratum-logs-${ts}.csv`)
  }

  const hasFilters = filters.team || filters.provider || filters.group || filters.model || filters.status

  return (
    <div className="px-4 py-6 md:px-10 md:py-8 max-w-screen-xl space-y-5">

      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-[26px] font-semibold text-strong tracking-tight">{L('Requests')}</h1>
          <p className="text-sm text-muted mt-0.5">
            {loading ? L('Cargando…') : (logs.length === 1 ? L('1 pedido') : L('{n} pedidos', { n: nf(logs.length) })) + (logs.length >= filters.limit ? L(' (los {limit} más recientes)', { limit: nf(filters.limit) }) : '')}
            {hasFilters && <span className="text-accent-text font-medium ml-1">{L('· filtrado')}</span>}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <DateFilter value={filters.range} onChange={r => setFilter('range', r)} />
          <button
            onClick={handleExport}
            disabled={!logs.length}
            className="flex items-center gap-1.5 min-h-[40px] text-sm border border-border rounded-md px-3.5 bg-card hover:bg-raised transition-colors text-default font-medium whitespace-nowrap disabled:opacity-40"
          >
            <svg width="13" height="13" viewBox="0 0 13 13" fill="none">
              <path d="M6.5 1v8M3.5 6l3 3 3-3M1 10.5h11" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round"/>
            </svg>
            {L('Exportar CSV')}
          </button>
        </div>
      </div>

      {/* Filter bar */}
      <div className="bg-card border border-border rounded-card p-4">
        <div className="flex flex-wrap gap-3 items-end">

          {/* Team */}
          <div className="flex-1 min-w-36">
            <label className="block text-xs text-muted mb-1.5 font-medium">{L('Equipo')}</label>
            <select aria-label={L('Equipo')}
              value={filters.team}
              onChange={e => setFilter('team', e.target.value)}
              className="w-full text-sm border border-border rounded-lg px-3 py-2 bg-raised text-default focus:outline-none focus:border-accent-text focus:ring-1 focus:ring-accent-text/20"
            >
              <option value="">{L('Todos los equipos')}</option>
              {teams.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </div>

          {/* Provider */}
          <div className="flex-1 min-w-36">
            <label className="block text-xs text-muted mb-1.5 font-medium">{L('Proveedor')}</label>
            <select aria-label={L('Proveedor')}
              value={filters.provider}
              onChange={e => setFilter('provider', e.target.value)}
              className="w-full text-sm border border-border rounded-lg px-3 py-2 bg-raised text-default focus:outline-none focus:border-accent-text focus:ring-1 focus:ring-accent-text/20"
            >
              <option value="">{L('Todos los proveedores')}</option>
              {providers.map(p => <option key={p.slug} value={p.slug}>{p.label}</option>)}
            </select>
          </div>

          {/* Gateway group (ADR-0030) */}
          {groups.length > 1 && (
            <div className="flex-1 min-w-36">
              <label className="block text-xs text-muted mb-1.5 font-medium">{L('Grupo de gateways')}</label>
              <select aria-label={L('Grupo de gateways')} data-testid="logs-gateway-group"
                value={filters.group}
                onChange={e => setFilter('group', e.target.value)}
                className="w-full text-sm border border-border rounded-lg px-3 py-2 bg-raised text-default focus:outline-none focus:border-accent-text focus:ring-1 focus:ring-accent-text/20"
              >
                <option value="">{L('Todos los grupos')}</option>
                {groups.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
              </select>
            </div>
          )}

          {/* Model */}
          <div className="flex-1 min-w-36">
            <label className="block text-xs text-muted mb-1.5 font-medium">{L('Modelo')}</label>
            <input
              type="text"
              aria-label={L('Modelo')}
              placeholder={L('Buscar modelo…')}
              value={modelInput}
              onChange={e => handleModelInput(e.target.value)}
              className="w-full text-sm border border-border rounded-lg px-3 py-2 bg-raised text-default focus:outline-none focus:border-accent-text focus:ring-1 focus:ring-accent-text/20 placeholder-subtle"
            />
          </div>

          {/* Status */}
          <div className="flex-1 min-w-36">
            <label className="block text-xs text-muted mb-1.5 font-medium">{L('Estado')}</label>
            <select aria-label={L('Estado')}
              value={filters.status}
              onChange={e => setFilter('status', e.target.value)}
              className="w-full text-sm border border-border rounded-lg px-3 py-2 bg-raised text-default focus:outline-none focus:border-accent-text focus:ring-1 focus:ring-accent-text/20"
            >
              {STATUS_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </div>

          {/* Limit */}
          <div className="w-28">
            <label className="block text-xs text-muted mb-1.5 font-medium">{L('Mostrar')}</label>
            <select aria-label={L('Mostrar')}
              value={filters.limit}
              onChange={e => setFilter('limit', parseInt(e.target.value))}
              className="w-full text-sm border border-border rounded-lg px-3 py-2 bg-raised text-default focus:outline-none focus:border-accent-text focus:ring-1 focus:ring-accent-text/20"
            >
              {LIMIT_OPTIONS.map(n => <option key={n} value={n}>{L('{n} filas', { n })}</option>)}
            </select>
          </div>

          {/* Clear filters */}
          {hasFilters && (
            <button
              onClick={() => {
                setFilters(f => ({ ...f, team: '', provider: '', group: '', model: '', status: '' }))
                setModelInput('')
              }}
              className="text-xs text-muted hover:text-err transition-colors pb-0.5"
            >
              {L('Limpiar filtros')}
            </button>
          )}
        </div>
      </div>

      <RequestsLog logs={logs} />
    </div>
  )
}
