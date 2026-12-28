// Functional tests of a running installation, in the order an administrator
// would work: sign in, connect a provider, register a gateway, give an agent a
// key and use it through the gateway, revoke it, delegate to an auditor, and
// read the audit log. Every object it creates carries "e2e-<run>" in its name
// and is revoked or disabled at the end, even when a step fails.
//
// Environment (README.md): STRATUM_E2E_CONSOLE_URL, STRATUM_E2E_EMAIL,
// STRATUM_E2E_PASSWORD, STRATUM_E2E_TOTP_SECRET (the owner's second factor);
// optionally STRATUM_E2E_GATEWAY_URL, STRATUM_E2E_MODEL, STRATUM_E2E_TEAM,
// STRATUM_E2E_SYNC_TIMEOUT_S; STRATUM_E2E_WEBHOOK_RECEIVER=1 when the console
// can post to http://127.0.0.1 on this machine (run-local.sh).

import AxeBuilder from '@axe-core/playwright'
import { createHash, createHmac, randomBytes } from 'node:crypto'
import http from 'node:http'
import { test, expect } from '@playwright/test'

const env = (name, fallback) => {
  const v = process.env[name] ?? fallback
  if (v === undefined) throw new Error(`Set ${name} (see README.md)`)
  return v
}

const OWNER = {
  email: env('STRATUM_E2E_EMAIL'), password: env('STRATUM_E2E_PASSWORD'), totp: env('STRATUM_E2E_TOTP_SECRET', ''),
}
const GATEWAY = process.env.STRATUM_E2E_GATEWAY_URL?.replace(/\/+$/, '')
const MODEL = env('STRATUM_E2E_MODEL', 'ollama/mock-1')
const TEAM = env('STRATUM_E2E_TEAM', 'Engineering')
const SYNC_MS = Number(env('STRATUM_E2E_SYNC_TIMEOUT_S', '60')) * 1000
// How long a gateway may take to report a new MCP server's tools (its check, 30 s, and the listing).
const CATALOG_MS = 45_000
const RUN = `e2e-${Date.now().toString(36)}`

const created = { providerIds: [], gatewayIds: [], agentNames: [], userEmails: [], groupIds: [] }

test.describe.configure({ mode: 'serial' })

let page
const alerts = []

test.beforeAll(async ({ browser }) => {
  // A context of its own: axe-core opens a page in it to finish its run.
  page = await (await browser.newContext()).newPage()
  // Confirmations are accepted; alerts (the console's error popups) are
  // recorded and fail the step that raised them.
  page.on('dialog', async (d) => {
    if (d.type() === 'alert') alerts.push(d.message())
    await d.accept()
  })
})

test.afterEach(() => {
  const raised = alerts.splice(0)
  expect(raised, 'the console showed an error popup').toEqual([])
})

test.afterAll(async () => {
  await cleanup().catch((err) => console.warn(`cleanup: ${err.message}`))
  await page?.close()
})

// --- helpers -------------------------------------------------------------------

// TOTP (RFC 6238), as an authenticator app computes it.
const stepNow = () => Math.floor(Date.now() / 30_000)
function totpCode(secret, step) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  let bits = 0, value = 0
  const key = []
  for (const ch of secret.toUpperCase().replace(/[\s=]/g, '')) {
    value = (value << 5) | alphabet.indexOf(ch)
    bits += 5
    if (bits >= 8) { key.push((value >>> (bits - 8)) & 255); bits -= 8 }
  }
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(step))
  const mac = createHmac('sha1', Buffer.from(key)).update(counter).digest()
  const o = mac[mac.length - 1] & 15
  return String((mac.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, '0')
}
// The console accepts each code once, and the current step and the next
// one. The first code uses the next step (the installer may have just used
// the current one); later ones wait for their step when they have to.
const lastStep = new Map()
async function nextCode(secret) {
  const step = Math.max(stepNow() + 1, (lastStep.get(secret) ?? 0) + 1)
  while (stepNow() + 1 < step) await new Promise((r) => setTimeout(r, 1000))
  lastStep.set(secret, step)
  return totpCode(secret, step)
}

/**
 * Signs in. When the account asks for a second factor, answers with a code
 * from `secret` (the owner's by default), or stops there with stopAtCode.
 * `landing` is the page expected afterwards.
 */
async function signIn(email, password, { secret = email === OWNER.email ? OWNER.totp : '', landing = '/', stopAtCode = false } = {}) {
  await page.goto('/login')
  await page.locator('input[type=email]').fill(email)
  await page.locator('input[type=password]').fill(password)
  // The eye shows what was typed, and hides it again.
  const reveal = page.getByRole('button', { name: 'Mostrar lo escrito' })
  await reveal.click()
  await expect(page.locator('#password')).toHaveAttribute('type', 'text')
  await expect(page.locator('#password')).toHaveValue(password)
  await page.getByRole('button', { name: 'Ocultar lo escrito' }).click()
  await expect(page.locator('#password')).toHaveAttribute('type', 'password')
  await page.locator('button[type=submit]').click()
  const codeStep = page.getByRole('heading', { level: 1, name: 'Verificación en dos pasos' })
  await expect(codeStep.or(page.getByRole('navigation'))).toBeVisible({ timeout: 30_000 })
  if (await codeStep.isVisible()) {
    if (stopAtCode) return
    if (!secret) throw new Error(`${email} has a second factor: set STRATUM_E2E_TOTP_SECRET (see README.md)`)
    await page.getByLabel('Código').fill(await nextCode(secret))
    await page.getByRole('button', { name: 'Ingresar' }).click()
  }
  await page.waitForURL((u) => new URL(u).pathname === landing, { timeout: 30_000 })
}

async function signOut() {
  await page.getByRole('button', { name: 'Cerrar sesión' }).click()
  await page.waitForURL('**/login?signed_out=1')
}

// Ends the session from outside the console. With the console open it
// races the page: its next call gets a 401 and sends it to
// /login?reason=session_expired, which aborts the test's own page.goto
// (net::ERR_ABORTED, the SSO step's flake). So the page leaves first.
async function dropSession() {
  await page.goto('about:blank')
  await page.request.delete('/api/session')
}

const dialog = (name) => page.getByRole('dialog', { name })
const nav = () => page.getByRole('navigation')

/** POST to the gateway's chat endpoint with `key`; the HTTP status. */
async function callGateway(key, headers = {}) {
  const res = await fetch(`${GATEWAY}/v1/chat/completions`, {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ model: MODEL, max_tokens: 8, messages: [{ role: 'user', content: 'ping' }] }),
    signal: AbortSignal.timeout(30_000),
  })
  await res.arrayBuffer()
  return res.status
}

/** Polls `fn` until it returns `want`, for at most `ms`. */
async function eventually(fn, want, ms, what) {
  const deadline = Date.now() + ms
  let last
  while (Date.now() < deadline) {
    last = await fn().catch((err) => `error: ${err.message}`)
    if (last === want) return Date.now()
    await new Promise((r) => setTimeout(r, 2000))
  }
  throw new Error(`${what}: still ${last} after ${ms / 1000} s (wanted ${want})`)
}

async function api(method, path, data) {
  const res = await page.request.fetch(path, { method, data })
  return { status: res.status(), body: await res.json().catch(() => null) }
}

async function cleanup() {
  // Back to the owner, whatever the last step left signed in.
  await dropSession()
  await signIn(OWNER.email, OWNER.password)
  for (const id of created.providerIds) await api('DELETE', `/api/internal/providers?id=${id}`)
  for (const id of created.gatewayIds) await api('DELETE', `/api/internal/instances?id=${id}`)
  const agents = (await api('GET', '/api/agents')).body ?? []
  for (const a of agents.filter((a) => created.agentNames.includes(a.name))) {
    await api('POST', `/api/agents/${a.id}`, { action: 'remove-key' })
    await api('PATCH', `/api/agents/${a.id}`, { isActive: false, ...(a.gateway_group_id ? { gatewayGroupId: null } : {}) })
  }
  for (const id of created.groupIds) await api('DELETE', `/api/gateway-groups?id=${id}`)
  if (created.brand) await api('DELETE', '/api/brand')
  const users = (await api('GET', '/api/users')).body ?? []
  for (const u of users.filter((u) => created.userEmails.includes(u.email) && u.is_active)) {
    await api('PATCH', `/api/users/${u.id}`, { isActive: false })
  }
}

// --- sign-in -------------------------------------------------------------------

test('sign-in: a session the console no longer has goes back to sign-in', async () => {
  // A cookie from before the database was recreated (make demo-down, then
  // make demo), or from a session deleted on the server.
  const url = new URL('/', page.url() === 'about:blank' ? test.info().project.use.baseURL : page.url()).toString()
  await page.context().addCookies([{ name: 'stratum_session', value: 'a'.repeat(43), url }])
  await page.goto('/')
  await expect(page).toHaveURL(/\/login\?reason=session_expired$/)
  await expect(page.getByText('Tu sesión terminó')).toBeVisible()
  await page.context().clearCookies()
})

test('sign-in: a wrong password is refused without saying why', async () => {
  await page.goto('/')
  await expect(page).toHaveURL(/\/login$/)
  await page.locator('input[type=email]').fill(OWNER.email)
  await page.locator('input[type=password]').fill('not the password at all')
  await page.locator('button[type=submit]').click()
  await expect(page.getByText('Email o contraseña incorrectos')).toBeVisible()
})

test('sign-in: the owner gets in and sees every section', async () => {
  await signIn(OWNER.email, OWNER.password)
  for (const name of ['Inicio', 'Proveedores', 'Modelos', 'Gateways', 'Usuarios', 'Agentes', 'Políticas', 'Consumo', 'Auditoría']) {
    await expect(nav().getByRole('link', { name, exact: true })).toBeVisible()
  }
  const me = await api('GET', '/api/session')
  expect(me.body.user.role).toBe('owner')
})

test('security: the session cookie is HttpOnly; another site cannot use it', async () => {
  const cookie = (await page.context().cookies()).find((c) => c.name === 'stratum_session')
  expect(cookie?.httpOnly).toBe(true)
  if (new URL(page.url()).protocol === 'https:') expect(cookie.secure).toBe(true)
  const res = await page.request.post('/api/policies', {
    headers: { origin: 'https://evil.example' }, data: { name: `${RUN}-csrf` },
  })
  expect(res.status()).toBe(403)
})

// --- providers -------------------------------------------------------------------

test('providers: add a custom endpoint, disable it, revoke it', async () => {
  const name = `${RUN}`
  await page.goto('/providers')
  await page.getByRole('button', { name: 'Agregar proveedor' }).click()
  const d = dialog('Agregar proveedor')
  await d.getByLabel('Buscar proveedor').fill('custom')
  await d.getByRole('button', { name: /^Custom \(compatible con OpenAI\)/ }).click()
  await d.getByLabel('Nombre corto').fill(name)
  await d.getByLabel('URL base').fill('http://e2e.invalid:9')
  await d.getByRole('button', { name: 'Guardar' }).click()

  const row = page.locator('tr', { hasText: `custom-${name}` })
  await expect(row).toBeVisible()
  await expect(row).toContainText('Habilitado')
  const list = (await api('GET', '/api/internal/providers')).body.providers
  const pc = list.find((p) => p.provider === `custom-${name}`)
  created.providerIds.push(pc.id)
  expect(JSON.stringify(list)).not.toMatch(/api_key_encrypted/)

  await row.getByRole('button', { name: 'Deshabilitar' }).click()
  await expect(row).toContainText('Deshabilitado')
  await row.getByRole('button', { name: 'Revocar' }).click()
  await expect(row).toHaveCount(0)
})

test('providers: a preset needs its key and refuses plain http', async () => {
  await page.goto('/providers')
  await page.getByRole('button', { name: 'Agregar proveedor' }).click()
  const d = dialog('Agregar proveedor')
  await d.getByLabel('Buscar proveedor').fill('openai')
  await d.getByRole('button', { name: /^OpenAI\b/ }).click()
  await d.getByLabel('URL base').fill('http://proxy.example')
  await d.getByLabel('API key').fill('sk-e2e-not-a-real-key-000000')
  await d.getByRole('button', { name: /Guardar|Reemplazar/ }).click()
  await expect(d.getByText('La URL base tiene que ser https')).toBeVisible()
  await d.getByRole('button', { name: 'Cancelar' }).click()
})

test('providers: the catalog is searched and filtered; a catalog provider keeps its address', async () => {
  await page.goto('/providers')
  await page.getByRole('button', { name: 'Agregar proveedor' }).click()
  const d = dialog('Agregar proveedor')
  const list = d.getByRole('list', { name: 'Proveedores' })
  expect(await list.getByRole('listitem').count()).toBeGreaterThan(80)
  await d.getByRole('button', { name: /^Routers/ }).click()
  await expect(list.getByRole('button', { name: /^OpenRouter/ })).toBeVisible()
  await expect(list.getByRole('button', { name: /^Cerebras/ })).toHaveCount(0)
  await d.getByRole('button', { name: /^Todos/ }).click()
  await d.getByLabel('Con plan gratis').check()
  await expect(list.getByRole('button', { name: /^Anthropic/ })).toHaveCount(0)
  await d.getByLabel('Buscar proveedor').fill('cerebras')
  await list.getByRole('button', { name: /^Cerebras/ }).click()
  await expect(d.getByRole('link', { name: /Conseguir una API key de Cerebras/ })).toBeVisible()
  await d.getByLabel('API key').fill('csk-e2e-not-a-real-key-000000')
  await d.getByRole('button', { name: /Guardar|Reemplazar/ }).click()

  const row = page.locator('tr', { hasText: 'cerebras/' })
  await expect(row).toContainText('https://api.cerebras.ai/v1')
  const pc = (await api('GET', '/api/internal/providers')).body.providers.find((p) => p.provider === 'cerebras')
  created.providerIds.push(pc.id)
  await row.getByRole('button', { name: 'Revocar' }).click()
  await expect(row).toHaveCount(0)
})

