/**
 * lib/api-v1/mcp.js — the API v1 as an MCP server (docs/console/mcp.md):
 * POST /api/v1/mcp, Streamable HTTP with JSON answers, no sessions.
 *
 * Each operation of the API v1 is a tool (its operationId), with its path
 * and query parameters and its body as arguments, read from the contract
 * (openapi/v1.json). A call runs through lib/api-v1/dispatch.js with the
 * caller's own credential: the same permissions, rate limit and audit log
 * as the API. tools/list shows only the tools the credential may call.
 *
 * Left out: the operations that hand out a secret (an agent's key, a
 * webhook's secret). A secret in a model's context ends up in its
 * transcripts; those stay in the console and the API.
 *
 * Speaks MCP 2026-07-28 (server/discover; each request says its version
 * and, in headers, its method and tool, which must match the body) and the
 * versions before it (initialize), always without a session.
 */
import { NextRequest, NextResponse } from 'next/server'
import { getDb } from '../db.js'
import { bearerToken, loadServiceSession } from '../service-tokens.js'
import { OPERATIONS } from './routes.js'
import { dispatch, PREFIX } from './dispatch.js'
import spec from '../../openapi/v1.json' with { type: 'json' }

export const STATELESS = '2026-07-28'
export const LEGACY = ['2025-11-25', '2025-06-18', '2025-03-26']
export const VERSIONS = [STATELESS, ...LEGACY]
const SERVER_INFO = { name: 'stratum-console', title: 'Stratum', version: process.env.STRATUM_VERSION || 'dev' }
const INSTRUCTIONS = 'Administers a Stratum organization through its API v1: teams, policies, people, agents, alerts, models, ' +
  'providers, gateways, guardrails, webhooks, usage, requests and the audit log. Every change is recorded in the audit log ' +
  'with this credential. Lists return { data, next_cursor }: pass next_cursor as cursor for the next page. ' +
  'Amounts are strings; ask before changing or deleting anything.'
const MAX_BODY = 1024 * 1024

// ── The tools, from the contract ────────────────────────────────────────

const resolve = (s) => {
  while (s?.$ref) s = s.$ref.split('/').slice(1).reduce((o, k) => o?.[k], spec)
  return s
}

// A schema with its references written out: MCP clients do not follow them.
function inline(s, depth = 0) {
  if (Array.isArray(s)) return s.map(x => inline(x, depth))
  if (!s || typeof s !== 'object') return s
  if (s.$ref) return depth > 6 ? { type: 'object' } : inline(resolve(s), depth + 1)
  const out = {}
  for (const [k, v] of Object.entries(s)) out[k] = k === 'example' || k === 'examples' ? undefined : inline(v, depth)
  for (const k of Object.keys(out)) if (out[k] === undefined) delete out[k]
  return out
}

function toolOf(path, method, op, run) {
  const properties = {}
  const required = []
  const query = []
  const pathParams = []
  for (const p of (op.parameters ?? []).map(resolve)) {
    if (p.in !== 'path' && p.in !== 'query') continue
    properties[p.name] = { ...inline(p.schema ?? { type: 'string' }), ...(p.description ? { description: p.description } : {}) }
    if (p.in === 'path') { pathParams.push(p.name); required.push(p.name) } else query.push(p.name)
  }
  const bodySchema = op.requestBody?.content?.['application/json']?.schema
  if (bodySchema) {
    properties.body = { ...inline(bodySchema), description: 'The request body, in snake_case.' }
    if (op.requestBody.required) required.push('body')
  }
  const read = method === 'GET'
  const destroys = method === 'DELETE' || /\/(rotate|revoke|disable)/.test(path)
  const description = [op.summary, op.description, `Permission: ${op['x-stratum-permission']}.`].filter(Boolean).join(' ').slice(0, 1500)
  return {
    def: {
      name: op.operationId,
      title: op.summary,
      description,
      inputSchema: { type: 'object', properties, ...(required.length ? { required } : {}), additionalProperties: false },
      annotations: {
        title: op.summary, readOnlyHint: read, destructiveHint: !read && destroys,
        idempotentHint: read || method === 'PUT' || method === 'DELETE', openWorldHint: false,
      },
    },
    permission: op['x-stratum-permission'],
    method, path, pathParams, query, hasBody: Boolean(bodySchema), raw: Boolean(run?.raw),
  }
}

const SECRET_OPS = new Set(OPERATIONS.filter(o => o.secrets?.length).map(o => o.id))
const RAW_OPS = new Map(OPERATIONS.map(o => [o.id, o]))

export const TOOLS = (() => {
  const out = []
  for (const [path, item] of Object.entries(spec.paths)) {
    for (const [m, op] of Object.entries(item)) {
      if (!op?.operationId || SECRET_OPS.has(op.operationId)) continue
      out.push(toolOf(path, m.toUpperCase(), op, RAW_OPS.get(op.operationId)))
    }
  }
  return out
})()
const byName = new Map(TOOLS.map(t => [t.def.name, t]))

// ── The protocol ────────────────────────────────────────────────────────

const json = (body, status = 200, headers = {}) =>
  new NextResponse(body === null ? null : JSON.stringify(body), { status, headers: { ...(body === null ? {} : { 'content-type': 'application/json' }), ...headers } })
const rpcError = (id, code, message, data, status = 200) =>
  json({ jsonrpc: '2.0', id: id ?? null, error: { code, message, ...(data ? { data } : {}) } }, status)

