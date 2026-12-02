/**
 * lib/api-v1/reference.js — the API v1's reference page (/api/v1/docs),
 * made from openapi/v1.json: one page, no scripts, nothing from elsewhere.
 * For code generators and API clients, /api/v1/openapi.json.
 */

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])

const refName = (r) => r.split('/').pop()

function resolve(spec, x) {
  return x?.$ref ? resolve(spec, x.$ref.split('/').slice(1).reduce((o, k) => o[k], spec)) : x
}

/** A schema's type in a few words, with links to named schemas. */
function typeOf(s) {
  if (!s) return ''
  if (s.$ref) return `<a href="#schema-${esc(refName(s.$ref))}">${esc(refName(s.$ref))}</a>`
  if (s.oneOf) return s.oneOf.map(typeOf).join(' | ')
  if (s.allOf) return s.allOf.map(typeOf).join(' + ')
  const types = [].concat(s.type ?? 'any')
  return types.map((t) => {
    if (t === 'array') return `${typeOf(s.items)}[]`
    if (t === 'string' && s.enum) return s.enum.map((e) => `"${esc(e)}"`).join(' | ')
    if (t === 'string' && s.format) return `string (${esc(s.format)})`
    return esc(t)
  }).join(' | ')
}

function operation(spec, path, method, op) {
  const params = (op.parameters ?? []).map((p) => resolve(spec, p))
  const body = op.requestBody?.content?.['application/json']?.schema
  const ok = Object.entries(op.responses).filter(([code]) => code !== 'default')
  const scopes = op.security?.[0]?.serviceToken ?? []
  return `
<section class="op" id="${esc(op.operationId)}">
  <h3><span class="m m-${method}">${method.toUpperCase()}</span> <code>/api/v1${esc(path)}</code></h3>
  <p class="sum">${esc(op.summary)} <span class="scope">${scopes.map((s) => `<code>${esc(s)}</code>`).join(' ')}</span></p>
  ${op.description ? `<p>${esc(op.description)}</p>` : ''}
  ${params.length ? `<table><thead><tr><th>Parameter</th><th>In</th><th>Type</th><th>Description</th></tr></thead><tbody>
    ${params.map((p) => `<tr><td><code>${esc(p.name)}</code>${p.required ? ' *' : ''}</td><td>${esc(p.in)}</td><td>${typeOf(p.schema)}</td><td>${esc(p.description)}</td></tr>`).join('')}
  </tbody></table>` : ''}
  ${body ? `<p><b>Body:</b> ${typeOf(body)}</p>` : ''}
  <p><b>Answers:</b> ${ok.map(([code, r]) => {
    const s = resolve(spec, r).content?.['application/json']?.schema
    return `${esc(code)}${s ? ` ${typeOf(s)}` : ''}`
  }).join(' · ')} · errors as <a href="#schema-Problem">Problem</a></p>
</section>`
}

/** An event the console POSTs to a webhook (the contract's `webhooks`). */
function event(spec, type, op) {
  const body = op.requestBody?.content?.['application/json']?.schema
  const data = body?.allOf?.[1]?.properties?.data
  return `
<section class="op" id="event-${esc(type)}">
  <h3><span class="m m-post">POST</span> <code>${esc(type)}</code></h3>
  <p class="sum">${esc(op.summary)}</p>
  <p><b>Body:</b> <a href="#schema-WebhookEvent">WebhookEvent</a>${data ? ` with <code>data</code>: ${typeOf(data)}` : ''}</p>
</section>`
}

function schema(name, s) {
  const props = s.properties ?? Object.assign({}, ...(s.allOf ?? []).map((x) => x.properties ?? {}))
  const req = new Set(s.required ?? [])
  return `
<section class="schema" id="schema-${esc(name)}">
  <h3>${esc(name)}</h3>
  ${s.description ? `<p>${esc(s.description)}</p>` : ''}
  ${s.allOf ? `<p>${typeOf(s)}</p>` : ''}
  ${Object.keys(props).length ? `<table><tbody>
    ${Object.entries(props).map(([k, v]) => `<tr><td><code>${esc(k)}</code>${req.has(k) ? ' *' : ''}</td><td>${typeOf(v)}</td><td>${esc(v.description)}</td></tr>`).join('')}
  </tbody></table>` : (!s.allOf ? `<p>${typeOf(s)}${s.pattern ? ` matching <code>${esc(s.pattern)}</code>` : ''}</p>` : '')}
</section>`
}