// --- gateways ----------------------------------------------------------------------

test('gateways: register (token shown once), rotate the token, disable', async () => {
  const name = `${RUN}-gw`
  await page.goto('/gateways')
  await page.getByRole('button', { name: 'Registrar gateway' }).click()
  // The focus starts in the form; a click outside or Escape, with something
  // typed, loses nothing: only Cancelar or the action closes it.
  await expect(dialog('Registrar gateway').getByLabel('Nombre')).toBeFocused()
  await dialog('Registrar gateway').getByLabel('Nombre').fill(name)
  await page.mouse.click(5, 5)
  await page.keyboard.press('Escape')
  await expect(dialog('Registrar gateway').getByLabel('Nombre')).toHaveValue(name)
  await dialog('Registrar gateway').getByRole('button', { name: 'Registrar', exact: true }).click()

  const tokens = dialog(`Credenciales de ${name}`)
  const first = await tokens.getByTestId('sync-token').textContent()
  const id = await tokens.getByTestId('instance-id').textContent()
  created.gatewayIds.push(id)
  expect(first).toMatch(/^dp_sync_[0-9a-f]{64}$/)
  await tokens.getByRole('button', { name: 'Ya lo guardé' }).click()

  const row = page.locator('tr', { hasText: name })
  await expect(row).toContainText('Nunca se conectó')
  const listed = await api('GET', '/api/internal/instances')
  expect(JSON.stringify(listed.body)).not.toContain(first)

  await row.getByRole('button', { name: 'Rotar token' }).click()
  const second = await dialog(`Credenciales de ${name}`).getByTestId('sync-token').textContent()
  expect(second).toMatch(/^dp_sync_[0-9a-f]{64}$/)
  expect(second).not.toBe(first)
  await dialog(`Credenciales de ${name}`).getByRole('button', { name: 'Ya lo guardé' }).click()

  await row.getByRole('button', { name: 'Dar de baja' }).click()
  await expect(row).toContainText('Dado de baja')
})

test('gateways: the installation\'s own gateways are syncing', async () => {
  test.skip(!GATEWAY, 'no STRATUM_E2E_GATEWAY_URL')
  const { body } = await api('GET', '/api/internal/instances')
  const live = body.instances.filter((i) => i.status === 'online')
  expect(live.length, 'at least one gateway synced in the last 2 minutes').toBeGreaterThan(0)
  for (const gw of live) expect(gw.versions.length, `${gw.name} reports the version it runs`).toBeGreaterThan(0)
})

// --- models ----------------------------------------------------------------------

test('models: the catalog lists each model with its aliases and prices', async () => {
  await page.goto('/models')
  await expect(page.getByRole('heading', { level: 1, name: 'Modelos' })).toBeVisible()
  const haiku = page.locator('tr').filter({ hasText: 'claude-haiku-4-5-20251001' })
  await expect(haiku).toContainText('también claude-haiku-4-5')
  await page.getByRole('button', { name: 'openai', exact: true }).click()
  await expect(page.locator('tr').filter({ hasText: 'claude-haiku-4-5-20251001' })).toHaveCount(0)
})

test('models: the owner turns a model off for the organization, and on again', async () => {
  await page.goto('/models?provider=openai')
  const row = page.locator('tr').filter({ hasText: 'gpt-4o-mini' })
  const sw = row.getByRole('switch')
  await expect(sw).toHaveAttribute('aria-checked', 'true')
  await sw.click()
  await expect(sw).toHaveAttribute('aria-checked', 'false')
  await expect(row).toContainText('Nadie: está apagado')
  const model = ((await api('GET', '/api/models')).body ?? []).find((m) => m.provider === 'openai' && m.model_id === 'gpt-4o-mini')
  expect(model.enabled).toBe(false)
  await sw.click()
  await expect(sw).toHaveAttribute('aria-checked', 'true')
})

test('models: the owner says what kind a model is; the policy dialog shows one kind at a time', async () => {
  await page.goto('/models?provider=openai')
  const row = page.locator('tr').filter({ hasText: 'gpt-4o-mini' })
  const kind = row.getByRole('combobox', { name: 'Tipo de GPT-4o Mini' })
  await expect(kind).toHaveValue('') // automatic: chat, by its ID
  const kindOf = async () => ((await api('GET', '/api/models')).body ?? []).find((m) => m.provider === 'openai' && m.model_id === 'gpt-4o-mini')?.kind
  await kind.selectOption('embedding')
  await expect.poll(kindOf).toBe('embedding')

  await page.goto('/policy')
  await page.getByRole('button', { name: '+ Nueva política' }).click()
  const d = page.getByRole('dialog')
  await d.getByText('Solo los elegidos').click()
  const kinds = d.getByRole('group', { name: 'Tipo de modelo' })
  await expect(kinds.getByRole('button', { name: 'Chat' })).toHaveAttribute('aria-pressed', 'true')
  await expect(d.getByText('GPT-4o Mini', { exact: true })).toHaveCount(0) // not a chat model now
  await kinds.getByRole('button', { name: 'Embeddings' }).click()
  await d.getByText('GPT-4o Mini', { exact: true }).click()
  await expect(kinds.getByRole('button', { name: 'Embeddings · 1' })).toBeVisible() // how many of that kind are chosen
  await d.getByRole('button', { name: 'Cancelar' }).click()

  await page.goto('/models?provider=openai')
  await row.getByRole('combobox', { name: 'Tipo de GPT-4o Mini' }).selectOption('')
  await expect.poll(kindOf).toBe('chat')
})

// --- agents and the gateway ---------------------------------------------------------

