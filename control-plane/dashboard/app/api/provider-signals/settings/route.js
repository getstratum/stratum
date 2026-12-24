/**
 * The gateways' own provider signal by latency (migration 079, ADR-0033):
 * on for an organization unless it turns it off here.
 *
 * PATCH /api/provider-signals/settings { latency_signals: boolean } → { latency_signals }
 */
export const dynamic = 'force-dynamic'
import { route, json, readJson, badRequest } from '../../../../lib/route.js'
import { audit } from '../../../../lib/audit.js'
import { L } from '../../../../lib/i18n.js'

export const PATCH = route('providers.manage', async (req, { db, session }) => {
  const body = await readJson(req)
  if (typeof body?.latency_signals !== 'boolean') throw badRequest(L('latency_signals tiene que ser true o false.'))
  await db.query('UPDATE organizations SET latency_signals = $2 WHERE id = $1', [session.orgId, body.latency_signals])
  await audit(db, { req, session, action: 'provider_signal.settings', targetType: 'organization', targetId: session.orgId,
    details: { latencySignals: body.latency_signals } })
  return json({ latency_signals: body.latency_signals })
})
