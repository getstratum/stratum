/**
 * POST /api/webhooks/:id/test — queues a stratum.webhook.test event for
 * this webhook only, to try the receiver: { event_id, delivery_id }.
 */
import { route, json, notFound, conflict, idParam } from '../../../../../lib/route.js'
import { emit, TEST_EVENT } from '../../../../../lib/webhooks.js'
import { L } from '../../../../../lib/i18n.js'

export const dynamic = 'force-dynamic'

export const POST = route('webhooks.manage', async (req, { session, db, params }) => {
  const id = idParam(params)
  const { rows: [s] } = await db.query('SELECT id, enabled FROM webhook_subscriptions WHERE id = $1 AND org_id = $2', [id, session.orgId])
  if (!s) throw notFound(L('Webhook no encontrado.'))
  if (!s.enabled) throw conflict(L('El webhook está apagado: enciéndelo para probarlo.'))
  const r = await emit(db, session.orgId, TEST_EVENT, {
    message: 'A test from the Stratum console.', webhook_id: id, by: session.email,
  }, { only: id, subject: id })
  return json({ event_id: r.eventId, delivery_id: r.deliveries[0] ?? null })
})
