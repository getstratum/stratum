/**
 * Gateway groups of the session's organization (ADR-0030): which gateways
 * hold which agents, and with which providers.
 *
 * GET    /api/gateway-groups            — General and the others, with what each holds
 * POST   /api/gateway-groups            — { name, description }
 * PATCH  /api/gateway-groups?id=...     — { name?, description? }
 * DELETE /api/gateway-groups?id=...     — only without gateways or agents in it
 *
 * Gateways and agents change group in Gateways and Agentes; providers, MCP
 * servers and guardrails say where they are available in theirs.
 */

import { route, readJson, json, badRequest, notFound, conflict, withTransaction } from '@/lib/route'
import { audit } from '@/lib/audit'
import { GENERAL, covers, listGroups, forgetGroup } from '@/lib/gateway-groups'
import { L } from '../../../lib/i18n.js'

export const dynamic = 'force-dynamic'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function name(value) {
  if (typeof value !== 'string' || !value.trim()) throw badRequest(L('El nombre es obligatorio.'))
  const v = value.trim().slice(0, 60)
  if (v.toLowerCase() === L('General').toLowerCase() || v.toLowerCase() === 'general') throw badRequest(L('«General» ya existe: es el grupo de todo lo que no está en otro.'))
  return v
}

function description(value) {
  if (value == null) return ''
  if (typeof value !== 'string') throw badRequest(L('Descripción inválida.'))
  return value.trim().slice(0, 500)
}

function idOf(req) {
  const id = new URL(req.url).searchParams.get('id')
  if (!id || !UUID.test(id) || id === GENERAL) throw badRequest(L('id es obligatorio.'))
  return id
}

export const GET = route('gateways.read', async (req, { session, db }) => {
  const [groups, { rows: gateways }, { rows: agents }, { rows: providers }] = await Promise.all([
    listGroups(db, session.orgId),
    db.query(
      `SELECT COALESCE(gateway_group_id::text, $2) AS g,
              count(*)::int AS total,
              count(*) FILTER (WHERE last_seen_at > now() - INTERVAL '2 minutes')::int AS online
         FROM data_plane_instances WHERE org_id = $1 AND NOT disabled GROUP BY 1`,
      [session.orgId, GENERAL]),
    db.query(
      `SELECT COALESCE(gateway_group_id::text, $2) AS g, count(*)::int AS total
         FROM agents WHERE org_id = $1 AND COALESCE(is_active, true) GROUP BY 1`,
      [session.orgId, GENERAL]),
    db.query(
      `SELECT id, provider, display_name, gateway_groups::text[] AS gateway_groups
         FROM provider_configs WHERE org_id = $1 AND enabled AND NOT revoked ORDER BY display_name`,
      [session.orgId]),
  ])
  const by = (rows) => Object.fromEntries(rows.map(r => [r.g, r]))
  const gw = by(gateways), ag = by(agents)
  return json({
    groups: groups.map(g => ({
      ...g,
      gateways: gw[g.id]?.total ?? 0,
      gateways_online: gw[g.id]?.online ?? 0,
      agents: ag[g.id]?.total ?? 0,
      providers: providers.filter(p => covers(p.gateway_groups, g.id)).map(p => ({ id: p.id, provider: p.provider, display_name: p.display_name })),
    })),
  })
})

export const POST = route('gateways.manage', async (req, { session, db }) => {
  const body = await readJson(req)
  const values = { name: name(body.name), description: description(body.description) }
  let row
  try {
    ;({ rows: [row] } = await db.query(
      `INSERT INTO gateway_groups (org_id, name, description, created_by) VALUES ($1, $2, $3, $4)
       RETURNING id, name, description, created_at, created_by`,
      [session.orgId, values.name, values.description, session.email ?? null]))
  } catch (err) {
    if (err.code === '23505') throw conflict(L('Ya hay un grupo con ese nombre.'))
    throw err
  }
  await audit(db, { req, session, action: 'gateway_group.create', targetType: 'gateway_group', targetId: row.id, details: values })
  return json({ ...row, general: false }, 201)
})

export const PATCH = route('gateways.manage', async (req, { session, db }) => {
  const id = idOf(req)
  const body = await readJson(req)
  const fields = [], values = [], changed = {}
  if (body.name !== undefined) { values.push(name(body.name)); fields.push(`name = $${values.length}`); changed.name = values.at(-1) }
  if (body.description !== undefined) { values.push(description(body.description)); fields.push(`description = $${values.length}`); changed.description = values.at(-1) }
  if (!fields.length) throw badRequest(L('Nada para actualizar.'))
  values.push(id, session.orgId)
  let row
  try {
    ;({ rows: [row] } = await db.query(
      `UPDATE gateway_groups SET ${fields.join(', ')} WHERE id = $${values.length - 1} AND org_id = $${values.length}
       RETURNING id, name, description, created_at, created_by`, values))
  } catch (err) {
    if (err.code === '23505') throw conflict(L('Ya hay un grupo con ese nombre.'))
    throw err
  }
  if (!row) throw notFound(L('Grupo no encontrado.'))
  await audit(db, { req, session, action: 'gateway_group.update', targetType: 'gateway_group', targetId: id, details: changed })
  return json({ ...row, general: false })
})

export const DELETE = route('gateways.manage', async (req, { session, db }) => {
  const id = idOf(req)
  const removed = await withTransaction(db, async (tx) => {
    const { rows: [g] } = await tx.query(
      'SELECT id, name FROM gateway_groups WHERE id = $1 AND org_id = $2 FOR UPDATE', [id, session.orgId])
    if (!g) throw notFound(L('Grupo no encontrado.'))
    const { rows: [n] } = await tx.query(
      `SELECT (SELECT count(*) FROM data_plane_instances WHERE gateway_group_id = $1 AND NOT disabled)::int AS gateways,
              (SELECT count(*) FROM agents WHERE gateway_group_id = $1)::int AS agents`, [id])
    if (n.gateways || n.agents) {
      throw conflict(L('El grupo todavía tiene {gateways} gateways y {agents} agentes: muévelos a otro grupo primero.', n))
    }
    // Gateways already deregistered keep no group; lists that named it forget it.
    await tx.query('UPDATE data_plane_instances SET gateway_group_id = NULL WHERE gateway_group_id = $1', [id])
    await forgetGroup(tx, session.orgId, id)
    await tx.query('DELETE FROM gateway_groups WHERE id = $1', [id])
    return g
  })
  await audit(db, { req, session, action: 'gateway_group.delete', targetType: 'gateway_group', targetId: id, details: { name: removed.name } })
  return json({ deleted: id })
})
