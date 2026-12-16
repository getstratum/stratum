/**
 * lib/users.js — shared pieces of the people and agents routes.
 */

import { createHash, randomBytes } from 'node:crypto'
import { assignableRoles } from './authz.js'
import { forbidden, notFound, isUuid, badRequest } from './route.js'
import { L } from './i18n.js'

// Columns a console API may return about a user. Never password or key hashes.
export const USER_COLUMNS = `
  u.id, u.email, u.name, u.role, COALESCE(u.is_active, true) AS is_active,
  u.api_key_prefix, u.created_at, u.last_login_at,
  (u.password_hash IS NOT NULL) AS has_password,
  (u.api_key_hash  IS NOT NULL) AS has_api_key,
  (u.totp_enabled_at IS NOT NULL) AS has_mfa,
  COALESCE(u.app_access, true) AS app_access, u.locale,
  -- The organization's language (migration 055): Stratum Enterprise writes its
  -- notices in it, and each person's, for what goes to them.
  (SELECT o.locale FROM organizations o WHERE o.id = u.org_id) AS org_locale,
  COALESCE(u.locale, (SELECT o.locale FROM organizations o WHERE o.id = u.org_id), 'es') AS effective_locale,
  t.id AS team_id, t.name AS team_name,
  -- Someone who signed in with SSO and waits for approval (migration 065):
  -- 'pending' or 'rejected'; null for everyone else.
  u.approval, u.approval_reason, u.approval_at`

export function newApiKey(prefix) {
  const raw = `${prefix}${randomBytes(24).toString('hex')}`
  return {
    raw,
    hash:   createHash('sha256').update(raw).digest('hex'),
    prefix: raw.slice(0, prefix.length + 6) + '...',
  }
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
export const validEmail = (e) => typeof e === 'string' && e.length <= 254 && EMAIL_RE.test(e)

/**
 * The user `id` as the session may act on it, or 404/403:
 *   - another organization's user does not exist (404);
 *   - a 'team' scope only reaches users of the session's team (404);
 *   - a user whose current role the actor could not assign is out of reach
 *     (an admin cannot change an owner, a team manager only members).
 */
export async function loadManagedUser(db, session, id) {
  if (!isUuid(id)) throw notFound(L('Usuario no encontrado.'))
  const { rows } = await db.query(
    `SELECT u.id, u.email, u.role, COALESCE(u.is_active, true) AS is_active,
            u.team_id::text AS team_id, u.approval
       FROM users u WHERE u.id = $1 AND u.org_id = $2`,
    [id, session.orgId])
  const u = rows[0]
  if (!u) throw notFound(L('Usuario no encontrado.'))
  if (session.scope === 'team' && u.team_id !== session.teamId) throw notFound(L('Usuario no encontrado.'))
  if (!assignableRoles(session.role).includes(u.role)) {
    throw forbidden(L('Tu rol no puede modificar a esta persona.'))
  }
  return u
}

/** Fails if no other active owner would remain once `userId` stops being one. */
export async function assertAnotherOwner(db, orgId, userId) {
  const { rows } = await db.query(
    `SELECT count(*)::int AS n FROM users
      WHERE org_id = $1 AND role = 'owner' AND COALESCE(is_active, true) AND id <> $2`,
    [orgId, userId])
  if (rows[0].n === 0) throw forbidden(L('La organización tiene que conservar al menos un Owner activo.'))
}

// Columns a console API may return about an agent. Never the key hash.
export const AGENT_COLUMNS = `
  a.id, a.name, a.description, a.api_key_prefix, a.is_active, a.created_at,
  a.default_model, a.default_provider, COALESCE(a.delegates, false) AS delegates,
  t.id AS team_id, t.name AS team_name,
  a.gateway_group_id, (SELECT g.name FROM gateway_groups g WHERE g.id = a.gateway_group_id) AS gateway_group_name`

// An agent's fixed model (agents.default_provider / default_model): gateways
// send every request of the agent's key there (migration 021). Empty = none.
const PROVIDER_RE = /^[a-z0-9][a-z0-9-]{0,49}$/
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,99}$/

export function fixedModelProvider(value) {
  if (value == null || value === '') return null
  if (typeof value !== 'string' || !PROVIDER_RE.test(value.trim())) throw badRequest(L('Proveedor del modelo inválido.'))
  return value.trim()
}

export function fixedModel(value) {
  if (value == null || value === '') return null
  if (typeof value !== 'string' || !MODEL_RE.test(value.trim())) throw badRequest(L('Modelo inválido.'))
  return value.trim()
}

/**
 * Whether an agent's key may act for people (X-Stratum-User, migration
 * 028). Such a key reaches every person's policy in the organization, so
 * only an organization-wide scope may turn it on.
 */
export function delegatesFlag(value, session) {
  if (value === undefined) return undefined
  if (typeof value !== 'boolean') throw badRequest(L('delegates tiene que ser true o false.'))
  if (value && session.scope !== 'org') {
    throw forbidden(L('Solo Owner o Admin pueden hacer que un agente actúe en nombre de personas.'))
  }
  return value
}
