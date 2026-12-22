/**
 * Data plane instances (gateways) of the session's organization.
 *
 * POST   /api/internal/instances         — register one; returns its sync token once
 * GET    /api/internal/instances         — list them, with the versions they run
 * PATCH  /api/internal/instances?id=...  { action: 'rotate-token' } — new sync token, shown once
 *                                        { action: 'move', gateway_group_id } — to another group (ADR-0030)
 * DELETE /api/internal/instances?id=...  — disable one (its token stops working)
 *
 * Console session routes (lib/route.js). The sync token is generated here and
 * only its SHA-256 is stored.
 */

import { createHash, randomBytes } from 'crypto'
import { route, readJson, json, badRequest, notFound } from '@/lib/route'
import { audit } from '@/lib/audit'
import { withRoom } from '@/lib/org-limits'
import { RECENT_MINUTES } from '@/lib/gateway-version'
import { summarizeResources } from '@/lib/gateway-resources'
import { syncIntervalS } from '@/lib/sync-interval'
import { readGroup } from '@/lib/gateway-groups'
import { L } from '../../../../lib/i18n.js'

export const dynamic = 'force-dynamic'

export const POST = route('gateways.manage', async (req, { session, db }) => {
  const body = await readJson(req)
  const name = body.label ?? body.name // 'label' and 'name' are both accepted
  if (typeof name !== 'string' || !name.trim()) throw badRequest(L('label (o name) es obligatorio.'))

  const rawToken   = `dp_sync_${randomBytes(32).toString('hex')}`
  const tokenHash  = createHash('sha256').update(rawToken).digest('hex')
  const instanceId = `dp_${randomBytes(16).toString('hex')}`
  // Its group (ADR-0030); General when none is said.
  const group = await readGroup(db, session.orgId, body.gateway_group_id)

  // The plan may cap the organization's gateways (ADR-0020).
  await withRoom(db, session.orgId, 'gateways', async (tx) => {
    await tx.query(
      `INSERT INTO data_plane_instances (id, org_id, name, sync_token_hash, gateway_group_id) VALUES ($1, $2, $3, $4, $5)`,
      [instanceId, session.orgId, name.trim().slice(0, 255), tokenHash, group])
  })
  await audit(db, { req, session, action: 'gateway.register', targetType: 'gateway', targetId: instanceId, details: { name: name.trim(), ...(group ? { gatewayGroupId: group } : {}) } })

  return json({
    id:         instanceId,
    sync_token: rawToken,
    warning:    'Store this token securely. It will NOT be shown again.',
    name:       name.trim(),
    gateway_group_id: group,
  }, 201)
})

export const GET = route('gateways.read', async (req, { session, db }) => {
  const [{ rows }, { rows: [v] }] = await Promise.all([
    db.query(
      `SELECT i.id, i.name, i.created_at, i.last_seen_at, i.last_version, i.disabled,
              i.gateway_group_id, g.name AS gateway_group_name,
              EXTRACT(EPOCH FROM (now() - last_seen_at))::INT AS seconds_since_sync,
              EXTRACT(EPOCH FROM (now() - last_usage_at))::INT AS seconds_since_usage,
              -- Software versions seen in a sync lately: more than one while
              -- the replicas are being upgraded (lib/gateway-version.js).
              ARRAY(SELECT k FROM jsonb_each_text(gateway_versions) AS e(k, v)
                     WHERE v::timestamptz > now() - make_interval(mins => $2)
                     ORDER BY k) AS versions,
              -- What each gateway itself added to its requests in the last
              -- hour (migration 075, gateways 1.4): p50 and p99, in µs.
              o.overhead_p50_us, o.overhead_p99_us, o.overhead_n,
              -- What each replica runs on and is taking (migration 076).
              i.gateway_resources,
              CASE
                WHEN disabled                                     THEN 'disabled'
                WHEN last_seen_at IS NULL                         THEN 'never'
                WHEN last_seen_at > now() - INTERVAL '2 minutes'  THEN 'online'
                WHEN last_seen_at > now() - INTERVAL '10 minutes' THEN 'stale'
                ELSE 'offline'
              END AS status
         FROM data_plane_instances i
         LEFT JOIN gateway_groups g ON g.id = i.gateway_group_id
         LEFT JOIN LATERAL (
           SELECT round(percentile_cont(0.5) WITHIN GROUP (ORDER BY r.overhead_us))::int  AS overhead_p50_us,
                  round(percentile_cont(0.99) WITHIN GROUP (ORDER BY r.overhead_us))::int AS overhead_p99_us,
                  count(*)::int AS overhead_n
             FROM request_logs r
            WHERE r.org_id = $1 AND r.instance_id = i.id
              AND r.created_at > now() - INTERVAL '1 hour' AND r.overhead_us IS NOT NULL
         ) o ON true
        WHERE i.org_id = $1
        ORDER BY i.disabled, i.created_at DESC`,
      [session.orgId, RECENT_MINUTES]),
    db.query('SELECT stratum_sync_version($1)::bigint AS v', [session.orgId]),
  ])
  // current_version: the configuration version gateways should be on.
  // sync_interval_s: how often they ask for it.
  return json({
    instances: rows.map(({ gateway_resources: replicas, ...r }) => ({ ...r, resources: summarizeResources(replicas) })),
    current_version: Number(v.v), sync_interval_s: syncIntervalS(),
  })
})

