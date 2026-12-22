/**
 * Authentication of gateways (data plane instances) by their sync token,
 * for the routes they call: /api/internal/sync and /api/internal/usage.
 */

import { createHash } from 'crypto'
import { gatewayVersion, RECENT_MINUTES } from './gateway-version.js'

export const hashSyncToken = (raw) => createHash('sha256').update(raw).digest('hex')

/**
 * The enabled instance whose sync token is in the Authorization header, or
 * null. `db` is anything with query(): the pool or a client.
 */
export async function authenticateInstance(db, authHeader) {
  if (!authHeader?.startsWith('Bearer ')) return null
  const raw = authHeader.slice(7)
  if (!raw) return null
  const { rows } = await db.query(
    `SELECT id, org_id, gateway_group_id, resync_version FROM data_plane_instances
      WHERE sync_token_hash = $1 AND disabled = false
      LIMIT 1`,
    [hashSyncToken(raw)])
  return rows[0] ?? null
}

/**
 * A gateway synced: when, which configuration version it got, and which
 * software version it runs (from its User-Agent; see lib/gateway-version.js).
 * Versions not seen for RECENT_MINUTES are dropped, so the list is what runs
 * now, also while the replicas of one gateway are being upgraded.
 */
export async function recordSync(db, instanceId, configVersion, userAgent, resourcesHeader = null) {
  const res = parseResources(resourcesHeader)
  await db.query(`
    UPDATE data_plane_instances
       SET last_seen_at = now(),
           last_version = $1,
           gateway_versions = CASE WHEN $3::text IS NULL THEN gateway_versions ELSE (
             SELECT COALESCE(jsonb_object_agg(k, v), '{}'::jsonb)
               FROM jsonb_each(gateway_versions || jsonb_build_object($3::text, now())) AS e(k, v)
              WHERE (v #>> '{}')::timestamptz > now() - make_interval(mins => $4)
           ) END,
           gateway_resources = (
             SELECT COALESCE(jsonb_object_agg(k, v), '{}'::jsonb)
               FROM jsonb_each(gateway_resources || CASE WHEN $5::jsonb IS NULL THEN '{}'::jsonb
                    ELSE jsonb_build_object($6::text, $5::jsonb || jsonb_build_object('at', now())) END) AS e(k, v)
              WHERE (v ->> 'at')::timestamptz > now() - make_interval(mins => $4)
           )
     WHERE id = $2`,
    [configVersion, instanceId, gatewayVersion(userAgent), RECENT_MINUTES,
     res ? JSON.stringify(res.values) : null, res?.host ?? null])
}

const RESOURCE_FIELDS = {
  cpus: 'number', limited: 'boolean', memory: 'int', capacity_rps: 'int',
  max_rps: 'int', rps: 'number', rejected: 'int', overloaded: 'int',
}

/**
 * X-Stratum-Resources (gateways 1.4, migration 076): what one replica runs
 * on and is taking, as `host=…;cpus=0.5;…`. Unknown keys and bad values are
 * left out; null when there is nothing usable.
 */
export function parseResources(header) {
  if (typeof header !== 'string' || !header || header.length > 1024) return null
  let host = '?'
  const values = {}
  for (const part of header.split(';')) {
    const [k, v] = part.split('=', 2).map(x => x?.trim())
    if (!k || v == null) continue
    if (k === 'host') {
      if (/^[A-Za-z0-9._-]{1,128}$/.test(v)) host = v
      continue
    }
    const kind = RESOURCE_FIELDS[k]
    if (kind === 'boolean') {
      if (v === 'true' || v === 'false') values[k] = v === 'true'
    } else if (kind) {
      const n = Number(v)
      if (Number.isFinite(n) && n >= 0 && n < 1e15 && (kind === 'number' || Number.isInteger(n))) values[k] = n
    }
  }
  return Object.keys(values).length ? { host, values } : null
}
