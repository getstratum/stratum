/**
 * lib/machine-clients.js — OAuth 2.0 client credentials for the API v1
 * (migration 059, docs/console/api-v1.md#oauth-20-client-credentials).
 *
 * A machine client is what a service token is (a name, scopes, the whole
 * organization, never a person) without a long-lived secret in the caller:
 *
 *   POST {issuer}/api/oidc/token
 *        grant_type=client_credentials [&scope=users.read teams.read]
 *        with client_secret_basic, client_secret_post, or private_key_jwt
 *        (client_assertion_type=urn:ietf:params:oauth:client-assertion-type:jwt-bearer,
 *        client_assertion=<a JWT signed with the client's key>, RFC 7523)
 *   → { access_token, token_type: "Bearer", expires_in: 900, scope }
 *
 * The access token is a JWT (RFC 9068, typ at+jwt) signed with the console's
 * OIDC key, for the audience {issuer}/api/v1. /api/v1 reads it as it reads a
 * service token, and checks on every request that the client is still
 * there: revoking it, or taking a scope away, takes effect at once, not
 * when the token expires. Needs STRATUM_CONSOLE_URL (the issuer), as the
 * applications' sign-in does.
 */
import { constants, createHash, createPublicKey, randomBytes, timingSafeEqual, verify } from 'node:crypto'
import { issuer, publicKeys, signingKey, signJwt } from './oidc.js'
import { SCOPES } from './service-token-scopes.js'
import { HttpError } from './http-error.js'
import { L } from './i18n.js'

export const CLIENT_ID_PREFIX = 'mc_'
export const SECRET_PREFIX = 'stcs_'
export const ACCESS_TOKEN_SECONDS = 900
export const ROTATION_HOURS = 24
export const ASSERTION_TYPE = 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer'
// How far ahead a client's assertion may expire: they are made per request.
export const MAX_ASSERTION_SECONDS = 600
export const MAX_KEYS = 3
export const SIGNING_ALGS = ['RS256', 'PS256', 'ES256']

const sha256 = (v) => createHash('sha256').update(v).digest('hex')
const bad = (message) => new HttpError(400, 'bad_request', message)

/** Where the console's access tokens are for. */
export const audience = (iss = issuer()) => `${iss}/api/v1`
export const tokenEndpoint = (iss = issuer()) => `${iss}/api/oidc/token`

export const newClientId = () => `${CLIENT_ID_PREFIX}${randomBytes(12).toString('hex')}`

export function newSecret() {
  const raw = `${SECRET_PREFIX}${randomBytes(32).toString('base64url')}`
  return { raw, hash: sha256(raw), hint: `…${raw.slice(-4)}` }
}

// What the console shows of a client (never a hash).
export const CLIENT_COLUMNS = `c.id, c.client_id, c.name, c.auth_method, c.secret_hint, c.previous_expires_at,
  c.public_keys, c.scopes, c.created_at, c.updated_at, c.last_used_at, c.revoked_at, u.email AS created_by_email`

// ── Keys a client signs with ──────────────────────────────────────────────

/** RFC 7638 thumbprint of a public JWK: its kid when it has none. */
function thumbprint(jwk) {
  const members = jwk.kty === 'RSA' ? { e: jwk.e, kty: 'RSA', n: jwk.n } : { crv: jwk.crv, kty: 'EC', x: jwk.x, y: jwk.y }
  return createHash('sha256').update(JSON.stringify(members)).digest('base64url')
}

/**
 * The public keys a client signs with, from what a person pasted: a PEM
 * public key, a JWK, a list of JWKs or a JWK set. RSA of 2048 bits or more,
 * or EC P-256. Returns public JWKs with a kid; never keeps a private part.
 */
