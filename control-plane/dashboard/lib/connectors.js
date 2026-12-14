/**
 * lib/connectors.js — connectors (ADR-0028, migration 069): packages of
 * MCP servers per provider, kept current by a feed.
 *
 *   - The feed (lib/connector-feed.js) is read once a day, like the model
 *     catalog (ADR-0012): STRATUM_CONNECTOR_CATALOG_URL (https, or "off");
 *     `stratum-admin connectors-update --file` applies a copy offline. A
 *     feed never deletes: a connector missing from it stays as it was.
 *   - Installing is offered, never automatic: an Owner picks the
 *     applications and the policies that allow them. The servers it creates
 *     are managed by the connector (connector_id): their URL, scopes and
 *     credential kind come from it.
 *   - What the feed may change by itself: descriptions (unless the
 *     organization wrote its own) and the setup text. Scopes and URLs wait
 *     for an Owner's approval; a new application is offered; a retired one
 *     is offered to be removed.
 *   - Without its SSO (removed, or another provider), a connector's
 *     servers are turned off.
 */

import { randomBytes } from 'node:crypto'
import { KNOWN, LOCALES } from './connector-feed.js'
import { badRequest, conflict, notFound } from './route.js'
import { revokeGrants } from './person-grants.js'
import { providerConfig, callbackUrl } from './sso.js'
import { L } from './i18n.js'

export { DEFAULT_CONNECTOR_FEED_URL, connectorFeedUrl, applyConnectorFeed, refreshConnectors } from './connector-catalog.js'
import { connectorFeedUrl } from './connector-catalog.js'

const sameIssuer = (a, b) => String(a ?? '').replace(/\/$/, '') === String(b ?? '').replace(/\/$/, '')

/** Whether the organization's SSO provider is the one a connector's tokens come from. */
export function ssoMatches(id, provider) {
  const k = KNOWN[id]
  return Boolean(k && provider && provider.enabled !== false && k.issuers.some(i => sameIssuer(i, provider.issuer)))
}

const localeOf = async (db, orgId) => {
  const { rows: [o] } = await db.query('SELECT locale FROM organizations WHERE id = $1', [orgId])
  return LOCALES.includes(o?.locale) ? o.locale : 'es'
}

// ── An organization's connectors ─────────────────────────────────────────

const sortedEq = (a, b) => JSON.stringify([...(a ?? [])].sort()) === JSON.stringify([...(b ?? [])].sort())

/** What changed between the definition an organization approved and the feed's. */
export function pendingChanges(applied, def, installedApps) {
  const before = new Map(applied.apps.map(a => [a.name, a]))
  const after = new Map(def.apps.map(a => [a.name, a]))
  const changes = []
  for (const name of installedApps) {
    const a = before.get(name)
    const b = after.get(name)
    if (!a || !b) continue
    if (a.url !== b.url) changes.push({ app: name, field: 'url', from: a.url, to: b.url })
    if (!sortedEq(a.scopes, b.scopes)) changes.push({ app: name, field: 'scopes', from: a.scopes, to: b.scopes })
  }
  return changes
}

async function ssoOf(db, orgId) {
  const { rows: [p] } = await db.query('SELECT issuer, enabled, data_scopes FROM sso_providers WHERE org_id = $1', [orgId])
  return p ?? null
}

