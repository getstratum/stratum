/**
 * lib/mcp.js — MCP servers and the tools a policy allows (ADR-0016,
 * migration 040).
 *
 * An MCP server is a name (what agents reach at <gateway>/mcp/<name>), its
 * address, and optionally one header the gateway adds to every request to
 * it (Authorization: Bearer ..., X-API-Key: ...), stored encrypted. Agents
 * never see that credential: they connect with their own Stratum key.
 *
 * Or its credential is a GitHub App (ADR-0025, migration 062): the App's
 * and the installation's ids, and its private key, encrypted as a header's
 * value is. The gateway signs a JWT with it and asks GitHub for the
 * installation token; the console never calls GitHub.
 *
 * Or a Google service account with domain-wide delegation (ADR-0026,
 * migration 066), for Google Workspace's MCP servers: its JSON key,
 * encrypted, and the scopes the Workspace administrator delegated. The
 * gateway acts as the person of each request (their email, which gateways
 * get only for people the organization's identity provider vouched for,
 * with SSO enforced; lib/sync.js), or as the server's mailbox for an agent
 * alone. The console never calls Google.
 *
 * A policy's mcp_tools lists what its teams may call: "server/*" (every tool
 * of that server) or "server/tool". Empty: no server.
 */

import { createHash, createPrivateKey, createPublicKey } from 'node:crypto'
import { badRequest } from './route.js'
import { L } from './i18n.js'

export const NAME_RE = /^[a-z0-9][a-z0-9-]{0,49}$/
export const TOOL_RE = /^[a-z0-9][a-z0-9-]{0,49}\/(\*|[A-Za-z0-9_][A-Za-z0-9_.\-/]{0,127})$/
const HEADER_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/
// Headers the gateway sets itself, or that would change what the request is.
const RESERVED = new Set(['host', 'content-length', 'content-type', 'accept', 'connection', 'transfer-encoding',
  'mcp-session-id', 'mcp-protocol-version', 'last-event-id', 'cookie'])

export const AUTH_KINDS = ['header', 'github_app', 'google_sa', 'sso_person']
// A scope as providers write them: Google's URLs, Microsoft Graph's
// (https://graph.microsoft.com/Mail.Send, or Mail.Send), openid's words.
const ANY_SCOPE_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/

/**
 * The scopes of each person's own account (ADR-0027): an array or a text,
 * one per line or space; 1 to 30.
 */
export function personScopes(v) {
  const list = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[\s,]+/) : null
  if (!list) throw badRequest(L('Los scopes: una lista, uno por línea.'))
  const out = [...new Set(list.map(s => String(s).trim()).filter(Boolean))].sort()
  const bad = out.find(s => !ANY_SCOPE_RE.test(s))
  if (bad) throw badRequest(L('{scope} no es un scope válido.', { scope: bad.slice(0, 80) }))
  if (!out.length || out.length > 30) throw badRequest(L('Los scopes: entre 1 y 30.'))
  return out
}
const SCOPE_RE = /^https:\/\/www\.googleapis\.com\/auth\/[a-z0-9._-]{1,100}$/
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/**
 * A Google service account's JSON key, checked: type service_account, its
 * email, an RSA private key, Google's token endpoint over https. Returns the
 * key as it came, and what is not secret: the account's email, its client
 * ID (the one to authorize for domain-wide delegation) and a hint.
 */
export function googleKey(text) {
  let k
  try { k = JSON.parse(typeof text === 'string' && text.length <= 16_384 ? text : '') } catch { k = null }
  if (!k || k.type !== 'service_account' || typeof k.client_email !== 'string' || !EMAIL_RE.test(k.client_email) || typeof k.private_key !== 'string') {
    throw badRequest(L('La clave de la cuenta de servicio: el archivo JSON que descargaste de Google Cloud, completo.'))
  }
  let key
  try { key = createPrivateKey({ key: k.private_key, format: 'pem' }) } catch { throw badRequest(L('La clave privada de la cuenta de servicio no se pudo leer: pega el JSON completo.')) }
  if (key.asymmetricKeyType !== 'rsa') throw badRequest(L('La clave privada de la cuenta de servicio no es RSA.'))
  if (k.token_uri !== undefined) {
    let u
    try { u = new URL(k.token_uri) } catch { u = null }
    if (!u || u.protocol !== 'https:') throw badRequest(L('El token_uri de la clave no es una URL https.'))
  }
  const clientId = /^[0-9]{1,30}$/.test(String(k.client_id ?? '')) ? String(k.client_id) : null
  const keyId = typeof k.private_key_id === 'string' ? k.private_key_id.slice(0, 8) : ''
  return { json: text.trim(), clientEmail: k.client_email, clientId, hint: keyId ? `${keyId}…` : k.client_email }
}