export function parsePublicKeys(value) {
  let items
  if (typeof value === 'string' && value.includes('-----BEGIN')) {
    if (/PRIVATE KEY/.test(value)) throw bad(L('Es una clave privada: pega la pública. La privada no sale de donde corre el cliente.'))
    items = value.match(/-----BEGIN [A-Z ]+-----[\s\S]+?-----END [A-Z ]+-----/g) ?? []
  } else {
    let v = value
    if (typeof v === 'string') {
      try { v = JSON.parse(v) } catch { throw bad(L('Las claves van en PEM o como JWK (JSON).')) }
    }
    items = Array.isArray(v) ? v : Array.isArray(v?.keys) ? v.keys : [v]
  }
  if (!items.length) throw bad(L('Falta la clave pública con la que firma el cliente.'))
  if (items.length > MAX_KEYS) throw bad(L('Un cliente tiene hasta {max} claves.', { max: MAX_KEYS }))
  const out = []
  for (const item of items) {
    if (item && typeof item === 'object' && ('d' in item || 'p' in item)) {
      throw bad(L('Es una clave privada: pega la pública. La privada no sale de donde corre el cliente.'))
    }
    let key
    try {
      key = typeof item === 'string' ? createPublicKey(item) : createPublicKey({ key: item, format: 'jwk' })
    } catch {
      throw bad(L('Una de las claves no se pudo leer.'))
    }
    const d = key.asymmetricKeyDetails ?? {}
    const ok = (key.asymmetricKeyType === 'rsa' && d.modulusLength >= 2048) ||
      (key.asymmetricKeyType === 'ec' && d.namedCurve === 'prime256v1')
    if (!ok) throw bad(L('Las claves son RSA de 2048 bits o más, o EC P-256.'))
    const jwk = key.export({ format: 'jwk' })
    const given = typeof item === 'object' && typeof item.kid === 'string' && item.kid.trim() ? item.kid.trim().slice(0, 100) : null
    out.push({ ...jwk, kid: given ?? thumbprint(jwk), use: 'sig' })
  }
  if (new Set(out.map(k => k.kid)).size !== out.length) throw bad(L('Dos claves tienen el mismo kid.'))
  return out
}

/** { name, scopes, authMethod, publicKeys } from a body (camelCase). */
export function clientFields(body, { create = false } = {}) {
  const out = {}
  if (create || body.name !== undefined) {
    const name = typeof body.name === 'string' ? body.name.trim() : ''
    if (!name || name.length > 100) throw bad(L('El nombre es obligatorio (hasta 100 caracteres).'))
    out.name = name
  }
  if (create || body.scopes !== undefined) {
    const scopes = Array.isArray(body.scopes) ? [...new Set(body.scopes)] : []
    if (!scopes.length) throw bad(L('Elige al menos un permiso.'))
    const unknown = scopes.filter(s => !SCOPES.includes(s))
    if (unknown.length) throw bad(L('Permisos que un token no puede tener: {v1}.', { v1: unknown.join(', ') }))
    out.scopes = SCOPES.filter(s => scopes.includes(s))
  }
  if (create) {
    const method = body.authMethod ?? 'client_secret'
    if (!['client_secret', 'private_key_jwt'].includes(method)) throw bad(L('authMethod: client_secret o private_key_jwt.'))
    out.authMethod = method
  }
  if (body.publicKeys !== undefined && body.publicKeys !== null) out.publicKeys = parsePublicKeys(body.publicKeys)
  if (create && out.authMethod === 'private_key_jwt' && !out.publicKeys) throw bad(L('Falta la clave pública con la que firma el cliente.'))
  if (create && out.authMethod === 'client_secret' && out.publicKeys) throw bad(L('Un cliente con secreto no lleva claves.'))
  return out
}

// ── The token endpoint ────────────────────────────────────────────────────

/**
 * Which tokens the audit log records (STRATUM_AUDIT_CLIENT_TOKENS): only
 * the refusals (denied, the default: a client asks for one every 15
 * minutes, about a hundred a day each), or every token as well (all).
 */
export function auditTokens(env = process.env) {
  const v = (env.STRATUM_AUDIT_CLIENT_TOKENS ?? '').trim().toLowerCase()
  if (v === 'all') return 'all'
  if (v && v !== 'denied') console.warn(`[oauth] STRATUM_AUDIT_CLIENT_TOKENS=${v}: denied or all; using denied`)
  return 'denied'
}

/** An OAuth error for the token endpoint (RFC 6749 §5.2). */
export class OAuthError extends Error {
  constructor(status, error, description, client = null) {
    super(description)
    this.status = status
    this.error = error
    this.client = client
  }
}

const CLIENT_SQL = `
  SELECT c.id, c.org_id, c.client_id, c.name, c.auth_method, c.secret_hash, c.previous_secret_hash,
         c.previous_expires_at, c.public_keys, c.scopes
    FROM machine_clients c JOIN organizations o ON o.id = c.org_id
   WHERE c.client_id = $1 AND c.revoked_at IS NULL AND o.status = 'active'`

const sameHash = (a, b) => {
  if (!a || !b) return false
  const x = Buffer.from(a, 'hex')
  const y = Buffer.from(b, 'hex')
  return x.length === y.length && timingSafeEqual(x, y)
}

function b64json(part) {
  try {
    return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'))
  } catch {
    return null
  }
}

/** Checks a JWS signature with a public JWK, for RS256, PS256 or ES256. */
function signedBy(jwk, alg, input, signature) {
  let key
  try {
    key = createPublicKey({ key: jwk, format: 'jwk' })
  } catch {
    return false
  }
  const data = Buffer.from(input)
  if (alg === 'RS256' && jwk.kty === 'RSA') return verify('RSA-SHA256', data, key, signature)
  if (alg === 'PS256' && jwk.kty === 'RSA') {
    return verify('sha256', data, { key, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 }, signature)
  }
  if (alg === 'ES256' && jwk.kty === 'EC') return verify('sha256', data, { key, dsaEncoding: 'ieee-p1363' }, signature)
  return false
}

