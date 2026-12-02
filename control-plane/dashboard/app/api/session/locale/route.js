/**
 * PUT /api/session/locale  { locale: "es" | "en" | null }
 *
 * The signed-in person's language: the console's, and the applications'
 * next to it (migration 055), which get it at the next sign-in, in the claim
 * `locale`.
 * null goes back to the organization's. Audited.
 */
export const dynamic = 'force-dynamic'
import { route, readJson, json } from '@/lib/route'
import { audit } from '@/lib/audit'
import { parseLocale, effectiveLocale } from '@/lib/locale'
import { setLangCookie } from '@/lib/locale-server'

export const PUT = route('org.read', async (req, { session, db }) => {
  const body = await readJson(req)
  const locale = parseLocale(body.locale, { nullable: true })
  const { rows: [r] } = await db.query(
    `UPDATE users u SET locale = $2 FROM organizations o
      WHERE u.id = $1 AND o.id = u.org_id
      RETURNING u.locale AS own, o.locale AS org`, [session.userId, locale])
  await audit(db, { req, session, action: 'user.locale', targetType: 'user', targetId: session.userId, details: { locale } })
  const effective = effectiveLocale(r.own, r.org)
  // The console too, from the next page on.
  return setLangCookie(json({ locale: r.own, effectiveLocale: effective }), effective)
})
