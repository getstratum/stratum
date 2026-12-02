/**
 * lib/i18n.js — the console's languages: Spanish (the default) and English.
 *
 * Gettext's way: the Spanish text is the key. L('Guardar') is "Guardar", or
 * its English in messages/en.js; {name} placeholders are filled from vars.
 * One L for every place a text is made:
 *
 *   - API routes, emails, jobs (the server): the language of the request
 *     or of whoever the text is for, in an AsyncLocalStorage
 *     (lib/locale-server.js: lib/route.js enters the session's; an email
 *     runs withLocale of its recipient). None: Spanish.
 *   - pages (client components, also while the server renders them): the
 *     language the root layout found for the session (components/
 *     LocaleProvider.jsx).
 *
 * Constants made when a module loads cannot know the language yet: tr()
 * wraps an object or array of them so each string is translated when read.
 *
 * Which language: the person's (Mi cuenta), else the organization's (Mi
 * organización), from the session (migration 055); before signing in, the
 * cookie stratum_console_lang, else the browser's Accept-Language.
 * test/i18n.test.mjs checks every L('...') in the code has its English.
 */

import en from '../messages/en.js'

export const LOCALES = ['es', 'en']
export const DEFAULT_LOCALE = 'es'
export const LANG_COOKIE = 'stratum_console_lang'
export const LANGUAGE_NAMES = { es: 'Español', en: 'English' }

/** A supported language from a tag ("en-US" → "en"), or null. */
export function supported(value) {
  if (typeof value !== 'string') return null
  const base = value.trim().toLowerCase().split(/[-_]/)[0]
  return LOCALES.includes(base) ? base : null
}

/** The first supported language of an Accept-Language header, by weight. */
export function fromAcceptLanguage(header) {
  const ranked = String(header ?? '').split(',').map((part, i) => {
    const [tag, ...params] = part.trim().split(';')
    const q = Number(params.map(p => p.trim()).find(p => p.startsWith('q='))?.slice(2) ?? 1)
    return { tag, q: Number.isFinite(q) ? q : 0, i }
  }).filter(x => x.tag && x.q > 0).sort((a, b) => b.q - a.q || a.i - b.i)
  for (const { tag } of ranked) {
    const l = supported(tag)
    if (l) return l
  }
  return null
}

/**
 * Before a session: the cookie, else Accept-Language, else `fallback`:
 * Spanish for people, English for integrations (lib/route.js).
 */
export const localeOf = (cookieValue, acceptLanguage, fallback = DEFAULT_LOCALE) =>
  supported(cookieValue) ?? fromAcceptLanguage(acceptLanguage) ?? fallback

/** The language texts are being made in now (see above). */
export function currentLocale() {
  if (typeof window !== 'undefined') return window.__stratumLocale ?? DEFAULT_LOCALE
  return globalThis.__stratumConsoleLocale?.getStore() ?? DEFAULT_LOCALE
}

/** Numbers and dates in the language's own format. */
export const intlLocale = (locale = currentLocale()) => (locale === 'en' ? 'en-US' : 'es-UY')

const fill = (s, vars) => (vars ? s.replace(/\{(\w+)\}/g, (m, k) => (vars[k] === undefined ? m : String(vars[k]))) : s)

export function translate(locale, text, vars) {
  if (typeof text !== 'string') return text
  return fill(locale === 'en' ? (en[text] ?? text) : text, vars)
}

/** The text in the current language. */
export function L(text, vars) {
  return translate(currentLocale(), text, vars)
}

/** Marks a text for translation where it is defined, to L() where it is used. */
export const M = (text) => text

/**
 * An object or array of texts made when the module loads, translated each
 * time one is read: tr({ active: 'Activa' }).active is "Active" in English.
 */
export function tr(value) {
  if (value === null || typeof value !== 'object' || value[RAW]) return value
  // A frozen object's properties must read as they are: proxy a copy.
  const target = Object.isFrozen(value) ? (Array.isArray(value) ? [...value] : { ...value }) : value
  return new Proxy(target, {
    get(t, key, receiver) {
      if (key === RAW) return t
      const v = Reflect.get(t, key, receiver)
      if (typeof v === 'string' && typeof key === 'string') return L(v)
      if (v && typeof v === 'object') return tr(v)
      return v
    },
  })
}
const RAW = Symbol.for('stratum.i18n.raw')
