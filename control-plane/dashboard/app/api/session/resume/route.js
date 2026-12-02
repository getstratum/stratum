// POST /api/session/resume → a console session from the sign-in session this
// browser already has (lib/signin.js), without asking: someone who signed
// in at an application and opens the console. The sign-in page calls it
// before asking anything. 401 when there is none, or it is not enough: a
// console role, and for Owners and Admins a second factor or the
// organization's provider.
export const dynamic = 'force-dynamic'
import { NextResponse } from 'next/server'
import { getDb } from '../../../../lib/db.js'
import { publicRoute, json } from '../../../../lib/route.js'
import { COOKIE, createSession, cookieOptions } from '../../../../lib/session.js'
import { SIGNIN_COOKIE, loadSignIn, strong } from '../../../../lib/signin.js'
import { CONSOLE_ROLES } from '../../../../lib/authz.js'
import { mfaRequired } from '../../../../lib/mfa.js'
import { passwordRefused } from '../../../../lib/sso.js'
import { audit, clientIp } from '../../../../lib/audit.js'
import { localeOfUser, setLangCookie } from '../../../../lib/locale-server.js'

export const POST = publicRoute(async (req) => {
  const db = getDb()
  const s = await loadSignIn(db, req.cookies.get(SIGNIN_COOKIE)?.value)
  const no = () => json({ error: 'no_sign_in' }, 401)
  if (!s || !CONSOLE_ROLES.includes(s.role)) return no()
  if (mfaRequired(s.role) && !strong(s.amr)) return no()
  // With a password only, where the organization now asks for its provider.
  if (!s.amr.includes('fed') && await passwordRefused(db, { email: s.email, orgId: s.orgId, role: s.role })) return no()
  const token = await createSession(db, { userId: s.userId, orgId: s.orgId, ip: clientIp(req), userAgent: req.headers.get('user-agent') })
  await audit(db, {
    req, session: { orgId: s.orgId, userId: s.userId, email: s.email, role: s.role },
    action: 'session.login', details: { method: 'sign_in_session', amr: s.amr },
  })
  const res = NextResponse.json({ ok: true, role: s.role })
  res.cookies.set(COOKIE, token, cookieOptions())
  setLangCookie(res, await localeOfUser(db, s.userId))
  return res
})