/**
 * The client a private_key_jwt assertion stands for (RFC 7523 §3): signed
 * by one of its keys, iss = sub = its client_id, for this issuer or its
 * token endpoint, not expired nor too far ahead, and its jti used once.
 */
async function clientByAssertion(db, assertion, now) {
  const parts = typeof assertion === 'string' && assertion.length <= 8192 ? assertion.split('.') : []
  const header = parts.length === 3 ? b64json(parts[0]) : null
  const claims = parts.length === 3 ? b64json(parts[1]) : null
  if (!header || !claims) throw new OAuthError(401, 'invalid_client', 'the client assertion is not a JWT')
  const id = claims.sub
  if (typeof id !== 'string' || id !== claims.iss || !id.startsWith(CLIENT_ID_PREFIX) || id.length > 100) {
    throw new OAuthError(401, 'invalid_client', 'the assertion\'s iss and sub must be the client_id')
  }
  const { rows: [c] } = await db.query(CLIENT_SQL, [id])
  if (!c) throw new OAuthError(401, 'invalid_client', 'unknown client')
  const refuse = (why) => new OAuthError(401, 'invalid_client', why, c)
  if (c.auth_method !== 'private_key_jwt') throw refuse('this client authenticates with its secret')
  if (!SIGNING_ALGS.includes(header.alg)) throw refuse(`alg must be one of ${SIGNING_ALGS.join(', ')}`)
  const keys = (c.public_keys ?? []).filter(k => !header.kid || k.kid === header.kid)
  if (!keys.some(k => signedBy(k, header.alg, `${parts[0]}.${parts[1]}`, Buffer.from(parts[2], 'base64url')))) {
    throw refuse('the assertion is not signed by a key of this client')
  }
  const aud = [].concat(claims.aud ?? [])
  if (!aud.some(a => a === issuer() || a === tokenEndpoint())) throw refuse(`aud must be ${issuer()} or ${tokenEndpoint()}`)
  if (typeof claims.exp !== 'number' || claims.exp <= now) throw refuse('the assertion expired')
  if (claims.exp > now + MAX_ASSERTION_SECONDS) throw refuse(`the assertion may last ${MAX_ASSERTION_SECONDS} s at most`)
  if (typeof claims.nbf === 'number' && claims.nbf > now + 60) throw refuse('the assertion is not valid yet')
  if (typeof claims.iat === 'number' && claims.iat > now + 60) throw refuse('the assertion was issued in the future')
  if (typeof claims.jti !== 'string' || !claims.jti || claims.jti.length > 200) throw refuse('the assertion needs a jti')
  await db.query('DELETE FROM machine_client_assertions WHERE expires_at < now()')
  const { rows: fresh } = await db.query(
    `INSERT INTO machine_client_assertions (client_id, jti, expires_at) VALUES ($1, $2, to_timestamp($3))
     ON CONFLICT DO NOTHING RETURNING 1`, [c.client_id, claims.jti, claims.exp])
  if (!fresh.length) throw refuse('this assertion was already used')
  return c
}

/** The client a secret stands for (or the previous one, for a day after a rotation). */
async function clientBySecret(db, id, secret) {
  if (typeof id !== 'string' || !id.startsWith(CLIENT_ID_PREFIX) || id.length > 100 || typeof secret !== 'string' || secret.length > 200) {
    throw new OAuthError(401, 'invalid_client', 'unknown client or wrong secret')
  }
  const { rows: [c] } = await db.query(CLIENT_SQL, [id])
  if (!c) throw new OAuthError(401, 'invalid_client', 'unknown client or wrong secret')
  if (c.auth_method !== 'client_secret') throw new OAuthError(401, 'invalid_client', 'this client authenticates with private_key_jwt', c)
  const given = sha256(secret)
  const previous = c.previous_expires_at && new Date(c.previous_expires_at) > new Date() && sameHash(given, c.previous_secret_hash)
  if (!sameHash(given, c.secret_hash) && !previous) throw new OAuthError(401, 'invalid_client', 'unknown client or wrong secret', c)
  return c
}

/**
 * A client_credentials request: { client, token } or throws OAuthError.
 * `creds` is { id, secret } from Basic or the form (lib/oidc.js).
 */
