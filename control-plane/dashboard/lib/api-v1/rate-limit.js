/**
 * lib/api-v1/rate-limit.js — how many requests a client may send to the API
 * v1 per minute, and the fields that say so (RateLimit-Policy and RateLimit,
 * draft-ietf-httpapi-ratelimit-headers).
 *
 * A fixed window of 60 seconds per credential (or per address, without
 * one), STRATUM_API_RATE_PER_MIN requests in it (600 by default; 0 turns it
 * off). It is counted in each replica's memory: with N replicas behind a
 * balancer a client gets up to N times as much. It keeps a runaway script
 * from taking the console down; it is not a quota.
 */

const WINDOW_S = 60
const MAX_KEYS = 50_000

const windows = new Map() // key → { start, count }

export function ratePerMinute(env = process.env) {
  const raw = env.STRATUM_API_RATE_PER_MIN
  if (raw == null || raw === '') return 600
  const n = Number(raw)
  return Number.isInteger(n) && n >= 0 ? n : 600
}

function sweep(now) {
  for (const [k, w] of windows) if (now - w.start >= WINDOW_S * 1000) windows.delete(k)
}

/**
 * Counts one request of `key`. Returns { ok, headers, retryAfter }: the
 * headers go on every answer, retryAfter (seconds) when it is refused.
 */
export function take(key, { now = Date.now(), quota = ratePerMinute() } = {}) {
  if (!quota) return { ok: true, headers: {} }
  let w = windows.get(key)
  if (!w || now - w.start >= WINDOW_S * 1000) {
    if (windows.size >= MAX_KEYS) sweep(now)
    w = { start: now, count: 0 }
    windows.set(key, w)
  }
  const reset = Math.max(1, Math.ceil((w.start + WINDOW_S * 1000 - now) / 1000))
  const ok = w.count < quota
  if (ok) w.count++
  const headers = {
    'RateLimit-Policy': `"default";q=${quota};w=${WINDOW_S}`,
    'RateLimit': `"default";r=${quota - w.count};t=${reset}`,
  }
  return ok ? { ok, headers } : { ok, headers, retryAfter: reset }
}

/** For tests. */
export function resetRateLimits() {
  windows.clear()
}
