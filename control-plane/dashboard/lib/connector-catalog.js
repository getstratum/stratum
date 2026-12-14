/**
 * lib/connector-catalog.js — the connector feed read and applied
 * (ADR-0028): the catalog rows, and what installations take from it without
 * approval (texts). Plain Node, no Next.js: stratum-admin applies a feed
 * offline with it (connectors-update --file).
 */

import { parseConnectorFeed, ConnectorFeedError, MAX_FEED_BYTES, LOCALES } from './connector-feed.js'

export const DEFAULT_CONNECTOR_FEED_URL = 'https://raw.githubusercontent.com/getstratum/stratum/main/catalog/connectors.json'
const LOCK = 4723028

/** The feed URL from STRATUM_CONNECTOR_CATALOG_URL, or null when turned off. */
export function connectorFeedUrl(env = process.env) {
  const v = (env.STRATUM_CONNECTOR_CATALOG_URL ?? '').trim()
  if (v.toLowerCase() === 'off') return null
  return v || DEFAULT_CONNECTOR_FEED_URL
}

// ── The feed ─────────────────────────────────────────────────────────────

/**
 * Applies a parsed feed: the catalog rows, then what installations take
 * without approval (descriptions, titles, APIs, the guide).
 */
export async function applyConnectorFeed(pool, parsed, { source }) {
  const client = typeof pool.connect === 'function' && 'totalCount' in pool ? await pool.connect() : pool
  const release = client === pool ? () => {} : () => client.release()
  try {
    await client.query('BEGIN')
    const { rows: [lock] } = await client.query('SELECT pg_try_advisory_xact_lock($1) AS ok', [LOCK])
    if (!lock.ok) {
      await client.query('ROLLBACK')
      return { applied: false, connectors: parsed.connectors.length, changed: 0 }
    }
    let changed = 0
    for (const c of parsed.connectors) {
      const { rowCount } = await client.query(
        `INSERT INTO connector_catalog AS k (id, version, definition) VALUES ($1, $2, $3)
         ON CONFLICT (id) DO UPDATE SET version = EXCLUDED.version, definition = EXCLUDED.definition, updated_at = now()
          WHERE k.definition IS DISTINCT FROM EXCLUDED.definition`,
        [c.id, c.version, JSON.stringify(c)])
      changed += rowCount
      await takeText(client, c)
    }
    await client.query(
      `UPDATE connector_catalog_state SET source = $1, feed_updated = $2, connectors = $3,
              checked_at = now(), applied_at = now(), error = NULL`,
      [source, parsed.updated, parsed.connectors.length])
    await client.query('COMMIT')
    return { applied: true, connectors: parsed.connectors.length, changed, skipped: parsed.skipped }
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    throw err
  } finally {
    release()
  }
}

// What installations take from a new definition without approval: the
// texts of each application they have (and the servers' descriptions the
// organization did not write), the guide. URLs and scopes stay as approved.
async function takeText(db, def) {
  const { rows } = await db.query(
    `SELECT c.org_id::text AS org_id, c.applied, COALESCE(o.locale, 'es') AS locale
       FROM org_connectors c JOIN organizations o ON o.id = c.org_id WHERE c.connector_id = $1`, [def.id])
  for (const r of rows) {
    const applied = r.applied
    const byName = new Map(def.apps.map(a => [a.name, a]))
    let touched = false
    const apps = applied.apps.map(a => {
      const n = byName.get(a.name)
      if (!n) return a
      const next = { ...a, title: n.title, description: n.description, apis: n.apis }
      if (JSON.stringify(next) !== JSON.stringify(a)) touched = true
      return next
    })
    if (!touched && applied.guide === def.guide && applied.name === def.name) continue
    await db.query(`UPDATE org_connectors SET applied = $3, updated_at = now() WHERE org_id = $1 AND connector_id = $2`,
      [r.org_id, def.id, JSON.stringify({ ...applied, name: def.name, guide: def.guide, apps })])
    const locale = LOCALES.includes(r.locale) ? r.locale : 'es'
    for (const a of apps) {
      await db.query(
        `UPDATE mcp_servers SET description = $4, updated_at = now()
          WHERE org_id = $1 AND connector_id = $2 AND connector_app = $3 AND NOT own_description AND description IS DISTINCT FROM $4`,
        [r.org_id, def.id, a.name, a.description[locale]])
    }
  }
}

async function recordError(db, source, message) {
  await db.query('UPDATE connector_catalog_state SET source = $1, checked_at = now(), error = $2',
    [source, String(message).slice(0, 500)]).catch(() => {})
}

/** Fetches the feed and applies it. Never throws; a failure is recorded and shown. */
export async function refreshConnectors(db, { url = connectorFeedUrl(), fetchImpl = fetch, timeoutMs = 15000 } = {}) {
  if (!url) return { ok: false, skipped: true, message: 'STRATUM_CONNECTOR_CATALOG_URL=off' }
  let u
  try { u = new URL(url) } catch { u = null }
  if (!u || u.protocol !== 'https:') {
    await recordError(db, url, 'the feed URL must be https')
    return { ok: false, message: 'the feed URL must be https' }
  }
  try {
    const res = await fetchImpl(u, { signal: AbortSignal.timeout(timeoutMs), headers: { accept: 'application/json' } })
    if (!res.ok) throw new ConnectorFeedError(`the feed answered ${res.status}`)
    const text = await res.text()
    if (Buffer.byteLength(text) > MAX_FEED_BYTES) throw new ConnectorFeedError('the feed is larger than 512 KB')
    let parsed
    try { parsed = JSON.parse(text) } catch { throw new ConnectorFeedError('the feed is not valid JSON') }
    return { ok: true, ...await applyConnectorFeed(db, parseConnectorFeed(parsed), { source: url }) }
  } catch (err) {
    const message = err instanceof ConnectorFeedError ? err.message
      : err?.name === 'TimeoutError' ? 'the feed did not answer in time' : `could not read the feed: ${err?.message ?? err}`
    await recordError(db, url, message)
    return { ok: false, message }
  }
}
