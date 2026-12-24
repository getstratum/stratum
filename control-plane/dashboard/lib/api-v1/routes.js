/**
 * lib/api-v1/routes.js — what /api/v1 offers and which console route does
 * each thing (docs/console/api-v1.md, openapi/v1.json).
 *
 * Each operation runs a route of app/api, with its access check, its audit
 * and its errors: the API v1 is a stable contract over them, not a second
 * implementation. What it adds (lib/api-v1/dispatch.js): paths and names
 * that do not change, snake_case bodies, problem details, cursors, entity
 * tags, idempotency keys and rate limit fields.
 *
 * It offers what a service token can do (lib/service-token-scopes.js): the
 * routes whose permission is a token scope. What only a person in the
 * console does (their session, their second factor, service tokens,
 * invitations, SSO and applications setup, gateways' and providers'
 * credentials) stays out, and EXCLUDED in test/api-v1.test.mjs says why.
 *
 * An operation:
 *   id        operationId in the contract
 *   method    HTTP method; path: under /api/v1, {name} for parameters
 *   run       [legacy route module, its method]
 *   params    v1 parameter → the legacy route's path parameter (default: same name)
 *   query     v1 parameter → the legacy route's query parameter (routes that take ?id=)
 *   body      (v1 body) → the legacy route's body; camel: the route reads camelCase
 *   list      a collection: { key: where the legacy answer has it, page: 'memory' | 'before' | 'logs' }
 *   item      a single object, found by `key` in the list operation named here
 *   out       (legacy answer) → v1 answer
 *   secrets   fields of the answer shown only once: never kept for a replay
 *   noContent answers 204
 *   raw       answers what the route wrote, not JSON (the Prometheus text format)
 *   ifMatch   the operation that reads the object, for If-Match
 *   volatile  (item reads) fields left out of the entity tag: usage that
 *             changes with traffic is not a change of the object
 */
import * as agents from '../../app/api/agents/route.js'
import * as agent from '../../app/api/agents/[id]/route.js'
import * as agentTasks from '../../app/api/agents/[id]/tasks/route.js'
import * as alerts from '../../app/api/alerts/route.js'
import * as alert from '../../app/api/alerts/[id]/route.js'
import * as alertTest from '../../app/api/alerts/[id]/test/route.js'
import * as alertDelivery from '../../app/api/alerts/delivery/route.js'
import * as apps from '../../app/api/apps/route.js'
import * as audit from '../../app/api/audit/route.js'
import * as consumption from '../../app/api/consumption/route.js'
import * as instances from '../../app/api/internal/instances/route.js'
import * as providers from '../../app/api/internal/providers/route.js'
import * as providerSignals from '../../app/api/provider-signals/route.js'
import * as invitations from '../../app/api/invitations/route.js'
import * as logs from '../../app/api/logs/route.js'
import * as webhooks from '../../app/api/webhooks/route.js'
import * as webhook from '../../app/api/webhooks/[id]/route.js'
import * as webhookTest from '../../app/api/webhooks/[id]/test/route.js'
import * as webhookDeliveries from '../../app/api/webhooks/[id]/deliveries/route.js'
import * as webhookDelivery from '../../app/api/webhooks/[id]/deliveries/[deliveryId]/route.js'
import * as focus from '../../app/api/consumption/focus/route.js'
import * as focusSchema from '../../app/api/consumption/focus/schema/route.js'
import * as metrics from '../../app/api/metrics/route.js'
import * as mcpServers from '../../app/api/mcp-servers/route.js'
import * as guardrails from '../../app/api/guardrails/route.js'
import * as aliases from '../../app/api/model-aliases/route.js'
import * as alias from '../../app/api/model-aliases/[name]/route.js'
import * as models from '../../app/api/models/route.js'
import * as catalog from '../../app/api/models/catalog/route.js'
import * as retiring from '../../app/api/models/retiring/route.js'
import * as policies from '../../app/api/policies/route.js'
import * as policy from '../../app/api/policies/[id]/route.js'
import * as policyVersion from '../../app/api/policies/[id]/versions/[version]/route.js'
import * as sso from '../../app/api/sso/route.js'
import * as brand from '../../app/api/brand/route.js'
import * as brandAsset from '../../app/api/brand/assets/[sha]/data/route.js'
import * as teams from '../../app/api/teams/route.js'
import * as team from '../../app/api/teams/[id]/route.js'
import * as users from '../../app/api/users/route.js'
import * as user from '../../app/api/users/[id]/route.js'
import * as approvals from '../../app/api/users/approvals/route.js'
import { renameKeys, snake } from './http.js'

