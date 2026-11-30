/**
 * GET /api/org — "Mi organización" (ADR-0020): its state, its plan, each
 * limit with what the organization has now (tokens and spend: this UTC
 * month), and the date it is deleted on if it was marked. Owner, Admin and
 * Auditor. The limits are set from outside the organization: nothing here
 * changes them.
 *
 * PATCH /api/org  { locale: "es" | "en" } — the language of whoever has
 * not chosen one (migration 055). Owner and Admin. Audited.
 */
export const dynamic = 'force-dynamic'
import { route, readJson, json } from '@/lib/route'
import { planState } from '@/lib/org-limits'
import { audit } from '@/lib/audit'
import { parseLocale } from '@/lib/locale'
import { localeOfUser, setLangCookie } from '@/lib/locale-server'

export const GET = route('org.plan.read', async (req, { session, db }) => {
  const { rows: [o] } = await db.query(
    'SELECT name, status, locale, delete_after, created_at FROM organizations WHERE id = $1', [session.orgId])
  return json({ ...o, ...(await planState(db, session.orgId)) })
})

export const PATCH = route('org.manage', async (req, { session, db }) => {
  const body = await readJson(req)
  const locale = parseLocale(body.locale)
  const { rows: [before] } = await db.query('SELECT locale FROM organizations WHERE id = $1', [session.orgId])
  await db.query('UPDATE organizations SET locale = $2 WHERE id = $1', [session.orgId, locale])
  if (before?.locale !== locale) {
    await audit(db, { req, session, action: 'org.locale', details: { from: before?.locale, to: locale } })
  }
  // The console follows at once for whoever has not chosen one.
  const effectiveLocale = await localeOfUser(db, session.userId)
  return setLangCookie(json({ locale, effectiveLocale }), effectiveLocale)
})
