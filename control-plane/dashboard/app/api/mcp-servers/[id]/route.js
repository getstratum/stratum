/**
 * One MCP server (lib/mcp.js, ADR-0016).
 *
 * PATCH  /api/mcp-servers/:id { description?, url?, authHeader?, secret?, enabled?, authKind?,
 *        githubAppId?, githubInstallationId?, githubApiUrl?, privateKey? } — the name stays:
 *        agents and policies use it. Moving to authKind header leaves no
 *        credential unless one is sent; to github_app, the App's ids and key.
 * DELETE /api/mcp-servers/:id — refused while a policy allows it
 */
export const dynamic = 'force-dynamic'
import { route, readJson, json, badRequest, notFound, conflict } from '../../../../lib/route.js'
import { audit } from '../../../../lib/audit.js'
import { secretHint } from '../../../../lib/secrets.js'
import { serverFields } from '../../../../lib/mcp.js'
import { COLUMNS, encrypt } from '../route.js'
import { L } from '../../../../lib/i18n.js'

const idOf = (params) => {
  if (typeof params?.id !== 'string' || !/^mcp_[0-9a-f]{16}$/.test(params.id)) throw notFound(L('Servidor MCP no encontrado.'))
  return params.id
}

export const PATCH = route('providers.manage', async (req, { session, db, params }) => {
  const id = idOf(await params)
  const body = await readJson(req)
  if (body.name !== undefined) throw badRequest(L('El nombre no cambia: lo usan los agentes y las políticas. Crea otro servidor.'))
  const f = serverFields(body)
  const { rows: [now] } = await db.query(
    'SELECT auth_kind, auth_header, secret_hint, github_app_id, github_installation_id FROM mcp_servers WHERE id = $1 AND org_id = $2',
    [id, session.orgId])
  if (!now) throw notFound(L('Servidor MCP no encontrado.'))
  const kind = f.authKind ?? now.auth_kind
  const wasApp = now.auth_kind === 'github_app'

  const sets = ['updated_by = $3', 'updated_at = now()']
  const values = [id, session.orgId, session.email]
  const put = (col, v) => { values.push(v); sets.push(`${col} = $${values.length}`) }
  if ('description' in f) put('description', f.description)
  if ('url' in f) put('url', f.url)
  if ('enabled' in f) put('enabled', f.enabled)
  if (kind === 'github_app') {
    // A GitHub App (ADR-0025): its ids and its key; a key kept stays.
    if ('secret' in f || 'authHeader' in f) throw badRequest(L('Con una GitHub App la credencial es su clave privada, no un encabezado.'))
    const appId = f.githubAppId ?? now.github_app_id
    const inst = f.githubInstallationId ?? now.github_installation_id
    if (!appId || !inst || !(f.privateKey || (wasApp && now.secret_hint))) throw badRequest(L('Una GitHub App necesita su ID, el de la instalación y la clave privada.'))
    if (!wasApp) { put('auth_kind', 'github_app'); put('auth_header', null) }
    put('github_app_id', appId)
    put('github_installation_id', inst)
    if ('githubApiUrl' in f) put('github_api_url', f.githubApiUrl)
    if (f.privateKey) { put('secret_encrypted', encrypt(f.privateKey)); put('secret_hint', f.privateKeyHint) }
  } else {
    if (f.privateKey) throw badRequest(L('La clave privada es de una GitHub App: authKind github_app.'))
    // From a GitHub App to a header: its key goes, unless a value comes.
    const header = 'authHeader' in f ? f.authHeader : wasApp ? null : now.auth_header
    const kept = 'secret' in f ? false : wasApp ? false : Boolean(now.secret_hint)
    if ((f.secret || kept) && !header) throw badRequest(L('Indica en qué encabezado va la credencial.'))
    if (wasApp) {
      put('auth_kind', 'header')
      for (const col of ['github_app_id', 'github_installation_id', 'github_api_url']) put(col, null)
      if (!('secret' in f)) { put('secret_encrypted', null); put('secret_hint', null) }
    }
    if ('authHeader' in f || wasApp) put('auth_header', header)
    if ('secret' in f) { put('secret_encrypted', f.secret ? encrypt(f.secret) : null); put('secret_hint', secretHint(f.secret)) }
  }
  const { rows: [row] } = await db.query(
    `UPDATE mcp_servers SET ${sets.join(', ')} WHERE id = $1 AND org_id = $2 RETURNING ${COLUMNS}`, values)
  const { secret, privateKey, privateKeyHint, ...details } = f
  await audit(db, { req, session, action: 'mcp_server.update', targetType: 'mcp_server', targetId: row.name,
    details: { ...details, ...('secret' in f ? { secret: secret ? 'changed' : 'removed' } : {}), ...(privateKey ? { key: privateKeyHint } : {}) } })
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
  await db.query('DELETE FROM mcp_servers WHERE id = $1 AND org_id = $2', [id, session.orgId])
  await audit(db, { req, session, action: 'mcp_server.delete', targetType: 'mcp_server', targetId: s.name })
  return json({ ok: true })
})
