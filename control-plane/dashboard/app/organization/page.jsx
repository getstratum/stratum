'use client'

// "Mi organización" (ADR-0020): the plan whoever runs Stratum set for the
// organization, each limit with what it has now, and its state. Nothing
// here changes the plan: it is fixed from outside the organization.

import { useEffect, useState } from 'react'
import { formatCost, formatTokens, nf } from '../../lib/format'
import { L, tr, M, LANGUAGE_NAMES, currentLocale } from '../../lib/i18n.js'

const STATUS = tr({
  active:    { text: M('Activa'), cls: 'text-ok' },
  suspended: { text: M('Suspendida'), cls: 'text-err' },
})

// In the order people think of them; units as the console shows them elsewhere.
const ROWS = tr([
  { key: 'people',             label: M('Personas activas'),   fmt: v => nf(v), hint: M('Con acceso a la consola o a las aplicaciones.') },
  { key: 'agents',             label: M('Agentes activos'),    fmt: v => nf(v) },
  { key: 'teams',              label: M('Equipos'),            fmt: v => nf(v) },
  { key: 'gateways',           label: M('Gateways'),           fmt: v => nf(v), hint: M('Registrados y no dados de baja.') },
  { key: 'monthly_tokens',     label: M('Tokens este mes'),    fmt: v => formatTokens(v), hint: M('Todos los equipos juntos. Al llegar, los gateways rechazan los pedidos hasta el mes siguiente.') },
  { key: 'monthly_budget_usd', label: M('Gasto este mes'),     fmt: v => formatCost(v), hint: M('Costo estimado, todos los equipos juntos. Al llegar, los gateways rechazan los pedidos hasta el mes siguiente.') },
])

const LANGUAGES = LANGUAGE_NAMES

// The language of whoever has not chosen one (Mi cuenta, or an Admin in
// Usuarios): the console, the portal and Stratum Enterprise use it. Owner and
// Admin change it.
function Language({ org, canManage, onSaved }) {
  const [state, setState] = useState({ saving: false, error: '', ok: '' })
  async function change(e) {
    const locale = e.target.value
    setState({ saving: true, error: '', ok: '' })
    try {
      const r = await fetch('/api/org', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ locale }) })
      const body = await r.json().catch(() => ({}))
      if (!r.ok) return setState({ saving: false, error: body.message ?? L('No se pudo guardar el idioma.'), ok: '' })
      // The console follows at once when it is also this person's.
      if (body.effectiveLocale && body.effectiveLocale !== currentLocale()) return window.location.reload()
      onSaved(body.locale)
      setState({ saving: false, error: '', ok: L('Guardado. Quienes no eligieron uno lo ven desde su próximo ingreso.') })
    } catch {
      setState({ saving: false, error: L('No se pudo conectar con la consola.'), ok: '' })
    }
  }
  return (
    <section className="bg-card border border-border rounded-[10px] mt-6 px-5 py-4" data-testid="language">
      <h2 className="text-base font-semibold text-strong mb-1">{L('Idioma')}</h2>
      <p className="text-xs text-muted mb-3">
        {L('El de la consola, el portal y Stratum Enterprise para quienes no eligieron uno en Mi cuenta.')}
      </p>
      {canManage ? (
        <>
          <label htmlFor="org-locale" className="sr-only">{L('Idioma de la organización')}</label>
          <select id="org-locale" value={org.locale ?? 'es'} onChange={change} disabled={state.saving}
            className="bg-raised border border-border rounded-lg px-3 py-2 text-sm text-strong">
            {Object.entries(LANGUAGES).map(([k, v]) => <option key={k} value={k} lang={k}>{v}</option>)}
          </select>
          {state.error && <p role="alert" className="text-xs text-err mt-2">{state.error}</p>}
          {state.ok && <p role="status" className="text-xs text-ok mt-2">{state.ok}</p>}
        </>
      ) : (
        <p className="text-sm text-default">{LANGUAGES[org.locale] ?? org.locale}</p>
      )}
    </section>
  )
}

// The paid functions a plan may include (Enterprise reads them; the console
// only shows what the plan says).
const FEATURES = tr({
  portal: M('Portal de chat'),
  agent_guard: M('Guard de agentes'),
  history_audit: M('Auditoría de conversaciones'),
  compliance: M('Cumplimiento'),
  automations: M('Automatizaciones'),
})

function Meter({ have, max }) {
  const pct = max > 0 ? Math.min(100, (have / max) * 100) : 100
  const tone = have >= max ? 'bg-err' : pct >= 80 ? 'bg-warn' : 'bg-ok'
  return (
    <div className="h-1.5 w-full rounded-full bg-raised overflow-hidden" aria-hidden="true">
      <div className={`h-full ${tone}`} style={{ width: `${pct}%` }} />
    </div>
  )
}

