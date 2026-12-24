/**
 * A policy as it was at a version (migration 073), and what changed since.
 *
 * Gateways from 1.4 record with each request the version of the policy
 * that applied; Requests shows that version's rules and how the policy
 * differs now, so "why was this allowed, or refused?" has an answer after
 * the policy changed. Every version is kept, also after the policy is
 * deleted.
 */

// The fields that say what a policy allows, in the order the policy dialog
// shows them. Anything else in a version (a column added later) goes after.
const ORDER = [
  'name', 'allow_all_models', 'allowed_models', 'allowed_providers', 'require_zdr', 'require_no_training', 'fallback_same_model', 'default_model', 'max_tokens_per_request',
  'monthly_token_quota', 'monthly_budget_usd', 'budget_enforced', 'pii_action', 'pii_type_actions', 'dlp_action',
  'guardrails', 'mcp_tools', 'people_instructions', 'revoked',
]
// Columns that never meant anything to a gateway (migration 010's pii_types).
const IGNORED = new Set(['pii_types'])

const same = (a, b) => JSON.stringify(norm(a)) === JSON.stringify(norm(b))
// Sets compare as sets; objects by key, whatever the order.
function norm(v) {
  if (Array.isArray(v)) return v.every(x => typeof x === 'string') ? [...v].sort() : v.map(norm)
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map(k => [k, norm(v[k])]))
  return v ?? null
}

/** The fields of a version's content, in the dialog's order. */
export function fieldsOf(content) {
  const keys = Object.keys(content ?? {}).filter(k => !IGNORED.has(k))
  return [...ORDER.filter(k => keys.includes(k)), ...keys.filter(k => !ORDER.includes(k)).sort()]
}

/** What differs between two versions' contents: [{ field, before, after }]. */
export function changes(before, after) {
  const fields = fieldsOf({ ...before, ...after })
  return fields.filter(f => !same(before?.[f], after?.[f])).map(f => ({ field: f, before: before?.[f] ?? null, after: after?.[f] ?? null }))
}

/**
 * The policy `policyId` of the organization at `version`, with the
 * policy as it is now and what changed between them; null when that
 * version is not kept (a gateway older than 1.4, or another organization's).
 */
export async function policyAt(db, orgId, policyId, version) {
  const { rows: [v] } = await db.query(
    `SELECT version::text, at, content FROM policy_versions WHERE org_id = $1 AND policy_id = $2 AND version = $3`,
    [orgId, policyId, version])
  if (!v) return null
  const { rows: [now] } = await db.query(
    `SELECT p.version::text, p.updated_at AS at, pv.content,
            (SELECT count(*)::int FROM policy_versions l WHERE l.policy_id = p.id AND l.version > $3) AS later
       FROM policies p
       LEFT JOIN policy_versions pv ON pv.policy_id = p.id AND pv.version = p.version
      WHERE p.org_id = $1 AND p.id = $2`,
    [orgId, policyId, version])
  return {
    policy_id: policyId,
    version: Number(v.version),
    at: v.at,
    content: v.content,
    current: now ? { version: Number(now.version), at: now.at, content: now.content ?? null, later: now.later } : null,
    changes: now?.content ? changes(v.content, now.content) : [],
  }
}
