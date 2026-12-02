// The AI cost in FOCUS 1.4 (lib/focus.js, docs/console/focus.md).
//
//   DATABASE_URL=postgres://... node --import ./test/register.mjs --test test/focus.test.mjs
//
// Database tests are skipped without DATABASE_URL.

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

const { decimal, focusCsv, focusRows, focusSchema, COLUMN_NAMES, FOCUS_VERSION } = await import('../lib/focus.js')

test('decimals as FOCUS takes them: no exponent, no separators', () => {
  assert.equal(decimal(0.0000001), '0.0000001')
  assert.equal(decimal(1234567.5), '1234567.5')
  assert.equal(decimal(2), '2')
  assert.equal(decimal(-0), '0')
  assert.equal(decimal(null), null)
})

test('the CSV: the columns in order, nulls empty, JSON quoted', () => {
  const csv = focusCsv([{ ChargeDescription: 'Output tokens, "x"', SkuPriceDetails: '{"ModelId":"m"}', BilledCost: '1.5' }])
  const [head, row] = csv.trim().split('\r\n')
  assert.equal(head, COLUMN_NAMES.join(','))
  const cells = row.match(/("([^"]|"")*"|[^,]*)(,|$)/g).map(c => c.replace(/,$/, ''))
  assert.equal(cells[COLUMN_NAMES.indexOf('BilledCost')], '1.5')
  assert.equal(cells[COLUMN_NAMES.indexOf('ChargeDescription')], '"Output tokens, ""x"""')
  assert.equal(cells[COLUMN_NAMES.indexOf('SkuPriceDetails')], '"{""ModelId"":""m""}"')
  assert.equal(cells[COLUMN_NAMES.indexOf('RegionId')], '')
})

test('the schema metadata: version, every column with its type, custom ones described', () => {
  const s = focusSchema('11111111-1111-1111-1111-111111111111', '1.2.0')
  assert.equal(s.FocusVersion, FOCUS_VERSION)
  assert.deepEqual(s.ColumnDefinition.map(c => c.ColumnName), COLUMN_NAMES)
  assert.ok(s.ColumnDefinition.filter(c => c.ColumnName.startsWith('x_')).every(c => c.Description))
  assert.match(s.CreationDate, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/)
})

const url = process.env.DATABASE_URL
const skip = url ? false : 'DATABASE_URL not set'
let db, O
const sql = async (text, params = []) => (await db.query(text, params)).rows

