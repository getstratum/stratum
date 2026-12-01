/**
 * Machine clients: OAuth 2.0 client credentials for the API v1
 * (lib/machine-clients.js).
 *
 * GET  /api/machine-clients → { clients, scopes, issuer, tokenEndpoint }
 * POST /api/machine-clients { name, scopes: [...], authMethod?, publicKeys? }
 *      → { client, secret }: a client_secret client's secret, this once;
 *      null for private_key_jwt (its private key never comes here)
 *
 * Neither a service token nor a machine client reaches these routes:
 * credentials do not make credentials.
 */
export const dynamic = 'force-dynamic'
import { route, readJson, json } from '../../../lib/route.js'
import { audit } from '../../../lib/audit.js'
import { issuer } from '../../../lib/oidc.js'
import { SCOPES } from '../../../lib/service-token-scopes.js'
import { CLIENT_COLUMNS, clientFields, newClientId, newSecret, tokenEndpoint } from '../../../lib/machine-clients.js'

export const GET = route('tokens.read', async (req, { session, db }) => {
  const { rows } = await db.query(
    `SELECT ${CLIENT_COLUMNS} FROM machine_clients c LEFT JOIN users u ON u.id = c.created_by
      WHERE c.org_id = $1 ORDER BY c.revoked_at NULLS FIRST, c.created_at DESC`, [session.orgId])
  const iss = issuer()
  return json({ clients: rows, scopes: SCOPES, issuer: iss, tokenEndpoint: iss ? tokenEndpoint(iss) : null })
}, { serviceTokens: false })

export const POST = route('tokens.manage', async (req, { session, db }) => {
  const f = clientFields(await readJson(req), { create: true })
  const secret = f.authMethod === 'client_secret' ? newSecret() : null
  const clientId = newClientId()
  const { rows: [row] } = await db.query(
    `INSERT INTO machine_clients (org_id, client_id, name, auth_method, secret_hash, secret_hint, public_keys, scopes, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
    [session.orgId, clientId, f.name, f.authMethod, secret?.hash ?? null, secret?.hint ?? null,
     f.publicKeys ? JSON.stringify(f.publicKeys) : null, f.scopes, session.userId ?? null])
  await audit(db, {
    req, session, action: 'machine_client.create', targetType: 'machine_client', targetId: row.id,
    details: { name: f.name, clientId, authMethod: f.authMethod, scopes: f.scopes, keys: f.publicKeys?.map(k => k.kid) },
  })
  const { rows: [client] } = await db.query(
    `SELECT ${CLIENT_COLUMNS} FROM machine_clients c LEFT JOIN users u ON u.id = c.created_by WHERE c.id = $1`, [row.id])
  return json({ client, secret: secret?.raw ?? null }, 201)
}, { serviceTokens: false })
