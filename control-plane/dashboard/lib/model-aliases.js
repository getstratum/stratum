/**
 * lib/model-aliases.js — model aliases (ADR-0015, migration 037), "Rutas"
 * in the console: a name and up to four provider/model targets, in order.
 * A request for "stratum/<name>" goes to the first target the team's
 * policy allows and on to the next while a provider fails. Gateways get
 * the list with every sync (lib/sync.js).
 *
 * A target may name one configuration of its provider ("config", a
 * provider_configs id; migration 077): two Azure OpenAI regions, two OpenAI
 * accounts. Without it, the target goes to the configuration that serves
 * the provider in each gateway's group.
 *
 * API formats: gateways do not translate between them. An OpenAI-format
 * request goes to any target, Anthropic's through its OpenAI SDK
 * compatibility endpoint; an Anthropic Messages request only to Anthropic's.
 * So a route may mix them (from 1.4), and a Messages request uses its
 * Anthropic targets only.
 *
 * What the console holds: names gateways accept, targets of providers (and
 * configurations) the organization has on, no target twice, and no alias
 * deleted while an agent uses it as its fixed model.
 */

import { badRequest, conflict } from './route.js'
import { L } from './i18n.js'

export const PREFIX = 'stratum'
export const MAX_TARGETS = 4
export const NAME_RE = /^[a-z0-9][a-z0-9._-]{0,49}$/
const PROVIDER_RE = /^[a-z0-9][a-z0-9-]{0,49}$/
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,199}$/
const CONFIG_RE = /^[A-Za-z0-9_-]{1,100}$/

/** The API format a provider takes: gateways send Anthropic's to Anthropic (and Claude on Google Cloud) only. */
export const formatOf = (provider) => (['anthropic', 'vertex', 'anthropic-gcp', 'bedrock'].includes(provider) ? 'anthropic' : 'openai')

export function parseName(value) {
  const name = typeof value === 'string' ? value.trim().toLowerCase() : ''
  if (!NAME_RE.test(name)) {
    throw badRequest(L('El nombre va en minúsculas: letras, números, punto, guion y guion bajo, hasta 50 (por ejemplo "rapido").'))
  }
  return name
}

/** { description, targets } from a request body, or a 400. */
export function parseAlias(body) {
  const description = typeof body?.description === 'string' ? body.description.trim().slice(0, 300) : ''
  const raw = Array.isArray(body?.targets) ? body.targets : []
  if (raw.length < 1 || raw.length > MAX_TARGETS) throw badRequest(L('Una ruta va a entre 1 y {MAX_TARGETS} modelos.', { MAX_TARGETS }))
  const targets = raw.map((t) => {
    const provider = typeof t?.provider === 'string' ? t.provider.trim().toLowerCase() : ''
    const model = typeof t?.model === 'string' ? t.model.trim() : ''
    if (!PROVIDER_RE.test(provider) || provider === PREFIX) throw badRequest(L('Proveedor inválido.'))
    if (!MODEL_RE.test(model)) throw badRequest(L('Modelo inválido.'))
    const config = t?.config == null || t.config === '' ? null : t.config
    if (config !== null && (typeof config !== 'string' || !CONFIG_RE.test(config))) throw badRequest(L('Configuración de proveedor inválida.'))
    return config ? { provider, model, config } : { provider, model }
  })
  const keys = targets.map(t => `${t.provider}/${t.config ?? ''}/${t.model}`)
  if (new Set(keys).size !== keys.length) throw badRequest(L('Un modelo aparece dos veces con la misma configuración.'))
  return { description, targets }
}

/**
 * Every provider of the targets has to be configured (and on) for the
 * organization; a configuration a target names, to exist, be on and be of
 * its provider (a gateway would leave it out otherwise).
 */
export async function assertProviders(db, orgId, targets) {
  const { rows } = await db.query(
    `SELECT id, provider, COALESCE(routes_only, false) AS routes_only FROM provider_configs
      WHERE org_id = $1 AND provider = ANY($2) AND COALESCE(enabled, false) AND NOT COALESCE(revoked, false)`,
    [orgId, [...new Set(targets.map(t => t.provider))]])
  // By name: a configuration that is not only for routes.
  const have = new Set(rows.filter(r => !r.routes_only).map(r => r.provider))
  const missing = [...new Set(targets.filter(t => !t.config).map(t => t.provider))].filter(p => !have.has(p))
  if (missing.length) throw badRequest(L('Proveedores que la organización no tiene conectados: {v1}.', { v1: missing.join(', ') }))
  const configs = new Map(rows.map(r => [r.id, r.provider]))
  const wrong = targets.filter(t => t.config && configs.get(t.config) !== t.provider)
  if (wrong.length) {
    throw badRequest(L('Esa configuración no existe, está desactivada o es de otro proveedor: {v1}.', { v1: wrong.map(t => `${t.provider}/${t.model}`).join(', ') }))
  }
}

/** An agent's fixed model naming an alias: it has to exist. */
export async function assertAliasExists(db, orgId, name) {
  if (typeof name !== 'string' || !NAME_RE.test(name)) throw badRequest(L('Esa ruta no existe.'))
  const { rows } = await db.query('SELECT 1 FROM model_aliases WHERE org_id = $1 AND name = $2', [orgId, name])
  if (!rows.length) throw badRequest(L('La ruta {PREFIX}/{name} no existe.', { PREFIX, name }))
}

/** Agents whose fixed model is this alias: it cannot be deleted under them. */
export async function assertUnused(db, orgId, name) {
  const { rows } = await db.query(
    `SELECT name FROM agents WHERE org_id = $1 AND default_provider = $2 AND default_model = $3 ORDER BY name`,
    [orgId, PREFIX, name])
  if (rows.length) {
    throw conflict(L('La usan como modelo fijo: {v1}. Cámbiales el modelo primero.', { v1: rows.map(r => r.name).join(', ') }))
  }
  // A policy's default (migration 039).
  const { rows: policies } = await db.query(
    'SELECT name FROM policies WHERE org_id = $1 AND default_model = $2 ORDER BY name', [orgId, `${PREFIX}/${name}`])
  if (policies.length) {
    throw conflict(L('Es el modelo predeterminado de: {v1}. Cambia el predeterminado primero.', { v1: policies.map(r => r.name).join(', ') }))
  }
}

export const ALIAS_COLUMNS = 'name, description, targets, updated_by, updated_at'
