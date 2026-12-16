export const dynamic = 'force-dynamic'
import { NextResponse } from 'next/server'
import { getDb } from '../../../lib/db.js'
import { route, publicRoute, readJson, json } from '../../../lib/route.js'
import { COOKIE, createSession, revokeSession, cookieOptions } from '../../../lib/session.js'
import { startSignIn, clearSignIn } from '../../../lib/signin.js'
import { localeOfUser, setLangCookie } from '../../../lib/locale-server.js'
import { verifyPassword, needsRehash, hashPassword } from '../../../lib/password.js'
import { CONSOLE_ROLES, PERMISSIONS, scopeFor } from '../../../lib/authz.js'
import { audit, clientIp } from '../../../lib/audit.js'
import { mfaRequired, startChallenge, status as mfaStatus } from '../../../lib/mfa.js'

import { reserveAttempt, recordFailure, recordSuccess, INVALID } from '../../../lib/login.js'
import { passwordRefused } from '../../../lib/sso.js'
import { planState } from '../../../lib/org-limits.js'
import { publishedBrand } from '../../../lib/brand-store.js'
import { brandAllowed } from '../../../lib/brand.js'
import { appHome } from '../../../lib/oidc.js'
import { effectiveLocale } from '../../../lib/locale.js'
import { L, LANG_COOKIE } from '../../../lib/i18n.js'

// POST /api/session  { email, password }  → sign in
//
// Every refusal gets the same 401, so the response never tells whether an
// email has an account, whether it is locked or deactivated, or whether a
// password was right for an account that cannot sign in. The reason is in
// the audit log.
export const POST = publicRoute(async (req) => {
  const db = getDb()
  const body = await readJson(req)
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''
  const password = body.password

  const { rows } = await db.query(
    `SELECT u.id, u.org_id, u.email, u.role, COALESCE(u.is_active, true) AS is_active,
            u.password_hash, u.totp_enabled_at, o.status AS org_status
       FROM users u JOIN organizations o ON o.id = u.org_id
      WHERE lower(u.email) = $1
      LIMIT 1`,
    [email])
  const u = rows[0]

  const reserved = u ? await reserveAttempt(db, u.id) : null

  // Always run the password check, so timing does not tell which accounts exist.
  const ok = await verifyPassword(password, u?.password_hash)

  const refuse = async (reason) => {
    await audit(db, {
      req, orgId: u?.org_id ?? null, actor: u?.email ?? (email.slice(0, 200) || null),
      action: 'session.login', result: 'failed', details: { reason },
    })
    return json({ error: 'invalid_credentials', message: L(INVALID) }, 401)
  }

  if (!u) return refuse('unknown_email')
  if (!reserved) return refuse('locked')
  if (!ok) {
    await recordFailure(db, u.id, reserved)
    return refuse('bad_password')
  }
  if (!u.is_active) return refuse('inactive')
  if (u.org_status !== 'active') return refuse('org_suspended')
  if (!CONSOLE_ROLES.includes(u.role)) return refuse('role_without_console')
  // The organization signs in with its identity provider (lib/sso.js): only
  // after a right password, so this says nothing about who has an account.
  if (await passwordRefused(db, { email: u.email, orgId: u.org_id, role: u.role })) {
    await audit(db, { req, orgId: u.org_id, actor: u.email, action: 'session.login', result: 'failed', details: { reason: 'sso_required' } })
    return json({ error: 'sso_required', message: L('Tu organización ingresa con su proveedor de identidad: usa «Entrar con SSO».') }, 401)
  }

  // Second factor set up: the password only earns a challenge. The attempt
  // stays counted until the code is right (POST /api/session/mfa).
  if (u.totp_enabled_at) {
    if (needsRehash(u.password_hash)) {
      await db.query('UPDATE users SET password_hash = $2 WHERE id = $1', [u.id, await hashPassword(password)])
    }
    const challenge = await startChallenge(db, u.id)
    await audit(db, { req, orgId: u.org_id, actor: u.email, action: 'session.password_ok', details: { next: 'second_factor' } })
    return json({ mfa_required: true, challenge })
  }

  // Succeeds only if no concurrent failure locked the account meanwhile.
  if (!await recordSuccess(db, u.id, needsRehash(u.password_hash) ? await hashPassword(password) : null)) {
    return refuse('locked')
  }

  // An Owner or Admin without a second factor gets in only to set it up.
  const enrollmentOnly = mfaRequired(u.role)
  const token = await createSession(db, {
    userId: u.id, orgId: u.org_id, ip: clientIp(req), userAgent: req.headers.get('user-agent'), enrollmentOnly,
  })
  await audit(db, {
    req, session: { orgId: u.org_id, userId: u.id, email: u.email, role: u.role }, action: 'session.login',
    details: enrollmentOnly ? { mfa: 'enrollment_required' } : undefined,
  })

  const res = NextResponse.json({ ok: true, role: u.role, mfa_enrollment_required: enrollmentOnly })
  res.cookies.set(COOKIE, token, cookieOptions())
  // One sign-in for the applications too (lib/signin.js); not for a session
  // that can only set up its second factor.
  if (!enrollmentOnly) await startSignIn(db, req, res, { userId: u.id, orgId: u.org_id, amr: ['pwd'], ip: clientIp(req) })
  setLangCookie(res, await localeOfUser(db, u.id))
  return res
})

