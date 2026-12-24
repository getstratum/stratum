/**
 * Builds the body of GET /api/internal/sync (contract:
 * api/sync/v2/sync-response.schema.json) for one organisation.
 *
 * Every change that affects what a gateway allows has a version from
 * stratum_version_seq (migrations 012-017), so a delta (since_version > 0)
 * carries it within one sync interval:
 *   - api keys of users and of agents ("agent:<uuid>", migration 017):
 *     rotated, revoked, removed, deactivated or moved; a key
 *     that no longer works is sent with revoked = true (removed keys with an
 *     empty key_hash), never left out;
 *   - policies, per team: the policy changed, or the team got another policy
 *     or none (sent as revoked: the team is disabled);
 *   - the people directory (migration 028): who a key that delegates may
 *     act for, and with which team;
 *   - provider configs;
 *   - with every sync, unversioned: the models the organization can use
 *     (GET /v1/models), its model aliases (ADR-0015, "Rutas"), each
 *     team's usage this month, and the organization's state and plan
 *     ceilings for the month (ADR-0020);
 *   - deletions, from stratum_sync_tombstones.
 *
 * Per gateway group (ADR-0030): a gateway gets only its group's share. Its
 * agents' keys (people's keys go to General), the policies and usage of
 * those agents' teams (every team for General), the people directory while
 * one of them delegates (always for General), and the provider configs,
 * MCP servers and guardrails available there. A key, policy, person or
 * provider config out of scope goes as a revocation without content (id
 * only), never left out: deltas carry the moves, and a full sync does not
 * look like keys vanishing to the gateway's guard.
 *
 * All reads run in one REPEATABLE READ transaction, so current_version and
 * the rows come from the same snapshot of the database. Otherwise a row
 * committed between two queries could be counted in current_version but not
 * returned, and the gateway would skip it until its next full resync. A row
 * whose version was taken before a higher one but committed after it can
 * still be missed by a delta; the gateway's periodic full resync covers that
 * (ADR-0003).
 */

import { effectiveKind } from './model-kind.js'
import { GENERAL, covers } from './gateway-groups.js'
import { capabilityList, effectiveCapabilities } from './model-capabilities.js'

// How long a full sync (since_version = 0) keeps sending removed keys and
// deleted objects as revocations. Gateways that have them drop them; the
// gateway's guard counts them as explicit revocations instead of keys that
// silently vanished. Deltas always include them.
const FULL_SYNC_TOMBSTONE_DAYS = 30

/**
 * @param {import('pg').PoolClient} client  a dedicated connection
 * @param {object} opts
 * @param {string} opts.orgId
 * @param {number} opts.sinceVersion       0 = full sync
 * @param {number} opts.syncIntervalS
 * @param {(encrypted: string) => string} opts.decrypt  provider key decryption
 * @param {string} [opts.group]           the gateway's group (lib/gateway-groups.js); General by default
 * @param {(msg: string) => void} [opts.warn]
 */
