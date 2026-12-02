/**
 * /api/v1/mcp — the API v1 as an MCP server (lib/api-v1/mcp.js,
 * docs/console/mcp.md): POST only, without sessions. GET and DELETE, which
 * MCP clients of 2025 may try for a stream or to end a session, get 405.
 */
import { NextResponse } from 'next/server'
import { handleMcp } from '../../../../lib/api-v1/mcp.js'
import { GUARD } from '../../../../lib/route.js'

export const dynamic = 'force-dynamic'

export const POST = (req) => handleMcp(req)
POST[GUARD] = { kind: 'api-v1' }

const notAllowed = () => new NextResponse(null, { status: 405, headers: { Allow: 'POST' } })
export const GET = notAllowed
GET[GUARD] = { kind: 'api-v1' }
export const DELETE = notAllowed
DELETE[GUARD] = { kind: 'api-v1' }