export default function OrganizationPage() {
  const [org, setOrg] = useState(null)
  const [error, setError] = useState('')
  const [canManage, setCanManage] = useState(false)

  useEffect(() => {
    fetch('/api/session').then(r => (r.ok ? r.json() : null))
      .then(s => setCanManage(Boolean(s?.permissions?.['org.manage']))).catch(() => {})
    fetch('/api/org').then(async r => {
      const body = await r.json().catch(() => ({}))
      if (!r.ok) setError(body.message ?? L('No se pudo cargar la organización.'))
      else setOrg(body)
    }).catch(() => setError(L('No se pudo conectar con la consola.')))
  }, [])

  return (
    <div className="px-4 py-6 md:px-10 md:py-8 max-w-screen-md">
      <h1 className="text-[26px] font-semibold text-strong tracking-tight">{L('Mi organización')}</h1>
      {error && <p className="text-sm text-err bg-err-light rounded-lg px-4 py-3 mt-4">{error}</p>}
      {!org && !error && <p className="text-sm text-muted mt-4">{L('Cargando…')}</p>}
      {org && (
        <>
          <p className="text-sm text-muted mt-1">
            {org.name} · <span className={`font-semibold ${STATUS[org.status]?.cls ?? ''}`}>{STATUS[org.status]?.text ?? org.status}</span>
          </p>

          <section className="bg-card border border-border rounded-[10px] mt-6" data-testid="plan">
            <div className="px-5 pt-5 pb-3 flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-base font-semibold text-strong">
                {org.plan ? L('Plan {plan}', { plan: org.plan }) : L('Tu plan')}
              </h2>
              <p className="text-xs text-muted">{L('Lo fija quien administra Stratum. Para cambiarlo, pídeselo.')}</p>
            </div>
            <ul className="divide-y divide-border">
              {ROWS.map(r => {
                const max = org.limits[r.key]
                const have = org.counts[r.key] ?? 0
                return (
                  <li key={r.key} className="px-5 py-3.5" data-testid={`limit-${r.key}`}>
                    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                      <span className="text-sm font-medium text-strong">{r.label}</span>
                      <span className="text-sm tabular-nums text-default">
                        {max == null
                          ? <>{r.fmt(have)} <span className="text-subtle">{L('· sin límite')}</span></>
                          : <>{r.fmt(have)} <span className="text-muted">{L('de {max}', { max: r.fmt(max) })}</span></>}
                      </span>
                    </div>
                    {max != null && <div className="mt-2"><Meter have={have} max={max} /></div>}
                    {max != null && have >= max && ['people', 'agents', 'teams', 'gateways'].includes(r.key) && (
                      <p className="text-xs text-err mt-1.5">{L('Llegaste al límite: no se pueden agregar más. Lo que ya existe sigue igual.')}</p>
                    )}
                    {r.hint && <p className="text-xs text-subtle mt-1">{r.hint}</p>}
                  </li>
                )
              })}
              <li className="px-5 py-3.5" data-testid="limit-retention_days">
                <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                  <span className="text-sm font-medium text-strong">{L('Requests guardados')}</span>
                  <span className="text-sm text-default">
                    {org.limits.retention_days == null
                      ? <span className="text-subtle">{L('sin límite')}</span>
                      : <>{L('{n} días', { n: nf(org.limits.retention_days) })}</>}
                  </span>
                </div>
                <p className="text-xs text-subtle mt-1">
                  {org.limits.retention_days == null
                    ? L('Los Requests se guardan sin fecha de borrado.')
                    : L('Los más viejos se borran una vez por día. El consumo por mes se conserva.')}
                </p>
              </li>
              {org.limits.portal_seats != null && (
                <li className="px-5 py-3.5" data-testid="limit-portal_seats">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                    <span className="text-sm font-medium text-strong">{L('Asientos del portal')}</span>
                    <span className="text-sm text-default">{L('{portal_seats} personas por mes', { portal_seats: nf(org.limits.portal_seats) })}</span>
                  </div>
                  <p className="text-xs text-subtle mt-1">{L('Quienes usan el portal en un mes. El portal muestra cuántos van.')}</p>
                </li>
              )}
              {org.limits.automations_per_team != null && (
                <li className="px-5 py-3.5" data-testid="limit-automations_per_team">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                    <span className="text-sm font-medium text-strong">{L('Automatizaciones')}</span>
                    <span className="text-sm text-default">{L('{n} activas por equipo', { n: nf(org.limits.automations_per_team) })}</span>
                  </div>
                  <p className="text-xs text-subtle mt-1">{L('Tareas que un agente del equipo hace solo, en un horario (Stratum Enterprise).')}</p>
                </li>
              )}
            </ul>
          </section>

          <Language org={org} canManage={canManage} onSaved={locale => setOrg(o => ({ ...o, locale }))} />

          {org.features && (
            <section className="bg-card border border-border rounded-[10px] mt-6 px-5 py-4" data-testid="features">
              <h2 className="text-base font-semibold text-strong mb-2">{L('Funciones incluidas')}</h2>
              {org.features.length === 0
                ? <p className="text-sm text-muted">{L('Tu plan no incluye funciones Enterprise.')}</p>
                : (
                  <ul className="text-sm text-default list-disc pl-5 space-y-0.5">
                    {org.features.map(f => <li key={f}>{FEATURES[f] ?? f}</li>)}
                  </ul>
                )}
            </section>
          )}
        </>
      )}
    </div>
  )
}
