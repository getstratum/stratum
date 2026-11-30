// The console's languages (lib/i18n.js): every text of the code has its
// English, with the same placeholders, and nothing in messages/en.js is left
// over; and the pieces that choose and apply the language.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import en from '../messages/en.js'
import { L, M, tr, translate, fromAcceptLanguage, localeOf, supported, intlLocale } from '../lib/i18n.js'
import { withLocale, enterLocale, integrationLocale, requestLocale } from '../lib/locale-server.js'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

function files(dir) {
  return readdirSync(dir).flatMap(name => {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) return ['node_modules', '.next'].includes(name) ? [] : files(p)
    return /\.(jsx?|mjs)$/.test(name) ? [p] : []
  })
}

// L('…') and M('…') with a literal: the texts to translate. A quote inside
// is escaped (\'), as the code writes it.
const CALL = /\b[LM]\(\s*(?:'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"|`([^`$\\]*)`)/g
const unescape = s => s.replace(/\\(.)/g, (_, c) => (c === 'n' ? '\n' : c))

function texts() {
  const found = new Map()
  for (const f of ['app', 'lib', 'components'].flatMap(d => files(join(ROOT, d)))) {
    if (f.endsWith(join('lib', 'i18n.js'))) continue
    const src = readFileSync(f, 'utf8')
    for (const m of src.matchAll(CALL)) {
      const id = unescape(m[1] ?? m[2] ?? m[3])
      if (!found.has(id)) found.set(id, relative(ROOT, f))
    }
  }
  return found
}

const holes = s => [...s.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort()

test('every text of the code has its English, with the same placeholders', () => {
  const missing = []
  const mismatched = []
  for (const [id, where] of texts()) {
    if (!(id in en)) missing.push(`${where}: ${id}`)
    else if (holes(id).join() !== holes(en[id]).join()) mismatched.push(`${where}: ${id}`)
  }
  assert.deepEqual(missing, [], 'add them to messages/en.js')
  assert.deepEqual(mismatched, [], 'the English needs the same {placeholders}')
})

test('messages/en.js has nothing the code no longer says', () => {
  const used = texts()
  assert.deepEqual(Object.keys(en).filter(id => !used.has(id)), [])
})

test('no English is empty', () => {
  assert.deepEqual(Object.entries(en).filter(([, v]) => typeof v !== 'string' || !v.trim()).map(([k]) => k), [])
})

test('translate fills placeholders, and falls back to the Spanish', () => {
  assert.equal(translate('en', 'hace {v1} min', { v1: 5 }), '5 min ago')
  assert.equal(translate('es', 'hace {v1} min', { v1: 5 }), 'hace 5 min')
  assert.equal(translate('en', 'Algo que nadie tradujo {x}', { x: 1 }), 'Algo que nadie tradujo 1')
  assert.equal(translate('en', 'Guardar'), 'Save')
})

test('L follows the language of what the server is doing', () => {
  assert.equal(withLocale('en', () => L('Guardar')), 'Save')
  assert.equal(withLocale('es', () => L('Guardar')), 'Guardar')
  assert.equal(withLocale('fr', () => L('Guardar')), 'Guardar') // unknown: Spanish
  assert.equal(M('Guardar'), 'Guardar') // only marks it
  assert.equal(withLocale('en', () => intlLocale()), 'en-US')
})

test('the language survives awaits within a request', async () => {
  const seen = await withLocale('es', async () => {
    enterLocale('en')
    await new Promise(r => setTimeout(r, 1))
    return L('Guardar')
  })
  assert.equal(seen, 'Save')
})

test('tr translates the strings of a module-level object when they are read', () => {
  const LABELS = tr({ ok: M('Guardar'), nested: { x: M('Cancelar') }, list: [M('Editar')], code: 'quota' })
  assert.equal(withLocale('en', () => LABELS.ok), 'Save')
  assert.equal(withLocale('en', () => LABELS.nested.x), 'Cancel')
  assert.equal(withLocale('en', () => LABELS.list[0]), 'Edit')
  assert.equal(withLocale('en', () => LABELS.code), 'quota')
  assert.equal(withLocale('es', () => LABELS.ok), 'Guardar')
  assert.deepEqual(withLocale('en', () => Object.keys(LABELS)), ['ok', 'nested', 'list', 'code'])
})

test('the language before signing in: cookie, then Accept-Language, then Spanish', () => {
  assert.equal(fromAcceptLanguage('en-US,en;q=0.9,es;q=0.8'), 'en')
  assert.equal(fromAcceptLanguage('fr-FR, es-AR;q=0.7, en;q=0.5'), 'es')
  assert.equal(fromAcceptLanguage('fr, de'), null)
  assert.equal(fromAcceptLanguage(''), null)
  assert.equal(localeOf('en', 'es'), 'en')
  assert.equal(localeOf(undefined, 'en-GB'), 'en')
  assert.equal(localeOf('xx', 'de'), 'es')
  assert.equal(supported('EN_us'), 'en')
})

test('messages are made in their recipient\'s language', async () => {
  const { buildMessage } = await import('../lib/alert-delivery.js')
  const { invitationMessage } = await import('../lib/invitations.js')
  const alert = { alert_type: 'quota', team_name: 'Engineering', threshold_pct: 80 }
  const hit = { used: 850000, limit: 1000000, pct: 85 }
  const now = new Date('2026-10-15T12:00:00Z')
  const en = withLocale('en', () => buildMessage(alert, hit, { now }))
  assert.equal(en.subject, '[Stratum] Engineering reached 85 % of its token quota for October')
  assert.match(en.text, /850,000 of 1,000,000 tokens/)
  const es = withLocale('es', () => buildMessage(alert, hit, { now }))
  assert.equal(es.subject, '[Stratum] Engineering llegó al 85 % de su cuota de tokens de octubre')
  const inv = withLocale('en', () => invitationMessage({ orgName: 'Acme', role: 'admin', link: 'https://x/i', expiresAt: now }))
  assert.equal(inv.subject, 'You were invited to Acme on Stratum')
  assert.match(inv.text, /as Admin\./)
})

test('integrations read English unless they ask; people, Spanish unless they ask', () => {
  const req = (h = {}, cookie) => ({ headers: new Headers(h), cookies: { get: (n) => (cookie && n === 'stratum_console_lang' ? { value: cookie } : undefined) } })
  assert.equal(integrationLocale(req()), 'en')
  assert.equal(integrationLocale(req({ 'accept-language': '*' })), 'en')
  assert.equal(integrationLocale(req({ 'accept-language': 'es-MX' })), 'es')
  assert.equal(requestLocale(req()), 'es')
  assert.equal(requestLocale(req({ 'accept-language': 'en' }, 'es')), 'es')
})

test('the Spanish is neutral: no voseo in the texts', () => {
  // \b does not see á or í as letters: the edges are spelled out.
  const voseo = /(^|[^\p{L}])(Elegí|Ingresá|Probá|Creá|Volvé|Configurá|Revisá|Agregá|Escribí|podés|tenés|perdés|acá|vos)(?![\p{L}])/iu
  assert.deepEqual([...texts().keys()].filter(t => voseo.test(t)), [])
})
