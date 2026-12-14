/**
 * lib/person-grants.js — each person's own grant to their data (ADR-0027,
 * migration 068).
 *
 * The organization's SSO provider may ask for data scopes besides signing
 * in (sso_providers.data_scopes: Gmail, Drive...). When it does, the
 * sign-in (lib/sso.js) asks for offline access too, and the grant the
 * provider gives is kept here, encrypted: the refresh token, the scopes
 * granted, and the current access token.
 *
 * Only the console refreshes a grant, with its row locked, so several
 * console replicas never refresh it at once and a rotated refresh token is
 * never lost. Gateways ask for a person's access token
 * (app/api/internal/person-token) and keep it until it expires; refresh
 * tokens never leave the console.
 *
 * A grant the provider refuses (revoked, a changed password, a testing
 * grant past its days) is marked failed: the next sign-in asks for consent
 * again (needsConsent). A grant ends with the person's access (revokeGrant).
 */

import { encryptSecret, decryptSecret } from './secrets.js'
import { withTransaction } from './route.js'

// An access token with less than this left is refreshed.
export const EXPIRING_MS = 2 * 60_000
const GOOGLE_REVOKE = 'https://oauth2.googleapis.com/revoke'

/** The person has to grant (again) on their next sign-in, or never did. */
export class ConsentRequired extends Error {
  constructor(reason) {
    super(reason)
    this.reason = reason
  }
}

const split = (s) => (typeof s === 'string' ? s.split(/\s+/).filter(Boolean) : [])
const covers = (granted, wanted) => wanted.every(s => granted.includes(s))

/** The scopes the provider says it granted, or those asked for when it says none. */
export function grantedScopes(tokens, requested) {
  const said = split(tokens?.scope)
  return said.length ? said : [...requested]
}

/**
 * Keeps what the provider gave at a sign-in that asked for data scopes: a
 * new grant when it brought a refresh token (only on consent), else the
 * fresh access token of the grant kept.
 */
export async function saveGrant(db, { orgId, userId, issuer, tokens, requested }) {
  if (!tokens?.access_token) return
  const expires = new Date(Date.now() + Math.max(60, Number(tokens.expires_in) || 3600) * 1000)
  if (typeof tokens.refresh_token === 'string' && tokens.refresh_token) {
    await db.query(
      `INSERT INTO person_grants (user_id, org_id, issuer, refresh_token_encrypted, scopes, access_token_encrypted, access_expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (user_id) DO UPDATE SET org_id = EXCLUDED.org_id, issuer = EXCLUDED.issuer,
         refresh_token_encrypted = EXCLUDED.refresh_token_encrypted, scopes = EXCLUDED.scopes,
         access_token_encrypted = EXCLUDED.access_token_encrypted, access_expires_at = EXCLUDED.access_expires_at,
         granted_at = now(), refreshed_at = NULL, failed_at = NULL, failure = NULL`,
      [userId, orgId, issuer, encryptSecret(tokens.refresh_token), grantedScopes(tokens, requested),
        encryptSecret(tokens.access_token), expires])
    return
  }
  await db.query(
    `UPDATE person_grants SET access_token_encrypted = $3, access_expires_at = $4
      WHERE user_id = $1 AND issuer = $2 AND failed_at IS NULL`,
    [userId, issuer, encryptSecret(tokens.access_token), expires])
}

/**
 * Whether the sign-in of `email` has to show the consent screen: without a
 * working grant that covers `scopes`, the provider gives no refresh token.
 */
export async function needsConsent(db, orgId, email, scopes) {
  if (!scopes?.length) return false
  const { rows: [g] } = await db.query(
    `SELECT g.scopes, g.failed_at FROM person_grants g JOIN users u ON u.id = g.user_id
      WHERE g.org_id = $1 AND lower(u.email) = $2`, [orgId, String(email ?? '').trim().toLowerCase()])
  return !g || Boolean(g.failed_at) || !covers(g.scopes ?? [], scopes)
}

/**
 * The person's access token, covering `scopes`, with at least EXPIRING_MS
 * left: { accessToken, expiresAt }. Refreshes it when it has to, holding the
 * grant's row. Throws ConsentRequired when there is no grant that can serve,
 * or the provider refused it; other errors when the provider could not be
 * asked.
 */
