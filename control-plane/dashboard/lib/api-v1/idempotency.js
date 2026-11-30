/**
 * lib/api-v1/idempotency.js — Idempotency-Key on the API v1's POST and PATCH
 * (draft-ietf-httpapi-idempotency-key-header, migration 056).
 *
 * The first request with a key is run and its answer kept for 24 hours; the
 * same request with the same key gets that answer again (with
 * Idempotent-Replayed: true) and does nothing. Another request with the
 * same key is refused (422), and so is one that arrives while the first is
 * still running (409). Server errors (5xx) are not kept: the client may
 * retry with the same key.
 */
import { sha256 } from './http.js'

export const TTL_HOURS = 24
const KEY_RE = /^[\x21-\x7e]{1,255}$/

export const validKey = (k) => typeof k === 'string' && KEY_RE.test(k)

let lastSweep = 0

/**
 * Claims `key` for this request. Returns { fresh: true } when it is the
 * first, else { replay: { status, body } }, { busy: true } or
 * { mismatch: true }.
 */
export async function claim(db, { principal, key, requestHash }) {
  if (Date.now() - lastSweep > 10 * 60 * 1000) {
    lastSweep = Date.now()
    await db.query(`DELETE FROM api_idempotency WHERE created_at < now() - make_interval(hours => $1)`, [TTL_HOURS])
  }
  // An expired row is as good as none: it is replaced.
  const { rows: [mine] } = await db.query(`
    INSERT INTO api_idempotency (principal, key, request_hash) VALUES ($1, $2, $3)
    ON CONFLICT (principal, key) DO UPDATE
       SET request_hash = EXCLUDED.request_hash, status = NULL, body = NULL, created_at = now()
     WHERE api_idempotency.created_at < now() - make_interval(hours => $4)
    RETURNING 1 AS ok`, [principal, key, requestHash, TTL_HOURS])
  if (mine) return { fresh: true }
  const { rows: [row] } = await db.query(
    'SELECT request_hash, status, body FROM api_idempotency WHERE principal = $1 AND key = $2', [principal, key])
  if (!row) return { fresh: true } // swept in between: rare, and harmless to run
  if (row.request_hash !== requestHash) return { mismatch: true }
  if (row.status == null) return { busy: true }
  return { replay: { status: row.status, body: row.body } }
}

/**
 * Keeps the answer of a fresh request, without the fields named in
 * `secrets` (shown once, never stored), or lets the key go on a 5xx.
 */
export async function settle(db, { principal, key }, status, body, secrets = []) {
  if (status >= 500) {
    await db.query('DELETE FROM api_idempotency WHERE principal = $1 AND key = $2', [principal, key])
    return
  }
  let kept = body
  if (body && typeof body === 'object' && !Array.isArray(body) && secrets.length) {
    kept = { ...body }
    for (const s of secrets) if (s in kept) kept[s] = null
  }
  await db.query('UPDATE api_idempotency SET status = $3, body = $4 WHERE principal = $1 AND key = $2',
    [principal, key, status, kept === undefined ? null : JSON.stringify(kept)])
}

export const requestHashOf = (method, path, query, bodyText) =>
  sha256(`${method}\n${path}\n${query}\n${bodyText ?? ''}`)
