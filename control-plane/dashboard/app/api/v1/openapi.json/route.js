/**
 * GET /api/v1/openapi.json — the API v1's contract (openapi/v1.json), for
 * code generators and API clients. Public: it describes the API, it opens
 * nothing.
 */
import { NextResponse } from 'next/server'
import { publicRoute } from '../../../../lib/route.js'
import { etagOf, tagMatches } from '../../../../lib/api-v1/http.js'
import spec from '../../../../openapi/v1.json' with { type: 'json' }

export const dynamic = 'force-dynamic'

const body = JSON.stringify(spec)
const tag = etagOf(spec)

export const GET = publicRoute(async (req) => {
  const headers = { ETag: tag, 'Cache-Control': 'public, max-age=300', 'Access-Control-Allow-Origin': '*' }
  if (tagMatches(req.headers.get('if-none-match'), tag)) return new NextResponse(null, { status: 304, headers })
  return new NextResponse(body, { headers: { ...headers, 'content-type': 'application/json' } })
})