export const PATCH = route('gateways.manage', async (req, { session, db }) => {
  const instanceId = new URL(req.url).searchParams.get('id')
  if (!instanceId) throw badRequest(L('id es obligatorio.'))
  const body = await readJson(req)
  const { action } = body
  if (action === 'move') {
    // Its next sync is built from scratch (resync_version, migration 071):
    // the old group's keys and credentials leave it at once.
    const group = await readGroup(db, session.orgId, body.gateway_group_id)
    const { rows } = await db.query(
      `UPDATE data_plane_instances
          SET gateway_group_id = $3, resync_version = nextval('stratum_version_seq')
        WHERE id = $1 AND org_id = $2 AND NOT disabled AND gateway_group_id IS DISTINCT FROM $3
        RETURNING id, name`,
      [instanceId, session.orgId, group])
    if (!rows[0]) {
      const { rows: [same] } = await db.query('SELECT id, name FROM data_plane_instances WHERE id = $1 AND org_id = $2 AND NOT disabled', [instanceId, session.orgId])
      if (!same) throw notFound(L('Instancia no encontrada.'))
      return json({ id: instanceId, name: same.name, gateway_group_id: group })
    }
    await audit(db, { req, session, action: 'gateway.move', targetType: 'gateway', targetId: instanceId, details: { name: rows[0].name, gatewayGroupId: group } })
    return json({ id: instanceId, name: rows[0].name, gateway_group_id: group })
  }
  if (action !== 'rotate-token') throw badRequest(L('Acción desconocida.'))
  const rawToken  = `dp_sync_${randomBytes(32).toString('hex')}`
  const tokenHash = createHash('sha256').update(rawToken).digest('hex')
  const { rows } = await db.query(
    `UPDATE data_plane_instances SET sync_token_hash = $3
      WHERE id = $1 AND org_id = $2 AND NOT disabled
      RETURNING id, name`,
    [instanceId, session.orgId, tokenHash])
  if (!rows[0]) throw notFound(L('Instancia no encontrada.'))
  await audit(db, { req, session, action: 'gateway.token.rotate', targetType: 'gateway', targetId: instanceId, details: { name: rows[0].name } })
  return json({ id: instanceId, name: rows[0].name, sync_token: rawToken, warning: 'Store this token securely. It will NOT be shown again.' })
})

export const DELETE = route('gateways.manage', async (req, { session, db }) => {
  const instanceId = new URL(req.url).searchParams.get('id')
  if (!instanceId) throw badRequest(L('id es obligatorio.'))
  const { rows } = await db.query(
    `UPDATE data_plane_instances SET disabled = true WHERE id = $1 AND org_id = $2 RETURNING id, name`,
    [instanceId, session.orgId])
  if (!rows[0]) throw notFound(L('Instancia no encontrada.'))
  await audit(db, { req, session, action: 'gateway.disable', targetType: 'gateway', targetId: instanceId, details: { name: rows[0].name } })
  return json({ disabled: instanceId })
})
