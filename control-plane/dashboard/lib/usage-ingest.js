/**
 * Ingest of the per-request usage gateways report (ADR-0009, api/usage/v1).
 *
 * A batch is stored in one statement. Ownership is never taken from the
 * gateway: the organization is the reporting instance's, and a team, user
 * or agent ID that is not in that organization is stored as NULL. A record
 * of a key that acted for a person (user_id, from 0.4) is that person's
 * usage, made through the agent of the key. The cost
 * is computed here from the model catalog (ai_models, by model ID or
 * alias) at the organization's own price when it set one, not sent by
 * gateways.
 * Records already stored (same ID and time: a retried batch) are skipped.
 *
 * Each record also gets its estimated environmental impact (lib/impacts,
 * migration 032), computed here from its provider, model, output tokens and
 * duration; null when the model is not known.
 *
 * A record with an outcome is no request: it is how a task ended, as the
 * application said it (the gateway's ADR-0019, POST /v1/stratum/tasks), and
 * goes to task_outcomes (ingestOutcomes), not request_logs.
 */

import { isIP } from 'node:net'
import { estimate } from './impacts/index.js'
import { REFUSAL_REASONS, noteRefusals } from './webhooks.js'

export const MAX_RECORDS = 500
export const MAX_BODY_BYTES = 2 * 1024 * 1024

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const REASON_RE = /^[a-z0-9_]{1,64}$/
const FLAG_RE = /^[a-z0-9_]{1,40}$/
const INT32 = 2_147_483_647
const MAX_AGE_MS = 35 * 24 * 3600 * 1000 // older than the console's views
const MAX_SKEW_MS = 5 * 60 * 1000         // gateway clock ahead of ours

const isInt = (v, min, max) => Number.isInteger(v) && v >= min && v <= max
const clampInt = (v) => Math.min(v, INT32)

/**
 * Checks one record. Returns the normalized record, or null when it cannot
 * be stored (the rest of the batch still is).
 */
