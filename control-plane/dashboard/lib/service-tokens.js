/**
 * lib/service-tokens.js — the console's API for automation (migration 036).
 *
 *   Authorization: Bearer stsvc_<random>
 *
 * A token carries a name, the permissions it was given (SCOPES, a subset of
 * lib/authz.js) and an expiry of at most a year. It acts on the whole
 * organization with role 'service': lib/route.js lets it through a route
 * only if the route's permission is one of its scopes and the route does
 * not opt out (sign-in, the account, second factors, tokens themselves).
 * Never as a person: no passwords, no Owners (lib/authz.js
 * assignableRoles), no tokens. What it does is in the audit log as
 * "token:<name>".
 */

import { randomBytes } from 'node:crypto'
import { hashToken } from './session.js'
import { badRequest } from './route.js'
import { SCOPES } from './service-token-scopes.js'
import { isAccessToken, loadClientSession } from './machine-clients.js'
import { L } from './i18n.js'

export { SCOPES }

export const PREFIX = 'stsvc_'
export const MAX_DAYS = 365
export const EXPIRY_CHOICES = [30, 90, 180, 365]

// What a token may be given. Left out on purpose: the session's own routes
// (org.read), anything that holds or hands out a secret of the organization
// (providers, gateways, applications, SSO) and tokens themselves.

/**
 * A Bearer token that looks like a service token, or like an access token
 * of a machine client (lib/machine-clients.js), or null.
 */
export function bearerToken(req) {
  const h = req.headers.get('authorization') ?? ''
  const m = /^bearer\s+(\S+)$/i.exec(h.trim())
  if (!m) return null
  if (m[1].startsWith(PREFIX) && m[1].length <= 128) return m[1]
  return isAccessToken(m[1]) ? m[1] : null
}

/** { name, scopes, days } from a request body, or a 400. */
export function parseNewToken(body) {
  const name = typeof body?.name === 'string' ? body.name.trim() : ''
  if (!name || name.length > 100) throw badRequest(L('El nombre es obligatorio (hasta 100 caracteres).'))
  const scopes = Array.isArray(body?.scopes) ? [...new Set(body.scopes)] : []
  if (!scopes.length) throw badRequest(L('Elige al menos un permiso.'))
  const unknown = scopes.filter(s => !SCOPES.includes(s))
  if (unknown.length) throw badRequest(L('Permisos que un token no puede tener: {v1}.', { v1: unknown.join(', ') }))
  const days = body?.expiresInDays ?? 90
  if (!Number.isInteger(days) || days < 1 || days > MAX_DAYS) throw badRequest(L('El vencimiento va de 1 a {MAX_DAYS} días.', { MAX_DAYS }))
  return { name, scopes: SCOPES.filter(s => scopes.includes(s)), days }
}

export const TOKEN_COLUMNS = `t.id, t.name, t.token_prefix, t.scopes, t.created_at, t.expires_at,
  t.last_used_at, t.revoked_at, u.email AS created_by_email`

/** Makes a token; the raw value is in the answer, this once. */
export async function createToken(db, { orgId, userId }, { name, scopes, days }) {
  const raw = `${PREFIX}${randomBytes(32).toString('base64url')}`
  const { rows: [t] } = await db.query(
    `INSERT INTO service_tokens (org_id, name, token_hash, token_prefix, scopes, created_by, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, now() + make_interval(days => $7))
     RETURNING id`,
    [orgId, name, hashToken(raw), raw.slice(0, PREFIX.length + 6), scopes, userId ?? null, days])
  return { id: t.id, raw }
}

/**
 * The session a service token stands for, or null: not revoked, not
 * expired, its organization active. Touches last_used_at at most once a
 * minute.
 */
export async function loadServiceSession(db, raw) {
  // A machine client's access token acts as a token with its scopes.
  if (isAccessToken(raw)) return loadClientSession(db, raw)
  if (typeof raw !== 'string' || !raw.startsWith(PREFIX)) return null
  const { rows: [t] } = await db.query(
    `UPDATE service_tokens t
        SET last_used_at = CASE WHEN t.last_used_at IS NULL OR t.last_used_at < now() - interval '1 minute'
                                THEN now() ELSE t.last_used_at END
       FROM organizations o
      WHERE t.token_hash = $1 AND o.id = t.org_id AND o.status = 'active'
        AND t.revoked_at IS NULL AND t.expires_at > now()
      RETURNING t.id, t.org_id, t.name, t.scopes, o.name AS org_name`,
    [hashToken(raw)])
  if (!t) return null
  return {
    service: { id: t.id, name: t.name, scopes: t.scopes },
    userId: null, orgId: t.org_id, orgName: t.org_name, teamId: null,
    email: `token:${t.name}`, name: t.name, role: 'service',
  }
}

// How far back a refusal counts: an app that asks for something every
// minute shows at once; one fixed a week ago stops showing.
export const MISSING_DAYS = 7

/**
 * What each token of the organization was refused for lack of a scope a
 * token can have (the Audit log's permission.denied, by lib/route.js): an
 * app that came to need one (the portal's brand.read, say) shows here, to
 * add it. By token id: [{ scope, times, last_at }], the most recent first;
 * scopes the token has now are left out.
 */
export async function missingScopes(db, orgId, tokens) {
  const { rows } = await db.query(
    `SELECT details->>'token' AS token, details->>'permission' AS scope, count(*)::int AS times, max(at) AS last_at
       FROM audit_log
      WHERE org_id = $1 AND action = 'permission.denied' AND at > now() - make_interval(days => $2)
        AND details ? 'token'
      GROUP BY 1, 2
      ORDER BY 4 DESC`, [orgId, MISSING_DAYS])
  const has = new Map(tokens.map(t => [t.id, t.scopes]))
  const out = {}
  for (const r of rows) {
    if (!SCOPES.includes(r.scope) || !has.has(r.token) || has.get(r.token).includes(r.scope)) continue
    ;(out[r.token] ??= []).push({ scope: r.scope, times: r.times, last_at: r.last_at })
  }
  return out
}

/** The scopes to add to a token: known ones, at least one. */
export function parseAddScopes(body) {
  const add = Array.isArray(body?.addScopes) ? [...new Set(body.addScopes)] : []
  if (!add.length) throw badRequest(L('Elige al menos un permiso.'))
  const unknown = add.filter(s => !SCOPES.includes(s))
  if (unknown.length) throw badRequest(L('Permisos que un token no puede tener: {v1}.', { v1: unknown.join(', ') }))
  return add
}