export function referencePage(spec) {
  const byTag = new Map(spec.tags.map((t) => [t.name, []]))
  for (const [path, item] of Object.entries(spec.paths)) {
    for (const [method, op] of Object.entries(item)) byTag.get(op.tags[0]).push([path, method, op])
  }
  const nav = spec.tags.map((t) => `<a href="#tag-${esc(t.name)}">${esc(t.name)}</a>`).join('')
  const events = Object.entries(spec.webhooks ?? {})
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Stratum console API v1</title>
<style>
:root{--bg:#fbfbf9;--fg:#1d2321;--mute:#5d6763;--line:#dfe3e0;--code:#eef1ef;--accent:#0f766e;--get:#0f766e;--post:#1d4ed8;--patch:#a16207;--put:#7c3aed;--delete:#b91c1c;color-scheme:light}
@media (prefers-color-scheme:dark){:root{--bg:#131715;--fg:#e4e8e6;--mute:#9aa5a0;--line:#2a312e;--code:#1d2321;--accent:#5eead4;--get:#5eead4;--post:#93c5fd;--patch:#fcd34d;--put:#c4b5fd;--delete:#fca5a5;color-scheme:dark}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif}
.wrap{max-width:980px;margin:0 auto;padding:24px 16px 64px}h1{font-size:26px;margin:0 0 4px}h2{margin:40px 0 8px;padding-top:8px;border-top:1px solid var(--line);font-size:20px}
h3{font-size:16px;margin:0 0 6px;display:flex;gap:8px;align-items:center;flex-wrap:wrap}p{margin:6px 0;max-width:72ch}a{color:var(--accent)}
code{font:13px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;background:var(--code);padding:1px 4px;border-radius:4px;overflow-wrap:anywhere}
nav{display:flex;flex-wrap:wrap;gap:6px 14px;margin:16px 0;font-size:14px}.lead{color:var(--mute)}
.op,.schema{padding:14px 0;border-bottom:1px solid var(--line)}.sum{font-weight:600}.scope{font-weight:400;color:var(--mute);margin-left:6px}
.m{font:700 11px/1 ui-monospace,monospace;letter-spacing:.04em;padding:4px 6px;border-radius:4px;border:1px solid currentColor}
.m-get{color:var(--get)}.m-post{color:var(--post)}.m-patch{color:var(--patch)}.m-put{color:var(--put)}.m-delete{color:var(--delete)}
table{border-collapse:collapse;width:100%;font-size:14px;margin:8px 0;display:block;overflow-x:auto}td,th{text-align:left;padding:4px 10px 4px 0;vertical-align:top;border-bottom:1px solid var(--line)}th{color:var(--mute);font-weight:600}
</style></head><body><div class="wrap">
<h1>${esc(spec.info.title)} <span class="lead">v${esc(spec.info.version)}</span></h1>
<p class="lead">${esc(spec.info.description)}</p>
<p>Contract: <a href="/api/v1/openapi.json"><code>/api/v1/openapi.json</code></a> (OpenAPI ${esc(spec.openapi)}).
Authenticate with <code>Authorization: Bearer …</code>: a service token (<code>stsvc_…</code>) or an OAuth access token of a machine client
(<code>grant_type=client_credentials</code> at <code>/api/oidc/token</code>), with the scope each operation lists.
Errors are <code>application/problem+json</code>; collections come as <code>{ data, next_cursor }</code>; reads carry an <code>ETag</code>;
POST and PATCH take an <code>Idempotency-Key</code>; every answer says the rate limit in <code>RateLimit</code>.</p>
<nav>${nav}${events.length ? '<a href="#events">Webhook events</a>' : ''}<a href="#schemas">Schemas</a></nav>
${spec.tags.map((t) => `<h2 id="tag-${esc(t.name)}">${esc(t.name)}</h2><p class="lead">${esc(t.description)}</p>
${byTag.get(t.name).map(([p, m, op]) => operation(spec, p, m, op)).join('')}`).join('')}
${events.length ? `<h2 id="events">Webhook events</h2><p class="lead">What the console POSTs to a webhook's URL: a CloudEvent, signed with the headers
<code>webhook-id</code>, <code>webhook-timestamp</code> and <code>webhook-signature</code> (Standard Webhooks). Any 2xx takes it; anything else is tried again
for about a day; 410 turns the webhook off.</p>
${events.map(([type, item]) => event(spec, type, item.post)).join('')}` : ''}
<h2 id="schemas">Schemas</h2>
${Object.entries(spec.components.schemas).map(([n, s]) => schema(n, s)).join('')}
</div></body></html>`
}