test('agents: a new key works through the gateway, and stops working when revoked', async () => {
  test.skip(!GATEWAY, 'no STRATUM_E2E_GATEWAY_URL')
  const name = `${RUN}-agent`
  created.agentNames.push(name)
  await page.goto('/agents')
  await page.getByRole('button', { name: '+ Nuevo agente' }).click()
  const d = dialog('Nuevo agente')
  await d.getByLabel('Nombre').fill(name)
  // Options read "<team> · <policy>".
  const team = d.getByLabel('Equipo')
  await team.selectOption(await team.locator('option', { hasText: TEAM }).first().getAttribute('value'))
  await d.getByRole('button', { name: 'Crear agente' }).click()

  const reveal = dialog('Key del agente generada')
  const key = (await reveal.getByTestId('revealed-key').textContent()).trim()
  expect(key).toMatch(/^aig_agt_[0-9a-f]{48}$/)
  await reveal.getByRole('button', { name: /cerrar/ }).click()

  expect(await callGateway(`${key}x`), 'an unknown key').toBe(401)
  const t0 = Date.now()
  await eventually(() => callGateway(key), 200, SYNC_MS, 'the new key through the gateway')
  console.log(`  key accepted ${((Date.now() - t0) / 1000).toFixed(1)} s after creation`)

  // The gateway reports the request to the control plane (ADR-0009) and the
  // console counts it for the agent.
  const t2 = Date.now()
  await eventually(async () => {
    const agent = ((await api('GET', '/api/agents')).body ?? []).find((a) => a.name === name)
    return Number(agent?.requests_month ?? 0) > 0 ? 'counted' : 'not yet'
  }, 'counted', SYNC_MS, "the agent's request in the console's usage")
  console.log(`  usage reported ${((Date.now() - t2) / 1000).toFixed(1)} s after the request`)

  // The agent's consumption, from its row: the request is there.
  await page.reload()
  const row = page.getByTestId('agent-row').filter({ hasText: name })
  await row.getByRole('link', { name: 'Ver consumo' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Consumo' })).toBeVisible()
  await expect(page.getByText(`Agente: ${name}`)).toBeVisible()
  await expect(page.locator('table tbody tr').first()).toBeVisible()
  await page.goto('/agents')

  await row.getByRole('button', { name: 'Revocar key' }).click()
  const t1 = Date.now()
  await eventually(() => callGateway(key), 401, SYNC_MS, 'the revoked key through the gateway')
  console.log(`  key refused ${((Date.now() - t1) / 1000).toFixed(1)} s after revocation`)

  // Deactivated, it leaves the list until asked for: hundreds of them (the
  // agents of deleted automations) would bury the active ones.
  await row.getByRole('button', { name: 'Desactivar' }).click()
  await expect(row).toHaveCount(0)
  await page.getByTestId('agents-show-inactive').check()
  await expect(row).toContainText('desactivado')
})

test('usage: more than five groups stack the rest as "Otros", in the chart and the table', async () => {
  // Seven models over two days: the five with the most get a color each,
  // the other two go together. A local named like the color of "Otros"
  // broke the page once (it only shows with more than five groups).
  const day = new Date().toISOString().slice(0, 10)
  const zero = { requests: 0, errors: 0, blocked: 0, tokens_in: 0, tokens_out: 0, cost: 0, unpriced: 0,
    impact: { gwp_g: null, energy_wh: null, water_ml: null, missing: 0 }, p50_ms: null, p95_ms: null }
  const rows = Array.from({ length: 7 }, (_, i) => ({ ...zero, key: `mock/model-${i + 1}`, label: `mock/model-${i + 1}`,
    requests: 70 - i * 10, tokens_in: 1000, tokens_out: 500, cost: 0.7 - i * 0.1, last_at: new Date().toISOString() }))
  const body = {
    totals: { ...zero, requests: 280, tokens_in: 7000, tokens_out: 3500, cost: 2.8 },
    rows,
    days: rows.map(r => ({ ...r, day })),
  }
  await page.route('**/api/consumption?*', route => route.fulfill({ json: body }))
  try {
    await page.goto('/usage?by=model')
    await expect(page.getByRole('heading', { level: 1, name: 'Consumo' })).toBeVisible()
    await expect(page.getByRole('list', { name: 'Referencias' }).getByRole('listitem')).toHaveCount(6)
    await expect(page.getByRole('list', { name: 'Referencias' })).toContainText('Otros')
    await expect(page.getByRole('button', { name: 'mock/model-7' })).toBeVisible()
  } finally {
    await page.unroute('**/api/consumption?*')
  }
})

test('usage: what the prompt cache saved, per policy, and a negative net in amber (migration 082)', async () => {
  // The real tab by policy, then an answer with cache figures: the mock
  // provider reports no cached tokens.
  await page.goto('/usage?by=policy')
  await expect(page.getByRole('button', { name: 'Políticas', pressed: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Por política' })).toBeVisible()
  const zero = { requests: 0, errors: 0, blocked: 0, tokens_in: 0, tokens_out: 0, cost: 0, unpriced: 0,
    impact: { gwp_g: null, energy_wh: null, water_ml: null, missing: 0 }, p50_ms: null, p95_ms: null }
  const cache = (saved, extra) => ({ read_tokens: saved ? 50000 : 0, write_tokens: extra ? 90000 : 0, saved, extra, net: saved - extra })
  const rows = [
    { ...zero, key: '11111111-1111-4111-8111-111111111111', label: 'Política viva', requests: 2, cost: 0.02, cache: cache(0.3, 0.05) },
    { ...zero, key: '22222222-2222-4222-8222-222222222222', label: 'Política borrada', requests: 1, cost: 0.01, cache: cache(0, 0.2) },
  ]
  await page.route('**/api/consumption?*', route => route.fulfill({ json: { by: 'policy', totals: { ...zero, requests: 3, cost: 0.03, cache: cache(0.3, 0.25) }, rows, days: [] } }))
  try {
    await page.reload()
    await expect(page.getByText('Ahorro por caché', { exact: true })).toBeVisible()
    await expect(page.getByText(/US\$ 0[,.]30 ahorrados al leer/)).toBeVisible()
    const nets = page.getByTestId('usage-cache-net')
    await expect(nets.nth(0)).toHaveText(/US\$ 0[,.]25/)
    await expect(nets.nth(1)).toHaveText(/− US\$ 0[,.]20/)
    await expect(nets.nth(1)).toHaveClass(/text-warn/)
  } finally {
    await page.unroute('**/api/consumption?*')
  }
})

test('usage: by gateway group, General for gateways without one (ADR-0030)', async () => {
  await page.goto('/usage?by=gateway_group')
  await expect(page.getByRole('button', { name: 'Grupos de gateways', pressed: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Por grupo de gateways' })).toBeVisible()
  // The e2e gateway is in General and has served requests by now.
  await expect(page.getByRole('row').filter({ hasText: 'General' }).first()).toBeVisible()
})

test('alerts: provider signals, for the whole organization, with no team (migration 083)', async () => {
  const dest = `${RUN}-ops@example.com`
  await page.goto('/alerts')
  await page.getByRole('button', { name: /Nueva alerta/ }).click()
  const d = dialog('Nueva alerta')
  await d.getByTestId('alert-type').selectOption('provider_signal')
  await expect(d.getByText('Toda la organización')).toBeVisible()
  await d.getByPlaceholder('finanzas@empresa.com').fill(dest)
  await expect(d.getByTestId('alert-preview')).toContainText('fuente externa')
  await d.getByRole('button', { name: 'Crear alerta' }).click()
  const row = page.getByRole('row').filter({ hasText: dest })
  await expect(row).toContainText('Toda la organización')
  await expect(row).toContainText('Señal de proveedor')
  const made = ((await api('GET', '/api/alerts')).body ?? []).find((a) => a.destination === dest)
  expect([made.team_id, made.alert_type]).toEqual([null, 'provider_signal'])
  expect((await api('DELETE', `/api/alerts/${made.id}`)).status).toBe(200)
})

test('gateway groups: an agent in another group is refused by the gateways of General (ADR-0030)', async () => {
  test.skip(!GATEWAY, 'no STRATUM_E2E_GATEWAY_URL')
  const groupName = `${RUN}-criticas`
  await page.goto('/gateways')
  await page.getByTestId('group-new').click()
  const g = dialog('Nuevo grupo de gateways')
  await g.getByTestId('group-name').fill(groupName)
  await g.getByTestId('group-description').fill('Datos de clientes')
  await g.getByTestId('group-save').click()
  await expect(page.getByTestId('gateway-group').filter({ hasText: groupName })).toBeVisible()
  const group = ((await api('GET', '/api/gateway-groups')).body?.groups ?? []).find((x) => x.name === groupName)
  created.groupIds.push(group.id)

  // An agent made in General: its key works through the installation's
  // gateway, which is in General.
  const name = `${RUN}-grouped`
  created.agentNames.push(name)
  const team = ((await api('GET', '/api/teams')).body ?? []).find((t) => t.name === TEAM)
  const made = await api('POST', '/api/agents', { name, teamId: team.id })
  expect(made.status).toBe(201)
  const key = made.body.apiKey
  await eventually(() => callGateway(key), 200, SYNC_MS, 'the agent through a gateway of General')

  // Moved to the group in its dialog: General's gateways drop its key.
  await page.goto('/agents')
  const row = page.getByTestId('agent-row').filter({ hasText: name })
  await row.getByRole('button', { name: 'Editar' }).click()
  const e = dialog('Editar agente')
  await e.getByTestId('agent-gateway-group').selectOption(group.id)
  await e.getByRole('button', { name: 'Guardar cambios' }).click()
  await expect(row.getByTestId('agent-group')).toContainText(groupName)
  await eventually(() => callGateway(key), 401, SYNC_MS, 'the agent of another group through a gateway of General')

  // Back in General, it works again.
  expect((await api('PATCH', `/api/agents/${made.body.agent.id}`, { gatewayGroupId: null })).status).toBe(200)
  await eventually(() => callGateway(key), 200, SYNC_MS, 'the agent back in General')
})

test('routes: an agent on a route answers through its next model while the first provider is down', async () => {
  test.skip(!GATEWAY, 'no STRATUM_E2E_GATEWAY_URL')
  // A provider nobody answers at.
  const dead = `custom-${RUN}-down`
  expect((await api('POST', '/api/internal/providers', { provider: dead, base_url: 'http://127.0.0.1:9', api_key: 'x' })).status).toBeLessThan(300)
  created.providerIds.push(((await api('GET', '/api/internal/providers')).body.providers ?? []).find((p) => p.provider === dead).id)

  // The route, in Modelos: first the dead provider, then the mock.
  const route = `${RUN}-ruta`
  await page.goto('/models')
  const section = page.getByTestId('aliases')
  await section.getByRole('button', { name: 'Nueva ruta' }).click()
  const d = dialog('Nueva ruta')
  await d.getByLabel('Nombre').fill(route)
  // One with the button, the other with Enter.
  await d.getByLabel('Otro modelo').fill(`${dead}/nada`)
  await d.getByRole('button', { name: 'Agregar este' }).click()
  await d.getByLabel('Otro modelo').fill(MODEL)
  await d.getByLabel('Otro modelo').press('Enter')
  await expect(d.getByRole('list', { name: 'Modelos de la ruta' }).getByRole('listitem')).toHaveCount(2)
  // Something typed and not added is not dropped without a word.
  await d.getByLabel('Otro modelo').fill('groq/olvidado')
  await d.getByRole('button', { name: 'Guardar' }).click()
  await expect(d.getByText('Agrega groq/olvidado con "Agregar este", o bórralo, antes de guardar.')).toBeVisible()
  await d.getByLabel('Otro modelo').fill('')
  await d.getByRole('button', { name: 'Guardar' }).click()
  const row = section.getByTestId('alias').filter({ hasText: `stratum/${route}` })
  await expect(row).toContainText(`${dead}/nada`)
  await expect(row).toContainText(MODEL)

  // An agent whose fixed model is the route.
  const name = `${RUN}-routed`
  created.agentNames.push(name)
  await page.goto('/agents')
  await page.getByRole('button', { name: '+ Nuevo agente' }).click()
  const a = dialog('Nuevo agente')
  await a.getByLabel('Nombre').fill(name)
  const team = a.getByLabel('Equipo')
  await team.selectOption(await team.locator('option', { hasText: TEAM }).first().getAttribute('value'))
  await a.getByLabel('Modelo fijo').selectOption(`stratum/${route}`)
  await a.getByRole('button', { name: 'Crear agente' }).click()
  const reveal = dialog('Key del agente generada')
  const key = (await reveal.getByTestId('revealed-key').textContent()).trim()
  await reveal.getByRole('button', { name: /cerrar/ }).click()

  // Through the gateway: the dead provider fails before anything reaches the
  // client, and the mock answers.
  let routedTo = ''
  await eventually(async () => {
    const res = await fetch(`${GATEWAY}/v1/chat/completions`, {
      method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'cualquiera', max_tokens: 8, messages: [{ role: 'user', content: 'ping' }] }),
      signal: AbortSignal.timeout(30_000),
    })
    await res.arrayBuffer()
    routedTo = res.headers.get('x-stratum-routed-to') ?? ''
    return res.status
  }, 200, SYNC_MS, 'the agent on the route through the gateway')
  expect(routedTo).toBe(MODEL)

  // While the agent uses it, the route cannot be deleted.
  await page.goto('/models')
  await page.getByTestId('aliases').getByRole('button', { name: `Borrar stratum/${route}` }).click()
  await expect(page.getByTestId('aliases').getByRole('alert')).toContainText(name)
  const agent = ((await api('GET', '/api/agents')).body ?? []).find((x) => x.name === name)
  expect((await api('PATCH', `/api/agents/${agent.id}`, { defaultProvider: null, defaultModel: null })).status).toBe(200)
  expect((await api('DELETE', `/api/model-aliases/${route}`)).status).toBe(200)
})

test('routes: one model through two configurations of its provider; the route-only one never answers by name (migration 077)', async () => {
  test.skip(!GATEWAY, 'no STRATUM_E2E_GATEWAY_URL')
  const [provider, model] = MODEL.split(/\/(.*)/s)
  const main = (await api('GET', '/api/internal/providers')).body.providers.find((p) => p.provider === provider && p.enabled && !p.routes_only)

  // In Proveedores: another configuration of the same provider, only for
  // routes, at an address nobody answers at.
  const label = `${RUN} solo rutas`
  await page.goto('/providers')
  await page.getByRole('button', { name: 'Agregar proveedor' }).click()
  const d = dialog('Agregar proveedor')
  await d.getByLabel('Buscar proveedor').fill(provider)
  await d.getByRole('button').filter({ has: page.getByText(main.provider_label, { exact: true }) }).click()
  await d.getByLabel('Nombre visible').fill(label)
  await d.getByLabel(/^URL base/).fill('http://127.0.0.1:9')
  await d.getByTestId('provider-add-routes-only').check()
  await d.getByRole('button', { name: 'Guardar' }).click()
  const row = page.locator('tr').filter({ hasText: label })
  await expect(row.getByTestId('provider-routes-only-badge')).toBeVisible()
  const extra = (await api('GET', '/api/internal/providers')).body.providers.find((p) => p.display_name === label)
  created.providerIds.push(extra.id)
  expect(extra.routes_only).toBe(true)

  // In Modelos → Rutas: the same model twice, first through the new
  // configuration, then through the one of the gateway's group.
  const route = `${RUN}-dos`
  await page.goto('/models')
  const section = page.getByTestId('aliases')
  await section.getByRole('button', { name: 'Nueva ruta' }).click()
  const r = dialog('Nueva ruta')
  await r.getByLabel('Nombre').fill(route)
  for (let i = 0; i < 2; i++) {
    await r.getByLabel('Otro modelo').fill(MODEL)
    await r.getByLabel('Otro modelo').press('Enter')
  }
  await r.getByLabel(`Configuración de ${MODEL}`).first().selectOption(extra.id)
  await r.getByLabel(`Configuración de ${MODEL}`).nth(1).selectOption('')
  await r.getByRole('button', { name: 'Guardar' }).click()
  const listed = section.getByTestId('alias').filter({ hasText: `stratum/${route}` })
  await expect(listed).toContainText(label)
  const saved = ((await api('GET', '/api/model-aliases')).body.aliases ?? []).find((a) => a.name === route)
  expect(saved.targets).toEqual([{ provider, model, config: extra.id }, { provider, model }])

  const key = (await api('POST', '/api/agents', { name: `${RUN}-dos`, teamId: ((await api('GET', '/api/teams')).body ?? []).find((t) => t.name === TEAM).id })).body.apiKey
  created.agentNames.push(`${RUN}-dos`)
  try {
    // Through the gateway: the route-only configuration fails before
    // anything reaches the client; the provider's own answers.
    let routedTo = ''
    await eventually(async () => {
      const res = await fetch(`${GATEWAY}/v1/chat/completions`, {
        method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        body: JSON.stringify({ model: `stratum/${route}`, max_tokens: 8, messages: [{ role: 'user', content: 'ping' }] }),
        signal: AbortSignal.timeout(30_000),
      })
      await res.arrayBuffer()
      routedTo = res.headers.get('x-stratum-routed-to') ?? ''
      return res.status
    }, 200, SYNC_MS, 'the route through two configurations')
    expect(routedTo).toBe(MODEL)
    // By name, the provider never goes to the route-only configuration.
    const byName = await fetch(`${GATEWAY}/v1/chat/completions`, {
      method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: MODEL, max_tokens: 8, messages: [{ role: 'user', content: 'ping' }] }),
      signal: AbortSignal.timeout(30_000),
    })
    expect(byName.status).toBe(200)
    // Requests says which configuration answered.
    await eventually(async () => {
      const rows = ((await api('GET', '/api/logs?limit=50')).body ?? []).filter((x) => x.agent_name === `${RUN}-dos` && x.status_code === 200)
      return rows.length >= 2 && rows.every((x) => x.provider_config_id === main.id && x.provider_config_name === main.display_name)
    }, true, SYNC_MS, 'Requests names the configuration')

    // A configuration a route names is not deleted under it.
    expect((await api('DELETE', `/api/internal/providers?id=${extra.id}`)).status).toBe(409)
  } finally {
    expect((await api('DELETE', `/api/model-aliases/${route}`)).status).toBe(200)
  }
})

test('providers: Claude on Vertex AI with no key, the gateway on its Google Cloud account; a route from Anthropic to it (ADR-0032)', async () => {
  test.skip(!GATEWAY, 'no STRATUM_E2E_GATEWAY_URL')
  // In Proveedores: project and location, no key (the gateway's token
  // comes from the metadata server, the mock here), the mock's address.
  const label = `${RUN} Vertex`
  await page.goto('/providers')
  await page.getByRole('button', { name: 'Agregar proveedor' }).click()
  const d = dialog('Agregar proveedor')
  await d.getByLabel('Buscar proveedor').fill('vertex')
  await d.getByRole('button').filter({ has: page.getByText('Claude en Google Cloud (Vertex AI)', { exact: true }) }).click()
  await d.getByLabel('Nombre visible').fill(label)
  await d.getByTestId('provider-gcp-project').fill('stratum-e2e')
  await d.getByTestId('provider-gcp-location').fill('us-east5')
  await expect(d.getByTestId('provider-gcp-key')).toBeVisible()
  await d.getByLabel(/^URL base/).fill('http://127.0.0.1:8080')
  await d.getByRole('button', { name: 'Guardar' }).click()
  await expect(page.locator('tr').filter({ hasText: label })).toBeVisible()
  const vx = (await api('GET', '/api/internal/providers')).body.providers.find((p) => p.display_name === label)
  created.providerIds.push(vx.id)
  expect(vx.extra_config).toEqual({ project_id: 'stratum-e2e', location: 'us-east5' })
  expect(vx.api_key_hint).toBeNull()

  const route = `${RUN}-claude`
  const made = await api('POST', '/api/model-aliases', { name: route, targets: [
    { provider: 'anthropic', model: 'claude-opus-5-6' }, { provider: 'vertex', model: 'claude-opus-5-6' }] })
  const key = (await api('POST', '/api/agents', { name: `${RUN}-claude`, teamId: ((await api('GET', '/api/teams')).body ?? []).find((t) => t.name === TEAM).id })).body.apiKey
  created.agentNames.push(`${RUN}-claude`)
  const messages = (model, extra = {}) => fetch(`${GATEWAY}/v1/messages`, {
    method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model, max_tokens: 16, messages: [{ role: 'user', content: 'hola' }], ...extra }),
    signal: AbortSignal.timeout(30_000),
  })
  try {
    // Straight to Vertex AI, then streamed.
    await eventually(async () => (await messages('vertex/claude-opus-5-6')).status, 200, SYNC_MS, 'Claude on Vertex AI')
    const streamed = await messages('vertex/claude-opus-5-6', { stream: true })
    expect(streamed.status).toBe(200)
    expect(await streamed.text()).toContain('message_stop')
    // OpenAI's format: not to Vertex AI.
    const chat = await fetch(`${GATEWAY}/v1/chat/completions`, {
      method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'vertex/claude-opus-5-6', messages: [{ role: 'user', content: 'hola' }] }),
    })
    expect(chat.status).toBe(400)
    expect((await chat.json()).error?.code ?? '').toBe('provider_format_mismatch')
    // A route whose first model's provider (Anthropic) this organization
    // has no key for: Claude on Vertex AI answers.
    if (made.status === 201) {
      const res = await messages(`stratum/${route}`)
      expect(res.status).toBe(200)
      expect(res.headers.get('x-stratum-routed-to')).toBe('vertex/claude-opus-5-6')
    } else {
      expect(made.status).toBe(400) // no Anthropic configured here: a route to it is refused
    }
    // Requests: the provider and the configuration that answered.
    await eventually(async () => {
      const rows = ((await api('GET', '/api/logs?limit=50')).body ?? []).filter((x) => x.agent_name === `${RUN}-claude` && x.status_code === 200)
      return rows.length >= 2 && rows.every((x) => x.provider === 'vertex' && x.provider_config_id === vx.id && x.tokens_input === 12)
    }, true, SYNC_MS, 'Requests shows Claude on Vertex AI')
  } finally {
    if (made.status === 201) expect((await api('DELETE', `/api/model-aliases/${route}`)).status).toBe(200)
  }
})

