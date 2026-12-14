/**
 * POST /api/connectors/:id — what an Owner does with a connector (ADR-0028):
 *   { action: 'install', apps, policyIds, takeOver? }  creates its servers,
 *       adds their scopes to the SSO and allows them in those policies
 *   { action: 'add', apps, policyIds, takeOver? }      more applications
 *   { action: 'remove', apps }                         fewer applications
 *   { action: 'approve', version }                     the feed's URLs and scopes
 *   { action: 'decline' }                              not this version
 * DELETE /api/connectors/:id — uninstalls it: its servers, their entries in
 *   policies, the data scopes only they needed.
 * Owners only: it changes what people are asked for when they sign in.
 */

export const dynamic = 'force-dynamic'
import { route, readJson, json, badRequest, withTransaction } from '../../../../lib/route.js'
import { audit } from '../../../../lib/audit.js'
import { install, addApps, removeApps, approve, decline, connectorsFor } from '../../../../lib/connectors.js'
import { L } from '../../../../lib/i18n.js'

const ACTIONS = { install, add: addApps, remove: removeApps, approve, decline }

export const POST = route('sso.manage', async (req, { session, db: pool, params }) => {
  const { id } = await params
  const body = await readJson(req)
  const run = ACTIONS[body.action]
  if (!run) throw badRequest(L('action: install, add, remove, approve o decline.'))
  if (body.action === 'remove' && !(Array.isArray(body.apps) && body.apps.length)) throw badRequest(L('Elige al menos una aplicación.'))
  const actor = session.email ?? 'service token'
  const done = await withTransaction(pool, async (db) => {
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`org-connectors:${session.orgId}`])
    return run(db, {
      orgId: session.orgId, id, actor, apps: body.apps, policyIds: body.policyIds, takeOver: body.takeOver,
      ...(body.action === 'approve' && body.version !== undefined ? { version: body.version } : {}),
    })
  })
  // After the transaction: audit() swallows its own errors.
  await audit(pool, { req, session, action: `connector.${body.action}`, targetType: 'connector', targetId: id, details: done })
  return json({ done, ...await connectorsFor(pool, session.orgId) })
}, { serviceTokens: false })

export const DELETE = route('sso.manage', async (req, { session, db: pool, params }) => {
  const { id } = await params
  const done = await withTransaction(pool, async (db) => {
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`org-connectors:${session.orgId}`])
    return removeApps(db, { orgId: session.orgId, id })
  })
  await audit(pool, { req, session, action: 'connector.uninstall', targetType: 'connector', targetId: id, details: done })
  return json({ done, ...await connectorsFor(pool, session.orgId) })
}, { serviceTokens: false })
