/**
 * lib/api-v1/http.js — the pieces of the API v1's answers
 * (docs/console/api-v1.md): problem details (RFC 9457), entity tags and
 * cursors.
 */
import { createHash } from 'node:crypto'

// Each code's type: an anchor of the documentation's table of problems.
export const PROBLEM_DOCS = 'https://github.com/getstratum/stratum/blob/main/docs/console/api-v1.md'

const TITLES = {
  400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found',
  405: 'Method Not Allowed', 409: 'Conflict', 412: 'Precondition Failed', 413: 'Content Too Large',
  415: 'Unsupported Media Type', 422: 'Unprocessable Content', 428: 'Precondition Required',
  429: 'Too Many Requests', 500: 'Internal Server Error', 502: 'Bad Gateway', 503: 'Service Unavailable',
}

// The code of a legacy answer that brought none (an alert's test that could
// not be delivered answers { ok: false, message }).
const DEFAULT_CODES = {
  400: 'bad_request', 401: 'unauthorized', 403: 'forbidden', 404: 'not_found', 409: 'conflict',
  429: 'too_many_requests', 500: 'internal_error', 502: 'delivery_failed',
}

/**
 * A problem details object. `code` is the stable, machine-readable one;
 * `error` and `message` repeat code and detail as the console's routes say
 * them, for clients written against those.
 */
export function problem(status, code, detail, extra = {}) {
  code ??= DEFAULT_CODES[status] ?? 'error'
  return {
    type: `${PROBLEM_DOCS}#${code}`,
    title: TITLES[status] ?? 'Error',
    status,
    detail: detail ?? TITLES[status] ?? code,
    code,
    error: code,
    message: detail ?? TITLES[status] ?? code,
    ...extra,
  }
}

/** A weak entity tag of a JSON value: same JSON, same tag. */
export function etagOf(value) {
  const h = createHash('sha256').update(JSON.stringify(value)).digest('base64url').slice(0, 27)
  return `W/"${h}"`
}

// If-None-Match and If-Match compare weakly (RFC 9110 §8.8.3.2): the W/
// prefix does not count.
const opaque = (tag) => tag.trim().replace(/^W\//, '')

/** Whether a list of tags (If-Match, If-None-Match) names this one, or is "*". */
export function tagMatches(header, tag) {
  if (!header) return false
  if (header.trim() === '*') return true
  const want = opaque(tag)
  return header.split(',').some(t => opaque(t) === want)
}

/** A cursor: opaque to clients, base64url JSON to us. */
export const encodeCursor = (state) => Buffer.from(JSON.stringify(state)).toString('base64url')

/** The state of a cursor, or null when it is not one of ours. */
export function decodeCursor(raw) {
  if (typeof raw !== 'string' || !/^[A-Za-z0-9_-]{1,512}$/.test(raw)) return null
  try {
    const v = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'))
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null
  } catch {
    return null
  }
}

export const sha256 = (s) => createHash('sha256').update(s).digest('hex')

/** snake_case → camelCase, for the routes that read camelCase bodies. */
export const camel = (k) => k.replace(/_([a-z0-9])/g, (_, c) => c.toUpperCase())
/** camelCase → snake_case. */
export const snake = (k) => k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)

/** The object with its top-level keys renamed by `f`. */
export const renameKeys = (obj, f) =>
  obj && typeof obj === 'object' && !Array.isArray(obj)
    ? Object.fromEntries(Object.entries(obj).map(([k, v]) => [f(k), v]))
    : obj
