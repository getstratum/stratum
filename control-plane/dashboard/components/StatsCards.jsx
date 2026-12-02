import { formatCost, formatTokens, nf } from '../lib/format'
import { co2 } from '../lib/impacts/format'
import { L } from '../lib/i18n.js'

function StatCard({ label, value, sub }) {
  return (
    <div className="bg-card rounded-[10px] border border-border p-[18px] flex flex-col gap-1.5">
      <span className="text-[13px] text-muted">{label}</span>
      <span className="text-[26px] font-semibold text-strong tabular">{value}</span>
      {sub && <span className="text-xs text-muted">{sub}</span>}
    </div>
  )
}

export default function StatsCards({ stats }) {
  const tokens = parseInt(stats.total_tokens  ?? 0)
  const cost   = parseFloat(stats.total_cost  ?? 0)
  const reqs   = parseInt(stats.total_requests ?? 0)
  const teams  = parseInt(stats.active_teams   ?? 0)
  const gwpMin = stats.gwp_g_min == null ? null : parseFloat(stats.gwp_g_min)
  const gwpMax = stats.gwp_g_max == null ? null : parseFloat(stats.gwp_g_max)
  const missing = parseInt(stats.impact_missing ?? 0)

  return (
    <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
      <StatCard label={L('Requests')}        value={nf(reqs)} sub={L('en el período')} />
      <StatCard label={L('Tokens')}          value={formatTokens(tokens)}   sub={L('entrada + salida')} />
      <StatCard label={L('Costo estimado')}  value={formatCost(cost)}       sub={L('según los precios de cada modelo')} />
      <StatCard label={L('Equipos activos')} value={nf(teams)}          sub={L('con requests')} />
      <StatCard label={L('Emisiones estimadas')}
        value={gwpMin == null ? L('Sin dato') : `${co2((gwpMin + gwpMax) / 2)} CO2e`}
        sub={gwpMin == null ? L('ningún modelo con estimación') : L('entre {min} y {max}', { min: co2(gwpMin), max: co2(gwpMax) }) + (missing ? L(' · {missing} sin dato', { missing: nf(missing) }) : '')} />
    </div>
  )
}
