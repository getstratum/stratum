/**
 * One MCP server (lib/mcp.js, ADR-0016).
 *
 * PATCH  /api/mcp-servers/:id { description?, url?, authHeader?, secret?, enabled?, alwaysOn?, authKind?,
 *        githubAppId?, githubInstallationId?, githubApiUrl?, privateKey?,
 *        googleKey?, googleScopes?, googleSubject? } — the name stays:
 *        agents and policies use it. Moving to authKind header leaves no
 *        credential unless one is sent; to github_app, the App's ids and key;
 *        to google_sa, the service account's key and scopes.
 *        A server a connector manages (ADR-0028): its URL, credential and
 *        scopes are the connector's; { detach: true } makes it an ordinary
 *        server, kept as it is. A description written here wins over the
 *        connector's (own_description).
 * DELETE /api/mcp-servers/:id — refused while a policy allows it
 */
export const dynamic = 'force-dynamic'
import { route, readJson, json, badRequest, notFound, conflict } from '../../../../lib/route.js'
import { audit } from '../../../../lib/audit.js'
import { secretHint } from '../../../../lib/secrets.js'
import { serverFields } from '../../../../lib/mcp.js'
import { resyncPeople } from '../../../../lib/sync.js'
import { COLUMNS, encrypt } from '../route.js'
import { readGroupList } from '../../../../lib/gateway-groups.js'
import { L } from '../../../../lib/i18n.js'

const idOf = (params) => {
  if (typeof params?.id !== 'string' || !/^mcp_[0-9a-f]{16}$/.test(params.id)) throw notFound(L('Servidor MCP no encontrado.'))
  return params.id
}