export function normalizeRecord(r, now = Date.now()) {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return null
  if (typeof r.id !== 'string' || !UUID_RE.test(r.id)) return null
  const ts = typeof r.ts === 'string' ? Date.parse(r.ts) : NaN
  if (!Number.isFinite(ts) || ts < now - MAX_AGE_MS || ts > now + MAX_SKEW_MS) return null
  if (typeof r.key_id !== 'string' || !r.key_id || r.key_id.length > 200) return null
  if (!isInt(r.status, 100, 599)) return null
  if (typeof r.stream !== 'boolean') return null
  for (const k of ['duration_ms', 'upstream_ms', 'tokens_in', 'tokens_out']) {
    if (!isInt(r[k], 0, Number.MAX_SAFE_INTEGER)) return null
  }
  const reason = r.reason == null || r.reason === '' ? 'ok' : r.reason
  if (typeof reason !== 'string' || !REASON_RE.test(reason)) return null
  const flags = r.content_flags ?? []
  if (!Array.isArray(flags) || flags.length > 20 || !flags.every(f => typeof f === 'string' && FLAG_RE.test(f))) return null
  const labels = r.labels ?? []
  if (!Array.isArray(labels) || labels.length > 8 || !labels.every(l => typeof l === 'string' && FLAG_RE.test(l))) return null
  const text = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '')
  // The task the request named, or the one an outcome ends (ADR-0019, from 0.9).
  const task = typeof r.task === 'string' && TASK_RE.test(r.task) ? r.task : null
  const end = outcomeOf(r)
  if (end && (!end.outcome || !task)) return null // an outcome of nothing cannot be stored
  // The part of the input written to or read from the prompt cache (from
  // 1.0): never more than the input it is part of.
  const tokensIn = clampInt(r.tokens_in)
  const cacheWrite = Math.min(isInt(r.tokens_cache_write, 0, Number.MAX_SAFE_INTEGER) ? clampInt(r.tokens_cache_write) : 0, tokensIn)
  const cacheRead = Math.min(isInt(r.tokens_cache_read, 0, Number.MAX_SAFE_INTEGER) ? clampInt(r.tokens_cache_read) : 0, tokensIn - cacheWrite)

  return {
    id: r.id.toLowerCase(),
    ts: new Date(ts).toISOString(),
    request_id: text(r.request_id, 128) || null,
    key_id: r.key_id,
    user_id: typeof r.user_id === 'string' && UUID_RE.test(r.user_id) ? r.user_id.toLowerCase() : null,
    team_id: typeof r.team_id === 'string' && UUID_RE.test(r.team_id) ? r.team_id.toLowerCase() : null,
    provider: text(r.provider, 50),
    model: text(r.model, 100),
    status: r.status,
    reason,
    stream: r.stream,
    duration_ms: clampInt(r.duration_ms),
    upstream_ms: clampInt(r.upstream_ms),
    tokens_in: tokensIn,
    tokens_out: clampInt(r.tokens_out),
    tokens_cache_write: cacheWrite,
    tokens_cache_read: cacheRead,
    // Where it came from (from 1.0): an address, and printable text.
    client_ip: typeof r.client_ip === 'string' && isIP(r.client_ip) ? r.client_ip : null,
    user_agent: typeof r.user_agent === 'string' ? (r.user_agent.replace(/[^\x20-\x7e]/g, '').trim().slice(0, 200) || null) : null,
    flags: [...new Set(flags)].join(','),
    labels: [...new Set(labels)].sort().join(','),
    // The route the request asked for (from 0.6); anything else is dropped.
    alias: typeof r.alias === 'string' && ALIAS_RE.test(r.alias) ? r.alias : null,
    // Images made and seconds of audio heard (ADR-0018, from 0.8).
    images: clampInt(r.images ?? 0),
    audio_seconds: typeof r.audio_seconds === 'number' && Number.isFinite(r.audio_seconds) && r.audio_seconds > 0
      ? Math.min(Math.round(r.audio_seconds * 100) / 100, 99999999) : 0,
    task,
    // The version of its instructions the application named (ADR-0019, from 0.9).
    agent_version: typeof r.agent_version === 'string' && VERSION_RE.test(r.agent_version) ? r.agent_version : null,
    // What decided it (from 1.4): the policy and its version, the
    // configuration's version, and each decision service's rules version.
    // Anything malformed is dropped, never the record.
    policy_id: typeof r.policy_id === 'string' && UUID_RE.test(r.policy_id) ? r.policy_id.toLowerCase() : null,
    policy_version: positive(r.policy_version),
    config_version: positive(r.config_version),
    decision_versions: decisionVersions(r.decision_versions),
    // The gateway's own time on it, in microseconds (from 1.4; migration
    // 075). Capped at a minute: anything above is not the gateway's.
    overhead_us: isInt(r.overhead_us, 1, 60_000_000) ? r.overhead_us : null,
    // The provider config that answered (from 1.4; migration 077).
    provider_config: typeof r.provider_config === 'string' && CONFIG_ID_RE.test(r.provider_config) ? r.provider_config : null,
    ...(end ?? {}),
  }
}

// A task's end: { outcome, outcome_reason }; {} for an unknown outcome
// (the record is skipped); null when the record is a request.
function outcomeOf(r) {
  if (r.outcome == null || r.outcome === '') return null
  if (!OUTCOMES.has(r.outcome)) return {}
  return {
    outcome: r.outcome,
    outcome_reason: typeof r.outcome_reason === 'string' && OUTCOME_REASON_RE.test(r.outcome_reason) ? r.outcome_reason : null,
  }
}

/** Whether a normalized record is a task's end rather than a request. */
export const isOutcome = (r) => Boolean(r.outcome)