/** The connectors an organization may install or has installed, with their state. */
export async function connectorsFor(db, orgId) {
  const [{ rows: catalog }, { rows: installs }, { rows: servers }, sso, { rows: [state] }, locale] = await Promise.all([
    db.query('SELECT id, version, definition FROM connector_catalog ORDER BY id'),
    db.query('SELECT connector_id, credential, applied, declined_version, installed_by, installed_at FROM org_connectors WHERE org_id = $1', [orgId]),
    db.query(`SELECT id, name, connector_id, connector_app, enabled, own_description FROM mcp_servers
               WHERE org_id = $1 AND connector_id IS NOT NULL ORDER BY name`, [orgId]),
    ssoOf(db, orgId),
    db.query('SELECT source, feed_updated, checked_at, applied_at, error FROM connector_catalog_state'),
    localeOf(db, orgId),
  ])
  const out = []
  for (const k of catalog) {
    if (!KNOWN[k.id]) continue
    const def = k.definition
    const inst = installs.find(i => i.connector_id === k.id)
    const mine = servers.filter(s => s.connector_id === k.id)
    const installedApps = mine.map(s => s.connector_app)
    const appView = (a) => ({ name: a.name, title: a.title, url: a.url, description: a.description[locale], scopes: a.scopes, apis: a.apis, default: a.default, retired: a.retired })
    const entry = {
      id: k.id, name: def.name, version: k.version, guide: def.guide, apps: def.apps.map(appView),
      ssoMatches: ssoMatches(k.id, sso), credentials: KNOWN[k.id].credentials,
      installed: null,
    }
    if (inst) {
      const changes = pendingChanges(inst.applied, def, installedApps)
      const declined = inst.declined_version === k.version
      const used = inst.applied.apps.filter(a => installedApps.includes(a.name))
      entry.installed = {
        credential: inst.credential, version: inst.applied.version, installedBy: inst.installed_by, installedAt: inst.installed_at,
        servers: mine.map(s => ({ id: s.id, name: s.name, app: s.connector_app, enabled: s.enabled, ownDescription: s.own_description })),
        pending: changes.length && !declined ? { version: k.version, changes } : null,
        declinedVersion: inst.declined_version,
        newApps: def.apps.filter(a => !a.retired && !installedApps.includes(a.name)).map(a => a.name),
        retiredApps: def.apps.filter(a => a.retired && installedApps.includes(a.name)).map(a => a.name),
        setup: {
          redirectUri: callbackUrl(),
          apis: [...new Set(used.flatMap(a => a.apis))],
          scopes: [...new Set(used.flatMap(a => a.scopes))].sort(),
          missingScopes: [...new Set(used.flatMap(a => a.scopes))].filter(s => !(sso?.data_scopes ?? []).includes(s)).sort(),
        },
      }
    }
    out.push(entry)
  }
  return { connectors: out, feed: state ?? null, feedUrl: connectorFeedUrl() }
}

async function definitionOf(db, id) {
  if (!KNOWN[id]) throw notFound(L('Conector no encontrado.'))
  const { rows: [k] } = await db.query('SELECT version, definition FROM connector_catalog WHERE id = $1', [id])
  if (!k) throw notFound(L('Conector no encontrado.'))
  return k.definition
}

// The policies of the organization named, checked.
async function policiesOf(db, orgId, policyIds) {
  const ids = Array.isArray(policyIds) ? [...new Set(policyIds)] : []
  if (!ids.length) return []
  const { rows } = await db.query('SELECT id::text AS id, name FROM policies WHERE org_id = $1 AND id::text = ANY($2::text[])', [orgId, ids])
  if (rows.length !== ids.length) throw badRequest(L('Alguna de las políticas elegidas no existe.'))
  return rows
}

// Adds scopes to the SSO's data scopes.
async function addDataScopes(db, orgId, scopes) {
  await db.query(
    `UPDATE sso_providers SET data_scopes = ARRAY(SELECT DISTINCT x FROM unnest(COALESCE(data_scopes, '{}') || $2::text[]) x ORDER BY x),
            updated_at = now() WHERE org_id = $1`, [orgId, scopes])
}

// Creates or takes over the servers of these applications.
async function putServers(db, { orgId, def, apps, takeOver, actor }) {
  const locale = await localeOf(db, orgId)
  const chosen = def.apps.filter(a => apps.includes(a.name))
  const { rows: existing } = await db.query(
    'SELECT id, name, connector_id FROM mcp_servers WHERE org_id = $1 AND name = ANY($2::text[])', [orgId, apps])
  const clash = existing.filter(s => s.connector_id ? s.connector_id !== def.id : !takeOver.includes(s.name))
  if (clash.length) {
    throw conflict(L('Ya hay servidores MCP con esos nombres: {v1}. Elige tomarlos (el conector los reemplaza) o quítalos de la lista.',
      { v1: clash.map(s => s.name).join(', ') }))
  }
  for (const a of chosen) {
    const had = existing.find(s => s.name === a.name)
    const id = had?.id ?? `mcp_${randomBytes(8).toString('hex')}`
    await db.query(
      `INSERT INTO mcp_servers (id, org_id, name, description, url, auth_kind, person_scopes, always_on, enabled, updated_by,
                                connector_id, connector_app, own_description)
       VALUES ($1, $2, $3, $4, $5, 'sso_person', $6, true, true, $7, $8, $9, false)
       ON CONFLICT (id) DO UPDATE SET description = EXCLUDED.description, url = EXCLUDED.url, auth_kind = 'sso_person',
         auth_header = NULL, secret_encrypted = NULL, secret_hint = NULL,
         github_app_id = NULL, github_installation_id = NULL, github_api_url = NULL,
         google_scopes = NULL, google_subject = NULL, google_client_email = NULL, google_client_id = NULL,
         person_scopes = EXCLUDED.person_scopes, always_on = true, enabled = true, updated_by = EXCLUDED.updated_by,
         connector_id = EXCLUDED.connector_id, connector_app = EXCLUDED.connector_app, own_description = false, updated_at = now()`,
      [id, orgId, a.name, a.description[locale], a.url, a.scopes, actor, def.id, a.name])
  }
  await addDataScopes(db, orgId, [...new Set(chosen.flatMap(a => a.scopes))])
  return chosen
}

