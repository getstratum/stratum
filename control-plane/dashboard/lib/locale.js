/**
 * lib/locale.js — the languages a person or an organization may choose
 * (migration 055). The applications next to the console get the one in
 * effect in the OpenID Connect claim `locale`: the person's, or else the
 * organization's.
 */

import { badRequest } from './route.js'

export const LOCALES = ['es', 'en']
export const DEFAULT_LOCALE = 'es'
export const LOCALE_NAMES = { es: 'Español', en: 'English' }

/** A supported language from what was sent ("en", "EN", "en-US" → "en"), or null. */
export function supported(value) {
  if (typeof value !== 'string') return null
  const base = value.trim().toLowerCase().split(/[-_]/)[0]
  return LOCALES.includes(base) ? base : null
}

/**
 * A request body's locale: a supported language, or null to clear it when
 * `nullable` (a person goes back to the organization's). Anything else is a
 * 400.
 */
export function parseLocale(value, { nullable = false } = {}) {
  if (value === null && nullable) return null
  const l = supported(value)
  if (!l) throw badRequest(`Idioma inválido: ${LOCALES.join(' o ')}${nullable ? ', o null para usar el de la organización' : ''}.`)
  return l
}

/** The language in effect for a person. */
export function effectiveLocale(userLocale, orgLocale) {
  return supported(userLocale) ?? supported(orgLocale) ?? DEFAULT_LOCALE
}
