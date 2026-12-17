/**
 * The organization's brand in use (ADR-0031), for the console's pages and
 * for apps with a service token that has brand.read (the portal, Stratum
 * Enterprise): its version, the tokens it sets in each theme, its images
 * and its messages. With If-None-Match it answers 304 while it is the same.
 *
 * GET    /api/brand   — { brand: null } without one, or when the plan does not give it
 * DELETE /api/brand   — Stratum's own look again (Owners); its versions stay
 */

import { NextResponse } from 'next/server'
import { route, json } from '@/lib/route'
import { audit } from '@/lib/audit'
import { assertAllowed, publishedBrand, unpublish } from '@/lib/brand-store'
import { rgbToHex } from '@/lib/brand'

// The tokens as #rrggbb: what an app's CSS or a PDF takes.
const hexes = (set) => set ? Object.fromEntries(Object.entries(set).map(([k, rgb]) => [k, rgbToHex(rgb)])) : null

export const dynamic = 'force-dynamic'

export const GET = route('brand.read', async (req, { session, db }) => {
  const brand = await publishedBrand(db, session.orgId)
  const etag = `W/"brand-${brand?.version ?? 0}"`
  const headers = { ETag: etag, 'Cache-Control': 'private, no-cache' }
  if (req.headers.get('if-none-match') === etag) return new NextResponse(null, { status: 304, headers })
  if (!brand) return NextResponse.json({ brand: null }, { headers })
  const { colors, ...rest } = brand
  return NextResponse.json({ brand: { ...rest, tokens: { light: hexes(colors?.light), dark: hexes(colors?.dark) } } }, { headers })
})

export const DELETE = route('brand.manage', async (req, { session, db }) => {
  await assertAllowed(db, session.orgId)
  const was = await unpublish(db, session.orgId)
  await audit(db, { req, session, action: 'brand.unpublish', targetType: 'brand', targetId: session.orgId, details: { version: was } })
  return json({ published_version: null })
})
