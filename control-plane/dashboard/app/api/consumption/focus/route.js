/**
 * GET /api/consumption/focus[?period=YYYY-MM|&from&to] — the organization's
 * AI cost in FOCUS 1.4, as CSV (lib/focus.js): for FinOps tools. As much
 * as the session may read of the usage: a team manager, their team's.
 * Integrations read it as GET /api/v1/usage/focus.
 */
import { NextResponse } from 'next/server'
import { route, badRequest } from '../../../../lib/route.js'
import { parseDateRange } from '../../../../lib/usage.js'
import { focusRows, focusCsv } from '../../../../lib/focus.js'
import { L } from '../../../../lib/i18n.js'

export const dynamic = 'force-dynamic'

// A quarter at most: a FinOps tool reads month by month.
const MAX_DAYS = 93

export const GET = route('usage.read', async (req, { session, db }) => {
  const params = new URL(req.url).searchParams
  const { from, to } = parseDateRange(params)
  if (to < from || (to - from) / 86_400_000 > MAX_DAYS) throw badRequest(L('El período es de hasta {MAX_DAYS} días.', { MAX_DAYS }))
  const csv = focusCsv(await focusRows(db, session, { from, to }))
  const name = `stratum-focus-${from.toISOString().slice(0, 10)}-${to.toISOString().slice(0, 10)}.csv`
  return new NextResponse(csv, {
    headers: {
      'content-type': 'text/csv; charset=utf-8; header=present',
      'content-disposition': `attachment; filename="${name}"`,
      'cache-control': 'no-store',
    },
  })
})
