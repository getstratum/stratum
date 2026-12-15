// The console's colors live in app/tokens.css (custom properties, a light
// and a dark theme) and nowhere else in its pages: that is what lets a
// theme or an organization's brand change them. Also: text keeps WCAG AA
// on the surfaces it is used on, in both themes.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

const here = new URL('..', import.meta.url).pathname
const css = readFileSync(join(here, 'app/tokens.css'), 'utf8')
const parse = (text) => Object.fromEntries([...text.matchAll(/--st-([a-z0-9-]+):\s*(\d+)\s+(\d+)\s+(\d+)\s*;/g)].map(m => [m[1], [+m[2], +m[3], +m[4]]]))
const blockAfter = (marker) => { const i = css.indexOf(marker); return i < 0 ? '' : css.slice(i, css.indexOf('}', i)) }
const themes = {
  light: parse(blockAfter(':root {')),
  dark: parse(blockAfter(':root[data-theme="dark"] {')),
  system: parse(blockAfter(':root:not([data-theme="light"]) {')),
}
const tokens = themes.light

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

test('tokens: the dark theme has every token, and the system dark is the same', () => {
  assert.deepEqual(Object.keys(themes.dark).sort(), Object.keys(themes.light).sort())
  assert.deepEqual(themes.system, themes.dark)
})

const lum = ([r, g, b]) => [r, g, b].map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 })
  .reduce((n, v, i) => n + v * [0.2126, 0.7152, 0.0722][i], 0)

for (const [theme, t] of Object.entries({ light: themes.light, dark: themes.dark })) {
  const ratio = (a, b) => { const [x, y] = [lum(t[a]), lum(t[b])].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05) }
  test(`tokens (${theme}): text keeps 4.5:1 on the surfaces it sits on`, () => {
    const low = []
    for (const text of ['strong', 'default', 'muted', 'subtle', 'accent-text']) {
      for (const ground of ['app', 'card', 'raised']) if (ratio(text, ground) < 4.5) low.push(`${text} on ${ground}: ${ratio(text, ground).toFixed(2)}`)
    }
    const pairs = [['on-ink', 'ink'], ['on-ink', 'ink-hover'], ['on-accent', 'accent'], ['on-accent', 'accent-hover'],
      ['err', 'err-light'], ['warn', 'warn-light'], ['warn', 'warn-tile'], ['ok', 'ok-light'], ['accent-text', 'accent-light'],
      ['nav-text', 'nav'], ['nav-text', 'nav-hover'], ['nav-muted', 'nav'], ['nav-muted', 'nav-hover'], ['nav-active', 'nav'], ['on-nav-active', 'nav-active']]
    for (const [text, ground] of pairs) if (ratio(text, ground) < 4.5) low.push(`${text} on ${ground}: ${ratio(text, ground).toFixed(2)}`)
    assert.deepEqual(low, [])
  })
}
