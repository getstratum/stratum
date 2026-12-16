// An organization's brand (lib/brand.js, ADR-0031): what is accepted, the
// colors derived from it, which always keep 4.5:1 where they carry text,
// and the images, told by their bytes.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { readSpec, deriveColors, brandCss, contrast, hexToRgb, rgbToHex, sniffImage, SURFACES, PALETTE, themeVars, brandAllowed } from '../lib/brand.js'

const here = new URL('..', import.meta.url).pathname

test('the surfaces are the console\'s, in both themes', () => {
  const css = readFileSync(join(here, 'app/tokens.css'), 'utf8')
  const parse = (text) => Object.fromEntries([...text.matchAll(/--st-([a-z0-9-]+):\s*(\d+)\s+(\d+)\s+(\d+)\s*;/g)].map(m => [m[1], [+m[2], +m[3], +m[4]]]))
  const after = (marker) => { const i = css.indexOf(marker); return parse(css.slice(i, css.indexOf('}', i))) }
  const themes = { light: after(':root {'), dark: after(':root[data-theme="dark"] {') }
  for (const theme of ['light', 'dark']) {
    for (const [k, v] of Object.entries(PALETTE[theme])) assert.deepEqual(v, themes[theme][k], `${theme} ${k}`)
    assert.deepEqual(SURFACES[theme].card, PALETTE[theme].card)
  }
  // The preview paints a theme with the brand over it.
  const vars = themeVars('dark', deriveColors({ primary: '#1f3fae' }))
  assert.equal(vars['--st-card'], '21 23 27')
  assert.notEqual(vars['--st-accent'], PALETTE.dark.accent.join(' '))
})

// Every hue at several lightnesses and saturations: whatever a customer
// picks, what carries text reads.
const samples = []
for (let h = 0; h < 360; h += 15) for (const s of [0.15, 0.6, 1]) for (const l of [0.08, 0.3, 0.5, 0.7, 0.92]) {
  const c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = l - c / 2
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x]
  samples.push(rgbToHex([(r + m) * 255, (g + m) * 255, (b + m) * 255]))
}

test('derived colors keep 4.5:1 wherever they carry text, for any color asked', () => {
  const low = []
  for (const hex of samples) {
    const c = deriveColors({ primary: hex, secondary: hex })
    for (const theme of ['light', 'dark']) {
      const t = c[theme], s = SURFACES[theme]
      const pairs = [['accent', t['on-accent']], ['accent-hover', t['on-accent']], ['nav-active', t['on-nav-active']],
        ['brand-secondary', t['on-brand-secondary']]]
      for (const [k, text] of pairs) if (contrast(t[k], text) < 4.5) low.push(`${hex} ${theme} ${k}`)
      for (const g of [s.app, s.card, s.raised, t['accent-light']]) if (contrast(t['accent-text'], g) < 4.5) low.push(`${hex} ${theme} accent-text`)
      for (const g of [s.nav, s['nav-hover']]) if (contrast(t['nav-active'], g) < 4.5) low.push(`${hex} ${theme} nav-active`)
    }
  }
  assert.deepEqual(low, [])
})

test('the report says what was asked and what is used', () => {
  // Stratum's own lime: a fine fill with dark text; too light as text on white.
  const lime = deriveColors({ primary: '#c8f560' })
  const fill = lime.report.find(r => r.theme === 'light' && r.role === 'fill')
  assert.deepEqual([fill.asked, fill.used, fill.changed], ['#c8f560', '#c8f560', false])
  assert.deepEqual(lime.light['on-accent'], [13, 14, 16])
  const text = lime.report.find(r => r.theme === 'light' && r.role === 'text')
  assert.equal(text.changed, true)
  assert.ok(text.ratio >= 4.5)
  // In dark, lime reads as text as it is.
  assert.equal(lime.report.find(r => r.theme === 'dark' && r.role === 'text').changed, false)
  // A deep blue: white text on it, and as text on white it is kept.
  const blue = deriveColors({ primary: '#1f3fae' })
  assert.deepEqual(blue.light['on-accent'], [255, 255, 255])
  assert.equal(rgbToHex(blue.light['accent-text']), '#1f3fae')
  assert.equal(deriveColors({}), null)
})

