/**
 * One webhook (lib/webhooks.js).
 *
 * PATCH  /api/webhooks/:id { url?, region?, key?, description?, eventTypes?, enabled? }
 *        (its format stays)
 * POST   /api/webhooks/:id { action: 'rotate-secret' } → { secret }: the
 *        previous one also signs for 24 hours (a signed webhook's only)
 * DELETE /api/webhooks/:id (its deliveries go with it)
 */
import { route, readJson, json, badRequest, notFound, idParam } from '../../../../lib/route.js'
import { audit } from '../../../../lib/audit.js'
import { COLUMNS, STATS, ROTATION_HOURS, newSecret, sealed, webhookFields } from '../../../../lib/webhooks.js'
import { L } from '../../../../lib/i18n.js'

export const dynamic = 'force-dynamic'

async function load(db, session, params) {
  const id = idParam(params)
  const { rows: [s] } = await db.query('SELECT id, format, url, secret_encrypted FROM webhook_subscriptions WHERE id = $1 AND org_id = $2', [id, session.orgId])
  if (!s) throw notFound(L('Webhook no encontrado.'))
  return s
}

const reread = async (db, id) =>
  (await db.query(`SELECT ${COLUMNS}, ${STATS} FROM webhook_subscriptions s WHERE s.id = $1`, [id])).rows[0]

export const PATCH = route('webhooks.manage', async (req, { session, db, params }) => {
  const cur = await load(db, session, params)
  const f = webhookFields(await readJson(req), { current: cur })
  const sets = ['updated_at = now()']
  const values = [cur.id]
  const set = (col, v) => { values.push(v); sets.push(`${col} = $${values.length}`) }
  if (f.url !== undefined) set('url', f.url)
  if (f.region !== undefined) set('region', f.region)
  if (f.key !== undefined) {
    const s = sealed(f.key)
    set('secret_encrypted', s.encrypted)
    set('secret_hint', cur.format === 'teams' ? null : s.hint)
  }
  if (f.description !== undefined) set('description', f.description)
  if (f.eventTypes !== undefined) set('event_types', f.eventTypes)
  if (f.enabled !== undefined) {
    set('enabled', f.enabled)
    if (f.enabled) sets.push('disabled_reason = NULL')
  }
  if (sets.length === 1) throw badRequest(L('Nada para actualizar.'))
  await db.query(`UPDATE webhook_subscriptions SET ${sets.join(', ')} WHERE id = $1`, values)
  // The key never goes in the audit log: only that it changed.
  const { key, ...shown } = f
  await audit(db, { req, session, action: 'webhook.update', targetType: 'webhook', targetId: cur.id, details: { changed: Object.keys(f), ...shown } })
  return json(await reread(db, cur.id))
})

export const POST = route('webhooks.manage', async (req, { session, db, params }) => {
  const cur = await load(db, session, params)
  const { action } = await readJson(req)
  if (action !== 'rotate-secret') throw badRequest(L('Acción desconocida.'))
  if (cur.format !== 'standard') throw badRequest(L('Este webhook usa la clave de su herramienta: cámbiala editándolo.'))
  const secret = newSecret()
  const s = sealed(secret)
  const { rows: [row] } = await db.query(`
    UPDATE webhook_subscriptions
       SET previous_secret_encrypted = secret_encrypted, previous_expires_at = now() + make_interval(hours => $4),
           secret_encrypted = $2, secret_hint = $3, updated_at = now()
     WHERE id = $1 RETURNING previous_expires_at`, [cur.id, s.encrypted, s.hint, ROTATION_HOURS])
  await audit(db, { req, session, action: 'webhook.secret.rotate', targetType: 'webhook', targetId: cur.id })
  return json({ secret, previous_secret_expires_at: row.previous_expires_at })
})

export const DELETE = route('webhooks.manage', async (req, { session, db, params }) => {
  const cur = await load(db, session, params)
  await db.query('DELETE FROM webhook_subscriptions WHERE id = $1', [cur.id])
  await audit(db, { req, session, action: 'webhook.delete', targetType: 'webhook', targetId: cur.id, details: { url: cur.url } })
  return json({ ok: true })
})
