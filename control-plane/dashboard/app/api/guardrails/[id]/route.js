/**
 * One external guardrail (lib/guardrails.js, ADR-0024).
 *
 * PATCH  /api/guardrails/:id { description?, url?, secret?, settings?, timeoutMs?, failClosed?, enabled? }
 *        — the name and the kind stay: policies use the name
 * DELETE /api/guardrails/:id — refused while a policy uses it
 *
 * Turning one off stops it at once in every policy that uses it, with the
 * next sync: the way out when its service fails and it fails closed.
 */
export const dynamic = 'force-dynamic'
import { route, readJson, json, badRequest, notFound, conflict } from '../../../../lib/route.js'
import { audit } from '../../../../lib/audit.js'
import { secretHint } from '../../../../lib/secrets.js'
import { guardrailFields, missing } from '../../../../lib/guardrails.js'
import { COLUMNS } from '../route.js'
import { readGroupList } from '../../../../lib/gateway-groups.js'
import { encrypt } from '../../mcp-servers/route.js'
import { L } from '../../../../lib/i18n.js'

const idOf = (params) => {
  if (typeof params?.id !== 'string' || !/^grd_[0-9a-f]{16}$/.test(params.id)) throw notFound(L('Guardrail no encontrado.'))
  return params.id
}

export const PATCH = route('providers.manage', async (req, { session, db, params }) => {
  const id = idOf(await params)
  const { gatewayGroups, ...body } = await readJson(req)
  if (body.name !== undefined || body.kind !== undefined) {
    throw badRequest(L('El nombre y el tipo no cambian: las políticas usan el nombre. Crea otro guardrail.'))
  }
  const { rows: [now] } = await db.query('SELECT kind, url, settings, secret_hint FROM guardrails WHERE id = $1 AND org_id = $2', [id, session.orgId])
  if (!now) throw notFound(L('Guardrail no encontrado.'))
  const f = guardrailFields(body, { kind: now.kind })
  const why = missing(now.kind, {
    url: 'url' in f ? f.url : now.url,
    settings: f.settings ?? now.settings,
    hasSecret: 'secret' in f ? Boolean(f.secret) : Boolean(now.secret_hint),
  })
  if (why) throw badRequest(why)

  const sets = ['updated_by = $3', 'updated_at = now()']
  const values = [id, session.orgId, session.email]
  const put = (col, v) => { values.push(v); sets.push(`${col} = $${values.length}`) }
  if ('description' in f) put('description', f.description)
  if ('url' in f) put('url', f.url)
  if ('settings' in f) put('settings', JSON.stringify(f.settings))
  if ('secret' in f) { put('secret_encrypted', f.secret ? encrypt(f.secret) : null); put('secret_hint', secretHint(f.secret)) }
  if ('timeoutMs' in f) put('timeout_ms', f.timeoutMs)
  if ('failClosed' in f) put('fail_closed', f.failClosed)
  if ('enabled' in f) put('enabled', f.enabled)
  // Where it is available (ADR-0030); null: every group.
  const groups = gatewayGroups === undefined ? undefined : await readGroupList(db, session.orgId, gatewayGroups)
  if (groups !== undefined) { values.push(groups); sets.push(`gateway_groups = $${values.length}::uuid[]`) }
  const { rows: [row] } = await db.query(
    `UPDATE guardrails SET ${sets.join(', ')} WHERE id = $1 AND org_id = $2 RETURNING ${COLUMNS}`, values)
  const { secret, ...details } = f
  await audit(db, { req, session, action: 'guardrail.update', targetType: 'guardrail', targetId: row.name,
    details: { ...details, ...('secret' in f ? { secret: secret ? 'changed' : 'removed' } : {}), ...(groups !== undefined ? { gatewayGroups: groups } : {}) } })
  return json({ guardrail: row })
})

export const DELETE = route('providers.manage', async (req, { session, db, params }) => {
  const id = idOf(await params)
  const { rows: [g] } = await db.query('SELECT name FROM guardrails WHERE id = $1 AND org_id = $2', [id, session.orgId])
  if (!g) throw notFound(L('Guardrail no encontrado.'))
  const { rows: using } = await db.query(`
    SELECT name FROM policies
     WHERE org_id = $1 AND EXISTS (SELECT 1 FROM jsonb_array_elements(guardrails) u WHERE u->>'name' = $2)
     ORDER BY name`, [session.orgId, g.name])
  if (using.length) throw conflict(L('Lo usan las políticas {v1}. Quítalo de ellas primero.', { v1: using.map(p => p.name).join(', ') }))
  await db.query('DELETE FROM guardrails WHERE id = $1 AND org_id = $2', [id, session.orgId])
  await audit(db, { req, session, action: 'guardrail.delete', targetType: 'guardrail', targetId: g.name })
  return json({ ok: true })
})