test('providers: Claude in Amazon Bedrock with an IAM access key, signed by the gateway (ADR-0035)', async () => {
  test.skip(!GATEWAY, 'no STRATUM_E2E_GATEWAY_URL')
  // In Proveedores: the region and an access key as JSON (the mock checks
  // the SigV4 signature's shape and the body's hash), the mock's address.
  const label = `${RUN} Bedrock`
  await page.goto('/providers')
  await page.getByRole('button', { name: 'Agregar proveedor' }).click()
  const d = dialog('Agregar proveedor')
  await d.getByLabel('Buscar proveedor').fill('bedrock')
  await d.getByRole('button').filter({ has: page.getByText('Claude en Amazon Bedrock', { exact: true }) }).click()
  await d.getByLabel('Nombre visible').fill(label)
  await d.getByTestId('provider-aws-region').fill('eu-west-1')
  await d.getByTestId('provider-aws-key').fill('{"access_key_id": "AKIAE2EEXAMPLE000000", "secret_access_key": "e2e/secret+EXAMPLE"}')
  await d.getByLabel(/^URL base/).fill('http://127.0.0.1:8080/anthropic')
  await d.getByRole('button', { name: 'Guardar' }).click()
  await expect(page.locator('tr').filter({ hasText: label })).toBeVisible()
  const br = (await api('GET', '/api/internal/providers')).body.providers.find((p) => p.display_name === label)
  created.providerIds.push(br.id)
  expect(br.extra_config).toEqual({ region: 'eu-west-1' })
  expect(br.api_key_hint).toBe('AKIAE2EEXAMPLE000000')

  const agent = `${RUN}-bedrock`
  const key = (await api('POST', '/api/agents', { name: agent, teamId: ((await api('GET', '/api/teams')).body ?? []).find((t) => t.name === TEAM).id })).body.apiKey
  created.agentNames.push(agent)
  const messages = (extra = {}) => fetch(`${GATEWAY}/v1/messages`, {
    method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model: 'bedrock/anthropic.claude-opus-5-5', max_tokens: 16, messages: [{ role: 'user', content: 'hola' }], ...extra }),
    signal: AbortSignal.timeout(30_000),
  })
  await eventually(async () => (await messages()).status, 200, SYNC_MS, 'Claude in Amazon Bedrock')
  const streamed = await messages({ stream: true })
  expect(streamed.status).toBe(200)
  expect(await streamed.text()).toContain('Hola')
  await eventually(async () => {
    const rows = ((await api('GET', '/api/logs?limit=50')).body ?? []).filter((x) => x.agent_name === agent && x.status_code === 200)
    return rows.length >= 2 && rows.every((x) => x.provider === 'bedrock' && x.provider_config_id === br.id && x.tokens_input === 12)
  }, true, SYNC_MS, 'Requests shows Claude in Amazon Bedrock')
})

test('providers: a signal takes a configuration out of the routes until it ends, and Requests says so (ADR-0033)', async () => {
  test.skip(!GATEWAY, 'no STRATUM_E2E_GATEWAY_URL')
  const [provider, model] = MODEL.split(/\/(.*)/s)
  const main = (await api('GET', '/api/internal/providers')).body.providers.find((p) => p.provider === provider && p.enabled && !p.routes_only)
  // A second configuration of the same provider, only for routes, at the mock too.
  const add = await api('POST', '/api/internal/providers', { provider, display_name: `${RUN} respaldo`, base_url: main.base_url, api_key: 'mock', add: true, routes_only: true })
  expect(add.status).toBe(201)
  created.providerIds.push(add.body.id)
  const route = `${RUN}-senal`
  expect((await api('POST', '/api/model-aliases', { name: route, targets: [{ provider, model, config: main.id }, { provider, model, config: add.body.id }] })).status).toBe(201)
  const key = (await api('POST', '/api/agents', { name: `${RUN}-senal`, teamId: ((await api('GET', '/api/teams')).body ?? []).find((t) => t.name === TEAM).id })).body.apiKey
  created.agentNames.push(`${RUN}-senal`)
  const ask = async () => {
    const res = await fetch(`${GATEWAY}/v1/chat/completions`, {
      method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: `stratum/${route}`, max_tokens: 8, messages: [{ role: 'user', content: 'ping' }] }),
      signal: AbortSignal.timeout(30_000),
    })
    await res.arrayBuffer()
    return res.status
  }
  const lastConfig = async () => {
    const rows = ((await api('GET', '/api/logs?limit=20')).body ?? []).filter((x) => x.agent_name === `${RUN}-senal` && x.status_code === 200)
    return rows[0] ? `${rows[0].provider_config_id}|${(rows[0].labels ?? []).includes('routed_signal')}` : ''
  }
  try {
    await eventually(ask, 200, SYNC_MS, 'the route answers')
    await eventually(lastConfig, `${main.id}|false`, SYNC_MS, 'the first configuration answers')

    // In Proveedores: "Fuera de las rutas" for the first, with a reason.
    await page.goto('/providers')
    await page.getByRole('button', { name: `Señal para ${main.display_name}` }).click()
    const d = dialog(`Señal para ${main.display_name}`)
    await d.getByTestId('signal-out').check()
    await d.getByTestId('signal-reason').fill('Incidente del proveedor (e2e)')
    await d.getByRole('button', { name: 'Guardar y publicar a gateways' }).click()
    const shown = page.getByTestId('provider-signal').filter({ hasText: main.display_name })
    await expect(shown).toContainText('Fuera de las rutas')
    await expect(shown).toContainText('Incidente del proveedor (e2e)')

    // At the next sync the route goes to the second, labelled.
    await eventually(async () => { await ask(); return lastConfig() }, `${add.body.id}|true`, SYNC_MS, 'the signal moves the route')

    // Ended from the console: back to the first.
    await shown.getByRole('button', { name: 'Terminar' }).click()
    await expect(page.getByTestId('provider-signal').filter({ hasText: main.display_name })).toHaveCount(0)
    await eventually(async () => { await ask(); return lastConfig() }, `${main.id}|false`, SYNC_MS, 'the route goes back to its order')

    // The gateways' own signal by latency: on by default, off and on again.
    const latency = page.getByTestId('latency-signals')
    await expect(latency).toBeChecked()
    await latency.uncheck()
    await expect(latency).not.toBeChecked()
    expect((await api('GET', '/api/provider-signals')).body.latency_signals).toBe(false)
    await latency.check()
    await expect(latency).toBeChecked()
  } finally {
    expect((await api('DELETE', `/api/model-aliases/${route}`)).status).toBe(200)
  }
})

test('providers: an outside source takes a configuration out of the routes at once, without the console, and Proveedores shows it (ADR-0033)', async () => {
  test.skip(!GATEWAY, 'no STRATUM_E2E_GATEWAY_URL')
  const MOCK = env('STRATUM_E2E_MOCK_URL', 'http://127.0.0.1:8080')
  const answer = (body) => fetch(`${MOCK}/signal-source/answer`, { method: 'PUT', body: JSON.stringify(body) })
  const [provider, model] = MODEL.split(/\/(.*)/s)
  const main = (await api('GET', '/api/internal/providers')).body.providers.find((p) => p.provider === provider && p.enabled && !p.routes_only)
  const add = await api('POST', '/api/internal/providers', { provider, display_name: `${RUN} externa`, base_url: main.base_url, api_key: 'mock', add: true, routes_only: true })
  expect(add.status).toBe(201)
  created.providerIds.push(add.body.id)
  const route = `${RUN}-externa`
  expect((await api('POST', '/api/model-aliases', { name: route, targets: [{ provider, model, config: main.id }, { provider, model, config: add.body.id }] })).status).toBe(201)
  const key = (await api('POST', '/api/agents', { name: `${RUN}-externa`, teamId: ((await api('GET', '/api/teams')).body ?? []).find((t) => t.name === TEAM).id })).body.apiKey
  created.agentNames.push(`${RUN}-externa`)
  const routedTo = async () => {
    const res = await fetch(`${GATEWAY}/v1/chat/completions`, {
      method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: `stratum/${route}`, max_tokens: 8, messages: [{ role: 'user', content: 'ping' }] }),
      signal: AbortSignal.timeout(30_000),
    })
    await res.arrayBuffer()
    return res.status
  }
  const lastConfig = async () => {
    const rows = ((await api('GET', '/api/logs?limit=20')).body ?? []).filter((x) => x.agent_name === `${RUN}-externa` && x.status_code === 200)
    return rows[0] ? `${rows[0].provider_config_id}|${(rows[0].labels ?? []).includes('routed_signal')}` : ''
  }
  try {
    await eventually(routedTo, 200, SYNC_MS, 'the route answers')
    await eventually(lastConfig, `${main.id}|false`, SYNC_MS, 'the first configuration answers')
    // The source says the first is out: within a poll (1 s here), not a sync.
    const out = { signals: [{ id: 'e2e-1', config: main.id, state: 'out', ttl_s: 600, reason: 'predicted SLA breach (e2e)' }] }
    const set = await answer(out)
    expect(set.status).toBe(204)
    await eventually(async () => { await routedTo(); return lastConfig() }, `${add.body.id}|true`, 10_000, 'the outside source moves the route')
    // The gateway polled with its token.
    expect((await answer(out)).headers.get('x-last-authorization')).toBe('Bearer e2e-signals')
    // Reported at the next sync, Proveedores shows it with the replica.
    await eventually(async () => ((await api('GET', '/api/provider-signals')).body.signals ?? [])
      .some((s) => s.source === 'external' && s.active && s.provider_config_id === main.id), true, SYNC_MS * 2, 'the console has it on record')
    await page.goto('/providers')
    await expect(page.getByTestId('provider-signal').filter({ hasText: 'predicted SLA breach (e2e)' }).first()).toContainText('fuente externa')
    // The source clears it: back to the route's order.
    await answer({ signals: [] })
    await eventually(async () => { await routedTo(); return lastConfig() }, `${main.id}|false`, 10_000, 'the route goes back to its order')
    // And the console's record ends it at the next sync that no longer has it.
    await eventually(async () => ((await api('GET', '/api/provider-signals')).body.signals ?? [])
      .some((s) => s.source === 'external' && s.active), false, SYNC_MS * 2, 'the record ends it')
  } finally {
    await answer({ signals: [] })
    expect((await api('DELETE', `/api/model-aliases/${route}`)).status).toBe(200)
  }
})

test('policies: a default model, which gateways mark and send model-less requests to (H-09)', async () => {
  test.skip(!GATEWAY, 'no STRATUM_E2E_GATEWAY_URL')
  const route = `${RUN}-chat`
  const [provider, ...rest] = MODEL.split('/')
  expect((await api('POST', '/api/model-aliases', { name: route, targets: [{ provider, model: rest.join('/') }] })).status).toBe(201)
  const team = ((await api('GET', '/api/teams')).body ?? []).find((t) => t.name === TEAM)

  // In the policy dialog: the route, offered with its fallback.
  await page.goto('/policy')
  const card = page.locator('div.bg-card').filter({ has: page.getByText(team.policy_name, { exact: true }) }).first()
  await card.getByRole('button', { name: 'Editar' }).click()
  const d = dialog('Editar política')
  await d.getByLabel('Modelo predeterminado').selectOption(`stratum/${route}`)
  await d.getByRole('button', { name: 'Guardar cambios' }).click()
  await expect(card.getByTestId('default-model')).toContainText(`stratum/${route}`)

  // A route that is a policy's default cannot be deleted.
  const del = await api('DELETE', `/api/model-aliases/${route}`)
  expect(del.status).toBe(409)

  // Through the gateway: GET /v1/models marks it, a request without a model goes there.
  const name = `${RUN}-default`
  created.agentNames.push(name)
  const { body } = await api('POST', '/api/agents', { name, teamId: team.id })
  const key = body.apiKey
  await eventually(async () => {
    const res = await fetch(`${GATEWAY}/v1/models`, { headers: { authorization: `Bearer ${key}` } })
    const list = (await res.json().catch(() => ({}))).data ?? []
    return list.find((m) => m.default)?.id ?? ''
  }, `stratum/${route}`, SYNC_MS, 'the default marked in GET /v1/models')
  const res = await fetch(`${GATEWAY}/v1/chat/completions`, {
    method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({ max_tokens: 8, messages: [{ role: 'user', content: 'ping' }] }),
    signal: AbortSignal.timeout(30_000),
  })
  await res.arrayBuffer()
  expect([res.status, res.headers.get('x-stratum-routed-to')]).toEqual([200, MODEL])

  // Back as it was.
  expect((await api('PATCH', `/api/policies/${team.policy_id}`, { defaultModel: null })).status).toBe(200)
  expect((await api('DELETE', `/api/model-aliases/${route}`)).status).toBe(200)
})