async function allowIn(db, orgId, policies, apps) {
  if (!policies.length) return
  await db.query(
    `UPDATE policies SET mcp_tools = ARRAY(SELECT DISTINCT x FROM unnest(mcp_tools || $3::text[]) x ORDER BY x)
      WHERE org_id = $1 AND id::text = ANY($2::text[])`,
    [orgId, policies.map(p => p.id), apps.map(a => `${a}/*`)])
}

function appList(def, apps) {
  const list = Array.isArray(apps) ? [...new Set(apps)] : []
  if (!list.length) throw badRequest(L('Elige al menos una aplicación.'))
  for (const name of list) {
    const a = def.apps.find(x => x.name === name)
    if (!a) throw badRequest(L('{app} no es una aplicación de este conector.', { app: String(name).slice(0, 50) }))
    if (a.retired) throw badRequest(L('{app} ya no se ofrece.', { app: name }))
  }
  return list
}

/** Installs a connector: { id, apps, policyIds, takeOver }. Owners only (the route checks). */
export async function install(db, { orgId, id, apps, policyIds, takeOver = [], credential = 'sso_person', actor }) {
  const def = await definitionOf(db, id)
  if (!KNOWN[id].credentials.includes(credential)) throw badRequest(L('Esa credencial no está disponible para este conector.'))
  const list = appList(def, apps)
  if (!ssoMatches(id, await ssoOf(db, orgId))) {
    throw badRequest(L('Primero configura el ingreso con SSO con {provider}: las aplicaciones usan la cuenta con la que cada persona entra.', { provider: def.name }))
  }
  const { rows: [had] } = await db.query('SELECT 1 FROM org_connectors WHERE org_id = $1 AND connector_id = $2', [orgId, id])
  if (had) throw conflict(L('{name} ya está instalado.', { name: def.name }))
  const policies = await policiesOf(db, orgId, policyIds)
  await putServers(db, { orgId, def, apps: list, takeOver: Array.isArray(takeOver) ? takeOver : [], actor })
  await allowIn(db, orgId, policies, list)
  await db.query(
    `INSERT INTO org_connectors (org_id, connector_id, credential, applied, installed_by) VALUES ($1, $2, $3, $4, $5)`,
    [orgId, id, credential, JSON.stringify(def), actor])
  return { name: def.name, apps: list, policies: policies.map(p => p.name) }
}

/** Adds applications to an installed connector, with the definition it approved. */
export async function addApps(db, { orgId, id, apps, policyIds, takeOver = [], actor }) {
  const inst = await installed(db, orgId, id)
  const def = inst.applied
  const list = appList(def, apps)
  const policies = await policiesOf(db, orgId, policyIds)
  await putServers(db, { orgId, def, apps: list, takeOver: Array.isArray(takeOver) ? takeOver : [], actor })
  await allowIn(db, orgId, policies, list)
  return { name: def.name, apps: list, policies: policies.map(p => p.name) }
}

async function installed(db, orgId, id) {
  const { rows: [inst] } = await db.query('SELECT * FROM org_connectors WHERE org_id = $1 AND connector_id = $2 FOR UPDATE', [orgId, id])
  if (!inst) throw notFound(L('Ese conector no está instalado.'))
  return inst
}

/**
 * Removes applications (all: uninstalls): their servers, their entries in
 * policies, and the data scopes only they needed. No data scope left: every
 * grant is revoked (ADR-0027).
 */
