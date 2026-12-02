/**
 * GET /api/consumption/focus/schema — the Schema metadata of the FOCUS
 * export (lib/focus.js; FOCUS §5.4): its version, columns and types, apart
 * from the data as FOCUS asks. Integrations read it as
 * GET /api/v1/usage/focus/schema.
 */
import { route, json } from '../../../../../lib/route.js'
import { focusSchema } from '../../../../../lib/focus.js'

export const dynamic = 'force-dynamic'

export const GET = route('usage.read', async (req, { session }) => json(focusSchema(session.orgId)))
