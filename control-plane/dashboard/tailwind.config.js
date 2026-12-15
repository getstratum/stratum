/** @type {import('tailwindcss').Config} */
// Console palette (docs: stratum/CONSOLE-UX.md prototype). Pages use these
// names, never raw colors; the values are in app/tokens.css.
const c = (name) => `rgb(var(--st-${name}) / <alpha-value>)`

module.exports = {
  content: [
    './app/**/*.{js,jsx}',
    './components/**/*.{js,jsx}',
  ],
  theme: {
    extend: {
      fontFamily: {
        sans: ['"IBM Plex Sans"', '"Segoe UI"', 'system-ui', 'sans-serif'],
        mono: ['"IBM Plex Mono"', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace'],
      },
      colors: {
        // Every color is a custom property of app/tokens.css (RGB channels,
        // so opacity works: bg-accent/10). A theme or a brand changes them
        // there; classes stay the same.
        app:     c('app'),      // page background
        card:    c('card'),     // cards, dialogs
        raised:  c('raised'),   // hovered rows, inputs at rest
        nav:     c('nav'),      // sidebar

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
      boxShadow: {
        card: '0 1px 2px 0 rgb(var(--st-shadow) / .04)',
        dropdown: '0 8px 28px rgb(var(--st-shadow) / .12)',
        navring: '0 0 0 1px rgb(var(--st-nav-ring))',
      },
    },
  },
  plugins: [],
}