const AGENT_USAGE = ['requests_month', 'tokens_month', 'cost_month', 'last_request_at', 'agent_version', 'tasks_30d']

export const OPERATIONS = [
  // Agents
  { id: 'listAgents', method: 'GET', path: '/agents', run: [agents, 'GET'], list: {} },
  { id: 'createAgent', method: 'POST', path: '/agents', run: [agents, 'POST'], camel: true,
    out: (b) => ({ ...b.agent, api_key: b.apiKey }), secrets: ['api_key'] },
  { id: 'getAgent', method: 'GET', path: '/agents/{id}', item: 'listAgents', volatile: AGENT_USAGE },
  { id: 'updateAgent', method: 'PATCH', path: '/agents/{id}', run: [agent, 'PATCH'], camel: true, ifMatch: 'getAgent' },
  { id: 'rotateAgentKey', method: 'POST', path: '/agents/{id}/rotate-key', run: [agent, 'POST'],
    body: () => ({ action: 'rotate-key' }), out: (b) => ({ api_key: b.apiKey }), secrets: ['api_key'] },
  { id: 'deleteAgentKey', method: 'DELETE', path: '/agents/{id}/key', run: [agent, 'POST'],
    body: () => ({ action: 'remove-key' }), noContent: true },
  { id: 'getAgentTasks', method: 'GET', path: '/agents/{id}/tasks', run: [agentTasks, 'GET'] },

  // Alerts
  { id: 'listAlerts', method: 'GET', path: '/alerts', run: [alerts, 'GET'], list: {} },
  { id: 'createAlert', method: 'POST', path: '/alerts', run: [alerts, 'POST'], camel: true },
  { id: 'getAlertDelivery', method: 'GET', path: '/alerts/delivery', run: [alertDelivery, 'GET'] },
  { id: 'getAlert', method: 'GET', path: '/alerts/{id}', item: 'listAlerts' },
  { id: 'updateAlert', method: 'PATCH', path: '/alerts/{id}', run: [alert, 'PATCH'], camel: true, ifMatch: 'getAlert' },
  { id: 'deleteAlert', method: 'DELETE', path: '/alerts/{id}', run: [alert, 'DELETE'], noContent: true, ifMatch: 'getAlert' },
  { id: 'testAlert', method: 'POST', path: '/alerts/{id}/test', run: [alertTest, 'POST'], noContent: true },

  // Applications (OpenID Connect clients): read only
  { id: 'listApps', method: 'GET', path: '/apps', run: [apps, 'GET'], list: { key: 'apps' } },
  { id: 'getApp', method: 'GET', path: '/apps/{id}', item: 'listApps' },

  // Audit log
  { id: 'listAuditEvents', method: 'GET', path: '/audit-events', run: [audit, 'GET'], list: { key: 'entries', page: 'before' } },

  // Gateways (data plane instances): read only
  { id: 'listGateways', method: 'GET', path: '/gateways', run: [instances, 'GET'], list: { key: 'instances' } },
  { id: 'getGateway', method: 'GET', path: '/gateways/{id}', item: 'listGateways',
    volatile: ['seconds_since_sync', 'seconds_since_usage', 'status', 'last_seen_at', 'versions', 'last_version'] },

  // External guardrails (ADR-0024): read only
  { id: 'listGuardrails', method: 'GET', path: '/guardrails', run: [guardrails, 'GET'], list: { key: 'guardrails' } },
  { id: 'getGuardrail', method: 'GET', path: '/guardrails/{id}', item: 'listGuardrails', volatile: ['policies'] },

  // Invitations: read only
  { id: 'listInvitations', method: 'GET', path: '/invitations', run: [invitations, 'GET'], list: {} },

  // MCP servers
  { id: 'listMcpServers', method: 'GET', path: '/mcp-servers', run: [mcpServers, 'GET'], list: { key: 'servers' } },
  { id: 'getMcpServer', method: 'GET', path: '/mcp-servers/{id}', item: 'listMcpServers', volatile: ['tools', 'tools_error', 'tools_at', 'policies'] },

  // Model routes (stratum/<name>)
  { id: 'listModelAliases', method: 'GET', path: '/model-aliases', run: [aliases, 'GET'], list: { key: 'aliases' } },
  { id: 'createModelAlias', method: 'POST', path: '/model-aliases', run: [aliases, 'POST'], out: (b) => b.alias },
  { id: 'getModelAlias', method: 'GET', path: '/model-aliases/{name}', item: 'listModelAliases', key: 'name' },
  { id: 'replaceModelAlias', method: 'PUT', path: '/model-aliases/{name}', run: [alias, 'PUT'], out: (b) => b.alias, ifMatch: 'getModelAlias' },
  { id: 'deleteModelAlias', method: 'DELETE', path: '/model-aliases/{name}', run: [alias, 'DELETE'], noContent: true, ifMatch: 'getModelAlias' },

  // Models
  { id: 'listModels', method: 'GET', path: '/models', run: [models, 'GET'], list: {} },
  { id: 'updateModelSettings', method: 'PATCH', path: '/models', run: [models, 'PATCH'] },
  { id: 'getModelCatalog', method: 'GET', path: '/models/catalog', run: [catalog, 'GET'] },
  { id: 'refreshModelCatalog', method: 'POST', path: '/models/catalog/refresh', run: [catalog, 'POST'] },
  { id: 'listRetiringModels', method: 'GET', path: '/models/retiring', run: [retiring, 'GET'], list: { key: 'models' } },

  // Policies
  { id: 'listPolicies', method: 'GET', path: '/policies', run: [policies, 'GET'], list: {} },
  { id: 'createPolicy', method: 'POST', path: '/policies', run: [policies, 'POST'], camel: true },
  { id: 'getPolicy', method: 'GET', path: '/policies/{id}', item: 'listPolicies', volatile: ['teams_using', 'default_state'] },
  { id: 'updatePolicy', method: 'PATCH', path: '/policies/{id}', run: [policy, 'PATCH'], camel: true, ifMatch: 'getPolicy' },
  { id: 'deletePolicy', method: 'DELETE', path: '/policies/{id}', run: [policy, 'DELETE'], noContent: true, ifMatch: 'getPolicy' },
  { id: 'getPolicyVersion', method: 'GET', path: '/policies/{id}/versions/{version}', run: [policyVersion, 'GET'] },

  // Providers: read only (their credentials are set in the console)
  { id: 'listProviders', method: 'GET', path: '/providers', run: [providers, 'GET'],
    list: { key: 'providers', drop: ['presets'] } },
  { id: 'listProviderTypes', method: 'GET', path: '/provider-types', run: [providers, 'GET'],
    list: { key: 'presets', drop: ['providers', 'sync_interval_s'] },
    out: (b) => ({ ...b, presets: b.presets.map((p) => renameKeys(p, snake)) }) },
  { id: 'getProvider', method: 'GET', path: '/providers/{id}', item: 'listProviders' },
  // Provider signals (ADR-0033): read only; set and ended in the console
  { id: 'listProviderSignals', method: 'GET', path: '/provider-signals', run: [providerSignals, 'GET'], list: { key: 'signals', drop: ['latency_signals'] } },

  // Request log
  { id: 'listRequests', method: 'GET', path: '/requests', run: [logs, 'GET'], list: { page: 'logs' } },

  // Single sign-on: read only
  { id: 'getSso', method: 'GET', path: '/sso', run: [sso, 'GET'],
    out: (b) => ({ provider: b.provider && renameKeys(b.provider, snake), callback_url: b.callbackUrl }) },

  // The organization's brand in use (ADR-0031): read only, for apps that
  // show it (the portal, Stratum Enterprise); it is edited in Marca. Its
  // images as base64 in JSON: each one is named by its hash and never changes.
  { id: 'getBrand', method: 'GET', path: '/brand', run: [brand, 'GET'] },
  { id: 'getBrandAsset', method: 'GET', path: '/brand/assets/{sha256}', run: [brandAsset, 'GET'], params: { sha256: 'sha' } },

  // Teams
  { id: 'listTeams', method: 'GET', path: '/teams', run: [teams, 'GET'], list: {} },
  { id: 'createTeam', method: 'POST', path: '/teams', run: [teams, 'POST'], camel: true },
  { id: 'getTeam', method: 'GET', path: '/teams/{id}', item: 'listTeams' },
  { id: 'updateTeam', method: 'PATCH', path: '/teams/{id}', run: [team, 'PATCH'], camel: true, ifMatch: 'getTeam' },
  { id: 'deleteTeam', method: 'DELETE', path: '/teams/{id}', run: [team, 'DELETE'], noContent: true, ifMatch: 'getTeam' },

  // Webhooks (lib/webhooks.js)
  { id: 'listWebhooks', method: 'GET', path: '/webhooks', run: [webhooks, 'GET'], list: { key: 'webhooks', drop: ['event_types', 'formats'] } },
  { id: 'listWebhookEventTypes', method: 'GET', path: '/webhook-event-types', run: [webhooks, 'GET'], list: { key: 'event_types', drop: ['webhooks', 'formats'] } },
  { id: 'createWebhook', method: 'POST', path: '/webhooks', run: [webhooks, 'POST'], camel: true, force: { format: 'standard' },
    out: (b) => ({ ...b.webhook, secret: b.secret }), secrets: ['secret'] },
  // PagerDuty, Opsgenie or Teams: the key is theirs, so nothing to show back.
  { id: 'createWebhookDestination', method: 'POST', path: '/webhook-destinations', run: [webhooks, 'POST'], camel: true,
    readAt: '/webhooks', out: (b) => b.webhook,
    check: (b) => (['pagerduty', 'opsgenie', 'teams'].includes(b?.format) ? null : 'format: pagerduty, opsgenie or teams (a signed webhook: POST /webhooks).') },
  { id: 'getWebhook', method: 'GET', path: '/webhooks/{id}', item: 'listWebhooks', volatile: ['last_success_at', 'last_failure_at', 'deliveries_24h'] },
  { id: 'updateWebhook', method: 'PATCH', path: '/webhooks/{id}', run: [webhook, 'PATCH'], camel: true, ifMatch: 'getWebhook' },
  { id: 'deleteWebhook', method: 'DELETE', path: '/webhooks/{id}', run: [webhook, 'DELETE'], noContent: true, ifMatch: 'getWebhook' },
  { id: 'rotateWebhookSecret', method: 'POST', path: '/webhooks/{id}/rotate-secret', run: [webhook, 'POST'],
    body: () => ({ action: 'rotate-secret' }), secrets: ['secret'] },
  { id: 'testWebhook', method: 'POST', path: '/webhooks/{id}/test', run: [webhookTest, 'POST'] },
  { id: 'listWebhookDeliveries', method: 'GET', path: '/webhooks/{id}/deliveries', run: [webhookDeliveries, 'GET'],
    list: { key: 'deliveries', page: 'before' } },
  { id: 'resendWebhookDelivery', method: 'POST', path: '/webhooks/{id}/deliveries/{delivery_id}/resend', run: [webhookDelivery, 'POST'],
    params: { delivery_id: 'deliveryId' } },

  // Usage
  { id: 'getUsage', method: 'GET', path: '/usage', run: [consumption, 'GET'] },
  // The same figures for Prometheus, Grafana, Datadog (lib/org-metrics.js).
  { id: 'getMetrics', method: 'GET', path: '/metrics', run: [metrics, 'GET'], raw: true },
  // The cost in FOCUS 1.4 for FinOps tools (lib/focus.js): CSV, and its schema apart.
  { id: 'getUsageFocus', method: 'GET', path: '/usage/focus', run: [focus, 'GET'], raw: true },
  { id: 'getUsageFocusSchema', method: 'GET', path: '/usage/focus/schema', run: [focusSchema, 'GET'] },

  // People
  { id: 'listUsers', method: 'GET', path: '/users', run: [users, 'GET'], list: {} },
  { id: 'createUser', method: 'POST', path: '/users', run: [users, 'POST'], camel: true,
    out: (b) => ({ ...b.user, api_key: b.apiKey }), secrets: ['api_key'] },
  { id: 'getUser', method: 'GET', path: '/users/{id}', item: 'listUsers', volatile: ['last_login_at'] },
  { id: 'updateUser', method: 'PATCH', path: '/users/{id}', run: [user, 'PATCH'], camel: true, ifMatch: 'getUser' },
  { id: 'deleteUserKey', method: 'DELETE', path: '/users/{id}/key', run: [user, 'POST'],
    body: () => ({ action: 'remove-key' }), noContent: true },
  // People who signed in with SSO and wait for approval (migration 065).
  { id: 'approveUsers', method: 'POST', path: '/users/approvals', run: [approvals, 'POST'],
    body: (b) => ({ action: 'approve', ids: b?.ids, teamId: b?.team_id, role: b?.role }) },
  { id: 'rejectUsers', method: 'POST', path: '/users/rejections', run: [approvals, 'POST'],
    body: (b) => ({ action: 'reject', ids: b?.ids, reason: b?.reason }) },
]

