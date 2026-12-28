/**
 * lib/providers.js — the providers the console offers, matching what the
 * gateway knows how to call (gateway/internal/provider).
 *
 * A gateway addresses a provider by its name ("anthropic", "openai", ...):
 * clients send "model": "<provider>/<model>". The name sets the wire protocol
 * (Anthropic Messages, Azure OpenAI, or OpenAI-compatible for everything
 * else) and, unless the configuration has a base URL, the address.
 *
 * Claude on Google Cloud (ADR-0032) takes Anthropic's Messages API with a
 * Google access token: "vertex" (Google managed, Vertex AI) and
 * "anthropic-gcp" (Anthropic managed, claude.googleapis.com). Their
 * credential is a service account's JSON key, or none: then gateways use
 * the token of the workload they run as on Google Cloud.
 *
 * Claude in Amazon Bedrock (ADR-0035), "bedrock", takes the same API at
 * the region's bedrock-mantle endpoint. Its credential is a Bedrock API
 * key, an IAM access key as JSON (signed with SigV4), or none: then
 * gateways sign with the AWS identity they run as (task or pod role, IAM
 * role for their service account).
 *
 * Custom providers are any OpenAI-compatible endpoint (vLLM, Ollama,
 * LiteLLM, an internal service), named "custom-<name>".
 *
 * Besides the presets the gateway knows by name, the catalog
 * (lib/provider-catalog.js) offers other OpenAI-compatible providers. The
 * gateway does not know their addresses, so their configuration always
 * stores the address (stored: true).
 */

import { badRequest } from './route.js'
import { CATALOG } from './provider-catalog.js'
import { kindHint } from './model-kind.js'
import { capabilityHints } from './model-capabilities.js'
import { L } from './i18n.js'
import { secretHint } from './secrets.js'

// base:     the gateway's default address (null: the configuration must give one)
// models:   path that lists models, for the connection test (null: no test)
// key:      whether a credential is required
// category: lab | inference | cloud | regional | router | self (how the console groups them)
// free:     the provider offers a free tier (as listed by the catalog; it changes)
// docs:     where to get a key
// google:   Claude on Google Cloud: a service account key, or none (ADR-0032)
// aws:      Claude in Amazon Bedrock: a Bedrock API key, an access key, or none (ADR-0035)
export const PRESETS = {
  anthropic:  { label: 'Anthropic',     protocol: 'anthropic', base: 'https://api.anthropic.com',                                models: '/v1/models?limit=1000', key: true, category: 'lab',       free: false, docs: 'https://console.anthropic.com/settings/keys' },
  openai:     { label: 'OpenAI',        protocol: 'openai',    base: 'https://api.openai.com',                                   models: '/v1/models', key: true,  category: 'lab',       free: false, docs: 'https://platform.openai.com/api-keys' },
  gemini:     { label: 'Google Gemini', protocol: 'openai',    base: 'https://generativelanguage.googleapis.com/v1beta/openai', models: '/models',    key: true,  category: 'lab',       free: true,  docs: 'https://aistudio.google.com/apikey' },
  mistral:    { label: 'Mistral',       protocol: 'openai',    base: 'https://api.mistral.ai',                                   models: '/v1/models', key: true,  category: 'lab',       free: true,  docs: 'https://console.mistral.ai/api-keys' },
  groq:       { label: 'Groq',          protocol: 'openai',    base: 'https://api.groq.com/openai',                              models: '/v1/models', key: true,  category: 'inference', free: true,  docs: 'https://console.groq.com/keys' },
  deepseek:   { label: 'DeepSeek',      protocol: 'openai',    base: 'https://api.deepseek.com',                                 models: '/models',    key: true,  category: 'regional',  free: false, docs: 'https://platform.deepseek.com/api_keys' },
  openrouter: { label: 'OpenRouter',    protocol: 'openai',    base: 'https://openrouter.ai/api',                                models: '/v1/models', key: true,  category: 'router',    free: true,  docs: 'https://openrouter.ai/settings/keys' },
  xai:        { label: 'xAI',           protocol: 'openai',    base: 'https://api.x.ai',                                         models: '/v1/models', key: true,  category: 'lab',       free: false, docs: 'https://console.x.ai' },
  together:   { label: 'Together AI',   protocol: 'openai',    base: 'https://api.together.xyz',                                 models: '/v1/models', key: true,  category: 'inference', free: false, docs: 'https://api.together.ai/settings/api-keys' },
  azure:      { label: 'Azure OpenAI',  protocol: 'azure',     base: null,                                                       models: null,         key: true,  category: 'cloud',     free: false, docs: null },
  // The gateway builds the address from extra_config (project, location,
  // workspace); a base URL is only for a private endpoint.
  vertex:          { label: 'Claude en Google Cloud (Vertex AI)', protocol: 'anthropic', base: 'https://aiplatform.googleapis.com', models: null, key: false, google: true, category: 'cloud', free: false, docs: 'https://console.cloud.google.com/iam-admin/serviceaccounts' },
  bedrock:         { label: 'Claude en Amazon Bedrock', protocol: 'anthropic', base: 'https://bedrock-mantle.us-east-1.api.aws/anthropic', models: null, key: false, aws: true, category: 'cloud', free: false, docs: 'https://docs.aws.amazon.com/bedrock/latest/userguide/api-keys.html' },
  'anthropic-gcp': { label: 'Claude en Google Cloud (Anthropic)', protocol: 'anthropic', base: 'https://claude.googleapis.com',     models: null, key: false, google: true, category: 'cloud', free: false, docs: 'https://console.cloud.google.com/iam-admin/serviceaccounts' },
  ollama:     { label: 'Ollama',        protocol: 'openai',    base: null,                                                       models: null,         key: false, category: 'self',      free: false, docs: null },
}

