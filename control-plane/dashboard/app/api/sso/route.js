/**
 * The organization's identity provider (lib/sso.js, migration 034).
 *
 * GET    /api/sso → { provider: {...} | null, callbackUrl }
 * PUT    /api/sso  { kind: "google" | "oidc", issuer? (oidc), clientId,
 *                    clientSecret? (kept when omitted), domains: [...],
 *                    enforce?, enabled?, provision?: "none" | "pending" }
 *                  → the provider (Owner)
 *
 * dataScopes (ADR-0027, migration 068): scopes asked for with every
 * sign-in besides signing in (Gmail, Drive...), offline: each person's grant
 * is kept for MCP servers whose credential is their own account. Turned off
 * ([] or null), every grant is revoked.
 *
 * provision "pending" (migration 065): someone of those domains who is not
 * in Users yet and signs in is created waiting for approval, without a team
 * (POST /api/users/approvals); "none": only people already created get in.
 * DELETE /api/sso → removed: everyone signs in with their password again
 *
 * Saving checks the provider's discovery document, so a typo in the
 * issuer shows here and not at the next sign-in.
 */
export const dynamic = 'force-dynamic'
import { route, readJson, json, badRequest } from '../../../lib/route.js'
import { audit } from '../../../lib/audit.js'
import { encryptSecret, secretHint, decryptSecret } from '../../../lib/secrets.js'
import { GOOGLE_ISSUER, callbackUrl, parseDomains, parseIssuer, providerConfig, providerProblem, refusedPublicDomains } from '../../../lib/sso.js'
import { resyncPeople } from '../../../lib/sync.js'
import { revokeGrants } from '../../../lib/person-grants.js'
import { personScopes } from '../../../lib/mcp.js'
import { ssoChanged } from '../../../lib/connectors.js'
import { L } from '../../../lib/i18n.js'

const shape = (r) => r && ({
  kind: r.kind, issuer: r.issuer, clientId: r.client_id, clientSecretHint: secretHint(decryptSecret(r.client_secret_encrypted)),
  domains: r.domains, enforce: r.enforce, enabled: r.enabled, provision: r.provision ?? 'none', dataScopes: r.data_scopes ?? [],
  updatedAt: r.updated_at,
})

export const GET = route('sso.read', async (req, { session, db }) => {
  const { rows: [r] } = await db.query('SELECT * FROM sso_providers WHERE org_id = $1', [session.orgId])
  return json({ provider: shape(r) ?? null, callbackUrl: callbackUrl() })
})

