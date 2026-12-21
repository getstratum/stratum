export const dynamic = 'force-dynamic'
import { route, json, notFound, idParam } from '../../../../../../lib/route.js'
import { policyAt } from '../../../../../../lib/policy-versions.js'
import { L } from '../../../../../../lib/i18n.js'

// A policy as it was at a version, and what changed since (migration 073):
// what a request's record points to.
export const GET = route('policies.read', async (req, { session, db, params }) => {
  const id = idParam(params)
  const version = Number(params?.version)
  if (!Number.isSafeInteger(version) || version < 1) throw notFound(L('Esa versión de la política no está guardada.'))
  const found = await policyAt(db, session.orgId, id, version)
  if (!found) throw notFound(L('Esa versión de la política no está guardada.'))
  return json(found)
})
