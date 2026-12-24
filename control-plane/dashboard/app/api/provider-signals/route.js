/**
 * Provider signals (lib/provider-signals.js, migration 078, ADR-0033):
 * Proveedores → Señales.
 *
 * GET    /api/provider-signals → { signals: [...], latency_signals } the ones in force and the last 50 that ended;
 *        the gateways' own by latency (migration 079) too, and whether the organization has them on
 * POST   /api/provider-signals { provider_config_id, model?, state, reason, minutes | until } → the new one
 * DELETE /api/provider-signals?id=<uuid> → ends one set in the console now (the row stays, as the record)
 */
export const dynamic = 'force-dynamic'
import { route, json, readJson, badRequest, notFound, isUuid } from '../../../lib/route.js'
import { audit } from '../../../lib/audit.js'
import { SIGNAL_COLUMNS, parseSignal, signalConfig, assertRoom } from '../../../lib/provider-signals.js'
import { L } from '../../../lib/i18n.js'

export const GET = route('providers.read', async (req, { db, session }) => {
  const { rows } = await db.query(
    `(SELECT ${SIGNAL_COLUMNS} FROM provider_signals s JOIN provider_configs pc ON pc.id = s.provider_config_id
       WHERE s.org_id = $1 AND s.ended_at IS NULL AND s.until > now() ORDER BY s.until)
     UNION ALL
     (SELECT ${SIGNAL_COLUMNS} FROM provider_signals s JOIN provider_configs pc ON pc.id = s.provider_config_id
       WHERE s.org_id = $1 AND (s.ended_at IS NOT NULL OR s.until <= now()) ORDER BY s.starts_at DESC LIMIT 50)`,
    [session.orgId])
  const { rows: [org] } = await db.query('SELECT latency_signals FROM organizations WHERE id = $1', [session.orgId])
  return json({ signals: rows, latency_signals: org?.latency_signals !== false })
})

export const POST = route('providers.manage', async (req, { db, session }) => {
  const s = parseSignal(await readJson(req))
  const pc = await signalConfig(db, session.orgId, s.config)
  await assertRoom(db, session.orgId)
  const { rows: [{ id }] } = await db.query(
    `INSERT INTO provider_signals (org_id, provider_config_id, model, state, reason, until, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
    [session.orgId, pc.id, s.model, s.state, s.reason, s.until, session.email])
  const { rows: [row] } = await db.query(
    `SELECT ${SIGNAL_COLUMNS} FROM provider_signals s JOIN provider_configs pc ON pc.id = s.provider_config_id WHERE s.id = $1`, [id])
  await audit(db, { req, session, action: 'provider_signal.create', targetType: 'provider_config', targetId: pc.id,
    details: { signal: id, provider: pc.provider, displayName: pc.display_name, model: s.model, state: s.state, reason: s.reason, until: s.until.toISOString() } })
  return json(row, 201)
})

export const DELETE = route('providers.manage', async (req, { db, session }) => {
  const id = req.nextUrl.searchParams.get('id')
  if (!isUuid(id)) throw badRequest(L('id inválido.'))
  const { rows: [row] } = await db.query(
    `UPDATE provider_signals SET ended_at = now(), ended_by = $3
      WHERE id = $1 AND org_id = $2 AND ended_at IS NULL AND until > now() AND source = 'manual'
      RETURNING provider_config_id, state, model`, [id, session.orgId, session.email])
  if (!row) throw notFound(L('No hay una señal activa con ese id.'))
  await audit(db, { req, session, action: 'provider_signal.end', targetType: 'provider_config', targetId: row.provider_config_id,
    details: { signal: id, state: row.state, model: row.model } })
  return json({ ok: true })
})
