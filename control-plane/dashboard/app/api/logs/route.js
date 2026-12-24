export const dynamic = 'force-dynamic'
import { route, json, badRequest, isUuid } from '../../../lib/route.js'
import { parseDateRange, logsScope } from '../../../lib/usage.js'
import { GENERAL } from '../../../lib/gateway-groups.js'
import { L } from '../../../lib/i18n.js'

// Each row's time to the microsecond, for the API v1's cursor.
const CURSOR_AT = `, to_char(r.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at`

export const GET = route('logs.read', async (req, { session, db }) => {
  const sp = new URL(req.url).searchParams
  const params = []
  const conditions = [logsScope(session, 'r', params)]
  const add = (sql, value) => { params.push(value); conditions.push(sql.replace('?', `$${params.length}`)) }

  if ((sp.get('from') && sp.get('to')) || sp.get('period')) {
    const { from, to } = parseDateRange(sp)
    add('r.created_at >= ?', from)
    add('r.created_at <= ?', to)
  }
  const team = sp.get('team')
  if (team) {
    if (!isUuid(team)) throw badRequest(L('Equipo inválido.'))
    add('r.team_id = ?', team)
  }
  if (sp.get('provider')) add('r.provider = ?', sp.get('provider'))
  // The gateway group of the gateway that served it (ADR-0030), as it is now.
  const group = sp.get('gateway_group')
  if (group) {
    if (!isUuid(group)) throw badRequest(L('Grupo de gateways inválido.'))
    add(`COALESCE(gi.gateway_group_id, '${GENERAL}'::uuid) = ?::uuid`, group)
  }
  if (sp.get('model')) add('r.model_id ILIKE ?', `%${sp.get('model').replace(/[\\%_]/g, '\\$&')}%`)
  if (sp.get('status') === 'success') conditions.push('r.status_code < 400')
  if (sp.get('status') === 'error') conditions.push('r.status_code >= 400')
  // The page after one that ended at (before_at, before_id): the API v1's
  // cursor (lib/api-v1/routes.js), which asks with cursor=1 for each row's
  // time to the microsecond (a Date keeps milliseconds). Both, or neither.
  const beforeAt = sp.get('before_at')
  const beforeId = sp.get('before_id')
  if (beforeAt || beforeId) {
    if (!beforeAt || !isUuid(beforeId) || Number.isNaN(Date.parse(beforeAt))) throw badRequest(L('Cursor inválido.'))
    params.push(beforeAt, beforeId)
    conditions.push(`(r.created_at, r.id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`)
  }

  // How General is called in this language (it has no row).
  params.push(L('General'))
  const generalName = `$${params.length}`
  const limit = Math.min(Math.max(parseInt(sp.get('limit') ?? '100', 10) || 100, 1), 1000)
  params.push(limit)

  const { rows } = await db.query(`
    SELECT r.id, r.created_at, r.provider, r.model_id,
           r.tokens_input, r.tokens_output, r.tokens_cache_write, r.tokens_cache_read, r.cost_usd,
           host(r.client_ip) AS client_ip, r.user_agent,
           r.latency_ms, r.auth_ms, r.policy_ms, r.provider_ms, r.overhead_us,
           r.trace_id, r.status_code, r.error_message, r.labels, r.pii_types, r.images, r.audio_seconds, r.is_stream,
           t.name  AS team_name,
           u.email AS user_email,
           a.name  AS agent_name,
           gi.name AS gateway_name,
           -- The provider config that answered (migration 077), by its name now.
           r.provider_config_id, pc.display_name AS provider_config_name,
           -- What decided it (migration 073): the policy at its version
           -- then, and its version now (null when deleted).
           r.policy_id, r.policy_version, r.config_version, r.decision_versions,
           COALESCE(pv.content->>'name', p.name) AS policy_name, pv.at AS policy_version_at,
           p.version AS policy_current_version,
           COALESCE(gg.name, CASE WHEN gi.id IS NOT NULL THEN ${generalName}::text END) AS gateway_group_name${sp.get('cursor') === '1' ? CURSOR_AT : ''}
      FROM request_logs r
      LEFT JOIN teams  t ON t.id = r.team_id  AND t.org_id = r.org_id
      LEFT JOIN users  u ON u.id = r.user_id  AND u.org_id = r.org_id
      LEFT JOIN agents a ON a.id = r.agent_id AND a.org_id = r.org_id
      LEFT JOIN data_plane_instances gi ON gi.id = r.instance_id AND gi.org_id = r.org_id
      LEFT JOIN provider_configs pc ON pc.id = r.provider_config_id AND pc.org_id = r.org_id
      LEFT JOIN gateway_groups gg ON gg.id = gi.gateway_group_id
      LEFT JOIN policies p ON p.id = r.policy_id AND p.org_id = r.org_id
      LEFT JOIN policy_versions pv ON pv.policy_id = r.policy_id AND pv.version = r.policy_version AND pv.org_id = r.org_id
     WHERE ${conditions.join(' AND ')}
     ORDER BY r.created_at DESC, r.id DESC
     LIMIT $${params.length}
  `, params)
  // Versions come from a sequence (BIGINT, a string in pg): numbers here,
  // far below 2^53.
  for (const r of rows) {
    for (const k of ['policy_version', 'config_version', 'policy_current_version']) r[k] = r[k] == null ? null : Number(r[k])
  }
  return json(rows)
})