const ALIAS_RE = /^[a-z0-9][a-z0-9._-]{0,49}$/
const TASK_RE = /^[A-Za-z0-9._:-]{1,100}$/
const OUTCOMES = new Set(['resolved', 'escalated', 'failed'])
const OUTCOME_REASON_RE = /^[a-z0-9_]{1,40}$/
const VERSION_RE = /^[A-Za-z0-9._:-]{1,64}$/
const CONFIG_ID_RE = /^[A-Za-z0-9_-]{1,100}$/

const positive = (v) => (Number.isSafeInteger(v) && v > 0 ? v : null)

// Up to 8 printable versions of up to 80 characters, joined by a newline
// (which none has) for the INSERT's unnest; null when none.
function decisionVersions(v) {
  if (!Array.isArray(v) || !v.length || v.length > 8) return null
  if (!v.every(x => typeof x === 'string' && x.length >= 1 && x.length <= 80 && !/[\x00-\x1f\x7f]/.test(x))) return null
  return v.join('\n')
}

const col = (records, k) => records.map(r => r[k])

const IMPACTS = ['energy_wh', 'gwp_g', 'water_ml', 'pe_kj', 'adpe_mg_sb']

/** The impact columns of each record, in the order of the INSERT below. */
export function impactColumns(records) {
  const est = records.map(r => estimate({ provider: r.provider, model: r.model, tokensOut: r.tokens_out, durationMs: r.duration_ms }))
  const cols = []
  for (const k of IMPACTS) {
    cols.push(est.map(e => (e ? e[k].min : null)), est.map(e => (e ? e[k].max : null)))
  }
  cols.push(est.map(e => e?.zone ?? null), est.map(e => e?.method ?? null))
  return cols
}

/**
 * Stores normalized records for an instance. Returns how many were new.
 * `db` is a pool or client.
 */
