/**
 * Connectors (ADR-0028, lib/connectors.js): packages of MCP servers per
 * provider, kept current by a feed.
 *
 * GET  /api/connectors — the connectors of the feed, whether the
 *      organization's SSO matches each, what it installed and what waits
 *      for approval; and the feed's last read
 * POST /api/connectors — read the feed now (the control plane does it once
 *      a day)
 */

export const dynamic = 'force-dynamic'
import { route, json } from '../../../lib/route.js'
import { audit } from '../../../lib/audit.js'
import { connectorsFor, refreshConnectors } from '../../../lib/connectors.js'

export const GET = route('providers.read', async (req, { session, db }) => json(await connectorsFor(db, session.orgId)), { serviceTokens: false })

export const POST = route('sso.manage', async (req, { session, db }) => {
  const result = await refreshConnectors(db)
  await audit(db, {
    req, session, action: 'connectors.catalog_refresh', targetType: 'connector_catalog', targetId: null,
    result: result.ok ? 'ok' : 'failed', details: { changed: result.changed ?? null, message: result.message ?? null },
  })
  return json({ result, ...await connectorsFor(db, session.orgId) })
}, { serviceTokens: false })
