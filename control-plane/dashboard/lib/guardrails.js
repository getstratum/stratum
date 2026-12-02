/**
 * lib/guardrails.js — external guardrails and the ones a policy uses
 * (ADR-0024, migration 061).
 *
 * A guardrail is a service the gateway asks about the text that goes to a
 * model (input) and the answer that comes back (output), when it is not
 * streamed. It is the one place where the text leaves for someone else
 * (PII and DLP run in the gateway; decision services get a hash), so each
 * kind says where it goes, and a policy chooses which to use.
 *
 * A policy's guardrails: [{ name, stage: input|output, action: block|log }],
 * in order. block refuses what one flags (403 guardrail_blocked, or
 * guardrail_blocked_output for an answer); log lets it go and records it.
 */

import { badRequest } from './route.js'
import { L } from './i18n.js'
import { KINDS } from './guardrail-kinds.js'

export { KINDS }

export const NAME_RE = /^[a-z0-9][a-z0-9_]{0,29}$/
const SETTING_RE = {
  region: /^[a-z]{2}(-[a-z]+)+-\d{1,2}$/,
  guardrail_id: /^[a-z0-9]{1,64}$/,
  guardrail_version: /^(DRAFT|[1-9][0-9]{0,7})$/,
  severity: /^(2|4|6)$/,
  project_id: /^[A-Za-z0-9._:-]{1,100}$/,
  model: /^[A-Za-z0-9._:/@-]{1,200}$/,
}

export const STAGES = ['input', 'output']
export const ACTIONS = ['block', 'log']

function kindOf(kind) {
  if (typeof kind !== 'string' || !Object.hasOwn(KINDS, kind)) {
    throw badRequest(L('Tipo de guardrail inválido: {v1}.', { v1: Object.keys(KINDS).join(', ') }))
  }
  return KINDS[kind]
}

/** A guardrail as an administrator sends it. `kind`: the one it has (an edit). */
export function guardrailFields(body, { create = false, kind } = {}) {
  const out = {}
  if (create || body.name !== undefined) {
    if (typeof body.name !== 'string' || !NAME_RE.test(body.name)) {
      throw badRequest(L('Nombre: minúsculas, números y guion bajo, hasta 30.'))
    }
    out.name = body.name
  }
  if (create) {
    kindOf(body.kind)
    out.kind = body.kind
  }
  const k = kindOf(out.kind ?? kind)
  if (body.description !== undefined) {
    if (typeof body.description !== 'string' || body.description.length > 300) throw badRequest(L('Descripción inválida.'))
    out.description = body.description.trim()
  }
  if (body.url !== undefined) {
    if (body.url === null || body.url === '') {
      out.url = null
    } else {
      let u
      try { u = new URL(body.url) } catch { throw badRequest(L('URL inválida.')) }
      // Llama Guard is usually inside the customer's network: http is
      // normal there. The console never calls it.
      if (!['https:', 'http:'].includes(u.protocol)) throw badRequest(L('La URL tiene que ser http(s).'))
      if (u.username || u.password || u.hash || u.search) throw badRequest(L('La URL no puede llevar credenciales, parámetros ni fragmento: la credencial va aparte.'))
      out.url = body.url.trim().replace(/\/+$/, '')
    }
  }
  if (body.secret !== undefined) {
    if (body.secret === null || body.secret === '') {
      out.secret = null
    } else if (typeof body.secret !== 'string' || body.secret.length > 4096 || /[\r\n]/.test(body.secret)) {
      throw badRequest(L('Credencial inválida.'))
    } else {
      out.secret = body.secret.trim()
    }
    if (out.secret && (out.kind ?? kind) === 'aws_bedrock' && out.secret.split(':').length < 2) {
      throw badRequest(L('Para Bedrock, la credencial es el ID de access key y el secret, separados por dos puntos.'))
    }
  }
  if (body.settings !== undefined) {
    if (!body.settings || typeof body.settings !== 'object' || Array.isArray(body.settings)) throw badRequest(L('Ajustes inválidos.'))
    const allowed = new Map(k.settings)
    const settings = {}
    for (const [key, value] of Object.entries(body.settings)) {
      if (value === null || value === '') continue
      if (!allowed.has(key)) throw badRequest(L('Este tipo de guardrail no tiene el ajuste {key}.', { key }))
      if (typeof value !== 'string' || !SETTING_RE[key].test(value.trim())) throw badRequest(L('Valor inválido para {key}.', { key }))
      settings[key] = value.trim()
    }
    out.settings = settings
  }
  if (body.timeoutMs !== undefined) {
    if (!Number.isInteger(body.timeoutMs) || body.timeoutMs < 100 || body.timeoutMs > 30000) {
      throw badRequest(L('La espera es de 100 a 30000 ms.'))
    }
    out.timeoutMs = body.timeoutMs
  }
  for (const key of ['failClosed', 'enabled']) {
    if (body[key] === undefined) continue
    if (typeof body[key] !== 'boolean') throw badRequest(L('{key} tiene que ser true o false.', { key }))
    out[key] = body[key]
  }
  return out
}

/**
 * What a guardrail needs to work, once created or edited (`row`: url,
 * settings, whether it has a secret): an error message, or null.
 */
export function missing(kind, row) {
  const k = kindOf(kind)
  if (k.url === 'required' && !row.url) return L('Falta la URL.')
  if (k.secret === 'required' && !row.hasSecret) return L('Falta la credencial.')
  for (const [key, required] of k.settings) {
    if (required && !row.settings?.[key]) return L('Falta el ajuste {key}.', { key })
  }
  return null
}

/** A policy's guardrails, validated in form: [{ name, stage, action }], unique by name and stage. */
export function policyGuardrailsField(v) {
  if (!Array.isArray(v) || v.length > 20) throw badRequest(L('Guardrails: una lista de { name, stage, action }.'))
  const out = []
  const seen = new Set()
  for (const u of v) {
    if (!u || typeof u !== 'object' || !NAME_RE.test(u.name ?? '') || !STAGES.includes(u.stage) || !ACTIONS.includes(u.action)) {
      throw badRequest(L('Guardrails: cada uno es { name, stage: input u output, action: block o log }.'))
    }
    if (seen.has(`${u.name}/${u.stage}`)) continue
    seen.add(`${u.name}/${u.stage}`)
    out.push({ name: u.name, stage: u.stage, action: u.action })
  }
  return out
}

/** Refuses guardrails the organization does not have, or a stage their kind does not check. */
export async function checkPolicyGuardrails(db, orgId, uses) {
  if (!uses?.length) return
  const { rows } = await db.query('SELECT name, kind FROM guardrails WHERE org_id = $1 AND name = ANY($2)',
    [orgId, [...new Set(uses.map(u => u.name))]])
  const kinds = new Map(rows.map(r => [r.name, r.kind]))
  for (const u of uses) {
    if (!kinds.has(u.name)) throw badRequest(L('No hay un guardrail llamado {name}.', { name: u.name }))
    if (!KINDS[kinds.get(u.name)].stages.includes(u.stage)) {
      throw badRequest(L('El guardrail {name} no revisa las respuestas del modelo, solo lo que se le envía.', { name: u.name }))
    }
  }
}
