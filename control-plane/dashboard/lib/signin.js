/**
 * lib/signin.js — one sign-in for the console and its applications
 * (migration 060, docs/console/applications.md#one-sign-in).
 *
 * Whoever signs in at the console, or at the sign-in page of one of the
 * organization's applications (lib/oidc.js), with a password (and a second
 * factor) or with the organization's provider (lib/sso.js), gets a sign-in
 * session in that browser (cookie stratum_signin). Then:
 *
 * - an application's sign-in (/api/oidc/authorize) ends at once, without
 *   asking, if the person may still sign in to applications, belongs to the
 *   application's organization, and the way they signed in is enough for it
 *   (a second factor when the application asks for one; prompt=login and
 *   max_age ask again);
 * - the console (/login) takes it if the person has a console role and,
 *   for Owners and Admins, signed in with a second factor or the provider.
 *
 * The same limits as a console session: STRATUM_SESSION_MAX_HOURS since the
 * sign-in, STRATUM_SESSION_IDLE_MINUTES without use. Everything is checked
 * again on every use (a person deactivated, without access to applications
 * or of a suspended organization gets nothing). Signing out of the console
 * or of an application (end_session_endpoint) ends it, and so does whatever
 * ends a person's console sessions (lib/session.js revokeUserSessions).
 */
import { randomBytes } from 'node:crypto'
import { hashToken, idleMinutes, maxHours, cookieOptions } from './session.js'
import { SIGNIN_COOKIE } from './session-cookie.js'

export { SIGNIN_COOKIE }

/** A second factor, or the organization's provider (whose own counts). */
export const strong = (amr) => Array.isArray(amr) && (amr.includes('otp') || amr.includes('fed') || amr.includes('mfa'))

/** Starts a sign-in session; returns its token, for the cookie. */
export async function createSignIn(db, { userId, orgId, amr, ip = null, userAgent = null }) {
  const token = randomBytes(32).toString('base64url')
  await db.query('DELETE FROM sign_in_sessions WHERE expires_at < now() - interval \'1 day\'')
  await db.query(
    `INSERT INTO sign_in_sessions (token_hash, user_id, org_id, amr, expires_at, ip, user_agent)
     VALUES ($1, $2, $3, $4, now() + make_interval(hours => $5), $6, $7)`,
    [hashToken(token), userId, orgId, amr, maxHours(), ip, userAgent?.slice(0, 300) ?? null])
  return token
}

/**
 * The sign-in session of `token`, if it is still good: not ended, within
 * its limits, the person active and of an active organization. Refreshes
 * its idle timer.
 */
export async function loadSignIn(db, token) {
  if (typeof token !== 'string' || token.length < 32 || token.length > 128) return null
  const tokenHash = hashToken(token)
  const { rows: [s] } = await db.query(
    `SELECT s.token_hash, s.user_id::text AS user_id, s.org_id::text AS org_id, s.amr, s.auth_time, s.last_seen_at,
            u.email, u.role
       FROM sign_in_sessions s
       JOIN users u         ON u.id = s.user_id AND u.org_id = s.org_id
       JOIN organizations o ON o.id = s.org_id
      WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now()
        AND s.last_seen_at > now() - make_interval(mins => $2)
        AND COALESCE(u.is_active, true) AND o.status = 'active'`,
    [tokenHash, idleMinutes()])
  if (!s) return null
  if (Date.now() - new Date(s.last_seen_at).getTime() > 60_000) {
    await db.query('UPDATE sign_in_sessions SET last_seen_at = now() WHERE token_hash = $1', [tokenHash])
  }
  return {
    tokenHash, userId: s.user_id, orgId: s.org_id, email: s.email, role: s.role,
    amr: s.amr, authTime: new Date(s.auth_time),
  }
}

export async function endSignIn(db, token) {
  if (typeof token !== 'string' || !token) return
  await db.query('UPDATE sign_in_sessions SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL', [hashToken(token)])
}

/** Ends every sign-in session of a person but `exceptHash`'s. */
export async function endUserSignIns(db, userId, exceptHash = null) {
  await db.query(
    `UPDATE sign_in_sessions SET revoked_at = now()
      WHERE user_id = $1 AND revoked_at IS NULL AND token_hash IS DISTINCT FROM $2`, [userId, exceptHash])
}

/**
 * Sets the cookie of a new sign-in session on `res`, ending the one this
 * browser had (a person who signs in again, maybe as someone else).
 */
export async function startSignIn(db, req, res, { userId, orgId, amr, ip }) {
  const previous = req.cookies?.get(SIGNIN_COOKIE)?.value
  if (previous) await endSignIn(db, previous)
  const token = await createSignIn(db, { userId, orgId, amr, ip, userAgent: req.headers.get('user-agent') })
  res.cookies.set(SIGNIN_COOKIE, token, cookieOptions())
  return token
}

/** Forgets this browser's sign-in session, on the server and in the cookie. */
export async function clearSignIn(db, req, res) {
  await endSignIn(db, req.cookies?.get(SIGNIN_COOKIE)?.value)
  res.cookies.set(SIGNIN_COOKIE, '', { ...cookieOptions(), maxAge: 0 })
}