test('policies: personal data and credentials, blocked or hidden by the gateway, and Requests says what it found', async () => {
  test.skip(!GATEWAY, 'no STRATUM_E2E_GATEWAY_URL')
  const team = ((await api('GET', '/api/teams')).body ?? []).find((t) => t.name === TEAM)
  const name = `${RUN}-pii`
  created.agentNames.push(name)
  const key = (await api('POST', '/api/agents', { name, teamId: team.id })).body.apiKey
  const ask = async (content) => {
    const res = await fetch(`${GATEWAY}/v1/chat/completions`, {
      method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: MODEL, max_tokens: 8, messages: [{ role: 'user', content }] }),
      signal: AbortSignal.timeout(30_000),
    })
    const body = await res.json().catch(() => ({}))
    return res.status === 403 ? body.error?.code ?? body.code ?? 403 : res.status
  }
  try {
    // In the policy dialog: block personal data, hide credentials.
    await page.goto('/policy')
    const card = page.locator('div.bg-card').filter({ has: page.getByText(team.policy_name, { exact: true }) }).first()
    await card.getByRole('button', { name: 'Editar' }).click()
    const d = dialog('Editar política')
    await d.getByLabel('Datos personales').selectOption('block')
    await d.getByLabel('Credenciales').selectOption('redact')
    await d.getByRole('button', { name: 'Guardar cambios' }).click()
    await expect(card.getByTestId('policy-sensitive-summary')).toContainText('Personales: Bloquear el pedido')
    await expect(card.getByTestId('policy-sensitive-summary')).toContainText('Credenciales: Ocultar antes de enviar')

    // The gateway refuses a request with an email once it syncs; one without goes.
    await eventually(() => ask(`Escribile a ${RUN}@example.com`), 'sensitive_data_detected', SYNC_MS, 'a request with an email, blocked')
    expect(await ask('Hola')).toBe(200)

    // Hidden instead: it goes, and Requests says it carried an email.
    expect((await api('PATCH', `/api/policies/${team.policy_id}`, { piiAction: 'redact' })).status).toBe(200)
    await eventually(() => ask(`Mi mail es ${RUN}-b@example.com`), 200, SYNC_MS, 'a request with an email, redacted')
    await eventually(async () => {
      const rows = (await api('GET', '/api/logs?limit=20')).body ?? []
      return rows.some((r) => r.agent_name === name && r.status_code === 200 && (r.pii_types ?? []).includes('email'))
    }, true, SYNC_MS, 'the request logged with what it carried')
    await page.goto('/logs')
    const row = page.getByRole('row').filter({ hasText: name }).filter({ hasText: '200' }).first()
    await row.click()
    await expect(page.getByTestId('request-sensitive').first()).toContainText('email')
    // And where it came from: this test's address and program (migration 054).
    await expect(page.getByTestId('request-origin').first()).toContainText(/Origen \S+/)

    // Which rules decided it (migration 073): the policy at that version.
    // Changed afterwards, Requests says so and shows what is different.
    await expect(page.getByTestId('request-rules').first()).toContainText(team.policy_name)
    expect((await api('PATCH', `/api/policies/${team.policy_id}`, { piiAction: 'log' })).status).toBe(200)
    await page.reload()
    await page.getByRole('row').filter({ hasText: name }).filter({ hasText: '200' }).first().click()
    const rules = page.getByTestId('request-rules').first()
    await expect(rules.getByTestId('policy-changed')).toBeVisible()
    await rules.getByRole('button', { name: 'Ver reglas' }).click()
    const v = dialog(`Política ${team.policy_name}`)
    await expect(v.getByText('Cambió después')).toBeVisible()
    const changedRow = v.locator('tr[data-changed="true"]').filter({ hasText: 'Datos personales' })
    await expect(changedRow).toContainText('Ocultar antes de enviar')
    await expect(changedRow).toContainText('Solo registrar')
    await v.getByRole('button', { name: 'Cerrar' }).click()
  } finally {
    expect((await api('PATCH', `/api/policies/${team.policy_id}`, { piiAction: 'off', dlpAction: 'off' })).status).toBe(200)
  }
})

test('policies: only providers that keep no data; refused until the provider is marked, then labelled (migration 074)', async () => {
  test.skip(!GATEWAY, 'no STRATUM_E2E_GATEWAY_URL')
  const team = ((await api('GET', '/api/teams')).body ?? []).find((t) => t.name === TEAM)
  const pc = (await api('GET', '/api/internal/providers')).body.providers.find((p) => p.provider === MODEL.split('/')[0] && p.enabled)
  const name = `${RUN}-zdr`
  created.agentNames.push(name)
  const key = (await api('POST', '/api/agents', { name, teamId: team.id })).body.apiKey
  const ask = async () => {
    const res = await fetch(`${GATEWAY}/v1/chat/completions`, {
      method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: MODEL, max_tokens: 8, messages: [{ role: 'user', content: 'ping' }] }),
      signal: AbortSignal.timeout(30_000),
    })
    const body = await res.json().catch(() => ({}))
    return res.status === 403 ? body.error?.code ?? body.code ?? 403 : res.status
  }
  try {
    // In the policy dialog: no provider is marked yet, and it says so.
    await page.goto('/policy')
    const card = page.locator('div.bg-card').filter({ has: page.getByText(team.policy_name, { exact: true }) }).first()
    await card.getByRole('button', { name: 'Editar' }).click()
    const d = dialog('Editar política')
    const rule = d.getByTestId('policy-data-terms')
    await expect(rule).toContainText('Ningún proveedor está marcado así')
    await d.getByTestId('policy-zdr').check()
    await d.getByRole('button', { name: 'Guardar cambios' }).click()
    await expect(card.getByTestId('policy-data-terms-summary')).toContainText('Sin retención (ZDR)')

    // The gateway refuses the unmarked provider once it syncs.
    await eventually(ask, 'provider_not_zdr', SYNC_MS, 'an unmarked provider, refused')

    // Marked in Proveedores, with what backs it: the request goes, labelled.
    await page.goto('/providers')
    const row = page.locator('tr').filter({ hasText: pc.display_name }).first()
    await row.getByRole('button', { name: 'Editar' }).click()
    const e = dialog(`Editar ${pc.display_name}`)
    await e.getByTestId('provider-zdr').check()
    await e.getByTestId('provider-terms-note').fill('Anexo de datos firmado el 2026-12-01')
    await e.getByRole('button', { name: 'Guardar y publicar a gateways' }).click()
    await expect(row.getByTestId('provider-terms')).toContainText('Sin retención (ZDR)')
    await eventually(ask, 200, SYNC_MS, 'a marked provider, allowed')
    await eventually(async () => {
      const rows = (await api('GET', '/api/logs?limit=20')).body ?? []
      return rows.some((r) => r.agent_name === name && r.status_code === 200 && (r.labels ?? []).includes('zdr'))
    }, true, SYNC_MS, 'the request labelled zdr')
  } finally {
    expect((await api('PATCH', `/api/policies/${team.policy_id}`, { requireZdr: false })).status).toBe(200)
    expect((await api('PATCH', `/api/internal/providers?id=${pc.id}`, { zdr: false, data_terms_note: null })).status).toBe(200)
  }
})

test('policies: fallback to the same model at another provider, turned on in the policy dialog (ADR-0034)', async () => {
  const team = ((await api('GET', '/api/teams')).body ?? []).find((t) => t.name === TEAM)
  try {
    await page.goto('/policy')
    const card = page.locator('div.bg-card').filter({ has: page.getByText(team.policy_name, { exact: true }) }).first()
    await expect(card.getByTestId('policy-fallback-summary')).toHaveCount(0)
    await card.getByRole('button', { name: 'Editar' }).click()
    const d = dialog('Editar política')
    await d.getByTestId('policy-fallback').check()
    await d.getByRole('button', { name: 'Guardar cambios' }).click()
    await expect(card.getByTestId('policy-fallback-summary')).toContainText('Con respaldo en otro proveedor con el mismo modelo')
    expect(((await api('GET', '/api/policies')).body ?? []).find((p) => p.id === team.policy_id).fallback_same_model).toBe(true)
  } finally {
    expect((await api('PATCH', `/api/policies/${team.policy_id}`, { fallbackSameModel: false })).status).toBe(200)
  }
})

test('gateways: what the gateway itself adds, in Server-Timing, Requests and Gateways (migration 075)', async () => {
  test.skip(!GATEWAY, 'no STRATUM_E2E_GATEWAY_URL')
  const team = ((await api('GET', '/api/teams')).body ?? []).find((t) => t.name === TEAM)
  const name = `${RUN}-overhead`
  created.agentNames.push(name)
  const key = (await api('POST', '/api/agents', { name, teamId: team.id })).body.apiKey
  let timing = ''
  await eventually(async () => {
    const r = await fetch(`${GATEWAY}/v1/chat/completions`, {
      method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: MODEL, max_tokens: 8, messages: [{ role: 'user', content: 'ping' }] }),
      signal: AbortSignal.timeout(30_000),
    })
    await r.arrayBuffer()
    timing = r.headers.get('server-timing') ?? ''
    return r.status
  }, 200, SYNC_MS, 'the new agent\'s key works')
  expect(timing).toMatch(/stratum;dur=[0-9.]+;desc="gateway".*upstream;dur=[0-9.]+;desc="provider"/)
  await eventually(async () => {
    const rows = (await api('GET', '/api/logs?limit=20')).body ?? []
    return rows.some((r) => r.agent_name === name && r.overhead_us > 0)
  }, true, SYNC_MS, 'the request logged with the gateway\'s own time')
  await page.goto('/logs')
  await page.getByRole('row').filter({ hasText: name }).first().click()
  await expect(page.getByTestId('request-overhead').first()).toContainText(/Stratum \d+ µs|Stratum [\d,.]+ ms/)
  await page.goto('/gateways')
  await expect(page.getByTestId('gateway-overhead').filter({ hasText: 'p50' }).first()).toBeVisible()
  // What its replica runs on and can take, from its syncs (migration 076).
  await expect(page.getByTestId('gateway-capacity').filter({ hasText: 'pedidos/s' }).first()).toContainText(/CPU/)
})

test('mcp: a server kept in the console, its tools as the policy allows, through the gateway (ADR-0016)', async () => {
  test.skip(!GATEWAY, 'no STRATUM_E2E_GATEWAY_URL')
  const MOCK = env('STRATUM_E2E_MOCK_URL', 'http://127.0.0.1:8080')
  const name = `${RUN}-mcp`
  await page.goto('/mcp')
  await page.getByRole('button', { name: '+ Nuevo servidor' }).click()
  const d = dialog('Nuevo servidor MCP')
  await d.getByLabel('Nombre').fill(name)
  await d.getByLabel('URL').fill(`${MOCK}/mcp`)
  await d.getByLabel('Valor').fill('Bearer not-shown-anywhere')
  await d.getByRole('button', { name: 'Guardar' }).click()
  const row = page.getByTestId('mcp-server').filter({ hasText: `/mcp/${name}` })
  await expect(row).toContainText('Authorization: …here')
  await expect(row).toContainText('Ninguna política')

  // Engineering may call two of its three tools.
  const team = ((await api('GET', '/api/teams')).body ?? []).find((t) => t.name === TEAM)
  await page.goto('/policy')
  const card = page.locator('div.bg-card').filter({ has: page.getByText(team.policy_name, { exact: true }) }).first()
  await card.getByRole('button', { name: 'Editar' }).click()
  const p = dialog('Editar política')
  await p.getByLabel(`Herramientas de ${name}`).selectOption('some')
  await p.getByLabel(`Herramientas permitidas de ${name}`).fill('hora, clima')
  await p.getByRole('button', { name: 'Guardar cambios' }).click()
  await expect(card).toContainText(`${name}/hora`)

  // An agent of that team, through the gateway.
  const agent = `${RUN}-tools`
  created.agentNames.push(agent)
  const key = (await api('POST', '/api/agents', { name: agent, teamId: team.id })).body.apiKey
  const rpc = async (body) => {
    const res = await fetch(`${GATEWAY}/mcp/${name}`, {
      method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', ...body }),
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    })
    return { status: res.status, body: await res.json().catch(() => null) }
  }
  await eventually(async () => {
    const r = await rpc({ id: 1, method: 'tools/list' })
    return (r.body?.result?.tools ?? []).map((t) => t.name).join(',')
  }, 'hora,clima', SYNC_MS, 'the policy\'s tools listed through the gateway')
  const ok = await rpc({ id: 2, method: 'tools/call', params: { name: 'clima', arguments: { ciudad: 'Rivera' } } })
  expect(ok.body.result.content[0].text).toContain('Rivera')
  const refused = await rpc({ id: 3, method: 'tools/call', params: { name: 'borrar_todo', arguments: {} } })
  expect([refused.status, refused.body.result.isError]).toEqual([200, true])

  // Once a gateway reported what the server offers, a name it does not
  // offer is pointed out in the policy (a typo would allow nothing). A
  // gateway looks for new servers every 30 s and lists each one of its
  // snapshot before it reports (gateway/internal/mcpcatalog): up to 30 s
  // after its sync, plus the listing.
  await eventually(async () => {
    const s = ((await api('GET', '/api/mcp-servers')).body?.servers ?? []).find((x) => x.name === name)
    return s?.tools_at ? 'reported' : 'not yet'
  }, 'reported', SYNC_MS + CATALOG_MS, "the server's tools, from a gateway")
  await page.goto('/policy')
  await card.getByRole('button', { name: 'Editar' }).click()
  const p2 = dialog('Editar política')
  await p2.getByLabel(`Herramientas permitidas de ${name}`).fill('hora, push_files.')
  await expect(p2.getByTestId('mcp-tools-unknown')).toContainText('push_files.')
  await expect(p2.getByTestId('mcp-tools-unknown')).toContainText('clima')
  await p2.getByLabel(`Herramientas permitidas de ${name}`).fill('hora, clima')
  await expect(p2.getByTestId('mcp-tools-unknown')).toHaveCount(0)
  await p2.getByRole('button', { name: 'Cancelar' }).click()

  // In use by a policy: not deleted. Then back as it was.
  await page.goto('/mcp')
  await page.getByRole('button', { name: `Borrar ${name}` }).click()
  await expect(page.getByText('Lo permiten las políticas')).toContainText(team.policy_name)
  expect((await api('PATCH', `/api/policies/${team.policy_id}`, { mcpTools: [] })).status).toBe(200)
  const server = ((await api('GET', '/api/mcp-servers')).body.servers ?? []).find((s) => s.name === name)
  expect((await api('DELETE', `/api/mcp-servers/${server.id}`)).status).toBe(200)
})

