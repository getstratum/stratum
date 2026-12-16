/**
 * MCP servers of the session's organization (lib/mcp.js, ADR-0016).
 *
 * GET  /api/mcp-servers — list, with the policies that allow each one and
 *      the tools a gateway last saw on it (tools, tools_error, tools_at);
 *      never the credential, only its last characters
 * POST /api/mcp-servers { name, description?, url, authHeader?, secret?, enabled?, alwaysOn? }
 *      or with a GitHub App (ADR-0025): { …, authKind: 'github_app',
 *      githubAppId, githubInstallationId, privateKey, githubApiUrl? }
 *      or with a Google service account (ADR-0026): { …, authKind: 'google_sa',
 *      googleKey (its JSON key), googleScopes, googleSubject? }
 *
 * Gateways get them with the next sync and serve them at /mcp/<name>.
 */
export const dynamic = 'force-dynamic'
import { randomBytes } from 'node:crypto'
import { route, readJson, json, badRequest, conflict, HttpError } from '../../../lib/route.js'
import { audit } from '../../../lib/audit.js'
import { encryptSecret, secretHint } from '../../../lib/secrets.js'
import { serverFields } from '../../../lib/mcp.js'
import { resyncPeople } from '../../../lib/sync.js'
import { readGroupList } from '../../../lib/gateway-groups.js'
import { L } from '../../../lib/i18n.js'

export const COLUMNS = `id, name, description, url, auth_kind, auth_header, secret_hint,
  github_app_id, github_installation_id, github_api_url,
  google_scopes, google_subject, google_client_email, google_client_id, person_scopes, always_on, enabled, updated_by, updated_at,
  connector_id, connector_app, own_description, gateway_groups::text[] AS gateway_groups`
// What each server offers, as the gateways last reported it (ADR-0016, from 0.9).
const CATALOG = `tools, tools_error, tools_at`

export function encrypt(value) {
  try {
    return encryptSecret(value)
  } catch {
    throw new HttpError(500, 'encryption_failed', L('No se pudo cifrar la credencial: revisa STRATUM_ENCRYPTION_KEY.'))
  }
}

export const GET = route('providers.read', async (req, { session, db }) => {
  const { rows } = await db.query(`
    SELECT ${COLUMNS}, ${CATALOG},
           COALESCE((SELECT array_agg(p.name ORDER BY p.name) FROM policies p
                      WHERE p.org_id = s.org_id
                        AND EXISTS (SELECT 1 FROM unnest(p.mcp_tools) t WHERE t LIKE s.name || '/%')), '{}') AS policies
      FROM mcp_servers s
     WHERE s.org_id = $1
     ORDER BY s.name`, [session.orgId])
  return json({ servers: rows })
})

export const POST = route('providers.manage', async (req, { session, db }) => {
  // Where it is available (ADR-0030): gatewayGroups, null for every group.
  const { gatewayGroups, ...body } = await readJson(req)
  const groups = await readGroupList(db, session.orgId, gatewayGroups)
  const f = serverFields(body, { create: true })
  const kind = f.authKind ?? 'header'
  const app = kind === 'github_app'
  const google = kind === 'google_sa'
  const person = kind === 'sso_person'
  if (person && !f.personScopes) throw badRequest(L('Indica los scopes que necesita el servidor.'))
  if (!person && f.personScopes) throw badRequest(L('Esos scopes son de la cuenta de cada persona: authKind sso_person.'))
  if (person && (f.secret || f.authHeader)) throw badRequest(L('Con la cuenta de cada persona no hay encabezado: el gateway usa el permiso de quien pide.'))
  if (app && (!f.githubAppId || !f.githubInstallationId || !f.privateKey)) throw badRequest(L('Una GitHub App necesita su ID, el de la instalación y la clave privada.'))
  if (!app && f.privateKey) throw badRequest(L('La clave privada es de una GitHub App: authKind github_app.'))
  if (google && (!f.googleKey || !f.googleScopes)) throw badRequest(L('Una cuenta de servicio de Google necesita su clave (JSON) y los scopes delegados.'))
  if (!google && (f.googleKey || f.googleScopes || f.googleSubject)) throw badRequest(L('La clave y los scopes son de una cuenta de servicio de Google: authKind google_sa.'))
  if ((app || google) && (f.secret || f.authHeader)) throw badRequest(L('Una credencial a la vez: el valor de un encabezado, la clave de una GitHub App o la de una cuenta de servicio de Google.'))
  if (kind === 'header' && f.secret && !f.authHeader) throw badRequest(L('Indica en qué encabezado va la credencial (por ejemplo Authorization).'))
  const id = `mcp_${randomBytes(8).toString('hex')}`
  const [secret, hint] = app ? [f.privateKey, f.privateKeyHint] : google ? [f.googleKey, f.googleKeyHint] : [f.secret, secretHint(f.secret)]
  try {
    const { rows: [row] } = await db.query(`
      INSERT INTO mcp_servers (id, org_id, name, description, url, auth_kind, auth_header, secret_encrypted, secret_hint,
                               github_app_id, github_installation_id, github_api_url,
                               google_scopes, google_subject, google_client_email, google_client_id, enabled, updated_by, always_on, person_scopes,
                               gateway_groups)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21::uuid[])
      RETURNING ${COLUMNS}`,
      [id, session.orgId, f.name, f.description ?? '', f.url, kind, kind === 'header' ? f.authHeader ?? null : null,
       secret ? encrypt(secret) : null, secret ? hint : null,
       app ? f.githubAppId : null, app ? f.githubInstallationId : null, app ? f.githubApiUrl ?? null : null,
       google ? f.googleScopes : null, google ? f.googleSubject ?? null : null, google ? f.googleClientEmail : null, google ? f.googleClientId : null,
       f.enabled ?? true, session.email, f.alwaysOn ?? false, person ? f.personScopes : null, groups])
    // Gateways get people's emails from now on (ADR-0026).
    if (google) await resyncPeople(db, session.orgId, { always: true })
    await audit(db, { req, session, action: 'mcp_server.create', targetType: 'mcp_server', targetId: f.name,
      details: app
        ? { url: f.url, authKind: 'github_app', githubAppId: f.githubAppId, githubInstallationId: f.githubInstallationId, githubApiUrl: f.githubApiUrl ?? null, key: f.privateKeyHint }
        : google
          ? { url: f.url, authKind: 'google_sa', serviceAccount: f.googleClientEmail, googleScopes: f.googleScopes, googleSubject: f.googleSubject ?? null, key: f.googleKeyHint }
          : person
            ? { url: f.url, authKind: 'sso_person', personScopes: f.personScopes, ...(groups ? { gatewayGroups: groups } : {}) }
            : { url: f.url, authHeader: f.authHeader ?? null, ...(groups ? { gatewayGroups: groups } : {}) } })
    return json({ server: row }, 201)
  } catch (err) {
    if (err.code === '23505') throw conflict(L('Ya hay un servidor MCP llamado {name}.', { name: f.name }))
    throw err
  }
})
