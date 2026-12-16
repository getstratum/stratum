/**
 * lib/brand.js — an organization's brand (ADR-0031): what a brand holds,
 * the colors derived from it for both themes, and its images.
 *
 * A brand never makes the product unreadable: every color that carries
 * text, or sits under it, is checked against 4.5:1 on the surfaces it
 * lands on (the same pairs test/tokens.test.mjs checks), and moved in
 * lightness, keeping its hue, until it passes. The report says what was
 * asked and what is used.
 *
 * Pure functions, apart from nothing: the routes (app/api/brand) store and
 * serve; the layouts turn tokens into CSS (brandCss).
 */

import { HttpError } from './http-error.js'
import { L } from './i18n.js'

const badRequest = (message) => new HttpError(400, 'bad_request', message)

// ─── What a brand holds ─────────────────────────────────────────────────────

/** The images, and how big each may be. */
export const ASSETS = {
  logo_light: { max: 512 * 1024 },  // on light surfaces
  logo_dark:  { max: 512 * 1024 },  // on dark ones (the side bar); else logo_light
  icon:       { max: 512 * 1024 },  // square: the favicon
  signin:     { max: 1536 * 1024 }, // the portal's sign-in page
}
export const MAX_ASSET_BYTES = Math.max(...Object.values(ASSETS).map(a => a.max))
const MAX_SIDE = 4096

/**
 * The messages a brand may add to Stratum's own (never replace them: a
 * person is still told why a message was blocked, and that conversations
 * can be audited). Placeholders each one allows.
 */
export const MESSAGES = {
  welcome_title:  { vars: ['name'] }, // the portal's greeting; {name}: the person's first name
  welcome_line:   { vars: [] },       // the line under it
  signin_footer:  { vars: [] },       // under the portal's sign-in
  help:           { vars: [] },       // who to ask for help: a name, an address or a link
  blocked_note:   { vars: [] },       // added when a message is blocked
  evaluator_note: { vars: [] },       // added when the evaluator does not answer
  no_access_note: { vars: [] },       // added when the person has no access
}
export const LANGUAGES = ['es', 'en']
const MESSAGE_MAX = 280

/** The plan function that gives a brand (ADR-0020): null features, the installation decides. */
export const FEATURE = 'branding'
export const brandAllowed = (features) => features == null || features.includes(FEATURE)

const HEX = /^#[0-9a-f]{6}$/
const SHA = /^[0-9a-f]{64}$/

export function emptySpec() {
  return { primary: null, secondary: null, assets: {}, messages: {} }
}

/**
 * A brand from a request, validated: unknown keys refused, colors as
 * #rrggbb, assets as SHA-256 of images this organization uploaded (the
 * caller checks they exist), messages as plain text with only their
 * placeholders.
 */