test('the CSS: three blocks, channels only, renamed where an app says', () => {
  const css = brandCss(deriveColors({ primary: '#1f3fae', secondary: '#e8743b' }), { 'brand-secondary': 'chart-2', 'on-brand-secondary': null })
  assert.match(css, /^:root \{ --st-accent: 31 63 174;/)
  assert.match(css, /:root\[data-theme="dark"\] \{/)
  assert.match(css, /@media \(prefers-color-scheme: dark\) \{ :root:not\(\[data-theme="light"\]\) \{/)
  assert.match(css, /--st-chart-2: /)
  assert.doesNotMatch(css, /#|rgb\(|brand-secondary/)
  assert.equal(brandCss(null), '')
})

test('readSpec: what a brand may hold', () => {
  const sha = 'a'.repeat(64)
  assert.deepEqual(readSpec({ primary: '#1F3FAE', assets: { logo_light: sha, icon: '' }, messages: { es: { welcome_title: 'Hola, {name}', help: '  Mesa   de ayuda ' } } }), {
    primary: '#1f3fae', secondary: null, assets: { logo_light: sha }, messages: { es: { welcome_title: 'Hola, {name}', help: 'Mesa de ayuda' } },
  })
  assert.throws(() => readSpec({ primary: 'red' }), /#1a2b3c/)
  assert.throws(() => readSpec({ secondary: '#123456' }), /principal/)
  assert.throws(() => readSpec({ logo: sha }), /desconocido/)
  assert.throws(() => readSpec({ assets: { banner: sha } }), /desconocida/)
  assert.throws(() => readSpec({ assets: { icon: 'x.png' } }), /SHA-256/)
  assert.throws(() => readSpec({ messages: { fr: {} } }), /Idioma/)
  assert.throws(() => readSpec({ messages: { es: { blocked: 'x' } } }), /desconocido/)
  assert.throws(() => readSpec({ messages: { es: { help: 'x'.repeat(281) } } }), /280/)
  assert.throws(() => readSpec({ messages: { es: { help: '<b>ayuda</b>' } } }), /etiquetas/)
  assert.throws(() => readSpec({ messages: { es: { help: 'Hola {name}' } } }), /no admite/)
  assert.throws(() => readSpec([]), /objeto/)
})

test('images are told by their bytes; an SVG or anything else is not one', () => {
  const png = Buffer.alloc(40)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png)
  png.write('IHDR', 12, 'ascii'); png.writeUInt32BE(320, 16); png.writeUInt32BE(80, 20)
  assert.deepEqual(sniffImage(png), { mime: 'image/png', width: 320, height: 80 })

  const webp = Buffer.alloc(40)
  webp.write('RIFF', 0, 'ascii'); webp.write('WEBP', 8, 'ascii'); webp.write('VP8X', 12, 'ascii')
  webp.writeUIntLE(511, 24, 3); webp.writeUIntLE(127, 27, 3)
  assert.deepEqual(sniffImage(webp), { mime: 'image/webp', width: 512, height: 128 })

  // SOI, an APP0 segment, then SOF0 with height 100 and width 200.
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00,
    0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x64, 0x00, 0xc8, 0x03, ...new Array(30).fill(0)])
  assert.deepEqual(sniffImage(jpeg), { mime: 'image/jpeg', width: 200, height: 100 })

  assert.equal(sniffImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')), null)
  assert.equal(sniffImage(Buffer.from('GIF89a' + ' '.repeat(40))), null)
  png.writeUInt32BE(10000, 16)
  assert.equal(sniffImage(png), null, 'too large')
})

test('who has it: not managed, or a plan that includes it', () => {
  assert.equal(brandAllowed(null), true)
  assert.equal(brandAllowed(['portal', 'branding']), true)
  assert.equal(brandAllowed(['portal']), false)
  assert.deepEqual(hexToRgb('#0a0b0c'), [10, 11, 12])
})