export async function removeApps(db, { orgId, id, apps = null }) {
  const inst = await installed(db, orgId, id)
  const { rows: mine } = await db.query(
    'SELECT id, name, connector_app, person_scopes FROM mcp_servers WHERE org_id = $1 AND connector_id = $2', [orgId, id])
  const gone = apps ? mine.filter(s => apps.includes(s.connector_app)) : mine
  if (apps && !gone.length) throw badRequest(L('Esas aplicaciones no están instaladas.'))
  const names = gone.map(s => s.name)
  await db.query(
    `UPDATE policies SET mcp_tools = ARRAY(SELECT t FROM unnest(mcp_tools) t WHERE split_part(t, '/', 1) <> ALL($2::text[]) ORDER BY t)
      WHERE org_id = $1 AND EXISTS (SELECT 1 FROM unnest(mcp_tools) t WHERE split_part(t, '/', 1) = ANY($2::text[]))`,
    [orgId, names])
  await db.query('DELETE FROM mcp_servers WHERE org_id = $1 AND id = ANY($2::text[])', [orgId, gone.map(s => s.id)])
  // The scopes still needed by the organization's other servers of a person's account stay.
  const { rows: [{ keep }] } = await db.query(
    `SELECT COALESCE(array_agg(DISTINCT s), '{}') AS keep FROM mcp_servers, unnest(person_scopes) s
      WHERE org_id = $1 AND auth_kind = 'sso_person'`, [orgId])
  const drop = [...new Set(gone.flatMap(s => s.person_scopes ?? []))].filter(s => !keep.includes(s))
  let revoked = false
  if (drop.length) {
    const { rows: [p] } = await db.query(
      `UPDATE sso_providers SET data_scopes = ARRAY(SELECT x FROM unnest(data_scopes) x WHERE x <> ALL($2::text[]) ORDER BY x), updated_at = now()
        WHERE org_id = $1 RETURNING data_scopes`, [orgId, drop])
    if (p && !p.data_scopes.length) {
      await revokeGrants(db, { orgId, providerConfig })
      revoked = true
    }
  }
  const uninstalled = !apps || gone.length === mine.length
  if (uninstalled) await db.query('DELETE FROM org_connectors WHERE org_id = $1 AND connector_id = $2', [orgId, id])
  return { name: inst.applied.name, removed: names, uninstalled, dataScopesRemoved: drop, revoked }
}

/** Approves the feed's version: URLs and scopes of the installed applications. */
export async function approve(db, { orgId, id, version }) {
  const inst = await installed(db, orgId, id)
  const { rows: [k] } = await db.query('SELECT version, definition FROM connector_catalog WHERE id = $1', [id])
  if (!k) throw notFound(L('Conector no encontrado.'))
  if (version !== undefined && version !== k.version) throw conflict(L('El conector cambió mientras lo mirabas. Actualiza la página.'))
  const { rows: mine } = await db.query('SELECT connector_app FROM mcp_servers WHERE org_id = $1 AND connector_id = $2', [orgId, id])
  const changes = pendingChanges(inst.applied, k.definition, mine.map(s => s.connector_app))
  for (const a of k.definition.apps) {
    if (!mine.some(s => s.connector_app === a.name)) continue
    await db.query(
      `UPDATE mcp_servers SET url = $4, person_scopes = $5, updated_at = now()
        WHERE org_id = $1 AND connector_id = $2 AND connector_app = $3`, [orgId, id, a.name, a.url, a.scopes])
    await addDataScopes(db, orgId, a.scopes)
  }
  await db.query(
    `UPDATE org_connectors SET applied = $3, declined_version = NULL, updated_at = now() WHERE org_id = $1 AND connector_id = $2`,
    [orgId, id, JSON.stringify(k.definition)])
  return { name: k.definition.name, version: k.version, changes }
}

/** Declines the feed's version: it is not offered again; a newer one is. */
export async function decline(db, { orgId, id }) {
  await installed(db, orgId, id)
  const { rows: [k] } = await db.query('SELECT version, definition FROM connector_catalog WHERE id = $1', [id])
  if (!k) throw notFound(L('Conector no encontrado.'))
  await db.query('UPDATE org_connectors SET declined_version = $3, updated_at = now() WHERE org_id = $1 AND connector_id = $2', [orgId, id, k.version])
  return { name: k.definition.name, version: k.version }
}

/**
 * The organization's SSO changed: the servers of each person's account of
 * a connector its provider no longer matches are turned off. Returns their
 * names.
 */
export async function ssoChanged(db, orgId) {
  const sso = await ssoOf(db, orgId)
  const { rows } = await db.query(
    `SELECT id, name, connector_id FROM mcp_servers
      WHERE org_id = $1 AND connector_id IS NOT NULL AND auth_kind = 'sso_person' AND enabled`, [orgId])
  const off = rows.filter(s => !ssoMatches(s.connector_id, sso))
  if (off.length) {
    await db.query('UPDATE mcp_servers SET enabled = false, updated_at = now() WHERE org_id = $1 AND id = ANY($2::text[])', [orgId, off.map(s => s.id)])
  }
  return off.map(s => s.name)
}