// GET /api/session → who is signed in, and what they may do, and the applications in the menu
export const GET = route('org.read', async (req, { session, db }) => {
  const permissions = {}
  if (!session.enrollmentOnly) {
    for (const p of Object.keys(PERMISSIONS)) {
      const scope = scopeFor(session.role, p)
      if (scope) permissions[p] = scope
    }
  }
  const mfa = await mfaStatus(db, session.userId)
  // The plan, so pages can show what it fixes before anyone tries (ADR-0020).
  const plan = await planState(db, session.orgId)
  // The brand in use (ADR-0031): its logos for the side bar.
  const brand = await publishedBrand(db, session.orgId)
  // Applications an Owner or Admin put in the menu (Aplicaciones): a name and an address.
  // The language the applications get (migration 055): the person's, or the organization's.
  const { rows: [lang] } = await db.query(
    `SELECT u.locale AS own, o.locale AS org FROM users u JOIN organizations o ON o.id = u.org_id WHERE u.id = $1`,
    [session.userId])
  const { rows: apps } = session.enrollmentOnly ? { rows: [] } : await db.query(
    `SELECT name, redirect_uris[1] AS uri FROM oidc_clients
      WHERE org_id = $1 AND console_link AND revoked_at IS NULL ORDER BY name LIMIT 10`, [session.orgId])
  const res = json({
    user: { id: session.userId, email: session.email, name: session.name, role: session.role, teamId: session.teamId,
            locale: lang?.own ?? null, effectiveLocale: effectiveLocale(lang?.own, lang?.org) },
    org:  { id: session.orgId, name: session.orgName, plan: plan.plan, managed: plan.managed, reached: plan.reached,
            locale: lang?.org ?? 'es', branding: brandAllowed(plan.features ?? null) },
    brand: brand ? { version: brand.version, logo_light: brand.assets.logo_light?.sha256 ?? null, logo_dark: brand.assets.logo_dark?.sha256 ?? null } : null,
    permissions,
    links: apps.map(a => ({ name: a.name, url: appHome(a.uri) })).filter(l => l.url),
    mfa: { enabled: mfa.enabled, required: mfaRequired(session.role), enrollmentRequired: !!session.enrollmentOnly },
  })
  // Chosen elsewhere (another browser, Mi organización): the pages follow (components/Sidebar.jsx).
  const eff = effectiveLocale(lang?.own, lang?.org)
  if (req.cookies?.get(LANG_COOKIE)?.value !== eff) setLangCookie(res, eff)
  return res
}, { duringEnrollment: true })

// DELETE /api/session → sign out, of the console and of the sign-in the
// applications share (lib/signin.js)
export const DELETE = publicRoute(async (req) => {
  const db = getDb()
  const token = req.cookies.get(COOKIE)?.value
  if (token) await revokeSession(db, token)
  const res = NextResponse.json({ ok: true })
  res.cookies.set(COOKIE, '', { ...cookieOptions(), maxAge: 0 })
  await clearSignIn(db, req, res)
  return res
})