// Every provider the console offers by name: the catalog, with the presets
// above taking precedence over a catalog entry of the same name.
export const PROVIDERS = Object.freeze({
  ...Object.fromEntries(CATALOG.filter(e => !Object.hasOwn(PRESETS, e.id)).map(e => [e.id, {
    label: e.label, protocol: 'openai', base: e.base, models: '/models', key: true,
    category: e.category, free: e.free, docs: e.docs, stored: true,
  }])),
  ...PRESETS,
})

export const CUSTOM_RE = /^custom-[a-z0-9][a-z0-9-]{0,38}$/

/** The preset for `provider`, a custom provider's description, or null. */
export function describe(provider) {
  if (typeof provider !== 'string') return null
  if (Object.hasOwn(PROVIDERS, provider)) return { ...PROVIDERS[provider], custom: false }
  if (CUSTOM_RE.test(provider)) return { label: L('Custom'), protocol: 'openai', base: null, models: null, key: false, custom: true }
  return null
}

/** The provider name in a request, validated. */
export function providerName(value) {
  if (typeof value !== 'string' || !describe(value)) {
    throw badRequest(L('Proveedor desconocido: elige uno de la lista, o custom-<nombre> para un endpoint compatible con OpenAI.'))
  }
  return value
}

/**
 * A base URL in a request, validated, or null (use the provider's default).
 * Presets talk to the public internet, so only https; Ollama and custom
 * endpoints may be internal plain-HTTP addresses (gateways call them, the
 * control plane does not). STRATUM_CLOUD_ALLOW_HTTP=true (or its older
 * name, STRATUM_GOOGLE_CLOUD_ALLOW_HTTP) lets Claude on Google Cloud and in
 * Amazon Bedrock have one too: only for tests against a mock (the
 * end-to-end test's).
 */
