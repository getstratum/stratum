// OAuth 2.0 authorization server metadata (RFC 8414): the same document as
// OpenID Connect discovery, for clients that look here (machine clients,
// lib/machine-clients.js; Terraform providers, SDKs).
export const dynamic = 'force-dynamic'
import { publicRoute, json } from '../../../lib/route.js'
import { issuer, discovery } from '../../../lib/oidc.js'

export const GET = publicRoute(async () => {
  const iss = issuer()
  if (!iss) return json({ error: 'not_found', message: 'OAuth is off: set STRATUM_CONSOLE_URL.' }, 404)
  return json(discovery(iss))
}, { integration: true })
