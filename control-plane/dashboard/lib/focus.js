/**
 * lib/focus.js — the organization's AI cost in FOCUS 1.4 (FinOps Open Cost
 * and Usage Specification, Cost and Usage dataset), for FinOps tools:
 * Vantage, CloudZero, Apptio Cloudability, Finout, a data warehouse.
 *
 * One row per UTC day, team, agent or application, provider, model and
 * meter: input tokens, cached input read and written, output tokens,
 * images, seconds of audio. People's own use (no agent) goes together,
 * never by person.
 *
 * The cost is Stratum's estimate, as Consumo shows it: tokens at the price
 * the request was recorded with (the organization's own when it set one,
 * else the catalog's). request_logs keeps one cost per request, so a
 * group's cost is split among its meters by what each costs at today's
 * prices: the meters add up to what was recorded. ListCost is the catalog
 * price; EffectiveCost, ContractedCost and BilledCost, the organization's.
 * Stratum does not invoice: BilledCost is what the provider is expected to
 * bill for it.
 *
 * Requests of a model without a price count their quantities at cost 0,
 * and say so (x_UnpricedRequests).
 */

import { logsScope } from './usage.js'
import { describe } from './providers.js'

export const FOCUS_VERSION = '1.4'
// The schema's id: the same while its columns are these (FOCUS §5.4).
export const SCHEMA_ID = '6f3c9d1e-58a4-4b7e-9c2f-1d0a7b4e5f61'

// Columns in the order of the dataset, with FOCUS data types, then ours.
export const COLUMNS = [
  ['AvailabilityZone', 'String'], ['BilledCost', 'Decimal'], ['BillingAccountId', 'String'], ['BillingAccountName', 'String'],
  ['BillingAccountType', 'String'], ['BillingCurrency', 'String'], ['BillingPeriodEnd', 'Date/Time'], ['BillingPeriodStart', 'Date/Time'],
  ['ChargeCategory', 'String'], ['ChargeClass', 'String'], ['ChargeDescription', 'String'], ['ChargeFrequency', 'String'],
  ['ChargePeriodEnd', 'Date/Time'], ['ChargePeriodStart', 'Date/Time'], ['ConsumedQuantity', 'Decimal'], ['ConsumedUnit', 'String'],
  ['ContractedCost', 'Decimal'], ['ContractedUnitPrice', 'Decimal'], ['EffectiveCost', 'Decimal'], ['HostProviderName', 'String'],
  ['InvoiceIssuerName', 'String'], ['ListCost', 'Decimal'], ['ListUnitPrice', 'Decimal'], ['PricingCategory', 'String'],
  ['PricingQuantity', 'Decimal'], ['PricingUnit', 'String'], ['RegionId', 'String'], ['RegionName', 'String'],
  ['ResourceId', 'String'], ['ResourceName', 'String'], ['ResourceType', 'String'], ['ServiceCategory', 'String'],
  ['ServiceName', 'String'], ['ServiceProviderName', 'String'], ['ServiceSubcategory', 'String'], ['SkuId', 'String'],
  ['SkuMeter', 'String'], ['SkuPriceDetails', 'JSON'], ['SkuPriceId', 'String'], ['SubAccountId', 'String'],
  ['SubAccountName', 'String'], ['SubAccountType', 'String'], ['Tags', 'JSON'],
  ['x_AgentId', 'String'], ['x_AgentName', 'String'], ['x_AgentKind', 'String'], ['x_Requests', 'Decimal'],
  ['x_UnpricedRequests', 'Decimal'],
]
export const COLUMN_NAMES = COLUMNS.map(c => c[0])

// Who provides each service and bills for it (FOCUS: Service Provider,
// Host Provider, Invoice Issuer). A reseller or router (OpenRouter) is
// the provider it sells as. Self-hosted models are the organization's own.
const COMPANY = { azure: 'Microsoft', gemini: 'Google', mistral: 'Mistral AI', together: 'Together AI' }
const SELF = new Set(['ollama'])

function providerOf(slug, orgName) {
  const d = describe(slug)
  const label = d?.label ?? slug
  if (SELF.has(slug) || d?.custom) return { service: label, provider: orgName, host: orgName, issuer: orgName }
  const company = COMPANY[slug] ?? label
  return { service: label, provider: company, host: company, issuer: company }
}