export function readSpec(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw badRequest(L('La marca tiene que ser un objeto.'))
  for (const k of Object.keys(input)) {
    if (!['primary', 'secondary', 'assets', 'messages'].includes(k)) throw badRequest(L('Campo desconocido: {k}.', { k }))
  }
  const color = (v, what) => {
    if (v == null || v === '') return null
    if (typeof v !== 'string' || !HEX.test(v.trim().toLowerCase())) throw badRequest(L('{what}: un color como #1a2b3c.', { what }))
    return v.trim().toLowerCase()
  }
  const out = emptySpec()
  out.primary = color(input.primary, L('Color principal'))
  out.secondary = color(input.secondary, L('Color secundario'))
  if (out.secondary && !out.primary) throw badRequest(L('El color secundario necesita un color principal.'))

  const assets = input.assets ?? {}
  if (typeof assets !== 'object' || Array.isArray(assets)) throw badRequest(L('assets tiene que ser un objeto.'))
  for (const [k, v] of Object.entries(assets)) {
    if (!ASSETS[k]) throw badRequest(L('Imagen desconocida: {k}.', { k }))
    if (v == null || v === '') continue
    if (typeof v !== 'string' || !SHA.test(v)) throw badRequest(L('{k}: el SHA-256 de una imagen subida.', { k }))
    out.assets[k] = v
  }

  const messages = input.messages ?? {}
  if (typeof messages !== 'object' || Array.isArray(messages)) throw badRequest(L('messages tiene que ser un objeto.'))
  for (const [lang, set] of Object.entries(messages)) {
    if (!LANGUAGES.includes(lang)) throw badRequest(L('Idioma desconocido: {lang}.', { lang }))
    if (!set || typeof set !== 'object' || Array.isArray(set)) throw badRequest(L('messages.{lang} tiene que ser un objeto.', { lang }))
    for (const [k, v] of Object.entries(set)) {
      if (!MESSAGES[k]) throw badRequest(L('Mensaje desconocido: {k}.', { k }))
      if (v == null || v === '') continue
      if (typeof v !== 'string') throw badRequest(L('{k}: texto.', { k }))
      const text = v.replace(/\s+/g, ' ').trim()
      if (text.length > MESSAGE_MAX) throw badRequest(L('{k}: hasta {max} caracteres.', { k, max: MESSAGE_MAX }))
      if (/[<>]/.test(text)) throw badRequest(L('{k}: texto sin etiquetas (< o >).', { k }))
      for (const m of text.matchAll(/\{([a-z_]+)\}/g)) {
        if (!MESSAGES[k].vars.includes(m[1])) throw badRequest(L('{k}: no admite {var}.', { k, var: `{${m[1]}}` }))
      }
      out.messages[lang] ??= {}
      out.messages[lang][k] = text
    }
  }
  return out
}

/** The SHA-256 of every image a brand names. */
export const assetsOf = (spec) => [...new Set(Object.values(spec?.assets ?? {}).filter(Boolean))]

// ─── Colors ──────────────────────────────────────────────────────────────────

const INK = [13, 14, 16]
const WHITE = [255, 255, 255]

/**
 * Stratum's own palette, in each theme: what a brand lands on and what it
 * replaces. The same values as the apps' app/tokens.css
 * (test/brand.test.mjs checks the console's); Marca's preview paints with
 * it.
 */
export const PALETTE = {
  light: {
    app: [243, 244, 241], card: [255, 255, 255], raised: [240, 241, 236], border: [228, 230, 224],
    strong: [13, 14, 16], default: [35, 39, 46], muted: [92, 98, 107],
    nav: [13, 14, 16], 'nav-hover': [28, 31, 36], 'nav-text': [237, 238, 240], 'nav-muted': [150, 156, 165],
    'nav-active': [200, 245, 96], 'on-nav-active': [13, 14, 16],
    accent: [200, 245, 96], 'accent-hover': [184, 227, 78], 'accent-light': [238, 245, 218], 'accent-text': [74, 107, 0], 'on-accent': [13, 14, 16],
  },
  dark: {
    app: [13, 14, 16], card: [21, 23, 27], raised: [35, 39, 46], border: [35, 39, 46],
    strong: [245, 246, 247], default: [237, 238, 240], muted: [180, 185, 193],
    nav: [21, 23, 27], 'nav-hover': [35, 39, 46], 'nav-text': [237, 238, 240], 'nav-muted': [150, 156, 165],
    'nav-active': [200, 245, 96], 'on-nav-active': [13, 14, 16],
    accent: [200, 245, 96], 'accent-hover': [214, 250, 126], 'accent-light': [42, 53, 21], 'accent-text': [200, 245, 96], 'on-accent': [13, 14, 16],
  },
}

/** The surfaces a brand's colors land on, in each theme. */
export const SURFACES = Object.fromEntries(['light', 'dark'].map(t => [t, {
  app: PALETTE[t].app, card: PALETTE[t].card, raised: PALETTE[t].raised, nav: PALETTE[t].nav, 'nav-hover': PALETTE[t]['nav-hover'],
}]))

/**
 * CSS custom properties for a part of a page painted in `theme`, with a
 * brand's colors over Stratum's (Marca's preview): { '--st-accent': 'r g b' }.
 */