export async function clientCredentialsGrant(db, form, creds) {
  const now = Math.floor(Date.now() / 1000)
  let client
  if (form.get('client_assertion_type') || form.get('client_assertion')) {
    if (form.get('client_assertion_type') !== ASSERTION_TYPE) {
      throw new OAuthError(401, 'invalid_client', `client_assertion_type must be ${ASSERTION_TYPE}`)
    }
    if (creds.secret) throw new OAuthError(400, 'invalid_request', 'one client authentication method at a time')
    client = await clientByAssertion(db, form.get('client_assertion'), now)
    if (creds.id && creds.id !== client.client_id) throw new OAuthError(401, 'invalid_client', 'client_id does not match the assertion', client)
  } else {
    client = await clientBySecret(db, creds.id, creds.secret)
  }
  // RFC 8707: a resource, if named, is the API v1.
  const resource = form.get('resource')
  if (resource && resource.replace(/\/+$/, '') !== audience()) {
    throw new OAuthError(400, 'invalid_target', `the only resource is ${audience()}`, client)
  }
  const asked = (form.get('scope') ?? '').split(' ').filter(Boolean)
  const extra = asked.filter(s => !client.scopes.includes(s))
  if (extra.length) throw new OAuthError(400, 'invalid_scope', `this client does not have: ${extra.join(' ')}`, client)
  const scopes = asked.length ? client.scopes.filter(s => asked.includes(s)) : client.scopes
  const key = await signingKey(db)
  const iss = issuer()
  const accessToken = signJwt(key, {
    iss, sub: client.client_id, aud: audience(iss), client_id: client.client_id,
    org_id: client.org_id, scope: scopes.join(' '),
    iat: now, exp: now + ACCESS_TOKEN_SECONDS, jti: randomBytes(16).toString('hex'),
  }, 'at+jwt')
  await db.query('UPDATE machine_clients SET last_used_at = now() WHERE id = $1', [client.id])
  return {
    client,
    token: { access_token: accessToken, token_type: 'Bearer', expires_in: ACCESS_TOKEN_SECONDS, scope: scopes.join(' ') },
  }
}

// ── Using an access token ─────────────────────────────────────────────────

/** Whether a Bearer value is one of the console's access tokens (by its header). */
export function isAccessToken(raw) {
  if (typeof raw !== 'string' || raw.length > 4096 || !raw.startsWith('eyJ')) return false
  const parts = raw.split('.')
  return parts.length === 3 && b64json(parts[0])?.typ === 'at+jwt'
}

// The console's public keys, read again at most once a minute, or when a
// token names a key not seen yet (a new one was just made).
let keys = { at: 0, list: [] }
async function keyFor(db, kid) {
  const age = Date.now() - keys.at
  if (age > 60_000 || (!keys.list.some(k => k.kid === kid) && age > 2_000)) keys = { at: Date.now(), list: await publicKeys(db) }
  return keys.list.find(k => k.kid === kid) ?? null
}
export function resetKeyCache() { keys = { at: 0, list: [] } }

/** The claims of a valid access token for the API v1, or null. Only the signature and times: no client lookup. */
export async function verifyAccessToken(db, raw) {
  if (!isAccessToken(raw) || !issuer()) return null
  const [h, p, s] = raw.split('.')
  const header = b64json(h)
  const claims = b64json(p)
  if (header?.alg !== 'RS256' || !claims) return null
  const jwk = await keyFor(db, header.kid)
  if (!jwk || !signedBy(jwk, 'RS256', `${h}.${p}`, Buffer.from(s, 'base64url'))) return null
  const now = Math.floor(Date.now() / 1000)
  if (typeof claims.exp !== 'number' || claims.exp <= now) return null
  if (claims.iss !== issuer() || claims.aud !== audience() || typeof claims.client_id !== 'string') return null
  return claims
}

/**
 * The session an access token stands for, as lib/service-tokens.js makes
 * one for a service token, or null. Its scopes are those of the token that
 * the client still has.
 */
export async function loadClientSession(db, raw) {
  const claims = await verifyAccessToken(db, raw)
  if (!claims) return null
  const { rows: [c] } = await db.query(
    `SELECT c.id, c.org_id, c.client_id, c.name, c.scopes, o.name AS org_name
       FROM machine_clients c JOIN organizations o ON o.id = c.org_id
      WHERE c.client_id = $1 AND c.org_id::text = $2 AND c.revoked_at IS NULL AND o.status = 'active'`,
    [claims.client_id, String(claims.org_id)])
  if (!c) return null
  const asked = String(claims.scope ?? '').split(' ')
  return {
    service: { id: c.id, kind: 'client', clientId: c.client_id, name: c.name, scopes: c.scopes.filter(s => asked.includes(s)) },
    userId: null, orgId: c.org_id, orgName: c.org_name, teamId: null,
    email: `client:${c.name}`, name: c.name, role: 'service',
  }
}