// The meters of a group, with how each is priced. Prices in the database
// are per 1,000 tokens, per image and per minute of audio.
const METERS = [
  { id: 'input', sku: 'input', meter: 'Input Tokens', unit: 'Tokens', pricing: '1000000 Tokens', per: 1e6, details: { TokenDirection: 'Input', TokenCacheAction: 'Uncached' } },
  { id: 'cache_read', sku: 'cache-read', meter: 'Cached Input Tokens', unit: 'Tokens', pricing: '1000000 Tokens', per: 1e6, details: { TokenDirection: 'Input', TokenCacheAction: 'Read' } },
  { id: 'cache_write', sku: 'cache-write', meter: 'Cache Write Tokens', unit: 'Tokens', pricing: '1000000 Tokens', per: 1e6, details: { TokenDirection: 'Input', TokenCacheAction: 'Write' } },
  { id: 'output', sku: 'output', meter: 'Output Tokens', unit: 'Tokens', pricing: '1000000 Tokens', per: 1e6, details: { TokenDirection: 'Output' } },
  { id: 'images', sku: 'images', meter: 'Images', unit: 'Images', pricing: 'Images', per: 1, details: {} },
  { id: 'audio', sku: 'audio', meter: 'Audio Seconds', unit: 'Seconds', pricing: 'Minutes', per: 60, details: {} },
]

/** Unit price of a meter per its consumed unit (a token, an image, a second), from a row of prices; null when none. */
function unitPrice(meter, p, provider, model) {
  if (!p) return null
  const anthropic = provider === 'anthropic' || /^claude/i.test(model)
  const k = v => (v == null ? null : Number(v) / 1000)
  switch (meter) {
    case 'input': return k(p.input)
    case 'cache_write': return p.cache_write != null ? k(p.cache_write) : p.input != null ? k(p.input) * (anthropic ? 1.25 : 1) : null
    case 'cache_read': return p.cache_read != null ? k(p.cache_read) : p.input != null ? k(p.input) * (anthropic ? 0.1 : 1) : null
    case 'output': return k(p.output)
    case 'images': return p.image == null ? null : Number(p.image)
    case 'audio': return p.audio == null ? null : Number(p.audio) / 60
  }
  return null
}

/** A decimal as FOCUS takes it: no exponent, no thousands separator, at most 10 decimals. */
export function decimal(v) {
  if (v == null || !Number.isFinite(v)) return null
  const s = v.toFixed(10).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '')
  return s === '-0' ? '0' : s
}

const iso = d => d.toISOString().replace(/\.\d{3}Z$/, 'Z')

/**
 * The rows for [from, to] (Dates), as the session may read them: objects
 * with COLUMN_NAMES as keys, values as strings or null.
 */
