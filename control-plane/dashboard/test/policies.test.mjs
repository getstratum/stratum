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

test('a policy may have no monthly quota: null, empty or 0; absent leaves it as it is', () => {
  assert.deepEqual(policyFields({ monthlyTokenQuota: 500000 }), { monthlyTokenQuota: 500000 })
  for (const none of [null, '', 0, '0']) assert.deepEqual(policyFields({ monthlyTokenQuota: none }), { monthlyTokenQuota: null })
  assert.equal('monthlyTokenQuota' in policyFields({ name: 'x' }), false)
  for (const bad of [-1, 1.5, 'mucho']) assert.throws(() => policyFields({ monthlyTokenQuota: bad }), /Cuota mensual de tokens/)
})
