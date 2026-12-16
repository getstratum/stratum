'use client'
// The theme of this browser's console (lib/theme.js): system, light, dark,
// in turn. Applied at once (charts take it on the next page), and kept in a
// cookie for the next visit.

import { useEffect, useState } from 'react'
import { L, M, tr } from '../lib/i18n.js'
import { THEMES, themeCookie, themeOf } from '../lib/theme.js'

const NAMES = tr({ system: M('sistema'), light: M('claro'), dark: M('oscuro') })

export default function ThemeSwitch({ className = '' }) {
  const [theme, setTheme] = useState('system')
  useEffect(() => { setTheme(themeOf(document.documentElement.dataset.theme) ?? 'system') }, [])
  function next() {
    const to = THEMES[(THEMES.indexOf(theme) + 1) % THEMES.length]
    const v = themeOf(to)
    if (v) document.documentElement.dataset.theme = v
    else delete document.documentElement.dataset.theme
    document.cookie = themeCookie(to)
    setTheme(to)
  }
  return (
    <button type="button" onClick={next} className={className} data-testid="theme-switch" data-theme-now={theme}
            title={L('Cambiar entre el tema del sistema, claro y oscuro')}>
      {L('Tema: {theme}', { theme: NAMES[theme] })}
    </button>
  )
}
