/**
 * lib/policies.js — validation of the policy fields the console edits.
 */

import { badRequest } from './route.js'
import { describe } from './providers.js'
import { defaultModelField } from './default-model.js'
import { mcpToolsField } from './mcp.js'
import { policyGuardrailsField } from './guardrails.js'
import { CONTENT_ACTIONS, PII_TYPES } from './sensitive.js'
import { L } from './i18n.js'

function optionalNumber(v, label, { integer = false } = {}) {
  if (v === undefined || v === null) return undefined
  const n = Number(v)
  if (!Number.isFinite(n) || n < 0 || (integer && !Number.isInteger(n))) throw badRequest(L('{label} inválido.', { label }))
  return n
}

export const PEOPLE_INSTRUCTIONS_MAX = 2000

/**
 * What the gateway does with sensitive data in a request before it reaches
 * the provider (migration 013): pii_action for personal data (emails,
 * phones, cards, ID numbers, IP addresses), dlp_action for credentials
 * (API keys and tokens). off: nothing; log: the request goes, and Requests
 * says what it carried; redact: each one is replaced by [REDACTED:TYPE];
 * block: refused, 403 sensitive_data_detected.
 */
function contentAction(v, label) {
  if (!CONTENT_ACTIONS.includes(v)) throw badRequest(L('{label}: off, log, redact o block.', { label }))
  return v
}

/**
 * An action per kind of personal data that differs from pii_action
 * (migration 070): { email: 'log', ci_uy: 'block' }. null or {}: none.
 */
function piiTypeActionsField(v) {
  if (v === null) return {}
  if (typeof v !== 'object' || Array.isArray(v)) throw badRequest(L('piiTypeActions: un objeto con una acción por tipo de dato.'))
  const out = {}
  for (const [k, a] of Object.entries(v)) {
    if (!PII_TYPES.includes(k)) throw badRequest(L('{type} no es un tipo de dato personal: {types}.', { type: String(k).slice(0, 40), types: PII_TYPES.join(', ') }))
    out[k] = contentAction(a, k)
  }
  return out
}

/** The editable fields present in `body`, validated. Absent fields are undefined. */
export function policyFields(body) {
  const out = {}
  if (body.name !== undefined) {
    if (typeof body.name !== 'string' || !body.name.trim()) throw badRequest(L('Nombre inválido.'))
    out.name = body.name.trim().slice(0, 255)
  }
  if (body.allowedModels !== undefined) {
    if (!Array.isArray(body.allowedModels) || body.allowedModels.some(m => typeof m !== 'string' || !m || m.length > 200)) {
      throw badRequest(L('allowedModels tiene que ser una lista de nombres de modelo.'))
    }
    out.allowedModels = [...new Set(body.allowedModels)]
  }
  if (body.allowAllModels !== undefined) {
    if (typeof body.allowAllModels !== 'boolean') throw badRequest(L('allowAllModels tiene que ser true o false.'))
    out.allowAllModels = body.allowAllModels
  }
  // Gateways refuse the teams' requests once the month's spend reaches the
  // budget (from 0.3); off, the budget is a reference.
  if (body.budgetEnforced !== undefined) {
    if (typeof body.budgetEnforced !== 'boolean') throw badRequest(L('budgetEnforced tiene que ser true o false.'))
    out.budgetEnforced = body.budgetEnforced
  }
  // Only providers the organization marked as keeping no data, or not
  // training on it (migration 074); gateways from 1.4 enforce it.
  // fallbackSameModel: the same model at another provider when one fails
  // (migration 081, ADR-0034).
  for (const k of ['requireZdr', 'requireNoTraining', 'fallbackSameModel']) {
    if (body[k] === undefined) continue
    if (typeof body[k] !== 'boolean') throw badRequest(L('{k} tiene que ser true o false.', { k }))
    out[k] = body[k]
  }
  // null: every provider configured in the organization.
  if (body.allowedProviders !== undefined) {
    if (body.allowedProviders === null) {
      out.allowedProviders = null
    } else if (!Array.isArray(body.allowedProviders) || body.allowedProviders.length === 0 ||
               body.allowedProviders.some(p => !describe(p))) {
      // Empty is refused: gateways read an empty list as "all".
      throw badRequest(L('allowedProviders tiene que ser una lista de proveedores, o null para todos.'))
    } else {
      out.allowedProviders = [...new Set(body.allowedProviders)]
    }
  }
  // null: no limit. Gateways lower requests that ask for more (from 0.3).
  out.maxTokensPerRequest = body.maxTokensPerRequest === null || body.maxTokensPerRequest === ''
    ? null : optionalNumber(body.maxTokensPerRequest, L('Máximo de tokens por pedido'), { integer: true })
  if (out.maxTokensPerRequest === 0) throw badRequest(L('Máximo de tokens por pedido inválido: vacío para no limitar.'))
  // What gateways (from 0.3) tell the model first when an application asks
  // for a person; null or empty: nothing. Plain text, kept short: every
  // request carries it as input tokens.
  if (body.peopleInstructions !== undefined) {
    if (body.peopleInstructions === null) {
      out.peopleInstructions = null
    } else if (typeof body.peopleInstructions !== 'string') {
      throw badRequest(L('Instrucciones para personas inválidas.'))
    } else {
      const text = body.peopleInstructions.replace(/\r\n/g, '\n').trim()
      if (text.length > PEOPLE_INSTRUCTIONS_MAX) {
        throw badRequest(L('Las instrucciones para personas tienen hasta {PEOPLE_INSTRUCTIONS_MAX} caracteres.', { PEOPLE_INSTRUCTIONS_MAX }))
      }
      out.peopleInstructions = text || null
    }
  }
  // "provider/model" or "stratum/<route>"; null: none (migration 039).
  // Whether the policy can use it is checked against the organization
  // (lib/default-model.js) where the policy is saved.
  if (body.defaultModel !== undefined) out.defaultModel = defaultModelField(body.defaultModel)
  if (body.piiAction !== undefined) out.piiAction = contentAction(body.piiAction, L('Datos personales'))
  if (body.dlpAction !== undefined) out.dlpAction = contentAction(body.dlpAction, L('Credenciales'))
  if (body.piiTypeActions !== undefined) out.piiTypeActions = piiTypeActionsField(body.piiTypeActions)
  // MCP tools its teams may call, "server/*" or "server/tool" (ADR-0016).
  if (body.mcpTools !== undefined) out.mcpTools = mcpToolsField(body.mcpTools)
  // External guardrails it uses, in order (ADR-0024); that each exists is
  // checked where the policy is saved (checkPolicyGuardrails).
  if (body.guardrails !== undefined) out.guardrails = policyGuardrailsField(body.guardrails)
  // null, empty or 0: no quota (gateways count a quota of 0 as nothing
  // allowed, so 0 is kept as none; migration 063). Absent: unchanged.
  if (body.monthlyTokenQuota !== undefined) {
    out.monthlyTokenQuota = body.monthlyTokenQuota === null || body.monthlyTokenQuota === ''
      ? null : optionalNumber(body.monthlyTokenQuota, L('Cuota mensual de tokens'), { integer: true }) || null
  }
  out.monthlyBudgetUsd    = optionalNumber(body.monthlyBudgetUsd, L('Presupuesto mensual'))
  for (const k of Object.keys(out)) if (out[k] === undefined) delete out[k]  // null stays: it means "all"
  return out
}