export async function focusRows(db, session, { from, to }) {
  const params = [from, to]
  const scope = logsScope(session, 'r', params)
  const { rows: groups } = await db.query(`
    SELECT to_char(r.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD')  AS day,
           r.team_id::text AS team_id, t.name AS team_name,
           r.agent_id::text AS agent_id, a.name AS agent_name,
           bool_or(r.user_id IS NOT NULL) AS for_people,
           r.provider, r.model_id,
           COUNT(*)                                                  AS requests,
           COUNT(*) FILTER (WHERE r.cost_usd IS NULL)                AS unpriced,
           COALESCE(SUM(r.cost_usd), 0)                              AS cost,
           COALESCE(SUM(GREATEST(COALESCE(r.tokens_input, 0) - COALESCE(r.tokens_cache_write, 0) - COALESCE(r.tokens_cache_read, 0), 0)), 0) AS input,
           COALESCE(SUM(r.tokens_cache_read), 0)                     AS cache_read,
           COALESCE(SUM(r.tokens_cache_write), 0)                    AS cache_write,
           COALESCE(SUM(r.tokens_output), 0)                         AS output,
           COALESCE(SUM(r.images), 0)                                AS images,
           COALESCE(SUM(r.audio_seconds), 0)                         AS audio
      FROM request_logs r
      LEFT JOIN teams t  ON t.id = r.team_id
      LEFT JOIN agents a ON a.id = r.agent_id
     WHERE r.created_at >= $1 AND r.created_at <= $2 AND ${scope}
       AND NULLIF(r.provider, '') IS NOT NULL
       AND COALESCE(r.tokens_input, 0) + COALESCE(r.tokens_output, 0) + COALESCE(r.images, 0) + COALESCE(r.audio_seconds, 0) > 0
     GROUP BY 1, 2, 3, 4, 5, 7, 8
     ORDER BY 1, 3, 5, 7, 8`, params)
  if (!groups.length) return []

  // Today's prices of each model: the organization's (effective) and the
  // catalog's (list), by ID or alias, as usage-ingest finds them.
  const pairs = [...new Set(groups.map(g => `${g.provider}\u0000${g.model_id}`))].map(k => k.split('\u0000'))
  const { rows: prices } = await db.query(`
    SELECT x.provider, x.model,
           c.cost_per_1k_input_tokens AS l_input, c.cost_per_1k_output_tokens AS l_output,
           c.cost_per_1k_cache_write_tokens AS l_cache_write, c.cost_per_1k_cache_read_tokens AS l_cache_read,
           c.cost_per_image AS l_image, c.cost_per_audio_minute AS l_audio,
           COALESCE(s.cost_per_1k_input_tokens, c.cost_per_1k_input_tokens) AS e_input,
           COALESCE(s.cost_per_1k_output_tokens, c.cost_per_1k_output_tokens) AS e_output,
           COALESCE(s.cost_per_1k_cache_write_tokens, c.cost_per_1k_cache_write_tokens) AS e_cache_write,
           COALESCE(s.cost_per_1k_cache_read_tokens, c.cost_per_1k_cache_read_tokens) AS e_cache_read,
           COALESCE(s.cost_per_image, c.cost_per_image) AS e_image,
           COALESCE(s.cost_per_audio_minute, c.cost_per_audio_minute) AS e_audio
      FROM unnest($1::text[], $2::text[]) AS x(provider, model)
      LEFT JOIN LATERAL (
        SELECT * FROM ai_models c WHERE c.provider = x.provider AND (c.model_id = x.model OR x.model = ANY(c.aliases))
         ORDER BY (c.model_id = x.model) DESC LIMIT 1) c ON true
      LEFT JOIN org_model_settings s
        ON s.org_id = $3 AND s.provider = x.provider AND s.model_id = COALESCE(c.model_id, x.model)`,
  [pairs.map(p => p[0]), pairs.map(p => p[1]), session.orgId])
  const priceOf = new Map(prices.map(p => [`${p.provider}\u0000${p.model}`, {
    list: { input: p.l_input, output: p.l_output, cache_write: p.l_cache_write, cache_read: p.l_cache_read, image: p.l_image, audio: p.l_audio },
    effective: { input: p.e_input, output: p.e_output, cache_write: p.e_cache_write, cache_read: p.e_cache_read, image: p.e_image, audio: p.e_audio },
  }]))

  const { rows: [org] } = await db.query('SELECT name FROM organizations WHERE id = $1', [session.orgId])
  const { rows: configs } = await db.query(
    `SELECT DISTINCT ON (provider) id, provider, display_name FROM provider_configs
      WHERE org_id = $1 ORDER BY provider, enabled DESC, id`, [session.orgId])
  const accountOf = new Map(configs.map(c => [c.provider, c]))

  const out = []
  for (const g of groups) {
    const dayStart = new Date(`${g.day}T00:00:00Z`)
    const dayEnd = new Date(dayStart.getTime() + 86_400_000)
    const monthStart = new Date(Date.UTC(dayStart.getUTCFullYear(), dayStart.getUTCMonth(), 1))
    const monthEnd = new Date(Date.UTC(dayStart.getUTCFullYear(), dayStart.getUTCMonth() + 1, 1))
    const who = providerOf(g.provider, org?.name ?? 'Organization')
    const account = accountOf.get(g.provider)
    const p = priceOf.get(`${g.provider}\u0000${g.model_id}`)
    const cost = Number(g.cost)

    // Each meter's share of the recorded cost: by what it costs today; by
    // its quantity when nothing has a price today but a cost was recorded.
    const used = METERS.map(m => ({ m, qty: Number(g[m.id]) })).filter(x => x.qty > 0)
    for (const x of used) {
      x.eff = unitPrice(x.m.id, p?.effective, g.provider, g.model_id)
      x.list = unitPrice(x.m.id, p?.list, g.provider, g.model_id)
    }
    const weights = used.map(x => (x.eff ?? 0) * x.qty)
    let total = weights.reduce((a, b) => a + b, 0)
    let shares = weights
    if (!(total > 0)) {
      shares = used.map(x => x.qty)
      total = shares.reduce((a, b) => a + b, 0)
    }
    const agentKind = g.agent_id ? (g.for_people ? 'application' : 'agent') : null
    used.forEach((x, i) => {
      const effective = total > 0 ? cost * shares[i] / total : 0
      const pricingQty = x.qty / x.m.per
      const listUnit = x.list != null ? x.list * x.m.per : (pricingQty > 0 ? effective / pricingQty : null)
      const listCost = x.list != null ? x.list * x.qty : effective
      const sku = `${g.provider}/${g.model_id}:${x.m.sku}`
      const forWhom = g.agent_name ? ` (${g.agent_name})` : ''
      out.push({
        AvailabilityZone: null,
        BilledCost: decimal(effective),
        BillingAccountId: account?.id ?? g.provider,
        BillingAccountName: account?.display_name ?? who.service,
        BillingAccountType: null,
        BillingCurrency: 'USD',
        BillingPeriodEnd: iso(monthEnd),
        BillingPeriodStart: iso(monthStart),
        ChargeCategory: 'Usage',
        ChargeClass: null,
        ChargeDescription: `${x.m.meter} of ${g.model_id} (${who.service}), team ${g.team_name ?? 'none'}${forWhom}`,
        ChargeFrequency: 'Usage-Based',
        ChargePeriodEnd: iso(dayEnd),
        ChargePeriodStart: iso(dayStart),
        ConsumedQuantity: decimal(x.qty),
        ConsumedUnit: x.m.unit,
        ContractedCost: decimal(effective),
        ContractedUnitPrice: pricingQty > 0 ? decimal(effective / pricingQty) : null,
        EffectiveCost: decimal(effective),
        HostProviderName: who.host,
        InvoiceIssuerName: who.issuer,
        ListCost: decimal(listCost),
        ListUnitPrice: decimal(listUnit),
        PricingCategory: 'Standard',
        PricingQuantity: decimal(pricingQty),
        PricingUnit: x.m.pricing,
        RegionId: null,
        RegionName: null,
        ResourceId: `${g.provider}/${g.model_id}`,
        ResourceName: g.model_id,
        ResourceType: 'Model',
        ServiceCategory: 'AI and Machine Learning',
        ServiceName: who.service,
        ServiceProviderName: who.provider,
        ServiceSubcategory: 'Generative AI',
        SkuId: sku,
        SkuMeter: x.m.meter,
        SkuPriceDetails: JSON.stringify({ ModelId: g.model_id, ...x.m.details }),
        SkuPriceId: sku,
        SubAccountId: g.team_id,
        SubAccountName: g.team_name,
        SubAccountType: g.team_id ? 'Team' : null,
        Tags: null,
        x_AgentId: g.agent_id,
        x_AgentName: g.agent_name,
        x_AgentKind: agentKind,
        x_Requests: decimal(Number(g.requests)),
        x_UnpricedRequests: decimal(Number(g.unpriced)),
      })
    })
  }
  return out
}

