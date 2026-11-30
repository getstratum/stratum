/**
 * GET /api/metrics — the organization's figures in the Prometheus text
 * format (lib/org-metrics.js). Integrations read it as GET /api/v1/metrics
 * with a service token with usage.read; a session needs the whole
 * organization's usage (Owner, Admin, Auditor).
 */
import { NextResponse } from 'next/server'
import { route, forbidden } from '../../../lib/route.js'
import { orgMetrics } from '../../../lib/org-metrics.js'
import { L } from '../../../lib/i18n.js'

export const dynamic = 'force-dynamic'

export const GET = route('usage.read', async (req, { session, db }) => {
  if (session.scope !== 'org') throw forbidden(L('Las métricas son de toda la organización.'))
  return new NextResponse(await orgMetrics(db, session), {
    headers: { 'content-type': 'text/plain; version=0.0.4; charset=utf-8', 'cache-control': 'no-store' },
  })
})
