/**
 * Gateway groups (ADR-0030): which gateways hold which agents, and with
 * which providers, MCP servers and guardrails.
 *
 * "General" is not a row: NULL where a column names one group
 * (data_plane_instances and agents .gateway_group_id), and GENERAL, the nil
 * UUID, inside a list of groups (provider_configs, mcp_servers and
 * guardrails .gateway_groups, where NULL means every group).
 */

import { HttpError } from './http-error.js'
import { L } from './i18n.js'

const badRequest = (message) => new HttpError(400, 'bad_request', message)
const conflict = (message) => new HttpError(409, 'conflict', message)

export const GENERAL = '00000000-0000-0000-0000-000000000000'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The group a gateway or an agent is in, as an id: GENERAL for NULL. */
export const groupId = (value) => value ?? GENERAL

/** Whether a list of groups (NULL: every group) includes `group`. */
export const covers = (list, group) => list == null || list.includes(group)

/** The organization's groups, General first (it has no row). */
export async function listGroups(db, orgId) {
  const { rows } = await db.query(
    `SELECT id, name, description, created_at, created_by
       FROM gateway_groups WHERE org_id = $1 ORDER BY lower(name)`,
    [orgId])
  return [{ id: GENERAL, name: L('General'), description: '', general: true }, ...rows.map(r => ({ ...r, general: false }))]
}

/**
 * A group a gateway or an agent goes to, from a request: null for General
 * (null, '' or GENERAL), else an id of the organization's groups.
 */
export async function readGroup(db, orgId, value) {
  if (value == null || value === '' || value === GENERAL) return null
  if (typeof value !== 'string' || !UUID.test(value)) throw badRequest(L('Grupo de gateways inválido.'))
  const { rows } = await db.query('SELECT id FROM gateway_groups WHERE id = $1 AND org_id = $2', [value, orgId])
  if (!rows[0]) throw badRequest(L('Ese grupo de gateways no existe.'))
  return rows[0].id
}

/**
 * Where something is available, from a request: null for every group, or a
 * list of the organization's groups (GENERAL for General), at least one.
 */
export async function readGroupList(db, orgId, value) {
  if (value == null) return null
  if (!Array.isArray(value) || value.length === 0 || value.length > 100) {
    throw badRequest(L('Elige al menos un grupo de gateways, o todos.'))
  }
  const ids = [...new Set(value)]
  if (ids.some(v => typeof v !== 'string' || !UUID.test(v))) throw badRequest(L('Grupo de gateways inválido.'))
  const named = ids.filter(v => v !== GENERAL)
  if (named.length) {
    const { rows } = await db.query('SELECT id FROM gateway_groups WHERE org_id = $1 AND id = ANY($2::uuid[])', [orgId, named])
    if (rows.length !== named.length) throw badRequest(L('Ese grupo de gateways no existe.'))
  }
  return ids.map(v => v.toLowerCase()).sort()
}

/**
 * No group may have two enabled configurations of the same provider that
 * serve requests to it by name: a gateway has one per provider (ADR-0030).
 * Route-only ones (migration 077) do not count: only a route that names
 * them reaches them. Throws 409 naming the other one.
 * `groups`: where the configuration being saved goes (null: every group).
 */
export async function checkProviderGroups(db, orgId, { id = null, provider, groups, enabled = true, routesOnly = false }) {
  if (!enabled || routesOnly) return
  const { rows } = await db.query(
    `SELECT id, display_name, gateway_groups FROM provider_configs
      WHERE org_id = $1 AND provider = $2 AND enabled AND NOT revoked AND NOT routes_only
        AND id IS DISTINCT FROM $3`,
    [orgId, provider, id])
  for (const other of rows) {
    const theirs = other.gateway_groups
    const overlap = groups == null || theirs == null || groups.some(g => theirs.includes(g))
    if (overlap) {
      throw conflict(L('{name} ya da este proveedor en alguno de esos grupos de gateways: cada grupo usa una sola configuración por proveedor, más las que son solo para rutas. Cambia sus grupos, márcala solo para rutas o desactívala primero.', { name: other.display_name }))
    }
  }
}

/** Takes a deleted group out of every list that names it. */
export async function forgetGroup(db, orgId, group) {
  for (const table of ['provider_configs', 'mcp_servers', 'guardrails']) {
    await db.query(
      `UPDATE ${table} SET gateway_groups = array_remove(gateway_groups, $2::uuid)
        WHERE org_id = $1 AND $2::uuid = ANY(gateway_groups)`,
      [orgId, group])
  }
}