test('agents: an agent that acts for people follows each person, and stops for one whose access is taken away', async () => {
  test.skip(!GATEWAY, 'no STRATUM_E2E_GATEWAY_URL')
  const name = `${RUN}-portal`
  created.agentNames.push(name)
  await page.goto('/agents')
  await page.getByRole('button', { name: '+ Nuevo agente' }).click()
  const d = dialog('Nuevo agente')
  await d.getByLabel('Nombre').fill(name)
  const team = d.getByLabel('Equipo')
  await team.selectOption(await team.locator('option', { hasText: TEAM }).first().getAttribute('value'))
  await d.getByLabel('Actúa por personas').check()
  await d.getByRole('button', { name: 'Crear agente' }).click()
  const reveal = dialog('Key del agente generada')
  const key = (await reveal.getByTestId('revealed-key').textContent()).trim()
  await reveal.getByRole('button', { name: /cerrar/ }).click()
  await expect(page.getByTestId('agent-row').filter({ hasText: name }).getByText('actúa por personas')).toBeVisible()

  // Someone of the team the model is allowed for.
  const people = (await api('GET', '/api/users')).body ?? []
  const person = people.find((u) => u.is_active && u.team_name === TEAM && u.app_access !== false)
  expect(person, `an active person in ${TEAM}`).toBeTruthy()
  const as = { 'X-Stratum-User': person.id }

  await eventually(() => callGateway(key, as), 200, SYNC_MS, 'a request on behalf of a person')
  expect(await callGateway(key, { 'X-Stratum-User': '00000000-0000-4000-8000-000000000000' }), 'a person who does not exist').toBe(403)

  // The request is the person's in the console: under the agent as an
  // application (on behalf of people), never as the agent's own work.
  const agentId = (((await api('GET', '/api/agents')).body ?? []).find((a) => a.name === name) ?? {}).id
  await eventually(async () => {
    const row = await api('GET', `/api/consumption?by=user&app=${agentId}`)
    return (row.body?.rows ?? []).some((r) => r.key === person.id) ? 'theirs' : 'not yet'
  }, 'theirs', SYNC_MS, "the delegated request in the person's usage")
  expect((await api('GET', `/api/consumption?by=user&agent=${agentId}`)).body?.rows ?? [], 'not the agent\'s own work').toEqual([])

  // Taking their access to applications away reaches the gateway.
  expect((await api('PATCH', `/api/users/${person.id}`, { appAccess: false })).status).toBe(200)
  try {
    await eventually(() => callGateway(key, as), 403, SYNC_MS, 'a person without access to applications')
  } finally {
    await api('PATCH', `/api/users/${person.id}`, { appAccess: true })
  }
})

// --- people, roles, my account -------------------------------------------------------

const auditor = { email: `${RUN}-auditor@example.com`, password: `${RUN}-first-password`, next: `${RUN}-second-password` }

test('users: the owner creates an auditor', async () => {
  created.userEmails.push(auditor.email)
  await page.goto('/users')
  await page.getByRole('button', { name: '+ Nuevo usuario' }).click()
  const d = dialog('Nuevo usuario')
  await d.getByLabel('Email').fill(auditor.email)
  await d.getByLabel('Nombre').fill(`${RUN} auditor`)
  await d.getByLabel('Rol', { exact: true }).selectOption({ label: 'Auditor/a' })
  await d.getByPlaceholder('Dejar vacío si solo usa API key').fill(auditor.password)
  await d.getByRole('button', { name: 'Crear usuario' }).click()
  await expect(page.locator('tr', { hasText: auditor.email })).toContainText('Auditor/a')
})