// Legacy routes that take the object's id in the query (?id=), not the path.
for (const op of OPERATIONS) {
  if (op.run && [instances, providers].includes(op.run[0]) && op.path.includes('{id}')) op.query = { id: 'id' }
}

export const byId = new Map(OPERATIONS.map((op) => [op.id, op]))

const compiled = OPERATIONS.map((op) => {
  const names = []
  const re = new RegExp('^' + op.path.replace(/\{(\w+)\}/g, (_, n) => { names.push(n); return '([^/]+)' }) + '$')
  // A literal segment wins over a parameter (/alerts/delivery before /alerts/{id}).
  return { op, re, names, literal: op.path.replace(/\{\w+\}/g, '').length }
}).sort((a, b) => b.literal - a.literal)

/**
 * The operation for `method` and `path` (under /api/v1) and its parameters,
 * { allowed } when the path exists with other methods, or null.
 */
export function match(method, path) {
  // The most specific template that fits the path decides; then the method.
  const fits = compiled.filter((c) => c.re.test(path))
  if (!fits.length) return null
  const best = fits.filter((c) => c.literal === fits[0].literal)
  const c = best.find((x) => x.op.method === method)
  if (!c) return { allowed: [...new Set(best.map((x) => x.op.method))] }
  const m = c.re.exec(path)
  try {
    return { op: c.op, params: Object.fromEntries(c.names.map((n, i) => [n, decodeURIComponent(m[i + 1])])) }
  } catch {
    return null
  }
}

/** The legacy handler an operation runs (an item read runs its list's). */
export const handlerOf = (op) => (op.item ? handlerOf(byId.get(op.item)) : op.run[0][op.run[1]])
