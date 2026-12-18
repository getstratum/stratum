// Every version of a policy (migration 073) and what changed since.
//
//   DATABASE_URL=postgres://... node --import ./test/register.mjs --test test/policy-versions.test.mjs

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

const pg = (await import('pg')).default
const { changes, fieldsOf, policyAt } = await import('../lib/policy-versions.js')

const url = process.env.DATABASE_URL
const skip = url ? false : 'DATABASE_URL not set'
let db
const org = randomUUID()
const sql = async (text, params = []) => (await db.query(text, params)).rows

before(async () => {
  if (!url) return
  db = new pg.Pool({ connectionString: url, max: 2 })
  await sql('INSERT INTO organizations (id, name) VALUES ($1, $2)', [org, `pv-${org.slice(0, 8)}`])
})

after(async () => {
  if (!db) return
  await sql('DELETE FROM organizations WHERE id = $1', [org])
  await db.end()
})

test('changes: sets compare as sets, objects by key; only what differs', () => {
  const a = { name: 'P', allowed_models: ['a', 'b'], pii_type_actions: { email: 'log', phone: 'block' }, pii_action: 'log', pii_types: [] }
  const b = { name: 'P', allowed_models: ['b', 'a'], pii_type_actions: { phone: 'block', email: 'log' }, pii_action: 'block', pii_types: ['x'] }
  assert.deepEqual(changes(a, b), [{ field: 'pii_action', before: 'log', after: 'block' }])
  assert.deepEqual(changes({ name: 'P' }, { name: 'P', dlp_action: 'block' }), [{ field: 'dlp_action', before: null, after: 'block' }])
  assert.deepEqual(fieldsOf({ zeta: 1, pii_action: 'off', name: 'x', pii_types: [] }), ['name', 'pii_action', 'zeta'])
})

test('policy_versions: a row per insert and update, kept after the policy is deleted', { skip }, async () => {
  const [p] = await sql(`INSERT INTO policies (org_id, name, allowed_models, pii_action) VALUES ($1, 'Soporte', '{gpt-4o-mini}', 'log')
                         RETURNING id, version::text`, [org])
  const [p2] = await sql(`UPDATE policies SET pii_action = 'block' WHERE id = $1 RETURNING version::text`, [p.id])
  const rows = await sql('SELECT version::text, content FROM policy_versions WHERE policy_id = $1 ORDER BY version', [p.id])
  assert.deepEqual(rows.map(r => r.version), [p.version, p2.version])
  assert.equal(rows[0].content.pii_action, 'log')
  assert.equal(rows[0].content.name, 'Soporte')
  assert.ok(!('id' in rows[0].content) && !('version' in rows[0].content) && !('updated_at' in rows[0].content))

  const then = await policyAt(db, org, p.id, Number(p.version))
  assert.equal(then.current.later, 1)
  assert.deepEqual(then.changes, [{ field: 'pii_action', before: 'log', after: 'block' }])
  assert.equal(await policyAt(db, randomUUID(), p.id, Number(p.version)), null, 'another organization')

  await sql('DELETE FROM policies WHERE id = $1', [p.id])
  const gone = await policyAt(db, org, p.id, Number(p.version))
  assert.equal(gone.current, null)
  assert.equal(gone.content.pii_action, 'log')
})
