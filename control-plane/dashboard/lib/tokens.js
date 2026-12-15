/**
 * The console's colors for what cannot take a class: chart libraries draw
 * SVG with colors as values. Each is a custom property of app/tokens.css,
 * read from the page as it is now, so a theme or a brand changes charts
 * too. On the server (charts render in the browser) the value is the
 * property itself.
 */

/** A token's color, as rgb(): tokenColor('accent'), tokenColor('chart-1'). */
export function tokenColor(name, root = typeof document === 'undefined' ? null : document.documentElement) {
  if (!root) return `rgb(var(--st-${name}))`
  const v = getComputedStyle(root).getPropertyValue(`--st-${name}`).trim()
  return v ? `rgb(${v.split(/\s+/).join(', ')})` : `rgb(var(--st-${name}))`
}

/** The series colors of a chart, in order, and "the rest". */
export const chartSeries = (root) => [1, 2, 3, 4, 5].map(n => tokenColor(`chart-${n}`, root))