export async function personToken(pool, { orgId, userId, scopes, fetchImpl = fetch, providerConfig }) {
  const out = await withTransaction(pool, async (db) => {
    const { rows: [g] } = await db.query(
      `SELECT g.*, p.issuer AS provider_issuer, p.client_id, p.client_secret_encrypted, p.enabled
         FROM person_grants g JOIN sso_providers p ON p.org_id = g.org_id
        WHERE g.user_id = $1 AND g.org_id = $2
        FOR UPDATE OF g`, [userId, orgId])
    if (!g) throw new ConsentRequired('never granted')
    if (!g.enabled || g.provider_issuer !== g.issuer) throw new ConsentRequired('granted to another provider')
    if (g.failed_at) throw new ConsentRequired(`refused by the provider: ${g.failure ?? ''}`.trim())
    if (!covers(g.scopes ?? [], scopes)) throw new ConsentRequired('the scopes granted do not cover the server')
    if (g.access_token_encrypted && g.access_expires_at && g.access_expires_at.getTime() - Date.now() > EXPIRING_MS) {
      return { accessToken: decryptSecret(g.access_token_encrypted), expiresAt: g.access_expires_at }
    }
    const doc = await providerConfig(g.issuer, fetchImpl)
    const res = await fetchImpl(doc.token_endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams({
        grant_type: 'refresh_token', refresh_token: decryptSecret(g.refresh_token_encrypted),
        client_id: g.client_id, client_secret: decryptSecret(g.client_secret_encrypted),
      }),
      signal: AbortSignal.timeout(10_000),
    })
    const t = await res.json().catch(() => ({}))
    if (!res.ok || typeof t.access_token !== 'string') {
      const why = `${res.status} ${t.error ?? ''} ${t.error_description ?? ''}`.trim().slice(0, 300)
      // invalid_grant: revoked, expired, a changed password. The next sign-in asks again.
      if (t.error === 'invalid_grant') {
        await db.query('UPDATE person_grants SET failed_at = now(), failure = $2, access_token_encrypted = NULL WHERE user_id = $1', [userId, why])
        // Returned, not thrown: thrown, the transaction would undo the mark.
        return { refused: why }
      }
      throw new Error(`the provider did not refresh the grant: ${why}`)
    }
    const expiresAt = new Date(Date.now() + Math.max(60, Number(t.expires_in) || 3600) * 1000)
    // A provider that rotates refresh tokens sends the new one: kept, the old one no longer works.
    await db.query(
      `UPDATE person_grants SET access_token_encrypted = $2, access_expires_at = $3, refreshed_at = now(),
              refresh_token_encrypted = COALESCE($4, refresh_token_encrypted), failure = NULL
        WHERE user_id = $1`,
      [userId, encryptSecret(t.access_token), expiresAt, t.refresh_token ? encryptSecret(t.refresh_token) : null])
    return { accessToken: t.access_token, expiresAt }
  })
  if (out.refused) throw new ConsentRequired(`refused by the provider: ${out.refused}`)
  return out
}

/**
 * Ends the grants of these people (or of the whole organization): deleted
 * here, and revoked at the provider, best effort (Google's revoke endpoint,
 * or the provider's revocation_endpoint when its discovery document has one).
 */
export async function revokeGrants(db, { orgId, userIds = null, fetchImpl = fetch, providerConfig }) {
  const { rows } = await db.query(
    `DELETE FROM person_grants g USING sso_providers p
      WHERE g.org_id = $1 AND p.org_id = g.org_id ${userIds ? 'AND g.user_id = ANY($2::uuid[])' : ''}
      RETURNING g.issuer, g.refresh_token_encrypted, p.client_id, p.client_secret_encrypted`,
    userIds ? [orgId, userIds] : [orgId])
  // Grants whose provider is gone are deleted too.
  if (!userIds) await db.query('DELETE FROM person_grants WHERE org_id = $1', [orgId])
  else await db.query('DELETE FROM person_grants WHERE org_id = $1 AND user_id = ANY($2::uuid[])', [orgId, userIds])
  for (const g of rows) {
    try {
      const token = decryptSecret(g.refresh_token_encrypted)
      let url = null
      if (/^https:\/\/accounts\.google\.com\/?$/.test(g.issuer)) url = GOOGLE_REVOKE
      else url = (await providerConfig(g.issuer, fetchImpl)).revocation_endpoint ?? null
      if (!url) continue
      await fetchImpl(url, {
        method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token, token_type_hint: 'refresh_token', client_id: g.client_id, client_secret: decryptSecret(g.client_secret_encrypted) }),
        signal: AbortSignal.timeout(10_000),
      })
    } catch (err) {
      console.warn(`[grants] could not revoke a grant at ${g.issuer}: ${err.message}`)
    }
  }
  return rows.length
}