export function themeVars(theme, colors) {
  const t = { ...PALETTE[theme], ...(colors?.[theme] ?? {}) }
  return Object.fromEntries(Object.entries(t).map(([k, v]) => [`--st-${k}`, v.join(' ')]))
}

export const hexToRgb = (hex) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16))
export const rgbToHex = (rgb) => '#' + rgb.map(v => Math.round(v).toString(16).padStart(2, '0')).join('')

const lum = ([r, g, b]) => [r, g, b].map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 })
  .reduce((n, v, i) => n + v * [0.2126, 0.7152, 0.0722][i], 0)

/** WCAG contrast ratio of two colors. */
export function contrast(a, b) {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p)
  return (x + 0.05) / (y + 0.05)
}

function rgbToHsl([r, g, b]) {
  r /= 255; g /= 255; b /= 255
  const max = Math.max(r, g, b), min = Math.min(r, g, b)
  const l = (max + min) / 2
  if (max === min) return [0, 0, l]
  const d = max - min
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4
  return [h / 6, s, l]
}

function hslToRgb([h, s, l]) {
  if (s === 0) return [l * 255, l * 255, l * 255].map(Math.round)
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s
  const p = 2 * l - q
  const f = (t) => {
    if (t < 0) t += 1
    if (t > 1) t -= 1
    if (t < 1 / 6) return p + (q - p) * 6 * t
    if (t < 1 / 2) return q
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6
    return p
  }
  return [f(h + 1 / 3), f(h), f(h - 1 / 3)].map(v => Math.round(v * 255))
}

/** `rgb` with its lightness moved by `delta` (-1..1), hue and saturation kept. */
function shift(rgb, delta) {
  const [h, s, l] = rgbToHsl(rgb)
  return hslToRgb([h, s, Math.min(1, Math.max(0, l + delta))])
}

const mix = (a, b, t) => a.map((v, i) => Math.round(v * t + b[i] * (1 - t)))

/**
 * Moves `rgb` in lightness, darker (dir -1) or lighter (dir 1), one step
 * at a time, until `ok(color)`. Gives up at the end of the scale and
 * returns the last color, which then is black or white.
 */
function until(rgb, dir, ok) {
  let c = rgb
  for (let i = 0; i <= 100 && !ok(c); i++) c = shift(c, dir * 0.01)
  return c
}

const best = (ground) => (contrast(INK, ground) >= contrast(WHITE, ground) ? INK : WHITE)

/**
 * A fill that carries text: the text that reads best on it (near black or
 * white), and the fill moved away from that text until they reach 4.5:1.
 */
function fillWithText(rgb) {
  const text = best(rgb)
  const dir = text === INK ? 1 : -1
  const fill = until(rgb, dir, c => contrast(c, text) >= 4.5)
  return { fill, text }
}

/**
 * The tokens a brand sets in each theme, as RGB channels, and a report of
 * what was asked and what is used. Null without a primary color.
 */
