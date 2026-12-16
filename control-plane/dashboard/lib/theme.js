/**
 * The person's theme in this browser: light, dark, or (no cookie) their
 * system's. The root layout puts it on <html data-theme> so the first
 * paint is already right; app/tokens.css has both palettes.
 */
export const THEME_COOKIE = 'stratum_console_theme'
export const THEMES = ['system', 'light', 'dark']

/** 'light' | 'dark', or null for the system's. */
export const themeOf = (value) => (value === 'light' || value === 'dark' ? value : null)

/** The cookie for a choice (a year), or one that clears it. */
export function themeCookie(theme) {
  const v = themeOf(theme)
  return v
    ? `${THEME_COOKIE}=${v}; path=/; max-age=${365 * 24 * 3600}; samesite=lax`
    : `${THEME_COOKIE}=; path=/; max-age=0; samesite=lax`
}