export async function buildSyncResponse(client, { orgId, sinceVersion, syncIntervalS, decrypt, group = GENERAL, warn = console.error }) {
  const since = Number.isFinite(sinceVersion) && sinceVersion > 0 ? sinceVersion : 0
  const general = group === GENERAL
  const q = async (sql, params) => (await client.query(sql, params)).rows

  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
  let version, policies, apiKeys, people, providerConfigs, tombstones, usage, usageMonth, models, aliases, signals, mcpServers, guardrails, org
  let scopeTeams = null, delegating = true
  try {
    ;[{ v: version }] = await q('SELECT stratum_sync_version($1)::bigint AS v', [orgId])

    // The organization's state, with every sync (not versioned): gateways
    // from 1.0 refuse everything of a suspended one, and enforce the plan's
    // tokens and spend per month for every team together (ADR-0020).
    ;[org] = await q('SELECT status, limits, latency_signals FROM organizations WHERE id = $1', [orgId])

    // A group other than General: the teams of its agents, and whether one
    // of them delegates (then it needs the people directory).
    if (!general) {
      const rows = await q(
        `SELECT team_id::text AS team_id, bool_or(COALESCE(delegates, false)) AS delegates
           FROM agents WHERE org_id = $1 AND gateway_group_id = $2 AND team_id IS NOT NULL
          GROUP BY team_id`, [orgId, group])
      scopeTeams = new Set(rows.map(r => r.team_id))
      delegating = rows.some(r => r.delegates)
    }

    // One entry per team: what the gateway enforces is keyed by team. The
    // version is the newer of the policy's and the team's assignment, so a
    // team moved to an older policy still replaces what the gateway has.
    policies = await q(`
      SELECT
        COALESCE(p.id::text, '')                         AS id,
        t.id::text                                       AS team_id,
        GREATEST(COALESCE(p.version, 0), t.policy_version) AS version,
        p.updated_at,
        -- Every ID of each model the policy names (migration 023).
        stratum_expand_models(p.allowed_models)          AS allowed_models,
        COALESCE(p.allow_all_models, false)              AS allow_all_models,
        -- Models the organization turned off (migration 024): refused even
        -- under "all models".
        stratum_org_denied_models($2)                    AS denied_models,
        p.monthly_token_quota,
        -- What gateways enforce (migration 026): the team's own budget or
        -- the policy's, only when the policy cuts at the budget.
        CASE WHEN COALESCE(p.budget_enforced, false)
             THEN COALESCE(t.monthly_budget_usd, p.monthly_budget_usd) END AS monthly_budget_usd,
        p.max_tokens_per_request,
        -- Instructions for people (migration 031); gateways before 0.3 ignore them.
        COALESCE(p.people_instructions, '')              AS people_instructions,
        -- The default model (migration 039); gateways before 0.6 ignore it.
        COALESCE(p.default_model, '')                    AS default_model,
        -- MCP tools its teams may call (migration 040; ADR-0016).
        COALESCE(p.mcp_tools, '{}')                      AS mcp_tools,
        -- External guardrails it uses (migration 061; ADR-0024).
        COALESCE(p.guardrails, '[]'::jsonb)              AS guardrails,
        COALESCE(p.pii_action, 'off')                    AS pii_action,
        COALESCE(p.dlp_action, 'off')                    AS dlp_action,
        -- An action per kind of personal data (migration 070); gateways
        -- before 1.4 ignore it.
        COALESCE(p.pii_type_actions, '{}'::jsonb)               AS pii_type_actions,
        -- Only providers marked so (migration 074); gateways before 1.4
        -- ignore it.
        COALESCE(p.require_zdr, false)                   AS require_zdr,
        COALESCE(p.require_no_training, false)           AS require_no_training,
        -- The same model at another provider (migration 081, ADR-0034);
        -- gateways before 1.4 ignore it.
        COALESCE(p.fallback_same_model, false)           AS fallback_same_model,
        p.allowed_providers,
        (p.id IS NULL OR COALESCE(p.revoked, false))     AS revoked
      FROM teams t
      LEFT JOIN policies p ON p.id = t.policy_id
      WHERE t.org_id = $2
        AND GREATEST(COALESCE(p.version, 0), t.policy_version) > $1
      ORDER BY 3 ASC
    `, [since, orgId])

    apiKeys = await q(`
      SELECT
        u.id::text                                  AS id,
        COALESCE(u.api_key_hash, '')                AS key_hash,
        COALESCE(u.team_id::text, '')               AS team_id,
        COALESCE(u.name, u.email)                   AS label,
        u.key_version                               AS version,
        u.created_at,
        (u.api_key_hash IS NULL
          OR COALESCE(u.key_revoked, false)
          OR NOT COALESCE(u.is_active, true)
          OR u.team_id IS NULL)                     AS revoked,
        u.key_revoked_at,
        NULL::text                                  AS default_provider,
        NULL::text                                  AS default_model,
        false                                       AS delegates,
        NULL::text                                  AS gateway_group
      FROM users u
      WHERE u.org_id = $2
        AND u.key_version > $1
        AND (u.api_key_hash IS NOT NULL
             OR (u.key_revoked_at IS NOT NULL
                 AND ($1 > 0 OR u.key_revoked_at > now() - make_interval(days => $3))))
      UNION ALL
      -- Agent keys (migration 017), under ids that cannot collide with users'.
      SELECT
        'agent:' || a.id::text                      AS id,
        COALESCE(a.api_key_hash, '')                AS key_hash,
        COALESCE(a.team_id::text, '')               AS team_id,
        a.name                                      AS label,
        a.key_version                               AS version,
        a.created_at,
        (a.api_key_hash IS NULL
          OR NOT COALESCE(a.is_active, true)
          OR a.team_id IS NULL)                     AS revoked,
        a.key_revoked_at,
        NULLIF(a.default_provider, '')              AS default_provider,
        NULLIF(a.default_model, '')                 AS default_model,
        -- Its key may act for a person (X-Stratum-User, migration 028).
        COALESCE(a.delegates, false)                AS delegates,
        COALESCE(a.gateway_group_id::text, '${GENERAL}') AS gateway_group
      FROM agents a
      WHERE a.org_id = $2
        AND a.key_version > $1
        AND (a.api_key_hash IS NOT NULL
             OR (a.key_revoked_at IS NOT NULL
                 AND ($1 > 0 OR a.key_revoked_at > now() - make_interval(days => $3))))
      ORDER BY version ASC
    `, [since, orgId, FULL_SYNC_TOMBSTONE_DAYS])

    // The people directory (migration 028): who keys that delegate may act
    // for, and under which team. Ids only, never names; emails only for a
    // Google service account to act for them (ADR-0026, migration 066):
    // while the organization has one turned on and its identity provider
    // enforces SSO, of someone the provider vouched for, of its domains. A
    // full sync sends everyone; a delta, whoever changed (users.key_version
    // moves with team_id, is_active and app_access, and resyncPeople moves
    // it for everyone when what decides the emails changes).
    const { rows: [vouched] } = await client.query(`
      SELECT s.domains FROM sso_providers s
       WHERE s.org_id = $1 AND s.enabled AND s.enforce
         AND EXISTS (SELECT 1 FROM mcp_servers m WHERE m.org_id = $1 AND m.enabled AND m.auth_kind = 'google_sa')
    `, [orgId])
    people = await q(`
      SELECT u.id::text                              AS id,
             COALESCE(u.team_id::text, '')           AS team_id,
             u.key_version                           AS version,
             (NOT COALESCE(u.is_active, true)
               OR NOT COALESCE(u.app_access, true)
               OR u.team_id IS NULL)                 AS revoked,
             CASE WHEN u.sso_verified_at IS NOT NULL AND split_part(lower(u.email), '@', 2) = ANY($3::text[])
                  THEN lower(u.email) END            AS email
        FROM users u
       WHERE u.org_id = $2 AND u.key_version > $1
       ORDER BY version ASC
    `, [since, orgId, vouched?.domains ?? []])

    providerConfigs = await q(`
      SELECT id::text AS id, provider, display_name, api_key_encrypted, base_url,
             extra_config, enabled, version, COALESCE(revoked, false) AS revoked,
             gateway_groups::text[] AS gateway_groups, zdr, no_training,
             COALESCE(routes_only, false) AS routes_only
      FROM provider_configs
      WHERE org_id = $2 AND version > $1
      ORDER BY version ASC
    `, [since, orgId])

    tombstones = await q(`
      SELECT kind, object_id, provider, version
      FROM stratum_sync_tombstones
      WHERE org_id = $2 AND version > $1
        AND ($1 > 0 OR deleted_at > now() - make_interval(days => $3))
      ORDER BY version ASC
    `, [since, orgId, FULL_SYNC_TOMBSTONE_DAYS])

    // Each team's usage this month (migration 026), with every sync: not
    // versioned. Gateways use it as a floor for quotas and for budgets.
    ;[{ m: usageMonth }] = await q(`SELECT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM') AS m`)
    usage = await q(`
      SELECT team_id::text AS team_id, tokens, cost_usd
        FROM team_usage_monthly
       WHERE org_id = $1 AND month = date_trunc('month', now() AT TIME ZONE 'UTC')::date
       ORDER BY team_id
    `, [orgId])

    // The models the organization can use, for GET /v1/models on gateways:
    // catalog models it did not turn off, and models a provider listed for
    // it that the catalog lacks, of providers it configured. Sent with
    // every sync (not versioned); each gateway lists the ones a policy
    // allows, with their kind (lib/model-kind.js) and what they can do
    // (lib/model-capabilities.js).
    models = await q(`
      SELECT m.provider, m.model_id AS id, m.display_name AS name,
             s.kind AS own_kind, m.kind AS catalog_kind, NULL AS listed_kind,
             s.vision AS own_vision, s.tools AS own_tools, m.vision AS catalog_vision, m.tools AS catalog_tools,
             NULL::boolean AS listed_vision, NULL::boolean AS listed_tools,
             m.same_model, m.aliases
        FROM ai_models m
        LEFT JOIN org_model_settings s
          ON s.org_id = $1 AND s.provider = m.provider AND s.model_id = m.model_id
       WHERE COALESCE(m.is_active, true) AND COALESCE(s.enabled, true)
         AND (m.deprecated_on IS NULL OR m.deprecated_on > now()::date)
         AND EXISTS (SELECT 1 FROM provider_configs pc
                      WHERE pc.org_id = $1 AND pc.provider = m.provider
                        AND COALESCE(pc.enabled, false) AND NOT COALESCE(pc.revoked, false)
                        AND (pc.gateway_groups IS NULL OR $2::uuid = ANY(pc.gateway_groups)))
      UNION ALL
      SELECT pm.provider, pm.model_id, NULL, s.kind, NULL, pm.kind,
             s.vision, s.tools, NULL, NULL, pm.vision, pm.tools, NULL, NULL
        FROM provider_models pm
        LEFT JOIN org_model_settings s
          ON s.org_id = pm.org_id AND s.provider = pm.provider AND s.model_id = pm.model_id
       WHERE pm.org_id = $1 AND COALESCE(s.enabled, true)
         AND NOT EXISTS (SELECT 1 FROM ai_models m
                          WHERE m.provider = pm.provider
                            AND (m.model_id = pm.model_id OR pm.model_id = ANY(m.aliases)))
         AND EXISTS (SELECT 1 FROM provider_configs pc
                      WHERE pc.org_id = $1 AND pc.provider = pm.provider
                        AND COALESCE(pc.enabled, false) AND NOT COALESCE(pc.revoked, false)
                        AND (pc.gateway_groups IS NULL OR $2::uuid = ANY(pc.gateway_groups)))
       ORDER BY 1, 2
    `, [orgId, group])

    // Model aliases (migration 037): sent with every sync, the whole list.
    aliases = await q(`
      SELECT name, targets FROM model_aliases WHERE org_id = $1 ORDER BY name
    `, [orgId])

    // Provider signals in force (migration 078, ADR-0033): every sync, the
    // whole list; gateways drop each one at its end themselves. Not the
    // gateways' own by latency (migration 079): each replica judges its
    // own traffic.
    signals = await q(`
      SELECT id::text AS id, provider_config_id AS config, model, state, until, reason, source
        FROM provider_signals
       WHERE org_id = $1 AND ended_at IS NULL AND until > now() AND source = 'manual'
       ORDER BY until DESC LIMIT 500
    `, [orgId])

    // MCP servers (migration 040, ADR-0016): every sync, the whole list of
    // the ones turned on, with their credential.
    mcpServers = await q(`
      SELECT name, url, auth_kind, auth_header, secret_encrypted, description,
             github_app_id, github_installation_id, github_api_url, google_scopes, google_subject, always_on, person_scopes FROM mcp_servers
       WHERE org_id = $1 AND enabled AND (gateway_groups IS NULL OR $2::uuid = ANY(gateway_groups)) ORDER BY name
    `, [orgId, group])

    // External guardrails (migration 061, ADR-0024): every sync, the whole
    // list of the ones turned on, with their credential.
    guardrails = await q(`
      SELECT name, kind, url, settings, secret_encrypted, timeout_ms, fail_closed FROM guardrails
       WHERE org_id = $1 AND enabled AND (gateway_groups IS NULL OR $2::uuid = ANY(gateway_groups)) ORDER BY name
    `, [orgId, group])

    await client.query('COMMIT')
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    throw err
  }

  // node-postgres returns BIGINT and DECIMAL as strings; the contract uses
  // JSON numbers.
  const num = v => (v === null || v === undefined ? null : Number(v))

  // In this group's scope (ADR-0030): General holds people's keys and every
  // team; another group, its agents and their teams.
  const inTeams = (teamId) => general || scopeTeams.has(teamId)
  const keyInScope = (id, keyGroup) => (id.startsWith('agent:') ? keyGroup === group : general)

  const out = {
    current_version:      num(version),
    next_sync_in_seconds: syncIntervalS,
    policies: policies.map(p => (inTeams(p.team_id) ? p : revokedPolicy(p.team_id, p.version))).map(({ pii_type_actions: piiTypeActions, require_zdr: requireZdr, require_no_training: requireNoTraining, fallback_same_model: fallbackSameModel, ...p }) => ({
      ...p,
      ...(piiTypeActions && Object.keys(piiTypeActions).length ? { pii_type_actions: piiTypeActions } : {}),
      ...(requireZdr ? { require_zdr: true } : {}),
      ...(requireNoTraining ? { require_no_training: true } : {}),
      ...(fallbackSameModel ? { fallback_same_model: true } : {}),
      version:             num(p.version),
      monthly_token_quota: num(p.monthly_token_quota),
      monthly_budget_usd:  num(p.monthly_budget_usd),
      max_tokens_per_request: num(p.max_tokens_per_request),
    })),
    api_keys: apiKeys.map(({ gateway_group: keyGroup, ...k }) => (keyInScope(k.id, keyGroup)
      ? { ...k, version: num(k.version) }
      : revokedKey(k.id, num(k.version)))),
    people: people.map(({ email, ...p }) => (delegating
      ? { ...p, version: num(p.version), ...(email && !p.revoked ? { email } : {}) }
      : { id: p.id, team_id: '', version: num(p.version), revoked: true })),
    provider_configs: providerConfigs.map(({ gateway_groups: groups, ...pc }) => {
      if (!covers(groups, group)) return revokedProvider(pc.id, pc.provider, num(pc.version))
      let apiKey = null
      if (!pc.revoked && pc.enabled) {
        try {
          apiKey = decrypt(pc.api_key_encrypted)
        } catch (e) {
          warn(`[sync] cannot decrypt provider config ${pc.id}: ${e.message}`)
          return null
        }
      }
      return {
        id:           pc.id,
        provider:     pc.provider,
        display_name: pc.display_name,
        api_key:      apiKey,
        base_url:     pc.base_url ?? null,
        extra_config: pc.extra_config ?? {},
        enabled:      pc.enabled,
        version:      num(pc.version),
        revoked:      pc.revoked,
        // What the organization says the provider promises (migration
        // 074); only when marked, so older gateways see what they did.
        ...(pc.zdr ? { zdr: true } : {}),
        ...(pc.no_training ? { no_training: true } : {}),
        // Only the route targets that name it (migration 077).
        ...(pc.routes_only ? { routes_only: true } : {}),
      }
    }).filter(Boolean),
    models: models.map(m => {
      const kind = effectiveKind({ own: m.own_kind, catalog: m.catalog_kind, listed: m.listed_kind, id: m.id })
      const caps = capabilityList(effectiveCapabilities({
        own: { vision: m.own_vision, tools: m.own_tools }, catalog: { vision: m.catalog_vision, tools: m.catalog_tools },
        listed: { vision: m.listed_vision, tools: m.listed_tools }, id: m.id, kind,
      }))
      return {
        provider: m.provider, id: m.id, ...(m.name ? { name: m.name } : {}), kind, ...(caps.length ? { capabilities: caps } : {}),
        // The catalog's key for the same model and version at several
        // providers (ADR-0034), with the names a request may use for it.
        ...(m.same_model ? { same_model: m.same_model, ...(m.aliases?.length ? { aliases: m.aliases } : {}) } : {}),
      }
    }),
    model_aliases: aliases.map(a => ({
      name: a.name,
      // config: one config of the provider (migration 077); absent, the
      // one that serves the provider in the gateway's group.
      targets: (Array.isArray(a.targets) ? a.targets : []).map(t => ({
        provider: t.provider, model: t.model, ...(typeof t.config === 'string' && t.config ? { config: t.config } : {}),
      })),
    })),
    provider_signals: signals.map(s => ({
      id: s.id, config: s.config, ...(s.model ? { model: s.model } : {}), state: s.state,
      until: new Date(s.until).toISOString(), reason: s.reason, source: s.source,
    })),
    mcp_servers: mcpServers.flatMap(s => withAlwaysOn(s, () => {
      if (s.auth_kind === 'github_app') {
        // A GitHub App (ADR-0025): its key goes to the gateways, which ask
        // GitHub for the installation token themselves.
        try {
          return [{
            name: s.name, url: s.url, ...(s.description ? { description: s.description } : {}),
            github_app: { app_id: s.github_app_id, installation_id: s.github_installation_id, private_key: decrypt(s.secret_encrypted),
              ...(s.github_api_url ? { api_url: s.github_api_url } : {}) },
          }]
        } catch (e) {
          warn(`[sync] cannot decrypt the GitHub App key of MCP server ${s.name}: ${e.message}`)
          return []
        }
      }
      if (s.auth_kind === 'sso_person') {
        // Each person's own account (ADR-0027): no secret goes; gateways ask
        // the console for the token of the person of each call.
        return [{ name: s.name, url: s.url, ...(s.description ? { description: s.description } : {}), person_account: { scopes: s.person_scopes ?? [] } }]
      }
      if (s.auth_kind === 'google_sa') {
        // A Google service account (ADR-0026): its key goes to the gateways,
        // which ask Google for each person's access token themselves.
        try {
          return [{
            name: s.name, url: s.url, ...(s.description ? { description: s.description } : {}),
            google_service_account: { key: decrypt(s.secret_encrypted), scopes: s.google_scopes ?? [],
              ...(s.google_subject ? { subject: s.google_subject } : {}) },
          }]
        } catch (e) {
          warn(`[sync] cannot decrypt the Google service account key of MCP server ${s.name}: ${e.message}`)
          return []
        }
      }
      let headers = {}
      if (s.auth_header && s.secret_encrypted) {
        try {
          headers = { [s.auth_header]: decrypt(s.secret_encrypted) }
        } catch (e) {
          // Without its credential the server would answer 401 to every
          // agent: left out, and said in the log.
          warn(`[sync] cannot decrypt the credential of MCP server ${s.name}: ${e.message}`)
          return []
        }
      }
      return [{ name: s.name, url: s.url, headers, ...(s.description ? { description: s.description } : {}) }]
    })),
    guardrails: guardrails.flatMap(g => {
      let secret = null
      if (g.secret_encrypted) {
        try {
          secret = decrypt(g.secret_encrypted)
        } catch (e) {
          // Sent without it, not left out: left out, the policies that use
          // it would go unchecked without saying so. Without its credential
          // the guardrail does not answer, and the gateway does what it
          // says for that (guardrail_skipped, or 503 when it fails closed).
          warn(`[sync] cannot decrypt the credential of guardrail ${g.name}: ${e.message}`)
        }
      }
      return [{
        name: g.name, kind: g.kind,
        ...(g.url ? { url: g.url } : {}),
        ...(secret ? { secret } : {}),
        ...(g.settings && Object.keys(g.settings).length ? { settings: g.settings } : {}),
        timeout_ms: g.timeout_ms, fail_closed: g.fail_closed,
      }]
    }),
    organization: {
      status: org?.status === 'suspended' ? 'suspended' : 'active',
      ...(org?.limits?.monthly_tokens != null ? { monthly_token_quota: num(org.limits.monthly_tokens) } : {}),
      ...(org?.limits?.monthly_budget_usd != null ? { monthly_budget_usd: num(org.limits.monthly_budget_usd) } : {}),
      // The gateways' own signal by latency (migration 079): sent only off.
      ...(org?.latency_signals === false ? { latency_signals: false } : {}),
    },
    month_usage: {
      month: usageMonth,
      teams: usage.filter(u => inTeams(u.team_id)).map(u => ({ team_id: u.team_id, tokens: num(u.tokens), cost_usd: num(u.cost_usd) })),
    },
  }

  for (const t of tombstones) {
    const v = num(t.version)
    if (t.kind === 'api_key') {
      out.api_keys.push(revokedKey(t.object_id, v))
    } else if (t.kind === 'team') {
      out.policies.push(revokedPolicy(t.object_id, v))
    } else if (t.kind === 'person') {
      out.people.push({ id: t.object_id, team_id: '', version: v, revoked: true })
    } else if (t.kind === 'provider_config') {
      out.provider_configs.push(revokedProvider(t.object_id, t.provider, v))
    }
    // 'policy': only keeps current_version from going backwards.
  }
  return out
}

