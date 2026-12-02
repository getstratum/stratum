/**
 * One machine client (lib/machine-clients.js), Owner only.
 *
 * PATCH  /api/machine-clients/:id { name?, scopes?, publicKeys? } (keys:
 *        private_key_jwt's; a scope taken away stops working at once)
 * POST   /api/machine-clients/:id { action: 'rotate-secret' } → { secret }:
 *        the previous one still works for 24 hours
 * DELETE /api/machine-clients/:id → revoked: its access tokens stop working
 *        at once
 */
export const dynamic = 'force-dynamic'
import { route, readJson, json, badRequest, notFound, isUuid } from '../../../../lib/route.js'
import { audit } from '../../../../lib/audit.js'
import { CLIENT_COLUMNS, ROTATION_HOURS, clientFields, newSecret } from '../../../../lib/machine-clients.js'
import { L } from '../../../../lib/i18n.js'

async function load(db, session, params) {
  if (!isUuid(params.id)) throw notFound(L('Cliente no encontrado.'))
  const { rows: [c] } = await db.query(
    'SELECT id, name, client_id, auth_method, revoked_at FROM machine_clients WHERE id = $1 AND org_id = $2', [params.id, session.orgId])
  if (!c) throw notFound(L('Cliente no encontrado.'))
  return c
}
const reread = async (db, id) => (await db.query(
  `SELECT ${CLIENT_COLUMNS} FROM machine_clients c LEFT JOIN users u ON u.id = c.created_by WHERE c.id = $1`, [id])).rows[0]

export const PATCH = route('tokens.manage', async (req, { session, db, params }) => {
  const cur = await load(db, session, params)
  if (cur.revoked_at) throw badRequest(L('El cliente está revocado.'))
  const f = clientFields(await readJson(req))
  if (f.publicKeys && cur.auth_method !== 'private_key_jwt') throw badRequest(L('Un cliente con secreto no lleva claves.'))
  const sets = ['updated_at = now()']
  const values = [cur.id]
  const set = (col, v) => { values.push(v); sets.push(`${col} = $${values.length}`) }
  if (f.name !== undefined) set('name', f.name)
  if (f.scopes !== undefined) set('scopes', f.scopes)
  if (f.publicKeys !== undefined) set('public_keys', JSON.stringify(f.publicKeys))
  if (sets.length === 1) throw badRequest(L('Nada para actualizar.'))
  await db.query(`UPDATE machine_clients SET ${sets.join(', ')} WHERE id = $1`, values)
  await audit(db, {
    req, session, action: 'machine_client.update', targetType: 'machine_client', targetId: cur.id,
    details: { name: f.name, scopes: f.scopes, keys: f.publicKeys?.map(k => k.kid) },
  })
  return json(await reread(db, cur.id))
}, { serviceTokens: false })

export const POST = route('tokens.manage', async (req, { session, db, params }) => {
  const cur = await load(db, session, params)
  const { action } = await readJson(req)
  if (action !== 'rotate-secret') throw badRequest(L('Acción desconocida.'))
  if (cur.revoked_at) throw badRequest(L('El cliente está revocado.'))
  if (cur.auth_method !== 'client_secret') throw badRequest(L('Este cliente firma con su clave: cambia sus claves públicas.'))
  const s = newSecret()
  const { rows: [row] } = await db.query(
    `UPDATE machine_clients
        SET previous_secret_hash = secret_hash, previous_expires_at = now() + make_interval(hours => $4),
            secret_hash = $2, secret_hint = $3, updated_at = now()
      WHERE id = $1 RETURNING previous_expires_at`, [cur.id, s.hash, s.hint, ROTATION_HOURS])
  await audit(db, { req, session, action: 'machine_client.secret.rotate', targetType: 'machine_client', targetId: cur.id, details: { name: cur.name } })
  return json({ secret: s.raw, previous_secret_expires_at: row.previous_expires_at })
}, { serviceTokens: false })

export const DELETE = route('tokens.manage', async (req, { session, db, params }) => {
  const cur = await load(db, session, params)
  await db.query(
    `UPDATE machine_clients SET revoked_at = COALESCE(revoked_at, now()), previous_secret_hash = NULL, previous_expires_at = NULL
      WHERE id = $1`, [cur.id])
  await audit(db, { req, session, action: 'machine_client.revoke', targetType: 'machine_client', targetId: cur.id, details: { name: cur.name, clientId: cur.client_id } })
  return json({ ok: true })
}, { serviceTokens: false })