before(async () => {
  if (!url) return
  const pg = (await import('pg')).default
  db = new pg.Pool({ connectionString: url, max: 2 })
  const id = randomUUID()
  await sql('INSERT INTO organizations (id, name) VALUES ($1, $2)', [id, 'Acme'])
  const [team] = await sql(`INSERT INTO teams (org_id, name) VALUES ($1, 'Soporte') RETURNING id`, [id])
  const [agent] = await sql(`INSERT INTO agents (org_id, team_id, name) VALUES ($1, $2, 'resumidor') RETURNING id`, [id, team.id])
  await sql(`INSERT INTO provider_configs (id, org_id, provider, display_name, api_key_encrypted, enabled)
             VALUES ($1, $2, 'openai', 'OpenAI producción', '', true)`, [`pc_${id.slice(0, 8)}`, id])
  // A model outside the catalog, priced by the organization: $1 and $4 per million.
  await sql(`INSERT INTO org_model_settings (org_id, provider, model_id, cost_per_1k_input_tokens, cost_per_1k_output_tokens)
             VALUES ($1, 'openai', 'acme-1', 0.001, 0.004)`, [id])
  const log = (fields) => sql(`
    INSERT INTO request_logs (org_id, team_id, agent_id, provider, model_id, tokens_input, tokens_output, tokens_cache_read, cost_usd, status_code, created_at)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [id, team.id, fields.agent ?? null, fields.provider, fields.model, fields.in, fields.out, fields.cacheRead ?? null, fields.cost, fields.status ?? 200, fields.at])
  // The cost as it was recorded: 0.0024, less than today's prices make (0.003).
  await log({ agent: agent.id, provider: 'openai', model: 'acme-1', in: 1000, out: 500, cacheRead: 200, cost: 0.0024, at: '2026-11-10T15:00:00Z' })
  await log({ provider: 'anthropic', model: 'sin-precio', in: 100, out: 100, cost: null, at: '2026-11-10T16:00:00Z' })
  await log({ provider: 'openai', model: 'acme-1', in: 0, out: 0, cost: 0, status: 403, at: '2026-11-10T17:00:00Z' })
  O = { id, team: team.id, agent: agent.id }
})
after(async () => {
  if (!db) return
  await sql('DELETE FROM request_logs WHERE org_id = $1', [O.id])
  await sql('DELETE FROM organizations WHERE id = $1', [O.id])
  await db.end()
})

test('one row per meter, the recorded cost split among them', { skip }, async () => {
  const rows = await focusRows(db, { orgId: O.id, scope: 'org' }, { from: new Date('2026-11-01T00:00:00Z'), to: new Date('2026-11-30T23:59:59Z') })
  const priced = rows.filter(r => r.ResourceId === 'openai/acme-1')
  assert.deepEqual(priced.map(r => r.SkuMeter), ['Input Tokens', 'Cached Input Tokens', 'Output Tokens'])
  assert.deepEqual(priced.map(r => r.ConsumedQuantity), ['800', '200', '500'])
  assert.deepEqual(priced.map(r => r.BilledCost), ['0.00064', '0.00016', '0.0016'])
  assert.equal(priced.reduce((a, r) => a + Number(r.EffectiveCost), 0).toFixed(6), '0.002400', 'adds up to what was recorded')
  const [input] = priced
  assert.equal(input.PricingUnit, '1000000 Tokens')
  assert.equal(input.PricingQuantity, '0.0008')
  assert.equal(input.ContractedUnitPrice, '0.8')
  assert.equal(input.ListCost, input.EffectiveCost, 'no catalog price: the list is the organization\'s')
  assert.deepEqual([input.ChargePeriodStart, input.ChargePeriodEnd, input.BillingPeriodStart, input.BillingPeriodEnd],
    ['2026-11-10T00:00:00Z', '2026-11-11T00:00:00Z', '2026-11-01T00:00:00Z', '2026-12-01T00:00:00Z'])
  assert.deepEqual([input.ServiceProviderName, input.InvoiceIssuerName, input.HostProviderName, input.BillingAccountName],
    ['OpenAI', 'OpenAI', 'OpenAI', 'OpenAI producción'])
  assert.deepEqual([input.ServiceCategory, input.ServiceSubcategory, input.ChargeCategory, input.BillingCurrency],
    ['AI and Machine Learning', 'Generative AI', 'Usage', 'USD'])
  assert.deepEqual([input.SubAccountId, input.SubAccountName, input.x_AgentName, input.x_AgentKind], [O.team, 'Soporte', 'resumidor', 'agent'])
  assert.deepEqual(JSON.parse(input.SkuPriceDetails), { ModelId: 'acme-1', TokenDirection: 'Input', TokenCacheAction: 'Uncached' })

  // Without a price: the quantities, at 0, and said so.
  const unpriced = rows.filter(r => r.ResourceId === 'anthropic/sin-precio')
  assert.deepEqual(unpriced.map(r => [r.SkuMeter, r.BilledCost, r.x_UnpricedRequests]), [['Input Tokens', '0', '1'], ['Output Tokens', '0', '1']])
  assert.equal(unpriced[0].x_AgentKind, null)
  // A refusal used nothing: no row.
  assert.equal(rows.length, 5)
  for (const r of rows) for (const c of ['BilledCost', 'EffectiveCost', 'ListCost', 'ContractedCost', 'PricingQuantity', 'ChargeDescription', 'ServiceName']) {
    assert.notEqual(r[c], null, c)
  }
  // A team manager of another team sees nothing of it.
  assert.deepEqual(await focusRows(db, { orgId: O.id, scope: 'team', teamId: randomUUID() }, { from: new Date('2026-11-01'), to: new Date('2026-11-30') }), [])
})