/** Why the headers of a 2026-07-28 request do not say what its body says, or null. */
export function headerMismatch(headers, msg) {
  const version = headers.get('mcp-protocol-version')
  const meta = msg.params?._meta?.['io.modelcontextprotocol/protocolVersion']
  if (meta !== undefined && meta !== version) return 'MCP-Protocol-Version does not match the version in the body'
  if (version !== STATELESS || !msg.method) return null
  if (headers.get('mcp-method') !== msg.method) return 'Mcp-Method does not match the method in the body'
  if (msg.method === 'tools/call') {
    let name = headers.get('mcp-name')
    const b64 = /^=\?base64\?(.*)\?=$/.exec(name ?? '')
    if (b64) name = Buffer.from(b64[1], 'base64').toString('utf8')
    if (name !== msg.params?.name) return 'Mcp-Name does not match the tool in the body'
  }
  return null
}

/** Runs one tool through the API v1, as the caller. */
async function call(req, tool, args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) args = {}
  let path = tool.path
  for (const p of tool.pathParams) {
    if (args[p] === undefined || args[p] === null || args[p] === '') return { isError: true, text: `Missing ${p}.` }
    path = path.replace(`{${p}}`, encodeURIComponent(String(args[p])))
  }
  const url = new URL(`${PREFIX}${path}`, req.url)
  for (const q of tool.query) {
    if (args[q] !== undefined && args[q] !== null) url.searchParams.set(q, String(args[q]))
  }
  const headers = new Headers()
  for (const h of ['authorization', 'x-forwarded-for', 'x-real-ip', 'user-agent']) {
    const v = req.headers.get(h)
    if (v) headers.set(h, v)
  }
  let body
  if (tool.hasBody && args.body !== undefined) {
    body = JSON.stringify(args.body)
    headers.set('content-type', 'application/json')
  }
  const res = await dispatch(new NextRequest(url, { method: tool.method, headers, body }))
  const text = await res.text()
  let data
  try { data = text ? JSON.parse(text) : undefined } catch { data = undefined }
  if (res.status >= 400) {
    const detail = data?.detail ?? data?.title ?? `HTTP ${res.status}`
    return { isError: true, text: `${detail}${data?.code ? ` (${data.code})` : ''}`, data }
  }
  if (res.status === 204) return { text: 'Done.' }
  if (data === undefined) return { text }
  return { text: JSON.stringify(data), data }
}

function toolResult(out, stateless) {
  const result = { content: [{ type: 'text', text: out.text }] }
  if (out.data && typeof out.data === 'object' && !Array.isArray(out.data)) result.structuredContent = out.data
  if (out.isError) result.isError = true
  if (stateless) result.resultType = 'complete'
  return result
}

/** The handler of app/api/v1/mcp/route.js (POST). */
export async function handleMcp(req) {
  const raw = await req.text()
  if (raw.length > MAX_BODY) return rpcError(null, -32600, 'The body is larger than 1 MiB.', null, 413)
  let msg
  try { msg = JSON.parse(raw) } catch { return rpcError(null, -32700, 'Parse error.', null, 400) }
  if (Array.isArray(msg) || !msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0') {
    return rpcError(null, -32600, 'One JSON-RPC 2.0 message per request.', null, 400)
  }
  const id = msg.id
  const version = req.headers.get('mcp-protocol-version')
  const stateless = version === STATELESS || msg.params?._meta?.['io.modelcontextprotocol/protocolVersion'] === STATELESS
  if (version && !VERSIONS.includes(version) && msg.method !== 'initialize') {
    return rpcError(id, -32022, 'Unsupported protocol version.', { supported: VERSIONS, requested: version }, 400)
  }
  const mismatch = headerMismatch(req.headers, msg)
  if (mismatch) return rpcError(id, -32020, `Header mismatch: ${mismatch}.`, null, 400)

  // Who asks: a service token or an OAuth access token, as for the API v1.
  const session = await loadServiceSession(getDb(), bearerToken(req))
  if (!session) {
    return json({ jsonrpc: '2.0', id: id ?? null, error: { code: -32001, message: 'Send a service token or an OAuth access token: Authorization: Bearer ...' } },
      401, { 'WWW-Authenticate': 'Bearer realm="stratum"' })
  }
  const scopes = new Set(session.service?.scopes ?? [])

  if (id === undefined || id === null) return json(null, 202) // a notification: nothing to answer
  const done = (result) => json({ jsonrpc: '2.0', id, result: stateless ? { resultType: 'complete', ...result } : result })

  switch (msg.method) {
    case 'initialize': {
      const asked = msg.params?.protocolVersion
      return done({
        protocolVersion: LEGACY.includes(asked) ? asked : LEGACY[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO, instructions: INSTRUCTIONS,
      })
    }
    case 'server/discover':
      return done({
        supportedVersions: VERSIONS, capabilities: { tools: { listChanged: false } }, instructions: INSTRUCTIONS,
        _meta: { 'io.modelcontextprotocol/serverInfo': SERVER_INFO }, ttlMs: 3_600_000, cacheScope: 'public',
      })
    case 'ping':
      return done({})
    case 'tools/list':
      // What this credential may call: the list depends on who asks.
      return done({ tools: TOOLS.filter(t => scopes.has(t.permission)).map(t => t.def), ...(stateless ? { ttlMs: 300_000, cacheScope: 'private' } : {}) })
    case 'tools/call': {
      const tool = byName.get(msg.params?.name)
      if (!tool) return rpcError(id, -32602, `Unknown tool: ${String(msg.params?.name).slice(0, 100)}.`)
      if (!scopes.has(tool.permission)) {
        return done(toolResult({ isError: true, text: `This credential does not have the permission ${tool.permission}.` }, false))
      }
      return done(toolResult(await call(req, tool, msg.params?.arguments), false))
    }
    default:
      return rpcError(id, -32601, `Method not found: ${String(msg.method).slice(0, 100)}.`, null, stateless ? 404 : 200)
  }
}
