// POST /api/users/approvals — people who signed in with the organization's
// identity provider and wait for approval (lib/sso.js, migration 065):
//   { action: 'approve', ids, teamId, role? }  they get in, in that team
//   { action: 'reject', ids, reason? }         they do not; they are told so
// Several at once. Only with the organization's scope: they have no team yet.
export const dynamic = 'force-dynamic'
import { route, readJson, json, badRequest, forbidden, conflict, assertTeamInScope, withTransaction, isUuid } from '../../../../lib/route.js'
import { assignableRoles, ROLES } from '../../../../lib/authz.js'
import { USER_COLUMNS } from '../../../../lib/users.js'
import { audit } from '../../../../lib/audit.js'
import { assertRoom } from '../../../../lib/org-limits.js'
import { revokeGrants } from '../../../../lib/person-grants.js'
import { MAX_PENDING, providerConfig } from '../../../../lib/sso.js'
import { L } from '../../../../lib/i18n.js'

export const POST = route('users.manage', async (req, { session, db: pool }) => {
  if (session.scope !== 'org') throw forbidden(L('Solo un Owner o un Admin aprueba a quien entró con SSO.'))
  const body = await readJson(req)
  const action = body.action
  if (action !== 'approve' && action !== 'reject') throw badRequest(L('action tiene que ser approve o reject.'))
  const ids = Array.isArray(body.ids) ? [...new Set(body.ids)] : []
  if (!ids.length || ids.length > MAX_PENDING || !ids.every(isUuid)) {
    throw badRequest(L('ids: entre 1 y {max} personas.', { max: MAX_PENDING }))
  }

  let teamId = null
  let role = 'member'
  let reason = null
  if (action === 'approve') {
    // Everyone gets in with a team: it is what their policy and limits hang on.
    if (!body.teamId) throw badRequest(L('Elige el equipo de las personas que apruebas.'))
    teamId = body.teamId
    await assertTeamInScope(pool, session, teamId)
    role = body.role ?? 'member'
    if (!ROLES.includes(role)) throw badRequest(L('Rol inválido.'))
    if (!assignableRoles(session.role).includes(role)) throw forbidden(L('Tu rol no puede asignar ese rol.'))
  } else if (body.reason != null) {
    if (typeof body.reason !== 'string') throw badRequest(L('reason tiene que ser un texto.'))
    reason = body.reason.trim().slice(0, 500) || null
  }

  const done = await withTransaction(pool, async (db) => {
    // The lock people's limit and the people routes take.
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`org-users:${session.orgId}`])
    const { rows: found } = await db.query(
      `SELECT id::text AS id, email, approval FROM users
        WHERE org_id = $1 AND id = ANY($2::uuid[]) AND approval IS NOT NULL FOR UPDATE`,
      [session.orgId, ids])
    if (found.length !== ids.length) throw conflict(L('Alguien de la lista ya no espera aprobación. Actualiza la página.'))
    if (action === 'approve') {
      await assertRoom(db, session.orgId, 'people', found.length)
      await db.query(
        `UPDATE users SET approval = NULL, approval_reason = NULL, approval_at = NULL,
                          is_active = true, app_access = true, team_id = $3, role = $4
          WHERE org_id = $1 AND id = ANY($2::uuid[])`,
        [session.orgId, ids, teamId, role])
    } else {
      await db.query(
        `UPDATE users SET approval = 'rejected', approval_reason = $3, approval_at = now(), is_active = false
          WHERE org_id = $1 AND id = ANY($2::uuid[])`,
        [session.orgId, ids, reason])
    }
    return found
  })

  // Whoever is rejected keeps no access to their data (ADR-0027).
  if (action === 'reject') await revokeGrants(pool, { orgId: session.orgId, userIds: ids, providerConfig })
  // After the transaction: audit() swallows its own errors, and one inside
  // it would turn the COMMIT into a silent rollback.
  for (const u of done) {
    await audit(pool, {
      req, session, action: action === 'approve' ? 'user.approve' : 'user.reject', targetType: 'user', targetId: u.id,
      details: action === 'approve' ? { email: u.email, role, teamId } : { email: u.email, reason },
    })
  }
  const { rows } = await pool.query(
    `SELECT ${USER_COLUMNS} FROM users u LEFT JOIN teams t ON t.id = u.team_id
      WHERE u.org_id = $1 AND u.id = ANY($2::uuid[]) ORDER BY u.email`, [session.orgId, ids])
  return json({ users: rows })
})
