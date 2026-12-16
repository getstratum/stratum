/**
 * GET /api/brand/assets/<sha256> — one of the organization's brand images
 * (ADR-0031), for its console pages and its apps. Only images the console
 * checked by their bytes; served so nothing in them runs.
 */

import { NextResponse } from 'next/server'
import { route, notFound } from '@/lib/route'
import { getAsset } from '@/lib/brand-store'
import { L } from '../../../../../lib/i18n.js'

export const dynamic = 'force-dynamic'

export const GET = route('brand.read', async (req, { session, db, params }) => {
  const { sha } = await params
  const a = await getAsset(db, session.orgId, sha)
  if (!a) throw notFound(L('Imagen no encontrada.'))
  return new NextResponse(a.bytes, {
    headers: {
      'Content-Type': a.mime,
      // Named by its hash: it never changes.
      'Cache-Control': 'private, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'",
      'Content-Disposition': 'inline',
    },
  })
})
