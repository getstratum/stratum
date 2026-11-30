/**
 * lib/api-v1/rate-limit.js — how many requests a client may send to the API
 * v1 per minute, and the fields that say so (RateLimit-Policy and RateLimit,
 * draft-ietf-httpapi-ratelimit-headers).
 *
 * Windows of 60 seconds on the clock, per credential (or per address,
 * without one), STRATUM_API_RATE_PER_MIN requests in each (600 by default;
 * 0 turns it off). With Valkey (lib/valkey.js) the console's replicas count
 * together; without it, or while it does not answer, each replica counts on
 * its own: a client may then get up to N times as much from N replicas.
 * It keeps a runaway script from taking the console down; it is not a quota.
 */
import { createHash } from 'node:crypto'
import { valkey } from '../valkey.js'

export const WINDOW_S = 60
const MAX_KEYS = 50_000

const windows = new Map() // key → { index, count }

export function ratePerMinute(env = process.env) {
  const raw = env.STRATUM_API_RATE_PER_MIN
  if (raw == null || raw === '') return 600
  const n = Number(raw)
  return Number.isInteger(n) && n >= 0 ? n : 600
}

/** This replica's count of `key` in the window `index`, after this request. */
function countHere(key, index) {
  let w = windows.get(key)
  if (!w || w.index !== index) {
    if (windows.size >= MAX_KEYS) for (const [k, x] of windows) if (x.index !== index) windows.delete(k)
    w = { index, count: 0 }
    windows.set(key, w)
  }
  return ++w.count
}

let warnedAt = 0

/** The count of every replica together, or null when Valkey is not there. */
async function countShared(store, key, index) {
  if (!store) return null
  const k = store.key('api', 'rate', createHash('sha256').update(key).digest('hex').slice(0, 32), index)
  try {
    const [count, expired] = await store.run([['INCR', k], ['EXPIRE', k, WINDOW_S * 2]])
    if (count instanceof Error) throw count
    if (expired instanceof Error) throw expired
    return count
  } catch (err) {
    if (Date.now() - warnedAt > 60_000) {
      warnedAt = Date.now()
      console.warn(`[api/v1] rate limit counted per replica: ${err.message}`)
    }
    return null
  }
}

/**
 * Counts one request of `key`. Returns { ok, headers, retryAfter }: the
 * headers go on every answer, retryAfter (seconds) when it is refused.
 * Over the quota, a request is still counted: a client that keeps going
 * does not get through at the end of someone else's window.
 */
export async function take(key, { now = Date.now(), quota = ratePerMinute(), store = valkey() } = {}) {
  if (!quota) return { ok: true, headers: {} }
  const index = Math.floor(now / (WINDOW_S * 1000))
  const count = (await countShared(store, key, index)) ?? countHere(key, index)
  const reset = Math.max(1, Math.ceil(((index + 1) * WINDOW_S * 1000 - now) / 1000))
  const ok = count <= quota
  const headers = {
    'RateLimit-Policy': `"default";q=${quota};w=${WINDOW_S}`,
    'RateLimit': `"default";r=${Math.max(0, quota - count)};t=${reset}`,
  }
  return ok ? { ok, headers } : { ok, headers, retryAfter: reset }
}

/** For tests. */
export function resetRateLimits() {
  windows.clear()
}
