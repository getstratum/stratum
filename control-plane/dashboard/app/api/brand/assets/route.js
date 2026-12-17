/**
 * POST /api/brand/assets?kind=logo_light|logo_dark|icon|signin — Owners
 * (ADR-0031): the image as the body (Content-Type an image type). Kept if
 * its bytes are a PNG, WebP or JPEG within its kind's size; a PNG logo
 * without its transparent margins (trimmed says what went). Answers its
 * SHA-256, which the draft then names.
 */

import { route, json, badRequest } from '@/lib/route'
import { audit } from '@/lib/audit'
import { MAX_ASSET_BYTES } from '@/lib/brand'
import { assertAllowed, putAsset } from '@/lib/brand-store'
import { L } from '../../../../lib/i18n.js'

export const dynamic = 'force-dynamic'

export const POST = route('brand.manage', async (req, { session, db }) => {
  await assertAllowed(db, session.orgId)
  const kind = new URL(req.url).searchParams.get('kind') ?? ''
  const declared = Number(req.headers.get('content-length') ?? 0)
  if (declared > MAX_ASSET_BYTES) throw badRequest(L('La imagen pesa más de {kb} KB.', { kb: Math.round(MAX_ASSET_BYTES / 1024) }))
  const buf = Buffer.from(await req.arrayBuffer())
  const img = await putAsset(db, session.orgId, kind, buf, session.email ?? null)
  await audit(db, { req, session, action: 'brand.asset', targetType: 'brand', targetId: session.orgId,
    details: { kind, sha256: img.sha256, mime: img.mime, width: img.width, height: img.height, bytes: img.bytes, trimmed: img.trimmed } })
  return json(img, 201)
})
