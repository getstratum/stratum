/**
 * POST /api/webhooks/:id/deliveries/:deliveryId — sends a delivery again,
 * with the same event id (receivers that already took it can tell), as a
 * new delivery: { delivery }.
 */
import { route, json, notFound, conflict, idParam } from '../../../../../../lib/route.js'
import { audit } from '../../../../../../lib/audit.js'
import { DELIVERY_COLUMNS, kickNow } from '../../../../../../lib/webhooks.js'
import { L } from '../../../../../../lib/i18n.js'

export const dynamic = 'force-dynamic'

export const POST = route('webhooks.manage', async (req, { session, db, params }) => {
  const id = idParam(params)
  const deliveryId = idParam(params, 'deliveryId')
  const { rows: [s] } = await db.query('SELECT id, enabled FROM webhook_subscriptions WHERE id = $1 AND org_id = $2', [id, session.orgId])
  if (!s) throw notFound(L('Webhook no encontrado.'))
  if (!s.enabled) throw conflict(L('El webhook está apagado: enciéndelo para reenviar.'))
  const { rows: [d] } = await db.query(`
    INSERT INTO webhook_deliveries (org_id, subscription_id, event_id, event_type, payload)
    SELECT org_id, subscription_id, event_id, event_type, payload FROM webhook_deliveries
     WHERE id = $1 AND subscription_id = $2
    RETURNING id`, [deliveryId, id])
  if (!d) throw notFound(L('Entrega no encontrada.'))
  await audit(db, { req, session, action: 'webhook.delivery.resend', targetType: 'webhook', targetId: id, details: { delivery: deliveryId } })
  kickNow()
  const { rows: [delivery] } = await db.query(`SELECT ${DELIVERY_COLUMNS} FROM webhook_deliveries d WHERE d.id = $1`, [d.id])
  return json({ delivery }, 201)
})
