// GET or POST /api/oidc/logout — OpenID Connect RP-Initiated Logout 1.0
// (the discovery's end_session_endpoint). An application signing someone
// out sends the browser here: the sign-in session this browser shares with
// the console and the other applications ends (lib/signin.js), and so does
// its console session. Then the browser goes to post_logout_redirect_uri,
// if it belongs to the application (client_id, or the audience of
// id_token_hint): the same origin as one of its redirect URIs, or one of
// them exactly; otherwise to a page that says it is signed out.
//
// Without id_token_hint it still signs out: what a stranger's link could do
// here is sign someone out, never in.
export const dynamic = 'force-dynamic'
import { NextResponse } from 'next/server'
import { getDb } from '../../../../lib/db.js'
import { publicRoute } from '../../../../lib/route.js'
import { issuer, verifyJwt } from '../../../../lib/oidc.js'
import { COOKIE, revokeSession, cookieOptions } from '../../../../lib/session.js'
import { SIGNIN_COOKIE, loadSignIn, clearSignIn } from '../../../../lib/signin.js'
import { audit } from '../../../../lib/audit.js'

const sameOrigin = (a, b) => {
  try { return new URL(a).origin === new URL(b).origin } catch { return false }
}

async function handle(req) {
  const iss = issuer()
  if (!iss) return new NextResponse('OIDC is off: set STRATUM_CONSOLE_URL.', { status: 404 })
  const db = getDb()
  const q = new URL(req.url).searchParams
  const form = req.method === 'POST' && (req.headers.get('content-type') ?? '').startsWith('application/x-www-form-urlencoded')
    ? new URLSearchParams(await req.text()) : null
  const get = (k) => form?.get(k) ?? q.get(k)

  // Who asks: the application of the ID token it hands back, or the client_id it names.
  const hint = get('id_token_hint')
  let clientId = get('client_id')
  if (hint) {
    // An expired ID token still names its application (the usual case: the
    // application's session outlived it).
    const claims = await verifyJwt(db, hint, { typ: 'JWT', aud: clientId, anyAudience: !clientId, allowExpired: true })
    if (claims && (!clientId || claims.aud === clientId)) clientId = claims.aud
    else clientId = null
  }
  const { rows: [client] } = clientId && clientId.length <= 100
    ? await db.query('SELECT id, org_id, redirect_uris FROM oidc_clients WHERE id = $1 AND revoked_at IS NULL', [clientId])
    : { rows: [] }

  const s = await loadSignIn(db, req.cookies.get(SIGNIN_COOKIE)?.value)
  const back = get('post_logout_redirect_uri')
  const allowed = client && back && back.length <= 500 && !back.includes('#') &&
    client.redirect_uris.some(u => u === back || sameOrigin(u, back))
  let to = `${iss}/oidc/login?signed_out=1`
  if (allowed) {
    const u = new URL(back)
    const state = get('state')
    if (state && state.length <= 500) u.searchParams.set('state', state)
    to = u.toString()
  }
  const res = NextResponse.redirect(to, 303)
  res.headers.set('cache-control', 'no-store')
  await clearSignIn(db, req, res)
  const consoleToken = req.cookies.get(COOKIE)?.value
  if (consoleToken) await revokeSession(db, consoleToken)
  res.cookies.set(COOKIE, '', { ...cookieOptions(), maxAge: 0 })
  if (s) {
    await audit(db, {
      req, orgId: s.orgId, actor: s.email, action: 'app.logout',
      targetType: client ? 'oidc_client' : null, targetId: client?.id ?? null,
    })
  }
  return res
}

export const GET = publicRoute(handle)
export const POST = publicRoute(handle)