test('invitations: an auditor invited by email chooses their password through the link (ADR-0020)', async () => {
  const invited = { email: `${RUN}-invited@example.com`, password: `${RUN}-chosen-password` }
  created.userEmails.push(invited.email)
  await page.goto('/users')
  await page.getByRole('button', { name: 'Invitar por email' }).click()
  const d = dialog('Invitar por email')
  await d.getByLabel('Email').fill(invited.email)
  await d.getByLabel('Rol', { exact: true }).selectOption({ label: 'Auditor/a' })
  await d.getByRole('button', { name: 'Invitar' }).click()
  const link = await page.getByTestId('invite-link').textContent()
  expect(link).toMatch(/\/invite#stinv_/)
  await dialog('Invitación creada').getByRole('button', { name: 'Listo' }).click()
  await expect(page.getByTestId('invitations')).toContainText(invited.email)

  // The invited person, in a browser of their own.
  const theirs = await page.context().browser().newContext()
  try {
    const p = await theirs.newPage()
    await p.goto(link)
    await expect(p.getByRole('heading', { name: /Te invitaron a/ })).toBeVisible()
    await p.getByLabel('Contraseña', { exact: true }).fill(invited.password)
    await p.getByLabel('Repítela').fill(invited.password)
    await p.getByRole('button', { name: 'Aceptar la invitación' }).click()
    await expect(p.getByRole('navigation').getByRole('link', { name: 'Auditoría' })).toBeVisible()
    // Once.
    await p.goto(link)
    await expect(p.getByRole('heading', { name: 'Este enlace no sirve' })).toBeVisible()
  } finally {
    await theirs.close()
  }
  await page.goto('/users')
  await expect(page.locator('tr', { hasText: invited.email })).toContainText('Auditor/a')
  await expect(page.getByTestId('invitations')).toHaveCount(0)
})

test('roles: an auditor reads but cannot change anything', async () => {
  await signOut()
  await signIn(auditor.email, auditor.password)
  await expect(nav().getByRole('link', { name: 'Auditoría' })).toBeVisible()
  await page.goto('/providers')
  await expect(page.getByRole('heading', { name: 'Proveedores' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Agregar proveedor' })).toHaveCount(0)
  await page.goto('/gateways')
  await expect(page.getByRole('button', { name: 'Registrar gateway' })).toHaveCount(0)
  // People and agents: listed, without the controls that change them (the
  // page asks /api/session what the auditor may do; wait for it).
  await page.goto('/users')
  await page.waitForLoadState('networkidle')
  await expect(page.locator('tr', { hasText: auditor.email })).toBeVisible()
  await expect(page.getByRole('button', { name: '+ Nuevo usuario' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: /^(Editar|Desactivar|Revocar key)$/ })).toHaveCount(0)
  await page.goto('/agents')
  await page.waitForLoadState('networkidle')
  await expect(page.getByRole('heading', { name: 'Agentes' })).toBeVisible()
  await expect(page.getByRole('button', { name: '+ Nuevo agente' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: /^(Editar|Rotar key|Desactivar)$/ })).toHaveCount(0)

  // The server refuses even when the UI is bypassed.
  expect((await api('POST', '/api/users', { email: `${RUN}-x@example.com`, giveApiKey: true })).status).toBe(403)
  expect((await api('POST', '/api/internal/instances', { name: `${RUN}-x` })).status).toBe(403)
  expect((await api('GET', '/api/internal/providers')).status).toBe(200)
})

test('my account: the auditor changes their password, which ends other sessions', async () => {
  await page.goto('/account')
  await page.getByLabel('Contraseña actual').fill(auditor.password)
  await page.getByLabel('Contraseña nueva').fill(auditor.next)
  await page.getByLabel('Repetir la nueva').fill(auditor.next)
  await page.getByRole('button', { name: 'Cambiar contraseña' }).click()
  await expect(page.getByText('Contraseña cambiada.')).toBeVisible()
  await signOut()
  await page.goto('/login')
  await page.locator('input[type=email]').fill(auditor.email)
  await page.locator('input[type=password]').fill(auditor.password)
  await page.locator('button[type=submit]').click()
  await expect(page.getByText('Email o contraseña incorrectos')).toBeVisible()
  await signIn(auditor.email, auditor.next)
})

test('users: deactivating the auditor ends their session at once', async () => {
  const auditorCookies = await page.context().cookies()
  await signOut()
  await signIn(OWNER.email, OWNER.password)
  const ownerCookies = await page.context().cookies()
  await page.goto('/users')
  const row = page.locator('tr', { hasText: auditor.email })
  await row.getByRole('button', { name: 'Desactivar' }).click()
  await expect(row).toContainText('Inactivo')

  // The auditor's old session no longer works.
  await page.context().clearCookies()
  await page.context().addCookies(auditorCookies.filter((c) => c.name === 'stratum_session'))
  expect((await api('GET', '/api/session')).status).toBe(401)
  await page.context().clearCookies()
  await page.context().addCookies(ownerCookies)
})

// --- second factor ------------------------------------------------------------------

const admin = { email: `${RUN}-admin@example.com`, password: `${RUN}-admin-password` }

test('two-step: a new admin has to set it up before using the console', async () => {
  created.userEmails.push(admin.email)
  await page.goto('/users')
  await page.getByRole('button', { name: '+ Nuevo usuario' }).click()
  const d = dialog('Nuevo usuario')
  await d.getByLabel('Email').fill(admin.email)
  await d.getByLabel('Nombre').fill(`${RUN} admin`)
  await d.getByLabel('Rol', { exact: true }).selectOption({ label: 'Admin' })
  await d.getByPlaceholder('Dejar vacío si solo usa API key').fill(admin.password)
  await d.getByRole('button', { name: 'Crear usuario' }).click()
  await expect(page.locator('tr', { hasText: admin.email })).toBeVisible()
  await signOut()

  // Signed in with the password only: the account page, and nothing else.
  await signIn(admin.email, admin.password, { landing: '/account' })
  await expect(page.getByText('Tu rol requiere la verificación en dos pasos')).toBeVisible()
  expect((await api('GET', '/api/users')).body?.error).toBe('mfa_enrollment_required')
  await expect(nav().getByRole('link', { name: 'Usuarios' })).toHaveCount(0)

  await page.getByRole('button', { name: 'Configurar' }).click()
  await page.getByLabel('Tu contraseña, para confirmar').fill(admin.password)
  await page.getByRole('button', { name: 'Continuar' }).click()
  admin.totp = (await page.getByTestId('mfa-secret').textContent()).replace(/\s/g, '')
  expect(admin.totp).toMatch(/^[A-Z2-7]{32}$/)
  await expect(page.getByRole('img', { name: 'Código QR para la aplicación de autenticación' })).toBeVisible()
  await page.getByLabel('2. Ingresa el código que muestra').fill('000000')
  await page.getByRole('button', { name: 'Activar' }).click()
  await expect(page.getByText('El código no coincide')).toBeVisible()
  await page.getByLabel('2. Ingresa el código que muestra').fill(await nextCode(admin.totp))
  await page.getByRole('button', { name: 'Activar' }).click()
  const codes = page.getByTestId('recovery-codes').locator('li')
  await expect(codes).toHaveCount(10)
  admin.recovery = await codes.allTextContents()
  await page.getByRole('button', { name: 'Ya los guardé' }).click()
  await page.waitForURL((u) => new URL(u).pathname === '/')
  await expect(nav().getByRole('link', { name: 'Usuarios' })).toBeVisible()
})

test('two-step: the next sign-in asks for a code; a recovery code works once', async () => {
  await signOut()
  // A wrong code first.
  await signIn(admin.email, admin.password, { stopAtCode: true })
  await page.getByLabel('Código').fill('000000')
  await page.getByRole('button', { name: 'Ingresar' }).click()
  await expect(page.getByText('Código incorrecto o vencido')).toBeVisible()
  await page.getByLabel('Código').fill(await nextCode(admin.totp))
  await page.getByRole('button', { name: 'Ingresar' }).click()
  await page.waitForURL((u) => new URL(u).pathname === '/')

  await signOut()
  await signIn(admin.email, admin.password, { stopAtCode: true })
  await page.getByLabel('Código').fill(admin.recovery[0])
  await page.getByRole('button', { name: 'Ingresar' }).click()
  await page.waitForURL((u) => new URL(u).pathname === '/account')
  await expect(page.getByText('te quedan 9')).toBeVisible()
})

test('two-step: the owner resets the admin\'s second factor', async () => {
  const adminCookies = await page.context().cookies()
  await signOut()
  await signIn(OWNER.email, OWNER.password)
  const ownerCookies = await page.context().cookies()
  await page.goto('/users')
  const row = page.locator('tr', { hasText: admin.email })
  await expect(row).toContainText('2 pasos')
  await row.getByRole('button', { name: 'Reiniciar 2 pasos' }).click()
  await expect(row).not.toContainText('2 pasos')

  // The admin's session ended.
  await page.context().clearCookies()
  await page.context().addCookies(adminCookies.filter((c) => c.name === 'stratum_session'))
  expect((await api('GET', '/api/session')).status).toBe(401)
  await page.context().clearCookies()
  await page.context().addCookies(ownerCookies)
})

// --- teams ---------------------------------------------------------------------------

test('teams: create an empty team and delete it; a team with people cannot be deleted', async () => {
  const name = `${RUN}-team`
  await page.goto('/teams')
  await page.getByRole('button', { name: '+ Nuevo equipo' }).click()
  const d = dialog('Nuevo equipo')
  await d.getByLabel('Nombre').fill(name)
  await d.getByRole('button', { name: 'Crear equipo' }).click()
  const row = page.getByTestId('team-row').filter({ hasText: name })
  await expect(row).toContainText('Sin política')

  await expect(page.getByTestId('team-row').filter({ hasText: TEAM }).first()
    .getByRole('button', { name: 'Eliminar' })).toBeDisabled()

  await row.getByRole('button', { name: 'Eliminar' }).click()
  await expect(row).toHaveCount(0)
})

// --- signing in with the organization's identity provider (SSO) -----------------------

const IDP = process.env.STRATUM_E2E_IDP_URL
const ssoUser = { email: `${RUN}-sso@acme.com`, password: `${RUN}-sso-password` }

/** Signs in with SSO from a fresh page: the mock provider signs in whoever is named. */
async function ssoSignIn(email) {
  await dropSession()
  await page.goto('/login')
  await page.locator('input[type=email]').fill(email)
  await page.getByRole('button', { name: 'Entrar con SSO' }).click()
}

test('sso: the owner sets up the provider; people of its domain sign in with it, others are refused', async () => {
  test.skip(!IDP, 'no STRATUM_E2E_IDP_URL (a mock identity provider)')
  const put = await api('PUT', '/api/sso', { kind: 'oidc', issuer: IDP, clientId: 'stratum-e2e', clientSecret: 'idp-secret', domains: ['acme.com'] })
  expect(put.status, JSON.stringify(put.body)).toBe(200)
  expect(put.body.provider.clientSecretHint).toBeTruthy()
  expect(JSON.stringify(put.body)).not.toContain('idp-secret')
  // A public email domain would be accepted here only because this console runs on localhost.
  const gmail = await api('PUT', '/api/sso', { kind: 'oidc', issuer: IDP, clientId: 'stratum-e2e', domains: ['acme.com', 'gmail.com'] })
  expect(gmail.status).toBe(200)
  expect((await api('PUT', '/api/sso', { kind: 'oidc', issuer: IDP, clientId: 'stratum-e2e', domains: ['acme.com'] })).status).toBe(200)
  const made = await api('POST', '/api/users', { email: ssoUser.email, name: 'SSO', role: 'auditor', password: ssoUser.password })
  expect(made.status, JSON.stringify(made.body)).toBe(201)
  created.userEmails.push(ssoUser.email)

  // The auditor, with SSO: no password, no second factor of the console's.
  await ssoSignIn(ssoUser.email)
  await page.waitForURL((u) => new URL(u).pathname === '/', { timeout: 30_000 })
  const me = (await api('GET', '/api/session')).body
  expect([me.user.email, me.user.role]).toEqual([ssoUser.email, 'auditor'])
  const { requests } = await (await fetch(`${IDP}/requests`)).json()
  expect(requests.at(-1)).toEqual({ client_id: 'stratum-e2e', pkce: true })

  // Someone the provider knows and Stratum does not.
  await ssoSignIn(`${RUN}-nadie@acme.com`)
  await page.waitForURL('**/login?sso=account')
  await expect(page.locator('p[role=alert]')).toContainText('dada de alta en Stratum')
  // A domain without a provider.
  await page.locator('input[type=email]').fill('alguien@example.org')
  await page.getByRole('button', { name: 'Entrar con SSO' }).click()
  await expect(page.locator('p[role=alert]')).toContainText('no tiene ingreso con SSO')
  await signIn(OWNER.email, OWNER.password)
})

test('sso: required for the domain, the password stops working except for Owners; removed, it works again', async () => {
  test.skip(!IDP, 'no STRATUM_E2E_IDP_URL (a mock identity provider)')
  expect((await api('PUT', '/api/sso', { kind: 'oidc', issuer: IDP, clientId: 'stratum-e2e', domains: ['acme.com'], enforce: true })).status).toBe(200)
  await dropSession()
  const refused = await page.request.post('/api/session', { data: { email: ssoUser.email, password: ssoUser.password } })
  expect(refused.status()).toBe(401)
  expect((await refused.json()).error).toBe('sso_required')
  // A wrong password says nothing about SSO.
  const wrong = await page.request.post('/api/session', { data: { email: ssoUser.email, password: 'wrong' } })
  expect((await wrong.json()).error).toBe('invalid_credentials')
  // The Owner keeps the password (and the second factor): the way in if the provider fails.
  await signIn(OWNER.email, OWNER.password)
  await page.goto('/sso')
  await expect(page.getByTestId('sso-state')).toContainText('la contraseña ya no sirve')
  expect((await api('DELETE', '/api/sso')).status).toBe(200)
  await dropSession()
  const back = await page.request.post('/api/session', { data: { email: ssoUser.email, password: ssoUser.password } })
  expect(back.status()).toBe(200)
  await dropSession()
  await signIn(OWNER.email, OWNER.password)
})

// --- API v1 ----------------------------------------------------------------------------

test('api v1: a service token manages a team through /api/v1, with the contract\'s rules', async ({ playwright }) => {
  const made = await api('POST', '/api/service-tokens', { name: `${RUN}-api`, scopes: ['teams.read', 'teams.manage', 'teams.budget'], expiresInDays: 30 })
  expect(made.status).toBe(201)
  const client = await playwright.request.newContext({ baseURL: env('STRATUM_E2E_CONSOLE_URL') })
  const auth = { authorization: `Bearer ${made.body.value}` }
  try {
    // The contract and its reference are public.
    const spec = await client.get('/api/v1/openapi.json')
    expect(spec.status()).toBe(200)
    expect((await spec.json()).openapi).toBe('3.1.1')
    expect((await client.get('/api/v1/docs')).headers()['content-type']).toContain('text/html')

    // Without a credential: a problem, in English, saying what to send.
    const none = await client.get('/api/v1/teams')
    expect(none.status()).toBe(401)
    expect(none.headers()['content-type']).toBe('application/problem+json')
    expect(none.headers()['www-authenticate']).toBe('Bearer realm="stratum"')
    expect(none.headers().ratelimit).toMatch(/^"default";r=\d+;t=\d+$/)

    const key = `${RUN}-team`
    const create = () => client.post('/api/v1/teams', { headers: { ...auth, 'idempotency-key': key }, data: { name: `${RUN}-api-team` } })
    const first = await create()
    expect(first.status()).toBe(201)
    const team = await first.json()
    expect(first.headers().location).toBe(`/api/v1/teams/${team.id}`)
    const again = await create()
    expect(again.headers()['idempotent-replayed']).toBe('true')
    expect((await again.json()).id).toBe(team.id)

    const read = await client.get(`/api/v1/teams/${team.id}`, { headers: auth })
    const etag = read.headers().etag
    expect((await client.get(`/api/v1/teams/${team.id}`, { headers: { ...auth, 'if-none-match': etag } })).status()).toBe(304)
    const stale = await client.patch(`/api/v1/teams/${team.id}`, { headers: { ...auth, 'if-match': 'W/"old"' }, data: { monthly_budget_usd: 5 } })
    expect(stale.status()).toBe(412)
    const ok = await client.patch(`/api/v1/teams/${team.id}`, { headers: { ...auth, 'if-match': etag }, data: { monthly_budget_usd: 5 } })
    expect(ok.status()).toBe(200)
    expect((await ok.json()).monthly_budget_usd).toMatch(/^5(\.0+)?$/)

    const page1 = await (await client.get('/api/v1/teams?limit=1', { headers: auth })).json()
    expect(page1.data).toHaveLength(1)
    expect(page1.next_cursor).toBeTruthy()
    // Outside its permissions: 403 as a problem.
    expect((await client.get('/api/v1/users', { headers: auth })).status()).toBe(403)
    // The console's own routes are not for tokens.
    const legacy = await client.get('/api/teams', { headers: auth })
    expect(legacy.status()).toBe(404)
    expect((await legacy.json()).error).toBe('use_api_v1')

    expect((await client.delete(`/api/v1/teams/${team.id}`, { headers: auth })).status()).toBe(204)
    expect((await client.get(`/api/v1/teams/${team.id}`, { headers: auth })).status()).toBe(404)
  } finally {
    await client.dispose()
    await api('DELETE', `/api/service-tokens/${made.body.token.id}`)
  }
})

test('tokens: an app that came to need a scope shows on Inicio and in Tokens de servicio; the Owner adds it there', async ({ playwright }) => {
  // A portal's token from before the brand: users.read only.
  const made = await api('POST', '/api/service-tokens', { name: `${RUN}-portal`, scopes: ['users.read'], expiresInDays: 30 })
  expect(made.status).toBe(201)
  const client = await playwright.request.newContext({ baseURL: env('STRATUM_E2E_CONSOLE_URL') })
  const auth = { authorization: `Bearer ${made.body.value}` }
  try {
    expect((await client.get('/api/v1/brand', { headers: auth })).status()).toBe(403)
    await page.goto('/')
    await expect(page.getByTestId('token-scope-notice')).toContainText(`${RUN}-portal`)
    await page.getByTestId('token-scope-notice').getByRole('link').click()
    await expect(page).toHaveURL(/\/service-tokens$/)
    const row = page.getByTestId('service-token').filter({ hasText: `${RUN}-portal` })
    await expect(row.getByTestId('token-missing')).toContainText('brand.read')
    await row.getByTestId('token-add-scope').click()
    await expect(row.getByTestId('token-missing')).toHaveCount(0)
    await expect(row).toContainText('brand.read')
    // The same token, nothing changed where it is kept: it reads the brand now.
    expect((await client.get('/api/v1/brand', { headers: auth })).status()).toBe(200)
  } finally {
    await client.dispose()
    await api('DELETE', `/api/service-tokens/${made.body.token.id}`)
  }
})

test('oauth: an Owner makes a client; it gets a 15-minute token for /api/v1; revoked, it stops at once', async ({ playwright }) => {
  const info = (await api('GET', '/api/machine-clients')).body
  test.skip(!info?.tokenEndpoint, 'the console has no public address (STRATUM_CONSOLE_URL)')
  await page.goto('/machine-clients')
  await expect(page.getByTestId('token-endpoint')).toHaveText(info.tokenEndpoint)
  await page.getByRole('button', { name: '+ Nuevo cliente' }).click()
  const d = dialog('Nuevo cliente OAuth')
  await d.getByLabel('Nombre *').fill(`${RUN}-oauth`)
  await d.getByRole('checkbox', { name: /teams\.read/ }).check()
  await d.getByRole('button', { name: 'Crear cliente' }).click()
  const clientId = (await page.getByTestId('revealed-client-id').textContent()).trim()
  const secret = (await page.getByTestId('revealed-client-secret').textContent()).trim()
  created.oauth = true
  expect(clientId).toMatch(/^mc_[0-9a-f]{24}$/)
  expect(secret).toMatch(/^stcs_/)
  await page.getByRole('button', { name: 'Ya lo guardé, cerrar' }).click()
  const row = page.getByTestId('machine-client').filter({ hasText: `${RUN}-oauth` })
  await expect(row).toContainText(clientId)
  await expect(row).not.toContainText(secret)

  const client = await playwright.request.newContext({ baseURL: env('STRATUM_E2E_CONSOLE_URL') })
  try {
    const t = await client.post('/api/oidc/token', {
      headers: { authorization: `Basic ${Buffer.from(`${clientId}:${secret}`).toString('base64')}` },
      form: { grant_type: 'client_credentials' },
    })
    expect(t.status()).toBe(200)
    const token = await t.json()
    expect(token).toMatchObject({ token_type: 'Bearer', expires_in: 900, scope: 'teams.read' })
    const auth = { authorization: `Bearer ${token.access_token}` }
    expect((await client.get('/api/v1/teams', { headers: auth })).status()).toBe(200)
    expect((await client.get('/api/v1/users', { headers: auth })).status()).toBe(403)

    await row.getByRole('button', { name: 'Revocar' }).click()
    await expect(row).toContainText('revocado')
    expect((await client.get('/api/v1/teams', { headers: auth })).status()).toBe(401)
  } finally {
    await client.dispose()
    const left = (await api('GET', '/api/machine-clients')).body.clients.find((c) => c.client_id === clientId && !c.revoked_at)
    if (left) await api('DELETE', `/api/machine-clients/${left.id}`)
  }
})

// --- one sign-in -------------------------------------------------------------------------

test('one sign-in: an application the owner opens signs in at once; signing out there signs out of the console', async () => {
  test.skip((await page.request.get('/.well-known/openid-configuration')).status() !== 200, 'the console is no OpenID Connect provider here (STRATUM_CONSOLE_URL)')
  // An application on this machine: it only answers that it got the browser.
  const app = http.createServer((req, res) => res.writeHead(200, { 'content-type': 'text/plain' }).end('the application'))
  await new Promise((r) => app.listen(0, '127.0.0.1', r))
  const cb = `http://127.0.0.1:${app.address().port}/e2e-callback`
  const made = await api('POST', '/api/apps', { name: `${RUN}-app`, redirectUris: [cb] })
  expect(made.status).toBe(201)
  const id = made.body.app.id
  try {
    // The owner signed in with a second factor: enough for an application that asks for one (the default).
    const verifier = randomBytes(32).toString('base64url')
    const q = new URLSearchParams({
      response_type: 'code', client_id: id, redirect_uri: cb, scope: 'openid email', state: 's1', nonce: 'n1',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
    })
    await page.goto(`/api/oidc/authorize?${q}`)
    await page.waitForURL((u) => String(u).startsWith(cb))
    const back = new URL(page.url())
    expect(back.searchParams.get('code')).toBeTruthy()
    expect(back.searchParams.get('state')).toBe('s1')

    // Signing out at the application signs out of the console too.
    await page.goto(`/api/oidc/logout?${new URLSearchParams({ client_id: id, post_logout_redirect_uri: `${cb}?bye=1` })}`)
    await page.waitForURL((u) => String(u).startsWith(`${cb}?bye=1`))
    expect((await api('GET', '/api/session')).status).toBe(401)
    await page.goto('/')
    await expect(page).toHaveURL(/\/login/)
    await expect(page.locator('input[type=email]')).toBeEnabled()
  } finally {
    app.close()
    if ((await api('GET', '/api/session')).status !== 200) await signIn(OWNER.email, OWNER.password)
    await api('DELETE', `/api/apps/${id}`)
  }
})

// --- webhooks ---------------------------------------------------------------------------

test('webhooks: create one in the console, its secret shown once; a test event arrives signed', async () => {
  // A receiver on this machine, when the console can reach it.
  const local = process.env.STRATUM_E2E_WEBHOOK_RECEIVER === '1'
  const got = []
  const server = local ? http.createServer((req, res) => {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', () => { got.push({ headers: req.headers, body }); res.writeHead(204).end() })
  }) : null
  if (server) await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const url = server ? `http://127.0.0.1:${server.address().port}/hook` : 'https://e2e.invalid/hook'
  let id
  try {
    await page.goto('/webhooks')
    await page.getByRole('button', { name: '+ Nuevo webhook' }).click()
    const d = dialog('Nuevo webhook')
    await d.getByLabel('URL *').fill(url)
    await d.getByLabel('Descripción').fill(`${RUN}-hook`)
    await d.getByRole('checkbox', { name: /stratum\.gateway\.unhealthy/ }).check()
    await d.getByRole('button', { name: 'Crear webhook' }).click()

    const secret = (await page.getByTestId('webhook-secret').textContent()).trim()
    expect(secret).toMatch(/^whsec_[A-Za-z0-9+/=]{32}$/)
    await dialog('Secreto del webhook').getByRole('button', { name: 'Ya lo guardé, cerrar' }).click()
    const row = page.getByTestId('webhook').filter({ hasText: `${RUN}-hook` })
    await expect(row).toContainText('Activo')
    // Never again: not in the list, not in the API.
    const list = await api('GET', '/api/webhooks')
    expect(JSON.stringify(list.body)).not.toContain(secret)
    id = list.body.webhooks.find((h) => h.description === `${RUN}-hook`).id

    // Probar opens its deliveries, which follow it while it is on its way.
    await row.getByRole('button', { name: 'Probar' }).click()
    await expect(row.getByRole('status')).toContainText('Prueba en camino')
    const delivery = row.getByTestId('webhook-delivery').filter({ hasText: 'stratum.webhook.test' })
    if (local) {
      await expect(delivery.first()).toContainText('entregado', { timeout: 20_000 })
      expect(got).toHaveLength(1)
      const { headers, body } = got[0]
      const event = JSON.parse(body)
      expect(event).toMatchObject({ specversion: '1.0', type: 'stratum.webhook.test', data: { webhook_id: id } })
      expect(headers['webhook-id']).toBe(event.id)
      const key = Buffer.from(secret.slice('whsec_'.length), 'base64')
      const want = createHmac('sha256', key).update(`${headers['webhook-id']}.${headers['webhook-timestamp']}.${body}`).digest('base64')
      expect(headers['webhook-signature']).toBe(`v1,${want}`)
    } else {
      await expect(delivery.first()).toBeVisible({ timeout: 20_000 })
    }

    await row.getByRole('button', { name: 'Eliminar' }).click()
    await expect(row).toHaveCount(0)
    id = null
  } finally {
    if (id) await api('DELETE', `/api/webhooks/${id}`)
    server?.close()
  }
})

test('webhooks: a Teams destination gets an Adaptive Card; its URL is shown without its sig', async () => {
  test.skip(process.env.STRATUM_E2E_WEBHOOK_RECEIVER !== '1', 'needs a receiver the console can reach')
  const got = []
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', () => { got.push({ url: req.url, body }); res.writeHead(202).end() })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  // A workflow's URL as Teams makes it: its sig= is the credential.
  const url = `http://127.0.0.1:${server.address().port}/workflows/e2e/triggers/manual/paths/invoke?api-version=2016-06-01&sig=${RUN}secret`
  let id
  try {
    await page.goto('/webhooks')
    await page.getByRole('button', { name: '+ Nuevo webhook' }).click()
    const d = dialog('Nuevo webhook')
    await d.getByLabel('Destino').selectOption('teams')
    await expect(d.getByRole('checkbox', { name: /stratum\.audit\.entry/ })).toHaveCount(0)
    await d.getByLabel('URL del flujo de trabajo *').fill(url)
    await d.getByLabel('Descripción').fill(`${RUN}-teams`)
    await d.getByRole('checkbox', { name: /stratum\.limit\.exhausted/ }).check()
    await d.getByRole('button', { name: 'Crear webhook' }).click()

    const row = page.getByTestId('webhook').filter({ hasText: `${RUN}-teams` })
    await expect(row).toContainText('Microsoft Teams')
    await expect(row).toContainText('sig=***')
    await expect(row).not.toContainText(`${RUN}secret`)
    await expect(row.getByRole('button', { name: 'Rotar secreto' })).toHaveCount(0)
    id = (await api('GET', '/api/webhooks')).body.webhooks.find((h) => h.description === `${RUN}-teams`).id

    await row.getByRole('button', { name: 'Probar' }).click()
    await expect(row.getByTestId('webhook-delivery').first()).toContainText('entregado', { timeout: 20_000 })
    expect(got).toHaveLength(1)
    expect(got[0].url).toContain(`sig=${RUN}secret`)
    const card = JSON.parse(got[0].body).attachments[0]
    expect(card.contentType).toBe('application/vnd.microsoft.card.adaptive')
    expect(card.content.body[1].text).toContain('Prueba de Stratum')

    await row.getByRole('button', { name: 'Eliminar' }).click()
    await expect(row).toHaveCount(0)
    id = null
  } finally {
    if (id) await api('DELETE', `/api/webhooks/${id}`)
    server.close()
  }
})

// --- audit log -------------------------------------------------------------------------

test('audit log: everything above is recorded, refusals included', async () => {
  await page.goto('/audit')
  // The page shows 100 entries at a time; this run makes more than that.
  await expect(page.getByText('Intento sin permiso').first()).toBeVisible()
  const more = page.getByRole('button', { name: 'Cargar más' })
  const rows = page.getByRole('region', { name: 'Auditoría' }).locator('tbody tr')
  for (let i = 0; i < 5 && await more.isVisible(); i++) {
    const n = await rows.count()
    await more.click()
    await expect(rows).not.toHaveCount(n)
  }
  for (const text of ['Agregó un proveedor', 'Revocó un proveedor', 'Registró un gateway', 'Rotó el token de un gateway',
    'Dio de baja un gateway', 'Creó una persona', 'Intento sin permiso', 'Cambió su contraseña',
    'Activó la verificación en dos pasos', 'Reinició la verificación en dos pasos de una persona',
    'Creó un equipo', 'Eliminó un equipo', 'Creó un webhook', 'Eliminó un webhook', ...(created.oauth ? ['Creó un cliente OAuth', 'Revocó un cliente OAuth'] : []), ...(IDP ? ['Configuró el ingreso con SSO', 'Quitó el ingreso con SSO'] : [])]) {
    await expect(page.getByText(text).first(), text).toBeVisible()
  }
  if (GATEWAY) await expect(page.getByText('Revocó la key de un agente').first()).toBeVisible()
  await page.getByLabel('Resultado').selectOption('denied')
  await expect(page.getByText('Intento sin permiso').first()).toBeVisible()
  await expect(page.getByText('Registró un gateway')).toHaveCount(0)
})

// --- on a phone -----------------------------------------------------------------------

test('brand: the owner sets a color and a logo in Marca, publishes, and the console takes them (ADR-0031)', async () => {
  await page.goto('/brand')
  await expect(page.getByRole('heading', { level: 1, name: 'Marca' })).toBeVisible()
  await expect(nav().getByRole('link', { name: 'Marca' })).toBeVisible()
  await page.getByTestId('brand-primary').fill('#1f3fae')
  // The report and the preview follow what is typed.
  await expect(page.getByTestId('brand-contrast')).toContainText('#1f3fae')
  // A 1×1 PNG as the logo for the dark side bar.
  const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
  await page.getByTestId('brand-upload-logo_dark').setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: pixel })
  await expect(page.getByTestId('brand-slot-logo_dark').locator('img')).toBeVisible()
  // An SVG is refused whatever it is called.
  await page.getByTestId('brand-upload-icon').setInputFiles({ name: 'icon.png', mimeType: 'image/png', buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>') })
  await expect(page.getByRole('alert').filter({ hasText: 'PNG, WebP o JPEG' })).toBeVisible()
  await page.getByTestId('brand-msg-help').fill(`${RUN}: mesa de ayuda`)
  await page.getByTestId('brand-note').fill(RUN)
  created.brand = true
  await page.getByTestId('brand-publish').click()
  await page.waitForLoadState('load')
  await expect(page.getByTestId('brand-status')).toContainText('En uso: versión')
  // This console: its colors over Stratum's, and the logo in the side bar.
  await expect(page.locator('style#stratum-brand')).toHaveCount(1)
  expect(await page.locator('style#stratum-brand').textContent()).toContain('--st-accent: 31 63 174;')
  await expect(page.getByTestId('brand-logo')).toBeVisible()
  await expect(page.getByTestId('brand-versions')).toContainText(RUN)
})

test('on a phone: no page is wider than the screen; tables become one block per row', async () => {
  await page.setViewportSize({ width: 390, height: 844 })
  try {
    for (const path of ['/', '/providers', '/models', '/gateways', '/users', '/teams', '/policy', '/usage', '/logs', '/alerts', '/webhooks', '/machine-clients', '/audit', '/account', '/brand']) {
      await page.goto(path)
      await page.waitForLoadState('networkidle')
      const widths = await page.evaluate(() => {
        const main = document.querySelector('main')
        return { page: document.documentElement.scrollWidth, main: main ? main.scrollWidth - main.clientWidth : 0, view: window.innerWidth }
      })
      expect(widths.page, path).toBeLessThanOrEqual(widths.view)
      expect(widths.main, path).toBeLessThanOrEqual(1)
    }
    // The menu holds the sections.
    await page.getByRole('button', { name: 'Menú' }).click()
    await expect(page.getByRole('navigation', { name: 'Consola' }).getByRole('link', { name: 'Usuarios' })).toBeVisible()
  } finally {
    await page.setViewportSize({ width: 1280, height: 720 })
  }
})

// Accessibility: axe-core with WCAG 2.2 A and AA on every section, and on a
// form in a modal.
test('accessible: axe finds nothing in the sections and in a modal', async () => {
  const tags = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']
  const found = []
  const check = async (where) => {
    const { violations } = await new AxeBuilder({ page }).withTags(tags).analyze()
    found.push(...violations.flatMap(v => v.nodes.map(n =>
      `${where}: ${v.id} (${v.impact}) ${n.target.join(' ')} ${JSON.stringify(n.any?.[0]?.data ?? '')} ${n.html.slice(0, 140)}`)))
  }
  for (const path of ['/', '/providers', '/models', '/mcp', '/gateways', '/apps', '/users', '/agents', '/teams', '/policy',
    '/usage', '/logs', '/alerts', '/sso', '/service-tokens', '/machine-clients', '/webhooks', '/audit', '/account', '/brand']) {
    await page.goto(path)
    await page.waitForLoadState('networkidle')
    await check(path)
  }
  await page.goto('/gateways')
  await page.getByRole('button', { name: 'Registrar gateway' }).click()
  await expect(dialog('Registrar gateway')).toBeVisible()
  await check('modal')
  await dialog('Registrar gateway').getByRole('button', { name: 'Cancelar' }).click()
  console.log(found.join('\n') || 'axe: nada')
  expect(found).toEqual([])
})

// English (lib/i18n.js): chosen in My account, the console follows at once,
// pages and API messages; the organization's language comes back when the
// person clears theirs. Before signing in, the sign-in page has its own switch.
test('english: the owner switches the console to English, and back', async () => {
  await page.goto('/account')
  await page.locator('#locale').selectOption('en')
  await expect(page.getByRole('heading', { level: 1, name: 'My account' })).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute('lang', 'en')
  for (const name of ['Home', 'Providers', 'Models', 'Gateways', 'Users', 'Agents', 'Policies', 'Usage', 'Audit']) {
    await expect(nav().getByRole('link', { name, exact: true })).toBeVisible()
  }
  const sections = { '/policy': 'Policies', '/teams': 'Teams', '/usage': 'Usage', '/logs': 'Requests', '/alerts': 'Alerts', '/organization': 'My organization' }
  const shots = process.env.STRATUM_E2E_SCREENSHOTS
  for (const [path, name] of Object.entries(sections)) {
    await page.goto(path)
    await expect(page.getByRole('heading', { level: 1, name })).toBeVisible()
    if (shots) {
      await page.waitForLoadState('networkidle')
      await page.screenshot({ path: `${shots}/en${path.replace(/\//g, '-')}.png`, fullPage: true })
    }
  }
  // API messages too: the session's language.
  const refused = await api('POST', '/api/teams', {})
  expect(refused.status).toBe(400)
  expect(refused.body.message).toBe('The team needs a name.')
  // Accessible in English as well.
  const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze()
  expect(violations.map(v => v.id)).toEqual([])

  await page.goto('/account')
  await page.locator('#locale').selectOption('')
  await expect(page.getByRole('heading', { level: 1, name: 'Mi cuenta' })).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute('lang', 'es')
  expect((await api('POST', '/api/teams', {})).body.message).toBe('El equipo necesita un nombre.')
})

test('english: the sign-in page has a switch of its own', async ({ browser }) => {
  const other = await (await browser.newContext()).newPage()
  await other.goto('/login')
  await expect(other.getByRole('heading', { level: 1, name: 'Ingresa a tu organización' })).toBeVisible()
  await other.getByRole('button', { name: 'English' }).click()
  await expect(other.getByRole('heading', { level: 1, name: 'Sign in to your organization' })).toBeVisible()
  await other.getByRole('button', { name: 'Español' }).click()
  await expect(other.getByRole('heading', { level: 1, name: 'Ingresa a tu organización' })).toBeVisible()
  await other.close()
})

test('sign-out: the session ends on the server too', async () => {
  const cookies = await page.context().cookies()
  await signOut()
  await page.context().addCookies(cookies.filter((c) => c.name === 'stratum_session'))
  expect((await api('GET', '/api/users')).status).toBe(401)
})
