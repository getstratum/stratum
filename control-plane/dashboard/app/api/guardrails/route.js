/**
 * External guardrails of the session's organization (lib/guardrails.js,
 * ADR-0024).
 *
 * GET  /api/guardrails — list, with the policies that use each one; never
 *      the credential, only its last characters
 * POST /api/guardrails { name, kind, description?, url?, secret?, settings?,
 *      timeoutMs?, failClosed?, enabled? }
 *
 * Gateways get them with the next sync. The console never calls them.
 */
export const dynamic = 'force-dynamic'
import { randomBytes } from 'node:crypto'
import { route, readJson, json, badRequest, conflict } from '../../../lib/route.js'
import { audit } from '../../../lib/audit.js'
import { secretHint } from '../../../lib/secrets.js'
import { guardrailFields, missing } from '../../../lib/guardrails.js'
import { encrypt } from '../mcp-servers/route.js'
import { readGroupList } from '../../../lib/gateway-groups.js'
import { L } from '../../../lib/i18n.js'

export const COLUMNS = `id, name, kind, description, url, settings, secret_hint, timeout_ms, fail_closed, enabled, updated_by, updated_at,
  gateway_groups::text[] AS gateway_groups`

export const GET = route('providers.read', async (req, { session, db }) => {
  const { rows } = await db.query(`
    SELECT ${COLUMNS},
           COALESCE((SELECT array_agg(p.name ORDER BY p.name) FROM policies p
                      WHERE p.org_id = g.org_id
                        AND EXISTS (SELECT 1 FROM jsonb_array_elements(p.guardrails) u WHERE u->>'name' = g.name)), '{}') AS policies
      FROM guardrails g
     WHERE g.org_id = $1
     ORDER BY g.name`, [session.orgId])
  return json({ guardrails: rows })
})

export const POST = route('providers.manage', async (req, { session, db }) => {
  // Where it is available (ADR-0030): gatewayGroups, null for every group.
  const { gatewayGroups, ...body } = await readJson(req)
  const groups = await readGroupList(db, session.orgId, gatewayGroups)
  const f = guardrailFields(body, { create: true })
  const why = missing(f.kind, { url: f.url, settings: f.settings, hasSecret: Boolean(f.secret) })
  if (why) throw badRequest(why)
  const id = `grd_${randomBytes(8).toString('hex')}`
  try {
    const { rows: [row] } = await db.query(`
      INSERT INTO guardrails (id, org_id, name, kind, description, url, settings, secret_encrypted, secret_hint,
                              timeout_ms, fail_closed, enabled, updated_by, gateway_groups)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14::uuid[])
      RETURNING ${COLUMNS}`,
      [id, session.orgId, f.name, f.kind, f.description ?? '', f.url ?? null, JSON.stringify(f.settings ?? {}),
       f.secret ? encrypt(f.secret) : null, secretHint(f.secret), f.timeoutMs ?? 2000, f.failClosed ?? false,
       f.enabled ?? true, session.email, groups])
    await audit(db, { req, session, action: 'guardrail.create', targetType: 'guardrail', targetId: f.name,
      details: { kind: f.kind, url: f.url ?? null, settings: f.settings ?? {}, failClosed: f.failClosed ?? false, ...(groups ? { gatewayGroups: groups } : {}) } })
    return json({ guardrail: row }, 201)
  } catch (err) {
    if (err.code === '23505') throw conflict(L('Ya hay un guardrail llamado {name}.', { name: f.name }))
    throw err
  }
})
