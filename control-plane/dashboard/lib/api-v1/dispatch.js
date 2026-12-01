/**
 * lib/api-v1/dispatch.js — runs a request to /api/v1 (docs/console/api-v1.md).
 *
 * In order: rate limit (per credential), the operation (404, 405), the
 * query and body, If-Match, Idempotency-Key, the console route that does it
 * (lib/api-v1/routes.js), and the answer: problem details for errors,
 * { data, next_cursor } for collections, ETag and If-None-Match for reads.
 *
 * Authentication and permissions are the console route's own (lib/route.js):
 * a service token with the scope, or a console session with the role.
 */
import { NextRequest, NextResponse } from 'next/server'
import { getDb } from '../db.js'
import { COOKIE } from '../session-cookie.js'
import { clientIp } from '../audit.js'
import { VIA_API_V1 } from '../route.js'
import { bearerToken } from '../service-tokens.js'
import { isAccessToken, verifyAccessToken } from '../machine-clients.js'
import { match, byId, OPERATIONS } from './routes.js'
import { problem, etagOf, tagMatches, encodeCursor, decodeCursor, sha256, camel, renameKeys } from './http.js'
import { take } from './rate-limit.js'
import { claim, settle, validKey, requestHashOf } from './idempotency.js'

export const PREFIX = '/api/v1'
export const DEFAULT_LIMIT = 50
export const MAX_LIMIT = 200
const MAX_BODY = 1024 * 1024

const JSON_TYPE = 'application/json'
const PROBLEM_TYPE = 'application/problem+json'

class Problem extends Error {
  constructor(status, code, detail, headers = {}) {
    super(detail)
    this.status = status
    this.code = code
    this.headers = headers
  }
}

function send(status, body, headers = {}, type = JSON_TYPE) {
  const h = new Headers(headers)
  // RFC 9110 §11.6.1: a 401 says how to authenticate.
  if (status === 401) h.set('WWW-Authenticate', 'Bearer realm="stratum"')
  if (body === undefined || status === 204 || status === 304) return new NextResponse(null, { status, headers: h })
  h.set('content-type', type)
  return new NextResponse(JSON.stringify(body), { status, headers: h })
}

const sendProblem = (status, code, detail, headers = {}, extra = {}) =>
  send(status, problem(status, code, detail, extra), headers, PROBLEM_TYPE)

/**
 * Who is asking, for the rate limit and idempotency keys: never the
 * credential itself. A machine client is one, whatever access token it
 * brings (it gets a new one every 15 minutes); only a valid one counts as
 * it, so nobody spends another client's limit.
 */
async function principalOf(req) {
  const bearer = bearerToken(req)
  if (bearer && isAccessToken(bearer)) {
    const claims = await verifyAccessToken(getDb(), bearer)
    return claims ? `client:${claims.client_id}` : `token:${sha256(bearer)}`
  }
  if (bearer) return `token:${sha256(bearer)}`
  const cookie = req.cookies?.get(COOKIE)?.value
  if (cookie) return `session:${sha256(cookie)}`
  // The address as the audit log reads it: STRATUM_TRUSTED_PROXY_HOPS.
  return `address:${clientIp(req) ?? 'unknown'}`
}

/** Runs the console route of `op` and reads its JSON answer. */
async function runLegacy(req, op, { params, query, body }) {
  const [mod, method] = op.run
  // Path parameters, or ?id= for the routes that take it there.
  const legacyParams = {}
  for (const [k, v] of Object.entries(params)) {
    if (op.query?.[k]) query.set(op.query[k], v)
    else legacyParams[op.params?.[k] ?? k] = v
  }
  const url = new URL(req.url)
  url.search = query.toString()
  const headers = new Headers(req.headers)
  for (const h of ['content-length', 'if-match', 'if-none-match', 'idempotency-key']) headers.delete(h)
  let text
  if (body !== undefined) {
    text = JSON.stringify(body)
    headers.set('content-type', JSON_TYPE)
  } else {
    headers.delete('content-type')
  }
  const inner = new NextRequest(url, { method, headers, body: text })
  VIA_API_V1.add(inner)
  const res = await mod[method](inner, { params: Promise.resolve(legacyParams) })
  const raw = await res.text()
  let json
  try {
    json = raw ? JSON.parse(raw) : undefined
  } catch {
    json = undefined
  }
  return { status: res.status, body: json, raw, type: res.headers.get('content-type'), retryAfter: res.headers.get('retry-after') }
}