export function baseUrl(value, info, env = process.env) {
  if (value == null || value === '') {
    if (!info.base) throw badRequest(L('Este proveedor necesita una URL base.'))
    // A catalog provider's address travels to gateways, which do not know it.
    return info.stored ? info.base : null
  }
  let u
  try {
    u = new URL(value)
  } catch {
    throw badRequest(L('URL base inválida.'))
  }
  const cloudHttp = env.STRATUM_CLOUD_ALLOW_HTTP === 'true' || env.STRATUM_GOOGLE_CLOUD_ALLOW_HTTP === 'true'
  const internalOk = info.custom || info.base === null || ((info.google || info.aws) && cloudHttp)
  if (u.protocol !== 'https:' && !(internalOk && u.protocol === 'http:')) {
    throw badRequest(internalOk ? L('La URL base tiene que ser http(s).') : L('La URL base tiene que ser https.'))
  }
  if (u.username || u.password || u.search || u.hash) {
    throw badRequest(L('La URL base no puede llevar credenciales, parámetros (?…) ni fragmento (#…).'))
  }
  return value.replace(/\/+$/, '')
}

const GCP_PROJECT_RE = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/
const GCP_LOCATION_RE = /^[a-z][a-z0-9-]{0,30}[a-z0-9]$/
const WORKSPACE_RE = /^[A-Za-z0-9_-]{1,100}$/
const AWS_REGION_RE = /^[a-z]{2}(-gov|-iso[a-z]?)?-[a-z]+-\d{1,2}$/

/** The address gateways use when a configuration has none. Bedrock's depends on its region. */
export function defaultBase(provider, extra) {
  if (provider === 'bedrock') return `https://bedrock-mantle.${extra?.region || 'us-east-1'}.api.aws/anthropic`
  return describe(provider)?.base ?? null
}

/**
 * A Bedrock credential (ADR-0035): an IAM access key as JSON, kept as
 * {access_key_id, secret_access_key[, session_token]}, or a Bedrock API key.
 * Returns what is stored and what the list shows of it.
 */
export function awsCredential(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 8192) throw badRequest(L('Credencial de AWS inválida.'))
  const text = value.trim()
  if (!text.startsWith('{')) {
    if (/\s/.test(text) || text.length > 4096) throw badRequest(L('API key de Bedrock inválida.'))
    return { stored: text, hint: secretHint(text) }
  }
  let k
  try { k = JSON.parse(text) } catch { throw badRequest(L('La clave de acceso no es un JSON válido.')) }
  const id = typeof k?.access_key_id === 'string' ? k.access_key_id.trim() : ''
  const secret = typeof k?.secret_access_key === 'string' ? k.secret_access_key.trim() : ''
  if (!/^[A-Z0-9]{16,128}$/.test(id) || !secret) {
    throw badRequest(L('La clave de acceso necesita access_key_id y secret_access_key.'))
  }
  const token = typeof k.session_token === 'string' ? k.session_token.trim() : ''
  return {
    stored: JSON.stringify({ access_key_id: id, secret_access_key: secret, ...(token ? { session_token: token } : {}) }),
    hint: id,
  }
}

/**
 * Azure needs the API version; Claude on Google Cloud, the project and
 * where (ADR-0032): Vertex AI's location ("global" by default, "us", "eu"
 * or a region), the Anthropic-managed API's workspace; Claude in Amazon
 * Bedrock, its AWS region (us-east-1 by default, ADR-0035). Nothing else
 * is accepted in extra_config.
 */
export function extraConfig(value, provider) {
  if (provider === 'bedrock') {
    const region = typeof value?.region === 'string' && value.region.trim() ? value.region.trim() : 'us-east-1'
    if (!AWS_REGION_RE.test(region)) throw badRequest(L('Región de AWS inválida (por ejemplo, us-east-1 o eu-west-1).'))
    return { region }
  }
  if (provider === 'vertex' || provider === 'anthropic-gcp') {
    const project = typeof value?.project_id === 'string' ? value.project_id.trim() : ''
    if (!GCP_PROJECT_RE.test(project)) throw badRequest(L('Falta el ID del proyecto de Google Cloud (por ejemplo, mi-proyecto-123).'))
    if (provider === 'vertex') {
      const location = typeof value?.location === 'string' && value.location.trim() ? value.location.trim() : 'global'
      if (!GCP_LOCATION_RE.test(location)) throw badRequest(L('Ubicación inválida: global, us, eu o una región como us-east5.'))
      return { project_id: project, location }
    }
    const ws = typeof value?.workspace_id === 'string' ? value.workspace_id.trim() : ''
    if (!WORKSPACE_RE.test(ws)) throw badRequest(L('Falta el ID del workspace de Claude (wrkspc_…), que está en la Claude Console.'))
    return { project_id: project, workspace_id: ws }
  }
  if (provider !== 'azure') return {}
  const v = value?.api_version
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}(-preview)?$/.test(v)) {
    throw badRequest(L('Azure necesita api_version (por ejemplo 2024-10-21).'))
  }
  return { api_version: v }
}