export async function ingest(db, instance, records) {
  if (!records.length) return 0
  const { rows: [stored] } = await db.query(
    `WITH r AS (
       SELECT * FROM unnest(
         $3::uuid[], $4::timestamptz[], $5::text[], $6::text[], $7::text[], $8::text[], $9::text[],
         $10::int[], $11::text[], $12::bool[], $13::int[], $14::int[], $15::int[], $16::int[], $17::text[],
         $18::text[], $19::text[],
         $20::float8[], $21::float8[], $22::float8[], $23::float8[], $24::float8[],
         $25::float8[], $26::float8[], $27::float8[], $28::float8[], $29::float8[], $30::text[], $31::text[],
         $32::text[], $33::int[], $34::float8[], $35::text[], $36::text[], $37::int[], $38::int[], $39::text[], $40::text[],
         $42::text[], $43::int8[], $44::int8[], $45::text[], $46::int[], $47::text[]
       ) AS t(id, ts, request_id, key_id, team_id, provider, model,
              status, reason, stream, duration_ms, upstream_ms, tokens_in, tokens_out, flags, user_id, labels,
              e_min, e_max, g_min, g_max, w_min, w_max, pe_min, pe_max, ad_min, ad_max, zone, method, alias,
              images, audio_seconds, task, agent_version, cache_write, cache_read, client_ip, user_agent,
              policy_id, policy_version, config_version, decision_versions, overhead_us, provider_config)
     ), ins AS (
     INSERT INTO request_logs (
       id, created_at, org_id, team_id, user_id, agent_id, provider, model_id,
       tokens_input, tokens_output, cost_usd, status_code, latency_ms, provider_ms,
       is_stream, error_message, pii_flagged, pii_types, instance_id, request_id, labels,
       impact_energy_wh_min, impact_energy_wh_max, impact_gwp_g_min, impact_gwp_g_max,
       impact_water_ml_min, impact_water_ml_max, impact_pe_kj_min, impact_pe_kj_max,
       impact_adpe_mg_min, impact_adpe_mg_max, impact_zone, impact_method, alias, images, audio_seconds, task, agent_version,
       tokens_cache_write, tokens_cache_read, client_ip, user_agent,
       policy_id, policy_version, config_version, decision_versions, overhead_us, provider_config_id,
       cache_saved_usd, cache_extra_usd)
     SELECT r.id, r.ts, $1::uuid, tm.id, u.id, a.id, r.provider, r.model,
            r.tokens_in, r.tokens_out,
            -- No price for a request that used tokens: NULL, "sin precio",
            -- not a 0 that reads as free and leaves totals short.
            -- request_logs.cost_usd is DECIMAL(10,6): a cost past it would
            -- fail the whole batch, and the gateway would resend it forever.
            -- Tokens, images and audio each add their cost when priced (an
            -- image model may report tokens, as gpt-image-1, or be priced
            -- per image); NULL when something was used and nothing of it
            -- has a price.
            CASE WHEN COALESCE(r.tokens_in, 0) + COALESCE(r.tokens_out, 0) + COALESCE(r.images, 0) + COALESCE(r.audio_seconds, 0) = 0 THEN 0
                 WHEN (COALESCE(r.tokens_in, 0) + COALESCE(r.tokens_out, 0) = 0
                       OR m.cost_per_1k_input_tokens IS NULL OR m.cost_per_1k_output_tokens IS NULL)
                  AND (COALESCE(r.images, 0) = 0 OR m.cost_per_image IS NULL)
                  AND (COALESCE(r.audio_seconds, 0) = 0 OR m.cost_per_audio_minute IS NULL) THEN NULL
                 ELSE LEAST(round(
                        -- The prompt cache at its own price (migration 052): unset,
                        -- Anthropic's multipliers on the input price, else the
                        -- input price.
                        CASE WHEN m.cost_per_1k_input_tokens IS NULL OR m.cost_per_1k_output_tokens IS NULL THEN 0
                             ELSE ((COALESCE(r.tokens_in, 0) - COALESCE(r.cache_write, 0) - COALESCE(r.cache_read, 0)) * m.cost_per_1k_input_tokens
                                 + COALESCE(r.cache_write, 0) * COALESCE(m.cost_per_1k_cache_write_tokens,
                                     m.cost_per_1k_input_tokens * CASE WHEN r.provider = 'anthropic' OR r.model ILIKE 'claude%' THEN 1.25 ELSE 1 END)
                                 + COALESCE(r.cache_read, 0) * COALESCE(m.cost_per_1k_cache_read_tokens,
                                     m.cost_per_1k_input_tokens * CASE WHEN r.provider = 'anthropic' OR r.model ILIKE 'claude%' THEN 0.1 ELSE 1 END)
                                 + COALESCE(r.tokens_out, 0) * m.cost_per_1k_output_tokens) / 1000.0 END
                      + COALESCE(r.images, 0) * COALESCE(m.cost_per_image, 0)
                      + COALESCE(r.audio_seconds, 0)::numeric / 60.0 * COALESCE(m.cost_per_audio_minute, 0), 6), 9999.999999)
            END,
            r.status, r.duration_ms, r.upstream_ms,
            r.stream, NULLIF(r.reason, 'ok'), r.flags <> '',
            COALESCE(string_to_array(NULLIF(r.flags, ''), ','), '{}'), $2, r.request_id,
            COALESCE(string_to_array(NULLIF(r.labels, ''), ','), '{}'),
            r.e_min, r.e_max, r.g_min, r.g_max, r.w_min, r.w_max, r.pe_min, r.pe_max,
            r.ad_min, r.ad_max, r.zone, r.method, r.alias,
            NULLIF(r.images, 0), NULLIF(r.audio_seconds, 0), r.task, r.agent_version,
            NULLIF(r.cache_write, 0), NULLIF(r.cache_read, 0), r.client_ip::inet, r.user_agent,
            r.policy_id::uuid, r.policy_version, r.config_version, string_to_array(r.decision_versions, E'\\n'),
            r.overhead_us, r.provider_config,
            -- What the prompt cache saved and cost on top (migration 082),
            -- against the same tokens at the input price, at the prices of
            -- the cost above; NULL without cache tokens or a price.
            CASE WHEN COALESCE(r.cache_read, 0) = 0 OR m.cost_per_1k_input_tokens IS NULL OR m.cost_per_1k_output_tokens IS NULL THEN NULL
                 ELSE round(r.cache_read * (m.cost_per_1k_input_tokens - COALESCE(m.cost_per_1k_cache_read_tokens,
                        m.cost_per_1k_input_tokens * CASE WHEN r.provider = 'anthropic' OR r.model ILIKE 'claude%' THEN 0.1 ELSE 1 END)) / 1000.0, 6) END,
            CASE WHEN COALESCE(r.cache_write, 0) = 0 OR m.cost_per_1k_input_tokens IS NULL OR m.cost_per_1k_output_tokens IS NULL THEN NULL
                 ELSE round(r.cache_write * (COALESCE(m.cost_per_1k_cache_write_tokens,
                        m.cost_per_1k_input_tokens * CASE WHEN r.provider = 'anthropic' OR r.model ILIKE 'claude%' THEN 1.25 ELSE 1 END) - m.cost_per_1k_input_tokens) / 1000.0, 6) END
       FROM r
       LEFT JOIN teams tm  ON tm.id::text = r.team_id AND tm.org_id = $1::uuid
       -- The person: the one a delegating key acted for, else the key's owner.
       LEFT JOIN users u   ON u.id::text = COALESCE(r.user_id, CASE WHEN r.key_id NOT LIKE 'agent:%' THEN r.key_id END)
                          AND u.org_id = $1::uuid
       LEFT JOIN agents a  ON r.key_id LIKE 'agent:%' AND a.id::text = substr(r.key_id, 7) AND a.org_id = $1::uuid
       -- The model by its ID or an alias (migration 023), the ID first, at
       -- the organization's price when it set one (migration 024); then a
       -- model outside the catalog that the organization priced.
       LEFT JOIN LATERAL (
         SELECT * FROM (
           SELECT COALESCE(s.cost_per_1k_input_tokens, c.cost_per_1k_input_tokens)   AS cost_per_1k_input_tokens,
                  COALESCE(s.cost_per_1k_output_tokens, c.cost_per_1k_output_tokens) AS cost_per_1k_output_tokens,
                  COALESCE(s.cost_per_image, c.cost_per_image)                       AS cost_per_image,
                  COALESCE(s.cost_per_audio_minute, c.cost_per_audio_minute)         AS cost_per_audio_minute,
                  COALESCE(s.cost_per_1k_cache_write_tokens, c.cost_per_1k_cache_write_tokens) AS cost_per_1k_cache_write_tokens,
                  COALESCE(s.cost_per_1k_cache_read_tokens, c.cost_per_1k_cache_read_tokens)   AS cost_per_1k_cache_read_tokens,
                  CASE WHEN c.model_id = r.model THEN 0 ELSE 1 END AS rank
             FROM ai_models c
             LEFT JOIN org_model_settings s
               ON s.org_id = $1::uuid AND s.provider = c.provider AND s.model_id = c.model_id
            WHERE c.provider = r.provider AND (c.model_id = r.model OR r.model = ANY(c.aliases))
           UNION ALL
           SELECT s.cost_per_1k_input_tokens, s.cost_per_1k_output_tokens, s.cost_per_image, s.cost_per_audio_minute,
                  s.cost_per_1k_cache_write_tokens, s.cost_per_1k_cache_read_tokens, 2
             FROM org_model_settings s
            WHERE s.org_id = $1::uuid AND s.provider = r.provider AND s.model_id = r.model
              AND ((s.cost_per_1k_input_tokens IS NOT NULL AND s.cost_per_1k_output_tokens IS NOT NULL)
                   OR s.cost_per_image IS NOT NULL OR s.cost_per_audio_minute IS NOT NULL)
         ) x ORDER BY rank LIMIT 1) m ON true
     ON CONFLICT DO NOTHING
     RETURNING team_id, error_message, created_at)
     -- How many were new, and which of those the gateway refused by policy
     -- or for a limit (lib/webhooks.js tells it).
     SELECT (SELECT count(*)::int FROM ins) AS n,
            COALESCE((SELECT json_agg(json_build_object('team_id', team_id, 'reason', error_message, 'at', created_at))
                        FROM ins WHERE error_message = ANY($41::text[])), '[]'::json) AS refused`,
    [instance.org_id, instance.id,
     col(records, 'id'), col(records, 'ts'), col(records, 'request_id'), col(records, 'key_id'),
     col(records, 'team_id'), col(records, 'provider'), col(records, 'model'), col(records, 'status'),
     col(records, 'reason'), col(records, 'stream'), col(records, 'duration_ms'), col(records, 'upstream_ms'),
     col(records, 'tokens_in'), col(records, 'tokens_out'), col(records, 'flags'), col(records, 'user_id'),
     col(records, 'labels'), ...impactColumns(records), col(records, 'alias'),
     col(records, 'images'), col(records, 'audio_seconds'), col(records, 'task'), col(records, 'agent_version'),
     col(records, 'tokens_cache_write'), col(records, 'tokens_cache_read'), col(records, 'client_ip'), col(records, 'user_agent'),
     REFUSAL_REASONS,
     col(records, 'policy_id'), col(records, 'policy_version'), col(records, 'config_version'), col(records, 'decision_versions'),
     col(records, 'overhead_us'), col(records, 'provider_config')])
  await db.query('UPDATE data_plane_instances SET last_usage_at = now() WHERE id = $1', [instance.id])
  // What is stored stays stored: a webhook's trouble never makes the
  // gateway send the batch again.
  if (stored.refused.length) {
    await noteRefusals(db, instance.org_id, stored.refused)
      .catch(err => console.error(`[webhooks] refusals of ${instance.id}: ${err.message}`))
  }
  return stored.n
}