const legacyProblem = ({ status, body }) => {
  const b = body && typeof body === 'object' ? body : {}
  return new Problem(status, typeof b.error === 'string' ? b.error : undefined, typeof b.message === 'string' ? b.message : undefined)
}

/** A collection's whole list, as its operation shapes it: { data, extra }. */
async function readList(req, op, query, params = {}) {
  const r = await runLegacy(req, op, { params, query })
  if (r.status >= 400) throw legacyProblem(r)
  const shaped = op.out ? op.out(r.body) : r.body
  if (!op.list.key) return { data: shaped, extra: {} }
  const { [op.list.key]: data, ...rest } = shaped
  for (const d of op.list.drop ?? []) delete rest[d]
  return { data, extra: rest }
}

const forEtag = (op, obj) => {
  if (!op.volatile?.length || !obj || typeof obj !== 'object') return obj
  const copy = { ...obj }
  for (const k of op.volatile) delete copy[k]
  return copy
}

/** The object an item operation reads, or a 404 problem. */
async function readItem(req, op, params) {
  const listOp = byId.get(op.item)
  const { data } = await readList(req, listOp, new URLSearchParams())
  const key = op.key ?? 'id'
  const found = data.find((x) => String(x?.[key]) === params[key])
  if (!found) throw new Problem(404, 'not_found', 'Not found.')
  return found
}

function pageParams(url) {
  const sp = url.searchParams
  let limit = DEFAULT_LIMIT
  if (sp.has('limit')) {
    const raw = sp.get('limit')
    limit = /^\d{1,4}$/.test(raw) ? Number(raw) : NaN
    if (!(limit >= 1 && limit <= MAX_LIMIT)) throw new Problem(400, 'invalid_limit', `limit is a whole number from 1 to ${MAX_LIMIT}.`)
  }
  let cursor = null
  if (sp.has('cursor')) {
    cursor = decodeCursor(sp.get('cursor'))
    if (!cursor) throw new Problem(400, 'invalid_cursor', 'The cursor is not one this API gave.')
  }
  return { limit, cursor }
}

/** The legacy query: the client's filters, without the API's own parameters. */
function filtersOf(url) {
  const q = new URLSearchParams(url.search)
  for (const k of ['cursor', 'limit', 'before', 'before_at', 'before_id']) q.delete(k)
  return q
}

async function runList(req, op, url, params = {}) {
  const { limit, cursor } = pageParams(url)
  const query = filtersOf(url)
  const page = op.list.page ?? 'memory'
  if (page === 'memory') {
    const offset = cursor ? cursor.o : 0
    if (!Number.isInteger(offset) || offset < 0) throw new Problem(400, 'invalid_cursor', 'The cursor is not one this API gave.')
    const { data, extra } = await readList(req, op, query, params)
    const slice = data.slice(offset, offset + limit)
    const next = offset + limit < data.length ? encodeCursor({ o: offset + limit }) : null
    return { ...extra, data: slice, next_cursor: next }
  }
  query.set('limit', String(limit))
  // The route's own cursor: it takes `before` and says `next`.
  if (page === 'before') {
    if (cursor) {
      if (typeof cursor.b !== 'string') throw new Problem(400, 'invalid_cursor', 'The cursor is not one this API gave.')
      query.set('before', cursor.b)
    }
    const { data, extra } = await readList(req, op, query, params)
    const { next, ...rest } = extra
    return { ...rest, data, next_cursor: next ? encodeCursor({ b: next }) : null }
  }
  // page === 'logs': the time (to the microsecond) and id of the last row.
  query.set('cursor', '1')
  if (cursor) {
    if (typeof cursor.t !== 'string' || typeof cursor.i !== 'string') throw new Problem(400, 'invalid_cursor', 'The cursor is not one this API gave.')
    query.set('before_at', cursor.t)
    query.set('before_id', cursor.i)
  }
  const { data, extra } = await readList(req, op, query)
  const last = data[data.length - 1]
  const next = data.length === limit && last ? encodeCursor({ t: last.cursor_at, i: last.id }) : null
  return { ...extra, data: data.map(({ cursor_at, ...row }) => row), next_cursor: next }
}