/** The scopes as an administrator sends them: an array or a text, one per line or space. */
export function googleScopes(v) {
  const list = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[\s,]+/) : null
  if (!list) throw badRequest(L('Los scopes: una lista de https://www.googleapis.com/auth/…'))
  const out = [...new Set(list.map(s => String(s).trim()).filter(Boolean))].sort()
  const bad = out.find(s => !SCOPE_RE.test(s))
  if (bad) throw badRequest(L('{scope} no es un scope de Google (https://www.googleapis.com/auth/…).', { scope: bad }))
  if (!out.length || out.length > 30) throw badRequest(L('Los scopes: entre 1 y 30, los mismos que delegaste en la consola de administración de Google.'))
  return out
}
const GH_ID_RE = /^[0-9]{1,20}$/

/**
 * A GitHub App's private key, checked: PEM, RSA (GitHub's are). Returns
 * the key as it came and a hint that is not secret: the SHA-256 of its
 * public key, as GitHub shows it in the App's settings.
 */
export function githubAppKey(pem) {
  if (typeof pem !== 'string' || pem.length > 16_384 || !/-----BEGIN (RSA )?PRIVATE KEY-----/.test(pem)) {
    throw badRequest(L('La clave privada de la GitHub App: el archivo .pem que descargaste, completo.'))
  }
  let key
  try { key = createPrivateKey({ key: pem.trim(), format: 'pem' }) } catch { throw badRequest(L('La clave privada no se pudo leer: pega el .pem completo.')) }
  if (key.asymmetricKeyType !== 'rsa') throw badRequest(L('La clave privada de una GitHub App es RSA.'))
  const der = createPublicKey(key).export({ type: 'spki', format: 'der' })
  return { pem: pem.trim() + '\n', hint: `SHA256:${createHash('sha256').update(der).digest('base64').slice(0, 12)}…` }
}

/** A server as an administrator sends it; `required`: on creation. */
export function serverFields(body, { create = false } = {}) {
  const out = {}
  if (create || body.name !== undefined) {
    if (typeof body.name !== 'string' || !NAME_RE.test(body.name)) {
      throw badRequest(L('Nombre: minúsculas, números y guiones, hasta 50; es la dirección /mcp/nombre.'))
    }
    out.name = body.name
  }
  if (body.description !== undefined) {
    if (typeof body.description !== 'string' || body.description.length > 300) throw badRequest(L('Descripción inválida.'))
    out.description = body.description.trim()
  }
  if (create || body.url !== undefined) {
    let u
    try { u = new URL(body.url) } catch { throw badRequest(L('URL inválida.')) }
    // Gateways reach it from the customer's network: an internal http
    // address is normal. The console never calls it.
    if (!['https:', 'http:'].includes(u.protocol)) throw badRequest(L('La URL tiene que ser http(s).'))
    if (u.username || u.password || u.hash) throw badRequest(L('La URL no puede llevar credenciales ni fragmento (#…): la credencial va aparte.'))
    out.url = body.url.trim()
  }
  if (body.authHeader !== undefined) {
    if (body.authHeader === null || body.authHeader === '') {
      out.authHeader = null
    } else if (typeof body.authHeader !== 'string' || !HEADER_RE.test(body.authHeader) || RESERVED.has(body.authHeader.toLowerCase())) {
      throw badRequest(L('Encabezado inválido: por ejemplo Authorization o X-API-Key.'))
    } else {
      out.authHeader = body.authHeader
    }
  }
  if (body.secret !== undefined) {
    if (body.secret === null || body.secret === '') {
      out.secret = null
    } else if (typeof body.secret !== 'string' || body.secret.length > 4096 || /[\r\n]/.test(body.secret)) {
      throw badRequest(L('Valor del encabezado inválido.'))
    } else {
      out.secret = body.secret.trim()
    }
  }
  if (body.enabled !== undefined) {
    if (typeof body.enabled !== 'boolean') throw badRequest(L('enabled tiene que ser true o false.'))
    out.enabled = body.enabled
  }
  // Applications offer it without the person choosing it (migration 067).
  if (body.alwaysOn !== undefined) {
    if (typeof body.alwaysOn !== 'boolean') throw badRequest(L('alwaysOn tiene que ser true o false.'))
    out.alwaysOn = body.alwaysOn
  }
  if (body.authKind !== undefined) {
    if (!AUTH_KINDS.includes(body.authKind)) throw badRequest(L('authKind: header, github_app, google_sa o sso_person.'))
    out.authKind = body.authKind
  }
  for (const [k, label] of [['githubAppId', L('El ID de la GitHub App')], ['githubInstallationId', L('El ID de la instalación')]]) {
    if (body[k] === undefined) continue
    const v = String(body[k] ?? '').trim()
    if (!GH_ID_RE.test(v)) throw badRequest(L('{label} es un número.', { label }))
    out[k] = v
  }
  if (body.githubApiUrl !== undefined) {
    if (body.githubApiUrl === null || body.githubApiUrl === '') {
      out.githubApiUrl = null
    } else {
      let u
      try { u = new URL(body.githubApiUrl) } catch { throw badRequest(L('La API de GitHub: una URL https, por ejemplo https://github.acme.com/api/v3.')) }
      if (u.protocol !== 'https:' || u.username || u.password || u.hash || u.search) throw badRequest(L('La API de GitHub: una URL https, por ejemplo https://github.acme.com/api/v3.'))
      out.githubApiUrl = body.githubApiUrl.trim().replace(/\/+$/, '')
    }
  }
  if (body.privateKey !== undefined) {
    const k = githubAppKey(body.privateKey)
    out.privateKey = k.pem
    out.privateKeyHint = k.hint
  }
  if (body.googleKey !== undefined) {
    const k = googleKey(body.googleKey)
    out.googleKey = k.json
    out.googleKeyHint = k.hint
    out.googleClientEmail = k.clientEmail
    out.googleClientId = k.clientId
  }
  if (body.googleScopes !== undefined) out.googleScopes = googleScopes(body.googleScopes)
  if (body.personScopes !== undefined) out.personScopes = personScopes(body.personScopes)
  if (body.googleSubject !== undefined) {
    if (body.googleSubject === null || body.googleSubject === '') {
      out.googleSubject = null
    } else if (typeof body.googleSubject !== 'string' || !EMAIL_RE.test(body.googleSubject.trim()) || body.googleSubject.length > 254) {
      throw badRequest(L('El buzón para los agentes: un email de tu Google Workspace, o vacío.'))
    } else {
      out.googleSubject = body.googleSubject.trim().toLowerCase()
    }
  }
  if ([out.privateKey, out.secret, out.googleKey].filter(Boolean).length > 1) {
    throw badRequest(L('Una credencial a la vez: el valor de un encabezado, la clave de una GitHub App o la de una cuenta de servicio de Google.'))
  }
  return out
}

