/**
 * PATCH  /api/service-tokens/:id { addScopes: [...] } → the token with
 *        those scopes too (Owner): an app that came to need one. Never
 *        takes one away: for less, a new token.
 * DELETE /api/service-tokens/:id → revoked, at once (Owner).
 */
export const dynamic = 'force-dynamic'
import { route, json, notFound, isUuid, readJson } from '../../../../lib/route.js'
import { SCOPES, TOKEN_COLUMNS, parseAddScopes } from '../../../../lib/service-tokens.js'
import { audit } from '../../../../lib/audit.js'
import { L } from '../../../../lib/i18n.js'

export const PATCH = route('tokens.manage', async (req, { session, db, params }) => {
  if (!isUuid(params.id)) throw notFound(L('Token no encontrado.'))
  const add = parseAddScopes(await readJson(req))
  // Kept in the order of SCOPES, as when it was made.
  const { rows: [t] } = await db.query(
    `UPDATE service_tokens t
        SET scopes = ARRAY(SELECT s FROM unnest($3::text[]) WITH ORDINALITY AS x(s, n)
                            WHERE s = ANY(t.scopes) OR s = ANY($4::text[]) ORDER BY n)
      WHERE t.id = $1 AND t.org_id = $2 AND t.revoked_at IS NULL AND t.expires_at > now()
      RETURNING t.id, t.name, t.scopes`, [params.id, session.orgId, SCOPES, add])
  if (!t) throw notFound(L('Token no encontrado, revocado o vencido.'))
  await audit(db, { req, session, action: 'service_token.scopes', targetType: 'service_token', targetId: t.id,
    details: { name: t.name, added: add, scopes: t.scopes } })
  const { rows: [token] } = await db.query(
    `SELECT ${TOKEN_COLUMNS} FROM service_tokens t LEFT JOIN users u ON u.id = t.created_by WHERE t.id = $1`, [t.id])
  return json({ token })
}, { serviceTokens: false })

export const DELETE = route('tokens.manage', async (req, { session, db, params }) => {
  if (!isUuid(params.id)) throw notFound(L('Token no encontrado.'))
  const { rows: [t] } = await db.query(
    `UPDATE service_tokens SET revoked_at = COALESCE(revoked_at, now())
      WHERE id = $1 AND org_id = $2 RETURNING id, name`, [params.id, session.orgId])
  if (!t) throw notFound(L('Token no encontrado.'))
  await audit(db, { req, session, action: 'service_token.revoke', targetType: 'service_token', targetId: t.id, details: { name: t.name } })
  return json({ ok: true })
}, { serviceTokens: false })
