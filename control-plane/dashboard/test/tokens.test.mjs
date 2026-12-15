// The console's colors live in app/tokens.css (custom properties) and
// nowhere else in the pages: that is what lets a theme or an
// organization's brand change them. Also: the text tokens keep WCAG AA on
// the surfaces they are used on.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

const here = new URL('..', import.meta.url).pathname
const css = readFileSync(join(here, 'app/tokens.css'), 'utf8')
const tokens = Object.fromEntries([...css.matchAll(/--st-([a-z0-9-]+):\s*(\d+)\s+(\d+)\s+(\d+)\s*;/g)].map(m => [m[1], [+m[2], +m[3], +m[4]]]))

function files(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) { if (name !== 'api' && name !== 'node_modules') files(p, out) } else if (/\.(jsx?|css)$/.test(name) && name !== 'tokens.css') out.push(p)
  }
  return out
}
const ui = [...files(join(here, 'app')), ...files(join(here, 'components'))]

test('tokens: every color the console names is defined in app/tokens.css', () => {
  const named = new Set()
  for (const f of [...ui, join(here, 'tailwind.config.js'), join(here, 'lib/tokens.js')]) {
    const s = readFileSync(f, 'utf8')
    for (const m of s.matchAll(/--st-([a-z0-9-]+)/g)) if (!m[1].endsWith('-')) named.add(m[1])
    for (const m of s.matchAll(/\bc\('([a-z0-9-]+)'\)/g)) named.add(m[1])
    for (const m of s.matchAll(/tokenColor\(['`]([a-z0-9-]+)['`]/g)) named.add(m[1])
  }
  named.delete('$')
  const missing = [...named].filter(n => !tokens[n] && !n.includes('$'))
  assert.deepEqual(missing, [])
})

test('tokens: pages and components write no raw colors', () => {
  const raw = []
  for (const f of ui) {
    const s = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    for (const m of s.matchAll(/#[0-9a-fA-F]{3,8}\b/g)) if (!/&#|href=|#\w+-/.test(s.slice(m.index - 6, m.index + 2))) raw.push(`${f.slice(here.length)}: ${m[0]}`)
    for (const m of s.matchAll(/\b(?:bg|text|border|ring|fill|stroke|from|to|via|outline|accent|divide|shadow)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3}\b/g)) raw.push(`${f.slice(here.length)}: ${m[0]}`)
    for (const m of s.matchAll(/rgba?\(\s*\d/g)) raw.push(`${f.slice(here.length)}: ${m[0]}`)
  }
  assert.deepEqual(raw, [])
})

const lum = ([r, g, b]) => [r, g, b].map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 })
  .reduce((n, v, i) => n + v * [0.2126, 0.7152, 0.0722][i], 0)
const ratio = (a, b) => { const [x, y] = [lum(tokens[a]), lum(tokens[b])].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05) }

test('tokens: text keeps 4.5:1 on the surfaces it sits on', () => {
  const low = []
  for (const text of ['strong', 'default', 'muted', 'subtle', 'accent-text']) {
    for (const ground of ['app', 'card', 'raised', 'nav']) if (ratio(text, ground) < 4.5) low.push(`${text} on ${ground}: ${ratio(text, ground).toFixed(2)}`)
  }
  for (const [text, ground] of [['on-ink', 'ink'], ['on-ink', 'ink-hover'], ['on-accent', 'accent'], ['err', 'err-light'], ['warn', 'warn-light'], ['ok', 'ok-light'], ['accent-text', 'accent-light']]) {
    if (ratio(text, ground) < 4.5) low.push(`${text} on ${ground}: ${ratio(text, ground).toFixed(2)}`)
  }
  assert.deepEqual(low, [])
})