/**
 * Stores tasks' ends (records with an outcome) for an instance, owned like
 * requests: the organization is the instance's; a team, person or agent
 * not in it is NULL. Returns how many were new.
 */
export async function ingestOutcomes(db, instance, records) {
  if (!records.length) return 0
  const { rowCount } = await db.query(
    `INSERT INTO task_outcomes (id, created_at, org_id, team_id, user_id, agent_id, task, outcome, reason, instance_id, agent_version)
     SELECT r.id, r.ts, $1::uuid, tm.id, u.id, a.id, r.task, r.outcome, r.reason, $2, r.agent_version
       FROM unnest($3::uuid[], $4::timestamptz[], $5::text[], $6::text[], $7::text[], $8::text[], $9::text[], $10::text[], $11::text[])
            AS r(id, ts, key_id, team_id, user_id, task, outcome, reason, agent_version)
       LEFT JOIN teams tm ON tm.id::text = r.team_id AND tm.org_id = $1::uuid
       LEFT JOIN users u  ON u.id::text = COALESCE(r.user_id, CASE WHEN r.key_id NOT LIKE 'agent:%' THEN r.key_id END)
                         AND u.org_id = $1::uuid
       LEFT JOIN agents a ON r.key_id LIKE 'agent:%' AND a.id::text = substr(r.key_id, 7) AND a.org_id = $1::uuid
     ON CONFLICT (id) DO NOTHING`,
    [instance.org_id, instance.id, col(records, 'id'), col(records, 'ts'), col(records, 'key_id'), col(records, 'team_id'),
     col(records, 'user_id'), col(records, 'task'), col(records, 'outcome'), col(records, 'outcome_reason'), col(records, 'agent_version')])
  return rowCount
}
