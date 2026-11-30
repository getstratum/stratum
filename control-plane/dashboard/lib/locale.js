/**
 * lib/locale.js — the languages a person or an organization may choose
 * (migration 055). The applications next to the console get the one in
 * effect in the OpenID Connect claim `locale`: the person's, or else the
 * organization's.
 */

import { badRequest } from './route.js'
import { L, LOCALES, DEFAULT_LOCALE, LANGUAGE_NAMES, supported } from './i18n.js'

// One list of languages, in lib/i18n.js: what the console speaks is what can be chosen.
export { LOCALES, DEFAULT_LOCALE, supported }
export const LOCALE_NAMES = LANGUAGE_NAMES

/**
 * A request body's locale: a supported language, or null to clear it when
 * `nullable` (a person goes back to the organization's). Anything else is a
 * 400.
 */
export function parseLocale(value, { nullable = false } = {}) {
  if (value === null && nullable) return null
  const l = supported(value)
  if (!l) throw badRequest(nullable ? L('Idioma inválido: {list}, o null para usar el de la organización.', { list: LOCALES.join(L(' o ')) }) : L('Idioma inválido: {list}.', { list: LOCALES.join(L(' o ')) }))
  return l
}

/** The language in effect for a person. */
export function effectiveLocale(userLocale, orgLocale) {
  return supported(userLocale) ?? supported(orgLocale) ?? DEFAULT_LOCALE
}
