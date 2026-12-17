/**
 * POST /api/brand/publish — Owners (ADR-0031): the draft becomes a new
 * version, in use from now on; with { version: n }, an earlier version is
 * in use again. { note } says why, for the Audit log and the list.
 */

import { route, readJson, json, badRequest } from '@/lib/route'
import { audit } from '@/lib/audit'
import { assertAllowed, publish } from '@/lib/brand-store'
import { L } from '../../../../lib/i18n.js'

export const dynamic = 'force-dynamic'

export const POST = route('brand.manage', async (req, { session, db }) => {
  await assertAllowed(db, session.orgId)
  const body = await readJson(req)
  if (body.version != null && !(Number.isInteger(body.version) && body.version > 0)) throw badRequest(L('version tiene que ser un número de versión.'))
  if (body.note != null && typeof body.note !== 'string') throw badRequest(L('note tiene que ser texto.'))
  const n = await publish(db, session.orgId, { by: session.email ?? null, note: body.note ?? '', number: body.version ?? null })
  await audit(db, {
    req, session, action: 'brand.publish', targetType: 'brand', targetId: session.orgId,
    details: { version: n, ...(body.version != null ? { again: true } : {}), ...(body.note ? { note: body.note.slice(0, 300) } : {}) },
  })
  return json({ published_version: n })
})
