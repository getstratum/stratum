// The languages a person or an organization may choose (lib/locale.js).
// Runs without a database.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { supported, parseLocale, effectiveLocale, LOCALES } from '../lib/locale.js'

test('locale: what is accepted, and what is in effect', () => {
  assert.deepEqual(LOCALES, ['es', 'en'])
  assert.deepEqual(['en', 'EN', 'en-US', 'es_UY', ' es ', 'fr', '', null, 3].map(supported),
    ['en', 'en', 'en', 'es', 'es', null, null, null, null])
  assert.equal(parseLocale('en'), 'en')
  assert.equal(parseLocale(null, { nullable: true }), null)
  assert.throws(() => parseLocale(null), /Idioma inválido/)
  assert.throws(() => parseLocale('pt', { nullable: true }), /o null/)
  assert.equal(effectiveLocale(null, 'en'), 'en')
  assert.equal(effectiveLocale('es', 'en'), 'es')
  assert.equal(effectiveLocale(null, null), 'es')
  assert.equal(effectiveLocale('zz', 'qq'), 'es')
})
