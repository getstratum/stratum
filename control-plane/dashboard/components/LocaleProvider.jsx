'use client'
// The page's language, from the root layout (lib/i18n.js). In the browser L()
// reads it from window; while the server renders, from the request's
// AsyncLocalStorage (lib/locale-server.js), which this enters.

export default function LocaleProvider({ locale, children }) {
  if (typeof window !== 'undefined') window.__stratumLocale = locale
  else globalThis.__stratumConsoleLocale?.enterWith(locale)
  return children
}