export function deriveColors({ primary, secondary } = {}) {
  if (!primary) return null
  const asked = hexToRgb(primary)
  const report = []
  const note = (theme, role, want, used, against) => report.push({
    theme, role, asked: rgbToHex(want), used: rgbToHex(used), changed: rgbToHex(want) !== rgbToHex(used),
    ratio: Math.round(Math.min(...against.map(g => contrast(used, g))) * 100) / 100,
  })
  const out = {}
  for (const theme of ['light', 'dark']) {
    const s = SURFACES[theme]
    const t = {}
    // The fill (buttons, the active item) and the text on it.
    const { fill, text } = fillWithText(asked)
    t.accent = fill
    t['on-accent'] = text
    note(theme, 'fill', asked, fill, [text])
    // Its hover: a little darker in light, lighter in dark, still legible.
    let hover = shift(fill, theme === 'light' ? -0.07 : 0.07)
    if (contrast(hover, text) < 4.5) hover = shift(fill, theme === 'light' ? 0.07 : -0.07)
    if (contrast(hover, text) < 4.5) hover = fill
    t['accent-hover'] = hover
    // A tint for selected pills and soft backgrounds.
    t['accent-light'] = mix(fill, s.card, theme === 'light' ? 0.14 : 0.22)
    // As text: links, focus rings, checkboxes. On every surface, and on the tint.
    const grounds = [s.app, s.card, s.raised, t['accent-light']]
    const asText = until(asked, theme === 'light' ? -1 : 1, c => grounds.every(g => contrast(c, g) >= 4.5))
    t['accent-text'] = asText
    note(theme, 'text', asked, asText, grounds)
    // The side bar is dark in both themes: its active item, as text and as a fill.
    const navGrounds = [s.nav, s['nav-hover']]
    let navActive = until(asked, 1, c => navGrounds.every(g => contrast(c, g) >= 4.5))
    let onNav = best(navActive)
    if (contrast(navActive, onNav) < 4.5) {
      navActive = until(navActive, 1, c => contrast(c, INK) >= 4.5)
      onNav = INK
    }
    t['nav-active'] = navActive
    t['on-nav-active'] = onNav
    note(theme, 'nav', asked, navActive, [...navGrounds, onNav])
    // The secondary: marks and a chart's second series, never text.
    if (secondary) {
      const sec = fillWithText(hexToRgb(secondary))
      t['brand-secondary'] = sec.fill
      t['on-brand-secondary'] = sec.text
      note(theme, 'secondary', hexToRgb(secondary), sec.fill, [sec.text])
    }
    out[theme] = t
  }
  return { ...out, report }
}

/**
 * The CSS that puts a brand's tokens over an app's app/tokens.css: the
 * same three blocks (light, chosen dark, system dark), so placed after it
 * it wins in each. `map` renames tokens an app calls otherwise (the
 * console's chart-2 for the secondary), or leaves them out (null).
 * Channels only: no raw colors.
 */
export function brandCss(colors, map = {}) {
  if (!colors) return ''
  const block = (t) => Object.entries(t).filter(([k]) => map[k] !== null)
    .map(([k, v]) => `--st-${map[k] ?? k}: ${v.join(' ')};`).join(' ')
  const light = block(colors.light), dark = block(colors.dark)
  return `:root { ${light} }\n:root[data-theme="dark"] { ${dark} }\n` +
    `@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { ${dark} } }\n`
}

// ─── Images ──────────────────────────────────────────────────────────────────

/**
 * What an uploaded file is, by its bytes, not its name: PNG, WebP or JPEG,
 * with its size in pixels. Null for anything else (an SVG included: it can
 * carry scripts, ADR-0031).
 */
export function sniffImage(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 32) return null
  // PNG: the signature, then IHDR with width and height.
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) && buf.toString('ascii', 12, 16) === 'IHDR') {
    return size('image/png', buf.readUInt32BE(16), buf.readUInt32BE(20))
  }
  // WebP: RIFF....WEBP, then one of three chunks.
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    const kind = buf.toString('ascii', 12, 16)
    if (kind === 'VP8 ' && buf.length >= 30) return size('image/webp', buf.readUInt16LE(26) & 0x3fff, buf.readUInt16LE(28) & 0x3fff)
    if (kind === 'VP8L' && buf.length >= 25 && buf[20] === 0x2f) {
      const b = buf.readUInt32LE(21)
      return size('image/webp', (b & 0x3fff) + 1, ((b >> 14) & 0x3fff) + 1)
    }
    if (kind === 'VP8X' && buf.length >= 30) return size('image/webp', buf.readUIntLE(24, 3) + 1, buf.readUIntLE(27, 3) + 1)
    return null
  }
  // JPEG: SOI, then the first start-of-frame marker says its size.
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    let i = 2
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) return null
      const marker = buf[i + 1]
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue }
      const len = buf.readUInt16BE(i + 2)
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return size('image/jpeg', buf.readUInt16BE(i + 7), buf.readUInt16BE(i + 5))
      }
      i += 2 + len
    }
    return null
  }
  return null
}

function size(mime, width, height) {
  if (!width || !height || width > MAX_SIDE || height > MAX_SIDE) return null
  return { mime, width, height }
}
