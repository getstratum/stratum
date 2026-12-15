import { test } from 'node:test'
import assert from 'node:assert/strict'
import { policyFields } from '../lib/policies.js'

test('a policy says what its gateways do with personal data and with credentials', () => {
  assert.deepEqual(policyFields({ piiAction: 'redact', dlpAction: 'block' }), { piiAction: 'redact', dlpAction: 'block' })
  assert.deepEqual(policyFields({ piiAction: 'off' }), { piiAction: 'off' })
  assert.deepEqual(policyFields({}), {})
  for (const bad of ['', 'mask', null, 1]) {
    assert.throws(() => policyFields({ piiAction: bad }), /Datos personales/)
    assert.throws(() => policyFields({ dlpAction: bad }), /Credenciales/)
  }
})

test('an action per kind of personal data: known kinds, known actions; null clears', () => {
  assert.deepEqual(policyFields({ piiTypeActions: { email: 'log', credit_card: 'block' } }), { piiTypeActions: { email: 'log', credit_card: 'block' } })
  assert.deepEqual(policyFields({ piiTypeActions: null }), { piiTypeActions: {} })
  assert.throws(() => policyFields({ piiTypeActions: { api_key: 'log' } }), /no es un tipo de dato personal/)
  assert.throws(() => policyFields({ piiTypeActions: { email: 'mask' } }), /email: off, log, redact o block/)
  assert.throws(() => policyFields({ piiTypeActions: 'email' }), /piiTypeActions/)
})

test('a policy may have no monthly quota: null, empty or 0; absent leaves it as it is', () => {
  assert.deepEqual(policyFields({ monthlyTokenQuota: 500000 }), { monthlyTokenQuota: 500000 })
  for (const none of [null, '', 0, '0']) assert.deepEqual(policyFields({ monthlyTokenQuota: none }), { monthlyTokenQuota: null })
  assert.equal('monthlyTokenQuota' in policyFields({ name: 'x' }), false)
  for (const bad of [-1, 1.5, 'mucho']) assert.throws(() => policyFields({ monthlyTokenQuota: bad }), /Cuota mensual de tokens/)
})