export const PUT = route('sso.manage', async (req, { session, db }) => {
  if (!callbackUrl()) throw badRequest(L('Falta la dirección pública de la consola (STRATUM_CONSOLE_URL): el proveedor necesita a dónde volver.'))
  const body = await readJson(req)
  const kind = body.kind
  if (!['google', 'oidc'].includes(kind)) throw badRequest(L('kind tiene que ser google u oidc.'))
  const iss = kind === 'google' ? GOOGLE_ISSUER : parseIssuer(body.issuer)
  const clientId = typeof body.clientId === 'string' ? body.clientId.trim() : ''
  if (!clientId || clientId.length > 300) throw badRequest(L('Falta el client ID.'))
  const domains = parseDomains(body.domains)
  const publicOnes = refusedPublicDomains(domains)
  if (publicOnes.length) {
    throw badRequest(L('{v1} es un correo público: cualquiera puede tener una dirección ahí, así que no identifica a la organización. Usa el dominio propio de la organización.', { v1: publicOnes.join(', ') }))
  }
  for (const k of ['enforce', 'enabled']) {
    if (body[k] !== undefined && typeof body[k] !== 'boolean') throw badRequest(L('{k} tiene que ser true o false.', { k }))
  }
  if (body.provision !== undefined && !['none', 'pending'].includes(body.provision)) {
    throw badRequest(L('provision tiene que ser none o pending.'))
  }
  const dataScopes = body.dataScopes === undefined ? undefined
    : body.dataScopes === null || (Array.isArray(body.dataScopes) && !body.dataScopes.length) || (typeof body.dataScopes === 'string' && !body.dataScopes.trim()) ? [] : personScopes(body.dataScopes)
  const { rows: [current] } = await db.query('SELECT * FROM sso_providers WHERE org_id = $1', [session.orgId])
  let secret = typeof body.clientSecret === 'string' ? body.clientSecret.trim() : ''
  if (!secret && !current) throw badRequest(L('Falta el client secret.'))
  if (secret.length > 500) throw badRequest(L('El client secret es demasiado largo.'))

  // A domain belongs to one organization's provider.
  const { rows: taken } = await db.query(
    'SELECT unnest(domains) AS d FROM sso_providers WHERE org_id <> $1', [session.orgId])
  const clash = domains.find(d => taken.some(t => t.d === d))
  if (clash) throw badRequest(L('{clash} ya ingresa con el proveedor de otra organización.', { clash }))
  // Its people: whoever turns enforcement on must not lock everyone else out by a typo.
  const { rows: [{ n }] } = await db.query(
    `SELECT count(*)::int AS n FROM users WHERE org_id = $1 AND split_part(lower(email), '@', 2) = ANY($2)`,
    [session.orgId, domains])
  if (body.enforce && n === 0) throw badRequest(L('Ninguna persona de la organización tiene un correo de esos dominios.'))

  try {
    await providerConfig(iss)
  } catch (err) {
    throw badRequest(providerProblem(iss, err))
  }

  const enc = secret ? encryptSecret(secret) : current.client_secret_encrypted
  // Another provider or another client: the grants were given to the old one.
  if (current && (current.issuer !== iss || current.client_id !== clientId)) {
    await revokeGrants(db, { orgId: session.orgId, providerConfig })
  }
  const { rows: [r] } = await db.query(
    `INSERT INTO sso_providers (org_id, kind, issuer, client_id, client_secret_encrypted, domains, enforce, enabled, provision, data_scopes)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     ON CONFLICT (org_id) DO UPDATE SET kind = EXCLUDED.kind, issuer = EXCLUDED.issuer, client_id = EXCLUDED.client_id,
       client_secret_encrypted = EXCLUDED.client_secret_encrypted, domains = EXCLUDED.domains,
       enforce = EXCLUDED.enforce, enabled = EXCLUDED.enabled, provision = EXCLUDED.provision,
       data_scopes = EXCLUDED.data_scopes, updated_at = now()
     RETURNING *`,
    [session.orgId, kind, iss, clientId, enc, domains, body.enforce ?? current?.enforce ?? false, body.enabled ?? current?.enabled ?? true,
      body.provision ?? current?.provision ?? 'none', dataScopes ?? current?.data_scopes ?? null])
  await audit(db, { req, session, action: 'sso.update', targetType: 'sso_provider', targetId: session.orgId,
    details: { kind, issuer: iss, domains, enforce: r.enforce, enabled: r.enabled, provision: r.provision, dataScopes: r.data_scopes ?? [], secretChanged: Boolean(secret), people: n } })
  // Whether gateways get people's emails for a Google service account
  // depends on SSO being enforced, and for which domains (ADR-0026).
  if (current?.enforce !== r.enforce || current?.enabled !== r.enabled || String(current?.domains) !== String(r.domains)) {
    await resyncPeople(db, session.orgId)
  }
  // No data scopes any more: the grants end (ADR-0027).
  if (current?.data_scopes?.length && !r.data_scopes?.length) {
    await revokeGrants(db, { orgId: session.orgId, providerConfig })
  }
  await turnOffConnectors(req, session, db)
  secret = ''
  return json({ provider: shape(r), callbackUrl: callbackUrl() })
})

// A connector's servers of each person's account need this provider
// (ADR-0028): another one, or none, turns them off.
async function turnOffConnectors(req, session, db) {
  const off = await ssoChanged(db, session.orgId)
  if (off.length) {
    await audit(db, { req, session, action: 'connector.servers_off', targetType: 'sso_provider', targetId: session.orgId, details: { servers: off } })
  }
}

export const DELETE = route('sso.manage', async (req, { session, db }) => {
  // Revoked first: revoking at the provider needs its client.
  await revokeGrants(db, { orgId: session.orgId, providerConfig })
  const { rowCount } = await db.query('DELETE FROM sso_providers WHERE org_id = $1', [session.orgId])
  if (rowCount) {
    await turnOffConnectors(req, session, db)
    await resyncPeople(db, session.orgId)
    await audit(db, { req, session, action: 'sso.delete', targetType: 'sso_provider', targetId: session.orgId })
  }
  return json({ ok: true })
})
