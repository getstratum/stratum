/**
 * lib/connector-feed.js — the connector feed (ADR-0028), parsed and checked.
 *
 * A connector is a package of MCP servers for one provider (Google
 * Workspace...), tied to the identity provider whose tokens its servers use.
 * The feed (catalog/connectors.json, read once a day by lib/connectors.js)
 * keeps the packages current without a release.
 *
 * Where tokens may go is fixed here, not in the feed: each connector this
 * console knows (KNOWN) has its identity provider's issuers and the hosts
 * its servers may be at. A feed entry whose URL is outside its connector's
 * hosts rejects the whole feed. A connector this console does not know is
 * skipped (a newer feed than the console): a new provider needs a release.
 *
 * Pure: no database, so catalog/check.mjs checks the feed with it.
 */

export const KNOWN = {
  'google-workspace': {
    name: 'Google Workspace',
    // The identity provider whose tokens the servers take (ADR-0027).
    issuers: ['https://accounts.google.com'],
    // Where the servers may be: a host that ends with one of these.
    hosts: ['.googleapis.com'],
    credentials: ['sso_person'],
  },
}

export const MAX_FEED_BYTES = 512 * 1024
const MAX_CONNECTORS = 50
const MAX_APPS = 30
const NAME_RE = /^[a-z0-9][a-z0-9-]{0,49}$/
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const SCOPE_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/
const API_RE = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/
export const LOCALES = ['es', 'en']

export class ConnectorFeedError extends Error {}

const fail = (where, what) => { throw new ConnectorFeedError(`${where}: ${what}`) }

function text(v, where, { min = 1, max = 300 } = {}) {
  if (typeof v !== 'string' || /[\r\n\u0000-\u001f]/.test(v)) fail(where, 'must be text on one line')
  const t = v.trim()
  if (t.length < min || t.length > max) fail(where, `must be ${min} to ${max} characters`)
  return t
}

/** Whether url is https, without credentials or a port, on one of hosts. */
export function allowedUrl(url, hosts) {
  let u
  try { u = new URL(url) } catch { return false }
  if (u.protocol !== 'https:' || u.username || u.password || u.port || u.hash) return false
  const host = u.hostname.toLowerCase()
  // ".googleapis.com": any host under it; "github.com": that host.
  return hosts.some(h => (h.startsWith('.') ? host.endsWith(h) && host.length > h.length : host === h))
}

function app(a, where, known) {
  if (!a || typeof a !== 'object' || Array.isArray(a)) fail(where, 'must be an object')
  if (typeof a.name !== 'string' || !NAME_RE.test(a.name)) fail(where, 'name: lowercase letters, digits and hyphens, up to 50')
  where = `${where} (${a.name})`
  if (typeof a.url !== 'string' || !allowedUrl(a.url, known.hosts)) {
    fail(where, `url must be https on ${known.hosts.map(h => `*${h}`).join(', ')}: where this connector's tokens may go is fixed in the console`)
  }
  if (!a.description || typeof a.description !== 'object') fail(where, 'description: one per language (es, en)')
  const description = {}
  for (const l of LOCALES) description[l] = text(a.description[l], `${where} description.${l}`, { min: 10, max: 300 })
  if (!Array.isArray(a.scopes) || !a.scopes.length || a.scopes.length > 30) fail(where, 'scopes: 1 to 30')
  const scopes = [...new Set(a.scopes)].sort()
  for (const s of scopes) if (typeof s !== 'string' || !SCOPE_RE.test(s)) fail(where, `${String(s).slice(0, 80)} is not a scope`)
  const apis = a.apis ?? []
  if (!Array.isArray(apis) || apis.length > 10 || !apis.every(x => typeof x === 'string' && API_RE.test(x))) fail(where, 'apis: up to 10 names like gmail.googleapis.com')
  for (const k of ['default', 'retired']) if (a[k] !== undefined && typeof a[k] !== 'boolean') fail(where, `${k} must be true or false`)
  return {
    name: a.name, title: text(a.title, `${where} title`, { max: 40 }), url: a.url, description, scopes,
    apis: [...new Set(apis)], default: a.default === true, retired: a.retired === true,
  }
}

/**
 * Validates a feed (parsed JSON): { updated, connectors, skipped }. Throws
 * ConnectorFeedError naming the first problem: one bad entry of a known
 * connector rejects the feed, rather than applying part of it.
 */
export function parseConnectorFeed(feed) {
  if (!feed || typeof feed !== 'object' || feed.schema !== 1) fail('feed', 'schema must be 1')
  if (typeof feed.updated !== 'string' || !DATE_RE.test(feed.updated)) fail('feed', 'updated must be a date (YYYY-MM-DD)')
  if (!Array.isArray(feed.connectors) || feed.connectors.length > MAX_CONNECTORS) fail('feed', `connectors: a list of up to ${MAX_CONNECTORS}`)
  const out = []
  const skipped = []
  const seen = new Set()
  feed.connectors.forEach((c, i) => {
    const where = `connectors[${i}]`
    if (!c || typeof c !== 'object' || typeof c.id !== 'string' || !NAME_RE.test(c.id)) fail(where, 'id: lowercase letters, digits and hyphens')
    if (seen.has(c.id)) fail(where, `${c.id} twice`)
    seen.add(c.id)
    const known = KNOWN[c.id]
    if (!known) { skipped.push(c.id); return }
    if (!Number.isInteger(c.version) || c.version < 1 || c.version > 1_000_000) fail(`${where} (${c.id})`, 'version: a whole number from 1')
    let guide = null
    if (c.guide !== undefined && c.guide !== null) {
      if (typeof c.guide !== 'string' || !allowedUrl(c.guide, ['github.com', '.github.com'])) fail(`${where} (${c.id})`, 'guide: an https address on github.com')
      guide = c.guide
    }
    if (!Array.isArray(c.apps) || !c.apps.length || c.apps.length > MAX_APPS) fail(`${where} (${c.id})`, `apps: 1 to ${MAX_APPS}`)
    const apps = c.apps.map((a, j) => app(a, `${where} (${c.id}) apps[${j}]`, known))
    const names = new Set()
    for (const a of apps) {
      if (names.has(a.name)) fail(`${where} (${c.id})`, `the app ${a.name} twice`)
      names.add(a.name)
    }
    out.push({ id: c.id, version: c.version, name: text(c.name ?? known.name, `${where} (${c.id}) name`, { max: 60 }), guide, apps })
  })
  return { updated: feed.updated, connectors: out, skipped }
}
