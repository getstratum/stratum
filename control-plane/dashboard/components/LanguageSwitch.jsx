'use client'
// Before signing in: the other language, for the pages that have no session
// yet (sign-in, invitation). After, the person's comes from Mi cuenta.
import { LANG_COOKIE, LANGUAGE_NAMES, LOCALES, currentLocale } from '../lib/i18n.js'

export default function LanguageSwitch({ className = '' }) {
  const now = currentLocale()
  const choose = (l) => {
    document.cookie = `${LANG_COOKIE}=${l}; path=/; max-age=${365 * 24 * 3600}; samesite=lax`
    window.location.reload()
  }
  return (
    <p className={`text-center text-xs text-subtle ${className}`}>
      {LOCALES.filter(l => l !== now).map(l => (
        <button key={l} type="button" lang={l} onClick={() => choose(l)} className="hover:text-default underline underline-offset-2">
          {LANGUAGE_NAMES[l]}
        </button>
      ))}
    </p>
  )
}