/**
 * Whether the control plane may call this configuration to test it: only a
 * known provider at its own address, never an address an administrator typed
 * (it could point at the control plane's own network).
 */
export function testable(provider, storedBaseUrl) {
  const info = describe(provider)
  if (!info || info.custom || !info.models || !info.base) return false
  return !storedBaseUrl || storedBaseUrl === info.base
}

/**
 * Lists the provider's models with `apiKey`, from the control plane, at the
 * provider's own address (see testable).
 *
 * @returns {{ ok: boolean, status?: number, models?: number, ids?: string[], kinds?: object, ms: number, message: string }}
 *   ids: the model IDs the account can use (at most MAX_IDS); kinds: ID →
 *   kind, and capabilities: ID → { vision?, tools? }, for the ones the
 *   provider's list says something about.
 */
export const MAX_IDS = 1000

export async function testConnection(provider, apiKey, { fetchImpl = fetch, timeoutMs = 8000 } = {}) {
  const info = testable(provider) ? describe(provider) : null
  if (!info) return { ok: false, ms: 0, message: L('Este proveedor se prueba desde un gateway.') }
  const headers = { accept: 'application/json' }
  if (info.protocol === 'anthropic') {
    headers['x-api-key'] = apiKey
    headers['anthropic-version'] = '2023-06-01'
  } else {
    headers.authorization = `Bearer ${apiKey}`
  }
  const started = Date.now()
  try {
    const res = await fetchImpl(info.base + info.models, { headers, signal: AbortSignal.timeout(timeoutMs), redirect: 'error' })
    const ms = Date.now() - started
    if (!res.ok) {
      const message = res.status === 401 || res.status === 403
        ? L('El proveedor rechazó la credencial.')
        : L('El proveedor respondió {status}.', { status: res.status })
      return { ok: false, status: res.status, ms, message }
    }
    const body = await res.json().catch(() => null)
    // Together answers with a bare array.
    const list = Array.isArray(body?.data) ? body.data : Array.isArray(body?.models) ? body.models
      : Array.isArray(body) ? body : null
    // OpenAI-compatible lists and Anthropic's use "id", Gemini's native one
    // "name"; Gemini prefixes both with "models/". What a list says about a
    // model's kind, when it says something, comes along (lib/model-kind.js).
    const seen = new Set()
    const entries = (list ?? [])
      .map(m => ({ id: (typeof m?.id === 'string' ? m.id : typeof m?.name === 'string' ? m.name : '').replace(/^models\//, ''),
        kind: kindHint(m), caps: capabilityHints(m) }))
      .filter(m => m.id && m.id.length <= 200 && !seen.has(m.id) && seen.add(m.id))
      .slice(0, MAX_IDS)
    return { ok: true, status: res.status, ms, models: list?.length, ids: entries.map(m => m.id),
      kinds: Object.fromEntries(entries.filter(m => m.kind).map(m => [m.id, m.kind])),
      capabilities: Object.fromEntries(entries.filter(m => Object.keys(m.caps).length).map(m => [m.id, m.caps])),
      message: L('Conexión correcta.') }
  } catch (err) {
    return { ok: false, ms: Date.now() - started, message: err?.name === 'TimeoutError' ? L('El proveedor no respondió a tiempo.') : L('No se pudo conectar con el proveedor.') }
  }
}
