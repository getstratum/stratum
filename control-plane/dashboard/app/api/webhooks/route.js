/**
 * The organization's webhooks (lib/webhooks.js, docs/console/webhooks.md).
 *
 * GET  /api/webhooks → { webhooks, event_types }
 * POST /api/webhooks { url, description?, eventTypes: [...], enabled? }
 *      → { webhook, secret }: the secret is shown here only
 */
import { route, readJson, json, conflict } from '../../../lib/route.js'
import { audit } from '../../../lib/audit.js'
import { COLUMNS, STATS, EVENT_TYPES, MAX_SUBSCRIPTIONS, newSecret, sealed, webhookFields } from '../../../lib/webhooks.js'
import { L } from '../../../lib/i18n.js'

export const dynamic = 'force-dynamic'

export const GET = route('webhooks.read', async (req, { session, db }) => {
  const { rows } = await db.query(
    `SELECT ${COLUMNS}, ${STATS} FROM webhook_subscriptions s WHERE s.org_id = $1 ORDER BY s.created_at`, [session.orgId])
  return json({
    webhooks: rows,
    event_types: Object.keys(EVENT_TYPES).map(type => ({ type, description: EVENT_TYPES[type] })),
  })
})

export const POST = route('webhooks.manage', async (req, { session, db }) => {
  const f = webhookFields(await readJson(req), { create: true })
  const { rows: [{ n }] } = await db.query('SELECT count(*)::int AS n FROM webhook_subscriptions WHERE org_id = $1', [session.orgId])
  if (n >= MAX_SUBSCRIPTIONS) throw conflict(L('Una organización tiene hasta {max} webhooks.', { max: MAX_SUBSCRIPTIONS }))
  const secret = newSecret()
  const s = sealed(secret)
  const { rows: [row] } = await db.query(`
    INSERT INTO webhook_subscriptions (org_id, url, description, event_types, secret_encrypted, secret_hint, enabled, created_by)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
    [session.orgId, f.url, f.description ?? '', f.eventTypes, s.encrypted, s.hint, f.enabled ?? true, session.email])
  await audit(db, { req, session, action: 'webhook.create', targetType: 'webhook', targetId: row.id, details: { url: f.url, eventTypes: f.eventTypes } })
  const { rows: [webhook] } = await db.query(
    `SELECT ${COLUMNS}, ${STATS} FROM webhook_subscriptions s WHERE s.id = $1`, [row.id])
  return json({ webhook, secret }, 201)
})
