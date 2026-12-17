/**
 * GET /api/brand/assets/<sha256>/data — one of the organization's brand
 * images (ADR-0031) as JSON, its bytes in base64: what GET
 * /api/v1/brand/assets/{sha256} answers, for apps with a brand.read token.
 * The console's pages take the bytes themselves (../route.js).
 */

import { route, json, notFound } from '@/lib/route'
import { getAsset } from '@/lib/brand-store'
import { L } from '../../../../../../lib/i18n.js'

export const dynamic = 'force-dynamic'

export const GET = route('brand.read', async (req, { session, db, params }) => {
  const { sha } = await params
  const a = await getAsset(db, session.orgId, sha)
  if (!a) throw notFound(L('Imagen no encontrada.'))
  return json({ sha256: sha, mime: a.mime, width: a.width, height: a.height, data: Buffer.from(a.bytes).toString('base64') })
})
