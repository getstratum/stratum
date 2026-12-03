// External guardrails and the ones a policy uses (lib/guardrails.js,
// migration 061, ADR-0024): through the real route handlers and the sync body.
//
//   DATABASE_URL=postgres://... node --import ./test/register.mjs --test test/
//
// Database tests are skipped without DATABASE_URL.

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID, randomBytes, createHash } from 'node:crypto'

process.env.STRATUM_ENCRYPTION_KEY ??= randomBytes(32).toString('hex')
const { NextRequest } = await import('next/server.js')
const pg = (await import('pg')).default
const { hashPassword } = await import('../lib/password.js')
const { closeDb } = await import('../lib/db.js')
const { decryptSecret } = await import('../lib/secrets.js')
const { buildSyncResponse } = await import('../lib/sync.js')
const { guardrailFields, policyGuardrailsField, missing } = await import('../lib/guardrails.js')

const url = process.env.DATABASE_URL
const skip = url ? false : 'DATABASE_URL not set'
const PASSWORD = 'correct horse battery'
let db
const orgs = []
const sql = async (text, params = []) => (await db.query(text, params)).rows

const mods = {}
async function call(path, method, { as, body, params = {} } = {}) {
  mods[path] ??= await import(`../app/api/${path}/route.js`)
  const headers = {}
  if (as) headers.cookie = `stratum_session=${as}`
  if (body !== undefined) headers['content-type'] = 'application/json'
  const req = new NextRequest(`http://console.test/api/${path}`, {
    method, headers, body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  const res = await mods[path][method](req, { params: Promise.resolve(params) })
  const text = await res.text()
  return { status: res.status, body: text ? JSON.parse(text) : null }
}

async function org() {
  const id = randomUUID()
  orgs.push(id)
  await sql('INSERT INTO organizations (id, name) VALUES ($1, $2)', [id, `grd-${id.slice(0, 8)}`])
  const [team] = await sql(`INSERT INTO teams (org_id, name) VALUES ($1, 'Soporte') RETURNING id`, [id])
  const hash = await hashPassword(PASSWORD)
  const out = { id, team: team.id }
  for (const role of ['admin', 'auditor']) {
    const email = `${role}-${id.slice(0, 8)}@example.com`
    await sql(`INSERT INTO users (org_id, team_id, email, role, password_hash) VALUES ($1, $2, $3, $4, $5)`, [id, team.id, email, role, hash])
    const r = await (await import('../app/api/session/route.js')).POST(new NextRequest('http://console.test/api/session', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: PASSWORD }),
    }))
    const cookie = r.cookies.get('stratum_session').value
    await sql('UPDATE console_sessions SET enrollment_only = false WHERE token_hash = $1', [createHash('sha256').update(cookie).digest('hex')])
    out[role] = cookie
  }
  return out
}

let A
before(async () => {
  if (!url) return
  db = new pg.Pool({ connectionString: url, max: 2 })
  A = await org()
})
after(async () => {
  if (!db) return
  await sql('DELETE FROM organizations WHERE id = ANY($1::uuid[])', [orgs])
  await db.end()
  await closeDb()
})

test('guardrailFields and policyGuardrailsField: what is accepted', () => {
  assert.deepEqual(guardrailFields({ name: 'escudo', kind: 'azure_prompt_shields', url: 'https://x.cognitiveservices.azure.com/', secret: ' k ' }, { create: true }),
    { name: 'escudo', kind: 'azure_prompt_shields', url: 'https://x.cognitiveservices.azure.com', secret: 'k' })
  assert.throws(() => guardrailFields({ name: 'Con-Guion', kind: 'lakera' }, { create: true }), /Nombre/)
  assert.throws(() => guardrailFields({ name: 'x', kind: 'otro' }, { create: true }), /Tipo/)
  assert.throws(() => guardrailFields({ settings: { region: 'us-east-1', model: 'x' } }, { kind: 'aws_bedrock' }), /model/)
  assert.throws(() => guardrailFields({ settings: { region: 'cualquiera' } }, { kind: 'aws_bedrock' }), /region/)
  assert.throws(() => guardrailFields({ secret: 'solo-una-parte' }, { kind: 'aws_bedrock' }), /dos puntos/)
  assert.throws(() => guardrailFields({ url: 'https://x/?k=1' }, { kind: 'lakera' }), /parámetros/)
  assert.throws(() => guardrailFields({ timeoutMs: 50 }, { kind: 'lakera' }), /100/)
  assert.equal(missing('llama_guard', { url: 'http://lg:8000/v1', settings: {} }), 'Falta el ajuste model.')
  assert.equal(missing('aws_bedrock', { settings: { region: 'us-east-1', guardrail_id: 'abc' }, hasSecret: true }), null)
  assert.deepEqual(policyGuardrailsField([{ name: 'escudo', stage: 'input', action: 'block' }, { name: 'escudo', stage: 'input', action: 'log' }]),
    [{ name: 'escudo', stage: 'input', action: 'block' }])
  assert.throws(() => policyGuardrailsField([{ name: 'escudo', stage: 'medio', action: 'block' }]), /stage/)
})

