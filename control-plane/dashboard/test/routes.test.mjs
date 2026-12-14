// Every handler exported by a route file under app/api must have gone
// through lib/route.js: route() (console session + permission), publicRoute()
// or tokenRoute(), or is the API v1's dispatcher. A new route that skips the access check fails here.
//
// Runs without a database.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { GUARD } from '../lib/route.js'
import { PERMISSIONS } from '../lib/authz.js'

const API = fileURLToPath(new URL('../app/api', import.meta.url))
const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']

// The only routes that do not need a console session, and why.
const PUBLIC = {
  'healthz/route.js:GET':  'container health check',
  'session/route.js:POST': 'sign-in',
  'session/route.js:DELETE': 'sign-out (works without a valid session)',
  'session/mfa/route.js:POST': 'second step of the sign-in: the challenge from the password and a code',
  'session/resume/route.js:POST': 'the console takes the sign-in session this browser has (lib/signin.js), or answers 401',
  // The console as an OpenID Connect provider (lib/oidc.js): each checks
  // the interaction, the client credentials or the token itself.
  'oidc/authorize/route.js:GET':   'an application starts a sign-in',
  'oidc/interaction/route.js:GET': 'the sign-in page shows which application',
  'oidc/login/route.js:POST':      'password step of a sign-in to an application',
  'oidc/login/mfa/route.js:POST':  'second step of a sign-in to an application',
  'oidc/token/route.js:POST':      'an application redeems a code with its client secret',
  'oidc/userinfo/route.js:GET':    'an application reads who signed in, with an access token',
  'oidc/jwks/route.js:GET':        'public keys of the ID tokens',
  'oidc/logout/route.js:GET':      'an application signs someone out (RP-Initiated Logout): it only ends this browser\'s sign-in',
  'oidc/logout/route.js:POST':     'the same, as a form post',
  'oidc/usage-report/route.js:GET': 'an allowed application asks for a person\'s usage report with its client secret',
  'oidc/history-audit/route.js:GET':  'an allowed application asks who audits, and for people of the organization, with its client secret',
  'oidc/history-audit/route.js:POST': 'an allowed application records what an Auditor did with a history, with its client secret',
  'oidc/entitlements/route.js:GET':   'an application of the organization reads what its plan includes, with its client secret',
  // Signing in with the organization's identity provider (lib/sso.js).
  'sso/start/route.js:POST':        'a sign-in with the organization\'s identity provider starts (by email domain)',
  'sso/callback/route.js:GET':      'back from the identity provider: state, browser cookie, code and ID token checked',
  // Invitations (lib/invitations.js): the token in the body is the access.
  'invitations/lookup/route.js:POST': 'the invitation page shows what the link is for, from its token',
  'invitations/accept/route.js:POST': 'whoever holds an invitation chooses their password, with its token',
  // The API v1's contract and its reference: they describe, they open nothing.
  'v1/openapi.json/route.js:GET': 'the API v1 contract (openapi/v1.json)',
  'v1/docs/route.js:GET':         'the API v1 reference page, made from the contract',
}

// The API v1 (lib/api-v1/dispatch.js) runs each operation through the
// console route that does it: test/api-v1.test.mjs checks those.
const API_V1 = ['v1/[...path]/route.js', 'v1/mcp/route.js']
// Routes a session that must set up the second factor first may use.
const DURING_ENROLLMENT = new Set([
  'session/route.js:GET',
  'session/mfa/route.js:GET',
  'session/mfa/setup/route.js:POST',
  'session/mfa/setup/route.js:PUT',
])
const SYNC_TOKEN = {
  'internal/sync/route.js:GET':     'gateways fetch their configuration',
  'internal/usage/route.js:POST':   'gateways report what each request consumed (ADR-0009)',
  'internal/mcp-catalog/route.js:POST': 'gateways report the tools of each MCP server (ADR-0016)',
  'internal/person-token/route.js:POST': 'gateways ask for the token of a person\'s own account (ADR-0027)',
}

function routeFiles(dir) {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) return routeFiles(p)
    return name === 'route.js' ? [p] : []
  })
}

const files = routeFiles(API)

test('every API handler checks access', async () => {
  assert.ok(files.length > 15, 'found the route files')
  const seen = []
  for (const file of files) {
    const mod = await import(pathToFileURL(file).href)
    const rel = relative(API, file).split('\\').join('/')
    for (const method of METHODS) {
      if (!(method in mod)) continue
      const key = `${rel}:${method}`
      seen.push(key)
      const guard = mod[method]?.[GUARD]
      assert.ok(guard, `${key} is not wrapped in route(), publicRoute() or tokenRoute()`)
      if (guard.kind === 'public') assert.ok(PUBLIC[key], `${key} is public but not listed in PUBLIC`)
      else if (guard.kind === 'sync-token') assert.ok(SYNC_TOKEN[key], `${key} uses a sync token but is not listed in SYNC_TOKEN`)
      // The platform API, and only it, takes platform tokens (lib/platform.js).
      else if (guard.kind === 'api-v1') assert.ok(API_V1.includes(rel), `${key} is an API v1 dispatcher outside app/api/v1/[...path]`)
      else if (guard.kind === 'platform') assert.ok(rel.startsWith('platform/'), `${key} takes a platform token outside app/api/platform`)
      else {
        assert.equal(guard.kind, 'session')
        assert.ok(!rel.startsWith('platform/'), `${key}: a route under app/api/platform must use platformRoute()`)
        assert.ok(PERMISSIONS[guard.permission], `${key} uses unknown permission ${guard.permission}`)
        assert.equal(!!guard.duringEnrollment, DURING_ENROLLMENT.has(key),
          `${key}: only the second-factor setup is open to a session that must set it up`)
      }
    }
  }
  for (const key of [...Object.keys(PUBLIC), ...Object.keys(SYNC_TOKEN)]) {
    assert.ok(seen.includes(key), `${key} is listed but no longer exists`)
  }
})
