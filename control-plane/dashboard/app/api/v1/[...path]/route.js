/**
 * /api/v1/... — the console's API, version 1 (docs/console/api-v1.md,
 * openapi/v1.json). lib/api-v1/dispatch.js runs each operation through the
 * console route that does it, with that route's access check.
 */
import { dispatch } from '../../../../lib/api-v1/dispatch.js'
import { GUARD } from '../../../../lib/route.js'

export const dynamic = 'force-dynamic'

const handler = (req) => dispatch(req)
// test/routes.test.mjs: each operation is checked against the route it runs
// (test/api-v1.test.mjs), not here.
handler[GUARD] = { kind: 'api-v1' }

export const GET = handler
export const POST = handler
export const PUT = handler
export const PATCH = handler
export const DELETE = handler
