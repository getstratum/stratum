export const dynamic = 'force-dynamic'
import { route, readJson, json, notFound, conflict, idParam, badRequest } from '../../../../lib/route.js'
import { audit } from '../../../../lib/audit.js'
import { policyFields } from '../../../../lib/policies.js'
import { checkPolicyGuardrails } from '../../../../lib/guardrails.js'
import { loadContext, defaultState } from '../../../../lib/default-model.js'
import { L } from '../../../../lib/i18n.js'

export const PATCH = route('policies.manage', async (req, { session, db, params }) => {
  const id = idParam(params)
  const f = policyFields(await readJson(req))
  // The default must stay usable: refused when this change sets one the
  // policy cannot use, or makes the one it has unusable (lib/default-model.js).
  const { rows: [now] } = await db.query('SELECT * FROM policies WHERE id = $1 AND org_id = $2', [id, session.orgId])
  if (!now) throw notFound(L('Política no encontrada.'))
  await checkPolicyGuardrails(db, session.orgId, f.guardrails)
  const after = {
    default_model: 'defaultModel' in f ? f.defaultModel : now.default_model,
    allowed_models: f.allowedModels ?? now.allowed_models,
    allow_all_models: f.allowAllModels ?? now.allow_all_models,
    allowed_providers: 'allowedProviders' in f ? f.allowedProviders : now.allowed_providers,
    require_zdr: f.requireZdr ?? now.require_zdr,
    require_no_training: f.requireNoTraining ?? now.require_no_training,
  }
  if (after.default_model) {
    const ctx = await loadContext(db, session.orgId)
    const st = defaultState(after, ctx)
    if (st.state === 'unusable' && ('defaultModel' in f || defaultState(now, ctx).state !== 'unusable')) {
      throw badRequest('defaultModel' in f
        ? L('No se puede usar {default_model} como predeterminado: {detail}', { default_model: after.default_model, detail: st.detail })
        : L('Con este cambio el predeterminado, {default_model}, deja de servir: {detail} Cambia el predeterminado primero.', { default_model: after.default_model, detail: st.detail }))
    }
  }
  const { rows } = await db.query(`
    UPDATE policies SET
      name                   = COALESCE($1, name),
      allowed_models         = COALESCE($2, allowed_models),
      max_tokens_per_request = CASE WHEN $12 THEN $3::int ELSE max_tokens_per_request END,
      monthly_token_quota    = CASE WHEN $21 THEN $4::bigint ELSE monthly_token_quota END,
      monthly_budget_usd     = COALESCE($5, monthly_budget_usd),
      allow_all_models       = COALESCE($8, allow_all_models),
      allowed_providers      = CASE WHEN $9 THEN $10::text[] ELSE allowed_providers END,
      budget_enforced        = COALESCE($11, budget_enforced),
      people_instructions    = CASE WHEN $13 THEN $14::text ELSE people_instructions END,
      default_model          = CASE WHEN $15 THEN $16::text ELSE default_model END,
      mcp_tools              = COALESCE($17::text[], mcp_tools),
      pii_action             = COALESCE($18, pii_action),
      dlp_action             = COALESCE($19, dlp_action),
      guardrails             = COALESCE($20::jsonb, guardrails),
      pii_type_actions              = COALESCE($22::jsonb, pii_type_actions),
      require_zdr            = COALESCE($23, require_zdr),
      require_no_training    = COALESCE($24, require_no_training),
      fallback_same_model    = COALESCE($25, fallback_same_model)
    WHERE id = $6 AND org_id = $7
    RETURNING *
  `, [f.name ?? null, f.allowedModels ?? null, f.maxTokensPerRequest ?? null,
      f.monthlyTokenQuota ?? null, f.monthlyBudgetUsd ?? null, id, session.orgId,
      f.allowAllModels ?? null, 'allowedProviders' in f, f.allowedProviders ?? null,
      f.budgetEnforced ?? null, 'maxTokensPerRequest' in f,
      'peopleInstructions' in f, f.peopleInstructions ?? null,
      'defaultModel' in f, f.defaultModel ?? null, f.mcpTools ?? null,
      f.piiAction ?? null, f.dlpAction ?? null, f.guardrails ? JSON.stringify(f.guardrails) : null,
      'monthlyTokenQuota' in f, f.piiTypeActions ? JSON.stringify(f.piiTypeActions) : null,
      f.requireZdr ?? null, f.requireNoTraining ?? null, f.fallbackSameModel ?? null])
  if (!rows[0]) throw notFound(L('Política no encontrada.'))
  await audit(db, { req, session, action: 'policy.update', targetType: 'policy', targetId: id, details: f })
  return json(rows[0])
})

export const DELETE = route('policies.manage', async (req, { session, db, params }) => {
  const id = idParam(params)
  const { rows: using } = await db.query(
    'SELECT count(*)::int AS n FROM teams WHERE policy_id = $1 AND org_id = $2', [id, session.orgId])
  if (using[0].n > 0) throw conflict(L('Esta política está asignada a uno o más equipos. Reasígnalos primero.'))
  const { rows } = await db.query(
    'DELETE FROM policies WHERE id = $1 AND org_id = $2 RETURNING name', [id, session.orgId])
  if (!rows[0]) throw notFound(L('Política no encontrada.'))
  await audit(db, { req, session, action: 'policy.delete', targetType: 'policy', targetId: id, details: { name: rows[0].name } })
  return json({ ok: true })
})
