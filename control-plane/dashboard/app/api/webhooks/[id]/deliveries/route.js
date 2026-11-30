/**
 * GET /api/webhooks/:id/deliveries?status=&limit=&before= — what was sent
 * to a webhook, newest first, kept 30 days: { deliveries, next }. next goes
 * in before for the next page.
 */
import { route, json, badRequest, notFound, idParam, isUuid } from '../../../../../lib/route.js'
import { L } from '../../../../../lib/i18n.js'
import { DELIVERY_COLUMNS } from '../../../../../lib/webhooks.js'

export const dynamic = 'force-dynamic'

export const GET = route('webhooks.read', async (req, { session, db, params }) => {
  const id = idParam(params)
  const { rows: [s] } = await db.query('SELECT id FROM webhook_subscriptions WHERE id = $1 AND org_id = $2', [id, session.orgId])
  if (!s) throw notFound(L('Webhook no encontrado.'))
  const sp = new URL(req.url).searchParams
  const values = [id]
  const where = ['d.subscription_id = $1']
  const status = sp.get('status')
  if (status) {
    if (!['pending', 'delivered', 'failed'].includes(status)) throw badRequest(L('status es pending, delivered o failed.'))
    if (status === 'pending') where.push(`d.status IN ('pending', 'sending')`)
    else { values.push(status); where.push(`d.status = $${values.length}`) }
  }
  const before = sp.get('before')
  if (before) {
    const [at, bid] = before.split('|')
    if (!at || !isUuid(bid) || Number.isNaN(Date.parse(at))) throw badRequest(L('Cursor inválido.'))
    values.push(at, bid)
    where.push(`(d.created_at, d.id) < ($${values.length - 1}::timestamptz, $${values.length}::uuid)`)
  }
  const limit = Math.min(Math.max(parseInt(sp.get('limit') ?? '50', 10) || 50, 1), 200)
  values.push(limit)
  const { rows } = await db.query(`
    SELECT ${DELIVERY_COLUMNS},
           to_char(d.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at
      FROM webhook_deliveries d
     WHERE ${where.join(' AND ')}
     ORDER BY d.created_at DESC, d.id DESC
     LIMIT $${values.length}`, values)
  const last = rows[rows.length - 1]
  return json({
    deliveries: rows.map(({ cursor_at, ...r }) => r),
    next: rows.length === limit && last ? `${last.cursor_at}|${last.id}` : null,
  })
})