async function readBody(req, op) {
  if (!['POST', 'PUT', 'PATCH'].includes(req.method)) return { text: '', json: undefined }
  const text = await req.text()
  if (text.length > MAX_BODY) throw new Problem(413, 'body_too_large', 'The body is larger than 1 MiB.')
  if (!text.trim()) return { text, json: undefined }
  const type = req.headers.get('content-type') ?? ''
  if (type && !/^application\/([\w.+-]+\+)?json\b/i.test(type)) {
    throw new Problem(415, 'unsupported_media_type', 'Send the body as application/json.')
  }
  try {
    return { text, json: JSON.parse(text) }
  } catch {
    throw new Problem(400, 'invalid_json', 'The body is not valid JSON.')
  }
}

function legacyBody(op, json) {
  if (op.body) return op.body(json)
  if (json === undefined) return op.run[1] === 'GET' || op.run[1] === 'DELETE' ? undefined : (op.force ? { ...op.force } : {})
  const b = op.camel ? renameKeys(json, camel) : json
  // What the operation takes that the console's route takes more widely
  // (createWebhookDestination: not a signed webhook).
  const refused = op.check?.(b)
  if (refused) throw new Problem(400, 'bad_request', refused)
  // What the operation sets whatever the body says (createWebhook: a
  // signed webhook, never another destination).
  return op.force && b && typeof b === 'object' && !Array.isArray(b) ? { ...b, ...op.force } : b
}

// Where a created object can be read: POST /teams → /teams/{id}.
const ITEM_OF = new Map(OPERATIONS.filter((o) => o.item).map((o) => [byId.get(o.item).path, o]))

