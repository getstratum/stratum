/**
 * What the replicas of one gateway run on and are taking (migration 076,
 * gateways 1.4), summed up for Gateways: they share a registration, so the
 * console sees them through what each says with its syncs.
 */

// Below this many CPUs per replica the gateway is short of CPU for its own
// time to stay under target (p99 3 ms) with any traffic; the production
// chart asks for at least this much (gateway.minCpu).
export const MIN_CPUS = 0.25

// Above this share of its capacity a gateway is near the point where its
// own time grows; Gateways says so, and the PrometheusRule warns.
export const BUSY_SHARE = 0.7

/** null when no replica has said, else the sum and the weakest replica. */
export function summarizeResources(replicas) {
  const list = Object.values(replicas ?? {}).filter(r => r && typeof r === 'object')
  if (!list.length) return null
  const sum = k => list.reduce((n, r) => n + (Number(r[k]) || 0), 0)
  const cpus = list.map(r => Number(r.cpus) || 0)
  const memory = list.map(r => Number(r.memory) || 0).filter(Boolean)
  const capacity = sum('capacity_rps')
  const rps = Math.round(sum('rps') * 10) / 10
  const turnedAway = sum('rejected') + sum('overloaded')
  const minCpus = Math.min(...cpus)
  const state = turnedAway > 0 ? 'turning_away'
    : minCpus > 0 && minCpus < MIN_CPUS ? 'under_minimum'
    : capacity > 0 && rps > capacity * BUSY_SHARE ? 'busy'
    : 'ok'
  return {
    replicas: list.length,
    cpus_min: minCpus,
    cpus_total: Math.round(cpus.reduce((a, b) => a + b, 0) * 1000) / 1000,
    limited: list.every(r => r.limited === true),
    memory_min: memory.length ? Math.min(...memory) : null,
    capacity_rps: capacity,
    max_rps: sum('max_rps') || null,
    rps,
    turned_away: turnedAway,
    state,
  }
}