export const PATCH = route('providers.manage', async (req, { session, db, params }) => {
  const id = idOf(await params)
  const body = await readJson(req)
  if (body.name !== undefined) throw badRequest(L('El nombre no cambia: lo usan los agentes y las políticas. Crea otro servidor.'))
  const detach = body.detach === true
  if (body.detach !== undefined && typeof body.detach !== 'boolean') throw badRequest(L('detach tiene que ser true o false.'))
  const { detach: _, gatewayGroups, ...fields } = body
  const f = serverFields(fields)
  // Where it is available (ADR-0030); null: every group.
  const groups = gatewayGroups === undefined ? undefined : await readGroupList(db, session.orgId, gatewayGroups)
  const { rows: [now] } = await db.query(
    `SELECT auth_kind, auth_header, secret_hint, github_app_id, github_installation_id, google_scopes, person_scopes, enabled,
            connector_id, connector_app
       FROM mcp_servers WHERE id = $1 AND org_id = $2`,
    [id, session.orgId])
  if (!now) throw notFound(L('Servidor MCP no encontrado.'))
  // A connector's server (ADR-0028): where it points and with what
  // credential is the connector's, until it is detached.
  const managed = now.connector_id && !detach
  const CONNECTOR_FIELDS = ['url', 'authKind', 'authHeader', 'secret', 'githubAppId', 'githubInstallationId', 'githubApiUrl',
    'privateKey', 'googleKey', 'googleScopes', 'googleSubject', 'personScopes']
  if (managed && CONNECTOR_FIELDS.some(k => k in f)) {
    throw badRequest(L('Lo maneja un conector: su dirección, credencial y scopes vienen de él. Desvincúlalo para cambiarlos.'))
  }
  const kind = f.authKind ?? now.auth_kind
  const was = now.auth_kind
  const moved = kind !== was

  const sets = ['updated_by = $3', 'updated_at = now()']
  const values = [id, session.orgId, session.email]
  const put = (col, v) => { values.push(v); sets.push(`${col} = $${values.length}`) }
  // What another kind of credential leaves behind goes when the kind changes.
  const clearApp = () => { for (const col of ['github_app_id', 'github_installation_id', 'github_api_url']) put(col, null) }
  const clearGoogle = () => { for (const col of ['google_scopes', 'google_subject', 'google_client_email', 'google_client_id']) put(col, null) }
  const clearPerson = () => put('person_scopes', null)
  if ('description' in f && managed && !f.description) {
    // Emptied: the connector's description again.
    const { rows: [c] } = await db.query(
      `SELECT c.applied, COALESCE(o.locale, 'es') AS locale FROM org_connectors c JOIN organizations o ON o.id = c.org_id
        WHERE c.org_id = $1 AND c.connector_id = $2`, [session.orgId, now.connector_id])
    const a = c?.applied?.apps?.find(x => x.name === now.connector_app)
    put('description', a?.description?.[c.locale] ?? a?.description?.es ?? '')
    put('own_description', false)
  } else if ('description' in f) {
    put('description', f.description)
    // Written here: it wins over the connector's.
    if (managed) put('own_description', true)
  }
  if (detach && now.connector_id) { put('connector_id', null); put('connector_app', null); if (!('description' in f)) put('own_description', false) }
  if ('url' in f) put('url', f.url)
  if ('enabled' in f) put('enabled', f.enabled)
  if ('alwaysOn' in f) put('always_on', f.alwaysOn)
  if (groups !== undefined) { values.push(groups); sets.push(`gateway_groups = $${values.length}::uuid[]`) }
  if (kind !== 'github_app' && (f.githubAppId || f.githubInstallationId || f.privateKey)) {
    throw badRequest(L('La clave privada es de una GitHub App: authKind github_app.'))
  }
  if (kind !== 'google_sa' && (f.googleKey || f.googleScopes || f.googleSubject)) {
    throw badRequest(L('La clave y los scopes son de una cuenta de servicio de Google: authKind google_sa.'))
  }
  if (kind !== 'sso_person' && f.personScopes) throw badRequest(L('Esos scopes son de la cuenta de cada persona: authKind sso_person.'))
  if (kind === 'github_app') {
    // A GitHub App (ADR-0025): its ids and its key; a key kept stays.
    if ('secret' in f || 'authHeader' in f) throw badRequest(L('Con una GitHub App la credencial es su clave privada, no un encabezado.'))
    const appId = f.githubAppId ?? now.github_app_id
    const inst = f.githubInstallationId ?? now.github_installation_id
    if (!appId || !inst || !(f.privateKey || (!moved && now.secret_hint))) throw badRequest(L('Una GitHub App necesita su ID, el de la instalación y la clave privada.'))
    if (moved) { put('auth_kind', 'github_app'); put('auth_header', null); clearGoogle(); clearPerson() }
    put('github_app_id', appId)
    put('github_installation_id', inst)
    if ('githubApiUrl' in f) put('github_api_url', f.githubApiUrl)
    if (f.privateKey) { put('secret_encrypted', encrypt(f.privateKey)); put('secret_hint', f.privateKeyHint) }
  } else if (kind === 'google_sa') {
    // A Google service account (ADR-0026): its key and scopes; a key kept stays.
    if ('secret' in f || 'authHeader' in f) throw badRequest(L('Con una cuenta de servicio de Google la credencial es su clave, no un encabezado.'))
    const scopes = f.googleScopes ?? (moved ? null : now.google_scopes)
    if (!scopes?.length || !(f.googleKey || (!moved && now.secret_hint))) {
      throw badRequest(L('Una cuenta de servicio de Google necesita su clave (JSON) y los scopes delegados.'))
    }
    if (moved) { put('auth_kind', 'google_sa'); put('auth_header', null); clearApp(); clearPerson() }
    put('google_scopes', scopes)
    if ('googleSubject' in f) put('google_subject', f.googleSubject)
    if (f.googleKey) {
      put('secret_encrypted', encrypt(f.googleKey)); put('secret_hint', f.googleKeyHint)
      put('google_client_email', f.googleClientEmail); put('google_client_id', f.googleClientId)
    }
  } else if (kind === 'sso_person') {
    // Each person's own account (ADR-0027): the scopes it needs, no secret here.
    if ('secret' in f || 'authHeader' in f) throw badRequest(L('Con la cuenta de cada persona no hay encabezado: el gateway usa el permiso de quien pide.'))
    const scopes = f.personScopes ?? (moved ? null : now.person_scopes)
    if (!scopes?.length) throw badRequest(L('Indica los scopes que necesita el servidor.'))
    if (moved) {
      put('auth_kind', 'sso_person'); put('auth_header', null); put('secret_encrypted', null); put('secret_hint', null)
      clearApp(); clearGoogle()
    }
    put('person_scopes', scopes)
  } else {
    // From an App or a service account to a header: its key goes, unless a value comes.
    const header = 'authHeader' in f ? f.authHeader : moved ? null : now.auth_header
    const kept = 'secret' in f ? false : moved ? false : Boolean(now.secret_hint)
    if ((f.secret || kept) && !header) throw badRequest(L('Indica en qué encabezado va la credencial.'))
    if (moved) {
      put('auth_kind', 'header')
      clearApp()
      clearGoogle()
      clearPerson()
      if (!('secret' in f)) { put('secret_encrypted', null); put('secret_hint', null) }
    }
    if ('authHeader' in f || moved) put('auth_header', header)
    if ('secret' in f) { put('secret_encrypted', f.secret ? encrypt(f.secret) : null); put('secret_hint', secretHint(f.secret)) }
  }
  const { rows: [row] } = await db.query(
    `UPDATE mcp_servers SET ${sets.join(', ')} WHERE id = $1 AND org_id = $2 RETURNING ${COLUMNS}`, values)
  // Whether gateways get people's emails may have changed (ADR-0026).
  if (was === 'google_sa' || kind === 'google_sa') await resyncPeople(db, session.orgId, { always: true })
  const { secret, privateKey, privateKeyHint, googleKey, googleKeyHint, googleClientEmail, googleClientId, ...details } = f
  await audit(db, { req, session, action: 'mcp_server.update', targetType: 'mcp_server', targetId: row.name,
    details: { ...details, ...('secret' in f ? { secret: secret ? 'changed' : 'removed' } : {}), ...(privateKey ? { key: privateKeyHint } : {}),
      ...(googleKey ? { key: googleKeyHint, serviceAccount: googleClientEmail } : {}),
      ...(detach && now.connector_id ? { detachedFrom: now.connector_id } : {}),
      ...(groups !== undefined ? { gatewayGroups: groups } : {}) } })
  return json({ server: row })
})

export const DELETE = route('providers.manage', async (req, { session, db, params }) => {
  const id = idOf(await params)
  const { rows: [s] } = await db.query('SELECT name FROM mcp_servers WHERE id = $1 AND org_id = $2', [id, session.orgId])
  if (!s) throw notFound(L('Servidor MCP no encontrado.'))
  const { rows: using } = await db.query(`
    SELECT name FROM policies
     WHERE org_id = $1 AND EXISTS (SELECT 1 FROM unnest(mcp_tools) t WHERE t LIKE $2 || '/%')
     ORDER BY name`, [session.orgId, s.name])
  if (using.length) throw conflict(L('Lo permiten las políticas {v1}. Quítalo de ellas primero.', { v1: using.map(p => p.name).join(', ') }))
  const { rows: [gone] } = await db.query('DELETE FROM mcp_servers WHERE id = $1 AND org_id = $2 RETURNING auth_kind', [id, session.orgId])
  if (gone?.auth_kind === 'google_sa') await resyncPeople(db, session.orgId, { always: true })
  await audit(db, { req, session, action: 'mcp_server.delete', targetType: 'mcp_server', targetId: s.name })
  return json({ ok: true })
})
