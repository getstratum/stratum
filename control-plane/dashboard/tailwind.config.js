/** @type {import('tailwindcss').Config} */
// The console's look (stratum/REDISENO-BRANDING.md, direction D: Nocturno,
// sober): Geist, and the colors of app/tokens.css in light and dark. Pages
// use these names, never raw colors.
const c = (name) => `rgb(var(--st-${name}) / <alpha-value>)`

module.exports = {
  content: [
    './app/**/*.{js,jsx}',
    './components/**/*.{js,jsx}',
  ],
  theme: {
    extend: {
      fontFamily: {
        sans: ['Geist', '"Segoe UI"', 'system-ui', 'sans-serif'],
        mono: ['"Geist Mono"', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace'],
      },
      colors: {
        // Every color is a custom property of app/tokens.css (RGB channels,
        // so opacity works: bg-accent/10). A theme or a brand changes them
        // there; classes stay the same.
        app:     c('app'),      // page background
        card:    c('card'),     // cards, dialogs
        raised:  c('raised'),   // hovered rows, inputs at rest
        // The side bar: dark in both themes
        nav: { DEFAULT: c('nav'), hover: c('nav-hover'), text: c('nav-text'), muted: c('nav-muted'), active: c('nav-active') },
        'on-nav-active': c('on-nav-active'),

        border:          c('border'),
        'border-strong': c('border-strong'),

        // Text, darkest to lightest (contrast notes in app/tokens.css)
        strong:  c('strong'),
        default: c('default'),
        muted:   c('muted'),
        subtle:  c('subtle'),

        // Primary actions
        ink: { DEFAULT: c('ink'), hover: c('ink-hover') },
        'on-ink': c('on-ink'),

        // Links, focus, selection
        accent: {
          DEFAULT: c('accent'),
          hover:   c('accent-hover'),
          light:   c('accent-light'),
          text:    c('accent-text'),
        },
        'on-accent': c('on-accent'),

        // Semantic
        ok:    { DEFAULT: c('ok'), light: c('ok-light') },
        err:   { DEFAULT: c('err'), light: c('err-light'), hover: c('err-hover') },
        warn:  { DEFAULT: c('warn'), light: c('warn-light'), tile: c('warn-tile'), 'tile-border': c('warn-tile-border') },
      },
      // Rounder than Tailwind's: cards 18px, controls 10px (stratum/REDISENO-BRANDING.md).
      borderRadius: { sm: '6px', DEFAULT: '6px', md: '10px', lg: '12px', xl: '16px', card: '18px', panel: '20px' },
      boxShadow: {
        card: '0 1px 2px 0 rgb(var(--st-shadow) / .04)',
        dropdown: '0 8px 28px rgb(var(--st-shadow) / .12)',
        navring: '0 0 0 1px rgb(var(--st-nav-ring))',
      },
    },
  },
  plugins: [],
}
