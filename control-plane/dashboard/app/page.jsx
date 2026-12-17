'use client'

import { useState, useEffect, useCallback } from 'react'
import StatsCards  from '../components/StatsCards'
import DailyChart  from '../components/DailyChart'
import TeamsTable  from '../components/TeamsTable'
import RequestsLog from '../components/RequestsLog'
import DateFilter  from '../components/DateFilter'
import { ProviderChart, ModelChart } from '../components/AnalyticsCharts'
import TokenScopeNotice from '../components/TokenScopeNotice'
import { L, tr, intlLocale, M } from '../lib/i18n.js'

const TABS = tr([
  { id: 'general',   label: M('General') },
  { id: 'providers', label: M('Por proveedor') },
  { id: 'models',    label: M('Por modelo') },
])

function defaultPeriod() {
  const n = new Date()
  return { period: `${n.getFullYear()}-${String(n.getMonth()+1).padStart(2,'0')}` }
}

function buildQuery(range) {
  if (range.period) return `?period=${range.period}`
  if (range.from && range.to) return `?from=${range.from}&to=${range.to}`
  return ''
}

function periodLabel(range) {
  if (range.period) {
    const [y, m] = range.period.split('-')
    return new Date(y, m-1, 1).toLocaleDateString(intlLocale(), { month: 'long', year: 'numeric' })
  }
  if (range.from && range.to) return `${range.from} → ${range.to}`
  return ''
}

export default function OverviewPage() {
  const [tab,       setTab]       = useState('general')
  const [range,     setRange]     = useState(defaultPeriod)
  const [stats,     setStats]     = useState(null)
  const [analytics, setAnalytics] = useState(null)
  const [logs,      setLogs]      = useState([])
  const [loading,   setLoading]   = useState(true)

  const load = useCallback(async () => {
    setLoading(true)
    const q = buildQuery(range)

    // An answer that is not 200 (no session, an error) is not data: without
    // the summary the page says so instead of rendering an error body.
    const body = r => (r.ok ? r.json() : null)
    const [s, a, l] = await Promise.all([
      fetch(`/api/stats${q}`).then(body).catch(() => null),
      fetch(`/api/analytics${q}`).then(body).catch(() => null),
      fetch(`/api/logs-recent`).then(body).catch(() => null),
    ])

    setStats(s)
    setAnalytics(a)
    setLogs(Array.isArray(l) ? l : [])
    setLoading(false)
  }, [range])

  useEffect(() => { load() }, [load])

  return (
    <div className="px-4 py-6 md:px-10 md:py-8 max-w-screen-xl space-y-5">

      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-[26px] font-semibold text-strong tracking-tight">{L('Inicio')}</h1>
          <p className="text-sm text-muted mt-0.5 first-letter:uppercase">{periodLabel(range)}</p>
        </div>
        <DateFilter value={range} onChange={r => setRange(r)} />
      </div>

      <TokenScopeNotice />

      {/* Tabs */}
      <div className="flex gap-1 border-b border-border">
        {TABS.map(t => (
          <button
            key={t.id}
            onClick={() => setTab(t.id)}
            className={`px-4 py-2.5 text-sm font-medium transition-colors border-b-2 -mb-px ${
              tab === t.id
                ? 'text-accent-text border-accent-text'
                : 'text-muted border-transparent hover:text-default'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {loading && (
        <div className="text-center text-muted text-sm py-16">{L('Cargando…')}</div>
      )}

      {!loading && !stats && (
        <div className="text-center text-muted text-sm py-16">{L('No se pudo cargar el resumen. Vuelve a intentarlo en un momento.')}</div>
      )}

      {!loading && stats && (

        <>
          {/* ── General tab ── */}
          {tab === 'general' && (
            <div className="space-y-5">
              <StatsCards stats={stats.totals} />

              <div className="grid grid-cols-1 lg:grid-cols-5 gap-5">
                <div className="lg:col-span-2">
                  <DailyChart data={stats.daily} />
                </div>
                <div className="lg:col-span-3">
                  <TeamsTable teams={stats.teams} policies={stats.teams} />
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-3">
                  <span className="text-xs font-semibold text-muted uppercase tracking-widest">
                    {L('Últimos requests')}
                  </span>
                  <a href="/logs" className="text-xs text-accent-text hover:underline font-medium">
                    {L('Ver todos →')}
                  </a>
                </div>
                <RequestsLog logs={logs} />
              </div>
            </div>
          )}

          {/* ── Providers tab ── */}
          {tab === 'providers' && (
            <ProviderChart data={analytics?.byProvider ?? []} />
          )}

          {/* ── Models tab ── */}
          {tab === 'models' && (
            <ModelChart data={analytics?.byModel ?? []} />
          )}
        </>
      )}
    </div>
  )
}