/** A policy's mcpTools, validated: unique, sorted. */
export function mcpToolsField(v) {
  if (!Array.isArray(v) || v.length > 200 || v.some(t => typeof t !== 'string' || !TOOL_RE.test(t))) {
    throw badRequest(L('Herramientas MCP: una lista de servidor/* o servidor/herramienta.'))
  }
  return [...new Set(v)].sort()
}

/** Whether `tools` ("server/*", "server/tool") let a team call `tool` of `server`. */
export function toolAllowed(tools, server, tool) {
  const set = new Set(tools ?? [])
  return set.has(`${server}/*`) || set.has(`${server}/${tool}`)
}

// ── What each server offers (ADR-0016, from 0.9) ────────────────────────
// The gateways list each server's tools and report them; the console keeps
// the last report. It never calls the servers itself.

export const CATALOG_MAX_SERVERS = 200
export const CATALOG_MAX_TOOLS = 200
export const CATALOG_MAX_BYTES = 2 * 1024 * 1024
const TOOL_NAME_RE = /^[A-Za-z0-9_][A-Za-z0-9_.\-/]{0,127}$/

/**
 * A gateway's report, validated: [{ name, tools: [{ name, description,
 * read_only }], error }]. A malformed server or tool is left out; a body
 * that is not a report is a 400.
 */
export function catalogReport(body) {
  if (!body || typeof body !== 'object' || !Array.isArray(body.servers)) throw badRequest('Expected { instance_id, servers: [...] }.')
  if (body.servers.length > CATALOG_MAX_SERVERS) throw badRequest(`At most ${CATALOG_MAX_SERVERS} servers.`)
  const out = []
  for (const s of body.servers) {
    if (!s || typeof s.name !== 'string' || !NAME_RE.test(s.name)) continue
    const tools = Array.isArray(s.tools) ? s.tools : []
    out.push({
      name: s.name,
      tools: tools
        .filter(t => t && typeof t.name === 'string' && TOOL_NAME_RE.test(t.name))
        .slice(0, CATALOG_MAX_TOOLS)
        .map(t => ({
          name: t.name,
          description: typeof t.description === 'string' ? t.description.slice(0, 300) : '',
          read_only: t.read_only === true,
        })),
      error: typeof s.error === 'string' && s.error ? s.error.slice(0, 300) : null,
    })
  }
  return out
}

/** Keeps a gateway's report on its organization's servers; returns how many it updated. */
export async function storeCatalog(db, instance, servers) {
  let n = 0
  for (const s of servers) {
    const { rowCount } = await db.query(
      `UPDATE mcp_servers SET tools = $3, tools_error = $4, tools_at = now(), tools_gateway = $5
        WHERE org_id = $1 AND name = $2`,
      [instance.org_id, s.name, JSON.stringify(s.tools), s.error, instance.id])
    n += rowCount
  }
  return n
}
