// GET /api/oidc/authorize — the start of a sign-in to an application
// (authorization code with PKCE). With a sign-in session in this browser
// (lib/signin.js) that is enough for the application, it ends at once: the
// browser goes back with a code, nobody is asked anything. Otherwise a
// valid request becomes an interaction and the browser goes to the sign-in
// page (or back with login_required, for prompt=none).
export const dynamic = 'force-dynamic'
import { NextResponse } from 'next/server'
import { getDb } from '../../../../lib/db.js'
import { publicRoute } from '../../../../lib/route.js'
import { issuer, checkAuthorize, createInteraction, errorRedirect, issueCode, appUser } from '../../../../lib/oidc.js'
import { SIGNIN_COOKIE, loadSignIn, strong } from '../../../../lib/signin.js'
import { audit } from '../../../../lib/audit.js'

const page = (iss, path) => NextResponse.redirect(`${iss}${path}`, 302)

export const GET = publicRoute(async (req) => {
  const iss = issuer()
  if (!iss) return new NextResponse('OIDC is off: set STRATUM_CONSOLE_URL.', { status: 404 })
  const db = getDb()
  const r = await checkAuthorize(db, new URL(req.url).searchParams)
  if (r.fatal) return page(iss, `/oidc/login?error=${r.fatal}`)
  if (r.redirect) return NextResponse.redirect(r.redirect, 302)

  // The sign-in this browser already has, if it is enough for this application.
  let why = 'no_session'
  if (!r.prompt.includes('login')) {
    const s = await loadSignIn(db, req.cookies.get(SIGNIN_COOKIE)?.value)
    if (s) {
      const age = (Date.now() - s.authTime.getTime()) / 1000
      if (s.orgId !== String(r.client.org_id)) why = 'other_organization'
      else if (r.maxAge != null && age > r.maxAge) why = 'max_age'
      else if (r.client.require_mfa && !strong(s.amr)) why = 'second_factor'
      else if (!await appUser(db, s.userId, s.orgId)) why = 'no_app_access'
      else {
        const redirect = await issueCode(db, { clientId: r.client.id, userId: s.userId, params: r.params, amr: s.amr, authTime: s.authTime })
        await audit(db, {
          req, orgId: s.orgId, actor: s.email, action: 'app.login',
          targetType: 'oidc_client', targetId: r.client.id, details: { amr: s.amr, method: 'sign_in_session' },
        })
        return NextResponse.redirect(redirect, 302)
      }
    }
  }
  if (r.prompt.includes('none')) {
    const error = why === 'second_factor' ? 'interaction_required' : 'login_required'
    return NextResponse.redirect(errorRedirect(r.params.redirect_uri, r.params.state, error, why), 302)
  }
  const id = await createInteraction(db, r.client.id, r.params)
  return page(iss, `/oidc/login?i=${encodeURIComponent(id)}`)
})