test('guardrails: created, used by a policy, sent to gateways, kept while used', { skip }, async () => {
  // An auditor reads; only an admin creates.
  assert.equal((await call('guardrails', 'POST', { as: A.auditor, body: { name: 'escudo', kind: 'lakera', secret: 'x' } })).status, 403)
  const created = await call('guardrails', 'POST', { as: A.admin, body: {
    name: 'escudo', kind: 'azure_prompt_shields', url: 'https://ejemplo.cognitiveservices.azure.com', secret: 'azure_key_123456', failClosed: true, timeoutMs: 1500 } })
  assert.equal(created.status, 201, JSON.stringify(created.body))
  assert.equal(created.body.guardrail.secret_hint, '…3456')
  assert.equal(JSON.stringify(created.body).includes('azure_key'), false)
  const [row] = await sql('SELECT secret_encrypted FROM guardrails WHERE org_id = $1', [A.id])
  assert.equal(decryptSecret(row.secret_encrypted), 'azure_key_123456')
  // What a kind needs is asked for.
  const noModel = await call('guardrails', 'POST', { as: A.admin, body: { name: 'propio', kind: 'llama_guard', url: 'http://lg.ia.svc:8000/v1' } })
  assert.equal(noModel.status, 400)
  assert.match(noModel.body.message, /model/)
  assert.equal((await call('guardrails', 'POST', { as: A.admin, body: { name: 'propio', kind: 'llama_guard', url: 'http://lg.ia.svc:8000/v1',
    settings: { model: 'meta-llama/Llama-Guard-4-12B' } } })).status, 201)
  await call('guardrails', 'POST', { as: A.admin, body: { name: 'apagado', kind: 'openai_moderation', enabled: false } })
  assert.equal((await call('guardrails', 'POST', { as: A.admin, body: { name: 'escudo', kind: 'lakera', secret: 'x' } })).status, 409)

  // A policy: unknown guardrails and stages a kind does not check are refused.
  const bad = await call('policies', 'POST', { as: A.admin, body: { name: 'x', allowAllModels: true, guardrails: [{ name: 'nada', stage: 'input', action: 'log' }] } })
  assert.equal(bad.status, 400)
  const output = await call('policies', 'POST', { as: A.admin, body: { name: 'x', allowAllModels: true, guardrails: [{ name: 'escudo', stage: 'output', action: 'block' }] } })
  assert.equal(output.status, 400)
  assert.match(output.body.message, /respuestas/)
  const uses = [{ name: 'escudo', stage: 'input', action: 'block' }, { name: 'propio', stage: 'output', action: 'log' }]
  const pol = await call('policies', 'POST', { as: A.admin, body: { name: 'Soporte', allowAllModels: true, guardrails: uses } })
  assert.equal(pol.status, 201, JSON.stringify(pol.body))
  assert.deepEqual(pol.body.guardrails, uses)
  await sql('UPDATE teams SET policy_id = $1 WHERE id = $2', [pol.body.id, A.team])

  const list = (await call('guardrails', 'GET', { as: A.auditor })).body.guardrails
  assert.deepEqual(list.map(g => [g.name, g.enabled, g.policies]), [['apagado', false, []], ['escudo', true, ['Soporte']], ['propio', true, ['Soporte']]])

  // Gateways: the ones turned on, with the credential; the policy's uses.
  const syncNow = async () => {
    const client = await db.connect()
    try {
      return JSON.parse(JSON.stringify(await buildSyncResponse(client, {
        orgId: A.id, sinceVersion: 0, syncIntervalS: 30, decrypt: decryptSecret, warn: () => {} })))
    } finally {
      client.release()
    }
  }
  let sync = await syncNow()
  assert.deepEqual(sync.guardrails, [
    { name: 'escudo', kind: 'azure_prompt_shields', url: 'https://ejemplo.cognitiveservices.azure.com', secret: 'azure_key_123456', timeout_ms: 1500, fail_closed: true },
    { name: 'propio', kind: 'llama_guard', url: 'http://lg.ia.svc:8000/v1', settings: { model: 'meta-llama/Llama-Guard-4-12B' }, timeout_ms: 2000, fail_closed: false },
  ])
  assert.deepEqual(sync.policies.find(p => p.team_id === A.team).guardrails, uses)

  // Edits: name and kind stay; the credential kept when not sent; a
  // credential that cannot be read is sent without it, not left out.
  const id = created.body.guardrail.id
  assert.equal((await call('guardrails/[id]', 'PATCH', { as: A.admin, params: { id }, body: { kind: 'lakera' } })).status, 400)
  assert.equal((await call('guardrails/[id]', 'PATCH', { as: A.admin, params: { id }, body: { secret: null } })).status, 400)
  const edited = await call('guardrails/[id]', 'PATCH', { as: A.admin, params: { id }, body: { failClosed: false } })
  assert.deepEqual([edited.status, edited.body.guardrail.secret_hint, edited.body.guardrail.fail_closed], [200, '…3456', false])
  await sql(`UPDATE guardrails SET secret_encrypted = 'no-se-puede-leer' WHERE id = $1`, [id])
  sync = await syncNow()
  assert.equal(sync.guardrails.find(g => g.name === 'escudo').secret, undefined)

  // Used by a policy: not deleted.
  const del = await call('guardrails/[id]', 'DELETE', { as: A.admin, params: { id } })
  assert.equal(del.status, 409)
  assert.match(del.body.message, /Soporte/)
  const v = (await sql('SELECT version FROM policies WHERE id = $1', [pol.body.id]))[0].version
  await call('policies/[id]', 'PATCH', { as: A.admin, params: { id: pol.body.id }, body: { guardrails: [] } })
  assert.ok(Number((await sql('SELECT version FROM policies WHERE id = $1', [pol.body.id]))[0].version) > Number(v))
  assert.equal((await call('guardrails/[id]', 'DELETE', { as: A.admin, params: { id } })).status, 200)
})