/** Rows as CSV (RFC 4180): the header, then one line per row; empty for null. */
export function focusCsv(rows) {
  const cell = v => {
    if (v == null) return ''
    const s = String(v)
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  return [COLUMN_NAMES.join(','), ...rows.map(r => COLUMN_NAMES.map(c => cell(r[c])).join(','))].join('\r\n') + '\r\n'
}

/** The dataset's Schema metadata (FOCUS §5.4), for the organization. */
export function focusSchema(orgId, version = process.env.STRATUM_VERSION || 'dev') {
  return {
    SchemaId: SCHEMA_ID,
    FocusVersion: FOCUS_VERSION,
    CreationDate: iso(new Date()),
    DataGenerator: 'Stratum',
    DataGeneratorVersion: version,
    // One dataset instance per organization: its cost and usage.
    DatasetInstanceId: orgId,
    ColumnDefinition: COLUMNS.map(([ColumnName, DataType]) => ({
      ColumnName, DataType,
      ...(DataType === 'Decimal' ? { NumericPrecision: 20, NumberScale: 10 } : {}),
      ...(ColumnName.startsWith('x_') ? { Description: CUSTOM[ColumnName] } : {}),
    })),
  }
}

const CUSTOM = {
  x_AgentId: 'The Stratum agent or application whose key made the requests; empty for people using their own key.',
  x_AgentName: 'Its name.',
  x_AgentKind: 'agent (its own work) or application (on behalf of people, as a chat portal).',
  x_Requests: 'Requests in the row.',
  x_UnpricedRequests: 'Of them, those of a model without a price: their quantities count, their cost is 0.',
}
