/**
 * The brand being edited in Marca (ADR-0031): what it holds, and the
 * colors it would set in each theme, with what was asked and what is used.
 *
 * GET /api/brand/draft    — Owners, Admins and Auditors
 * PUT /api/brand/draft    — Owners: the whole brand (lib/brand.js readSpec)
 */

import { route, readJson, json } from '@/lib/route'
import { audit } from '@/lib/audit'
import { readSpec, deriveColors, MESSAGES, LANGUAGES, ASSETS } from '@/lib/brand'
import { allowedFor, assertAllowed, loadBrand, saveDraft } from '@/lib/brand-store'
import { forbidden } from '@/lib/route'

export const dynamic = 'force-dynamic'

async function answer(db, orgId) {
  const b = await loadBrand(db, orgId)
  return {
    draft: b.draft,
    draft_updated_at: b.draftUpdatedAt,
    draft_updated_by: b.draftUpdatedBy,
    published_version: b.publishedVersion,
    colors: deriveColors(b.draft),
    allowed: await allowedFor(db, orgId),
    // What a brand may hold, for the page.
    messages: Object.keys(MESSAGES), languages: LANGUAGES,
    assets: Object.fromEntries(Object.entries(ASSETS).map(([k, v]) => [k, { max_bytes: v.max }])),
  }
}

export const GET = route('brand.read', async (req, { session, db }) => {
  if (session.scope !== 'org') throw forbidden()
  return json(await answer(db, session.orgId))
})

export const PUT = route('brand.manage', async (req, { session, db }) => {
  await assertAllowed(db, session.orgId)
  const spec = readSpec(await readJson(req))
  await saveDraft(db, session.orgId, spec, session.email ?? null)
  await audit(db, {
    req, session, action: 'brand.draft', targetType: 'brand', targetId: session.orgId,
    details: { primary: spec.primary, secondary: spec.secondary, assets: Object.keys(spec.assets),
      messages: Object.fromEntries(Object.entries(spec.messages).map(([l, m]) => [l, Object.keys(m)])) },
  })
  return json(await answer(db, session.orgId))
})
