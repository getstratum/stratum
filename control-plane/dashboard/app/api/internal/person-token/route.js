/**
 * POST /api/internal/person-token — a gateway asks for a person's access
 * token, for an MCP server whose credential is each person's own account
 * (ADR-0027, lib/person-grants.js). Authenticated with the gateway's sync
 * token, like /api/internal/sync. The console refreshes the grant when it
 * has to; refresh tokens never leave it.
 *
 * Body: { person: <user id>, server: <MCP server name> }
 * 200:  { access_token, expires_at }
 * 403:  { error: { type: "consent_required" } }  no grant that serves: the
 *       person signs in again to grant it
 * 403:  { error: { type: "not_allowed" } }       not an active person of the
 *       gateway's organization with access to applications
 * 404:  no such server of this kind; 401: unknown or disabled gateway
 * 502:  the provider could not be asked
 */

import { NextResponse } from 'next/server'
import { getDb } from '@/lib/db'
import { tokenRoute, isUuid } from '@/lib/route'
import { authenticateInstance } from '@/lib/instance-auth'
import { GENERAL, groupId } from '@/lib/gateway-groups'
import { ConsentRequired, personToken } from '@/lib/person-grants'
import { providerConfig } from '@/lib/sso'
import { NAME_RE } from '@/lib/mcp'

export const dynamic = 'force-dynamic'

const fail = (status, type, message) => NextResponse.json({ error: { type, message } }, { status })

export const POST = tokenRoute(async (req) => {
  const db = getDb()
  const instance = await authenticateInstance(db, req.headers.get('authorization'))
  if (!instance) return fail(401, 'authentication_error', 'Invalid or missing sync token.')
  let body
  try {
    body = await req.json()
  } catch {
    return fail(400, 'invalid_json', 'The body is not JSON.')
  }
  if (!isUuid(body?.person) || typeof body?.server !== 'string' || !NAME_RE.test(body.server)) {
    return fail(400, 'invalid_request', 'person (a user id) and server (an MCP server name).')
  }
  // Only a server available in the gateway's group (ADR-0030).
  const group = groupId(instance.gateway_group_id)
  const { rows: [server] } = await db.query(
    `SELECT person_scopes FROM mcp_servers
      WHERE org_id = $1 AND name = $2 AND enabled AND auth_kind = 'sso_person'
        AND (gateway_groups IS NULL OR $3::uuid = ANY(gateway_groups))`, [instance.org_id, body.server, group])
  if (!server) return fail(404, 'not_found', `No MCP server ${body.server} whose credential is each person's own account.`)
  // Who the directory lets applications act for (lib/sync.js): active, with a
  // team and access to applications.
  const { rows: [person] } = await db.query(
    `SELECT 1 FROM users WHERE id = $1 AND org_id = $2
        AND COALESCE(is_active, true) AND COALESCE(app_access, true) AND team_id IS NOT NULL AND approval IS NULL`,
    [body.person, instance.org_id])
  if (!person) return fail(403, 'not_allowed', 'The person is not an active member of the organization with access to applications.')
  // A group other than General has the people directory only while one of
  // its agents acts for people (lib/sync.js): its gateways get people's
  // tokens on the same terms.
  if (group !== GENERAL) {
    const { rows: [acts] } = await db.query(
      `SELECT 1 FROM agents WHERE org_id = $1 AND gateway_group_id = $2 AND delegates LIMIT 1`, [instance.org_id, group])
    if (!acts) return fail(403, 'not_allowed', 'No agent of this gateway\'s group acts for people.')
  }
  try {
    const t = await personToken(db, { orgId: instance.org_id, userId: body.person, scopes: server.person_scopes ?? [], providerConfig })
    return NextResponse.json({ access_token: t.accessToken, expires_at: t.expiresAt.toISOString() }, { headers: { 'cache-control': 'no-store' } })
  } catch (err) {
    if (err instanceof ConsentRequired) return fail(403, 'consent_required', `The person has to sign in again to grant access: ${err.message}.`)
    console.error(`[grants] ${body.server}: ${err.message}`)
    return fail(502, 'provider_error', err.message.slice(0, 300))
  }
})