// What gateways get for something gone, or out of their group: the id
// and nothing else.
function revokedKey(id, version) {
  return { id, key_hash: '', team_id: '', label: null, version, created_at: null, revoked: true, key_revoked_at: null }
}

function revokedPolicy(teamId, version) {
  return {
    id: '', team_id: teamId, version, updated_at: null,
    allowed_models: [], allow_all_models: false, monthly_token_quota: null, monthly_budget_usd: null,
    max_tokens_per_request: null, people_instructions: '',
    pii_action: 'off', dlp_action: 'off', allowed_providers: null, revoked: true,
  }
}

function revokedProvider(id, provider, version) {
  return {
    id, provider: provider || 'unknown', display_name: null, api_key: null,
    base_url: null, extra_config: {}, enabled: false, version, revoked: true,
  }
}

/**
 * Sends the whole people directory again with the next delta sync: what
 * decides whether gateways get people's emails changed (a Google service
 * account turned on or off, SSO enforced or not, its domains; ADR-0026).
 * `always`: even when the organization has no such server (it just went).
 */
export async function resyncPeople(db, orgId, { always = false } = {}) {
  await db.query(
    `UPDATE users SET key_version = nextval('stratum_version_seq')
      WHERE org_id = $1
        AND ($2 OR EXISTS (SELECT 1 FROM mcp_servers m WHERE m.org_id = $1 AND m.auth_kind = 'google_sa'))`,
    [orgId, always])
}

// Applications offer it without the person choosing it (migration 067):
// said only when it is so, as older control planes said nothing.
function withAlwaysOn(s, build) {
  const out = build()
  return s.always_on ? out.map(x => ({ ...x, always_on: true })) : out
}
