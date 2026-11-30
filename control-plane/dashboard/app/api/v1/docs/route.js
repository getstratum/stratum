/**
 * GET /api/v1/docs — the API v1's reference, a page made from
 * openapi/v1.json (lib/api-v1/reference.js). Public, as the contract is.
 */
import { NextResponse } from 'next/server'
import { publicRoute } from '../../../../lib/route.js'
import { referencePage } from '../../../../lib/api-v1/reference.js'
import spec from '../../../../openapi/v1.json' with { type: 'json' }

export const dynamic = 'force-dynamic'

const page = referencePage(spec)

export const GET = publicRoute(async () => new NextResponse(page, {
  headers: {
    'content-type': 'text/html; charset=utf-8',
    'Cache-Control': 'public, max-age=300',
    // No scripts, no frames, nothing from elsewhere.
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
  },
}))
