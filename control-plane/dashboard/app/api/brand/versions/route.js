/**
 * GET /api/brand/versions — the brand's published versions, newest first
 * (ADR-0031), with what each held, who published it and why.
 */

import { route, json, forbidden } from '@/lib/route'
import { listVersions, loadBrand } from '@/lib/brand-store'

export const dynamic = 'force-dynamic'

export const GET = route('brand.read', async (req, { session, db }) => {
  if (session.scope !== 'org') throw forbidden()
  const [versions, b] = await Promise.all([listVersions(db, session.orgId), loadBrand(db, session.orgId)])
  return json({ versions, published_version: b.publishedVersion })
})