async function perform(req, url, op, params, headers) {
  if (op.list) return { status: 200, body: await runList(req, op, url, params) }
  if (op.item) return { status: 200, body: await readItem(req, op, params), etagOp: op }

  const { text, json } = await readBody(req, op)
  const query = filtersOf(url)

  // If-Match: the object as GET returns it must still be the one the client read.
  const ifMatch = req.headers.get('if-match')
  if (ifMatch && op.ifMatch) {
    const reader = byId.get(op.ifMatch)
    let current = null
    try {
      current = await readItem(req, reader, params)
    } catch (err) {
      if (!(err instanceof Problem && err.status === 404)) throw err
    }
    if (current && !tagMatches(ifMatch, etagOf(forEtag(reader, current)))) {
      throw new Problem(412, 'precondition_failed', 'The object changed since it was read: read it again.')
    }
  }

  // Idempotency-Key on POST and PATCH.
  const key = req.headers.get('idempotency-key')
  let idem = null
  if (key != null && ['POST', 'PATCH'].includes(req.method)) {
    if (!validKey(key)) throw new Problem(400, 'invalid_idempotency_key', 'Idempotency-Key is 1 to 255 visible ASCII characters.')
    idem = { principal: await principalOf(req), key }
    const got = await claim(getDb(), { ...idem, requestHash: requestHashOf(req.method, url.pathname, query.toString(), text) })
    if (got.mismatch) throw new Problem(422, 'idempotency_key_reused', 'This Idempotency-Key was used for another request.')
    if (got.busy) throw new Problem(409, 'idempotency_key_in_use', 'A request with this Idempotency-Key is still running.')
    if (got.replay) {
      headers['Idempotent-Replayed'] = 'true'
      return got.replay
    }
  }

  let out
  try {
    const r = await runLegacy(req, op, { params, query, body: legacyBody(op, json) })
    if (r.status >= 400) {
      const p = legacyProblem(r)
      if (r.retryAfter) headers['Retry-After'] = r.retryAfter
      out = { status: r.status, body: problem(p.status, p.code, p.message) }
    } else if (op.noContent) {
      out = { status: 204 }
    } else if (op.raw) {
      // Not JSON (the Prometheus text format): as the route wrote it.
      out = { status: r.status, raw: r.raw, type: r.type }
    } else {
      out = { status: r.status, body: op.out ? op.out(r.body) : r.body }
      // Where it is read: its collection's item, or `readAt`'s when it is
      // made elsewhere (POST /webhook-destinations → /webhooks/{id}).
      const at = op.readAt ?? op.path
      const reader = r.status === 201 && ITEM_OF.get(at)
      const id = reader && out.body?.[reader.key ?? 'id']
      if (id != null) headers.Location = `${PREFIX}${at}/${encodeURIComponent(id)}`
    }
  } catch (err) {
    if (idem) await settle(getDb(), idem, 500).catch(() => {})
    throw err
  }
  if (idem) await settle(getDb(), idem, out.status, out.body ?? null, op.secrets)
  return out
}

/** The handler of app/api/v1/[...path]/route.js, for every method. */
export async function dispatch(req) {
  const url = new URL(req.url)
  const path = url.pathname.slice(PREFIX.length) || '/'
  const principal = await principalOf(req)
  const limited = await take(principal)
  const headers = { ...limited.headers }
  try {
    if (!limited.ok) {
      return sendProblem(429, 'rate_limited', `Too many requests: try again in ${limited.retryAfter} s.`,
        { ...headers, 'Retry-After': String(limited.retryAfter) })
    }
    const m = match(req.method === 'HEAD' ? 'GET' : req.method, path)
    if (!m) return sendProblem(404, 'not_found', 'There is no such operation in the API v1.', headers)
    if (m.allowed) return sendProblem(405, 'method_not_allowed', `Allowed: ${m.allowed.join(', ')}.`, { ...headers, Allow: m.allowed.join(', ') })

    // Without a credential the console route would answer in the browser's
    // language: an integration gets English and what to send.
    if (!bearerToken(req) && !req.cookies?.get(COOKIE)?.value) {
      return sendProblem(401, 'unauthorized', 'Send a service token (Authorization: Bearer stsvc_...) or an OAuth access token (docs/console/api-v1.md).', headers)
    }
    const out = await perform(req, url, m.op, m.params, headers)
    // An error of the console route (or its replay) is already a problem.
    if (out.status >= 400) return send(out.status, out.body, headers, PROBLEM_TYPE)
    if (out.raw !== undefined) {
      return new NextResponse(req.method === 'HEAD' ? null : out.raw, { status: out.status, headers: { ...headers, 'content-type': out.type, 'cache-control': 'no-store' } })
    }
    if (req.method === 'GET' || req.method === 'HEAD') {
      const tag = etagOf(out.etagOp ? forEtag(out.etagOp, out.body) : out.body)
      headers.ETag = tag
      if (tagMatches(req.headers.get('if-none-match'), tag)) return send(304, undefined, headers)
      if (req.method === 'HEAD') return send(200, undefined, headers)
    }
    return send(out.status, out.body, headers)
  } catch (err) {
    if (err instanceof Problem) return sendProblem(err.status, err.code, err.message, { ...headers, ...err.headers })
    console.error('[api/v1]', err)
    return sendProblem(500, 'internal_error', 'Internal error.', headers)
  }
}
