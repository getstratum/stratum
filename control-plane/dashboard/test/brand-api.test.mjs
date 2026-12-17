// The organization's brand through its routes (ADR-0031, migration 072):
// who edits and who reads, the images told by their bytes, publishing,
// going back to a version, removing it, and the plan that gives it.
//
//   DATABASE_URL=postgres://... node --import ./test/register.mjs --test test/
//
// Skipped without DATABASE_URL.

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID, randomBytes, createHash } from 'node:crypto'

process.env.STRATUM_ENCRYPTION_KEY ??= randomBytes(32).toString('hex')
const { NextRequest } = await import('next/server.js')
const pg = (await import('pg')).default
const { hashPassword } = await import('../lib/password.js')
const { closeDb } = await import('../lib/db.js')

const url = process.env.DATABASE_URL
const skip = url ? false : 'DATABASE_URL not set'
const PASSWORD = 'correct horse battery'
let db
const orgs = []
const sql = async (text, params = []) => (await db.query(text, params)).rows

const mods = {}
async function call(path, method, { as, body, raw, query = '', params = {}, headers: extra = {} } = {}) {
  mods[path] ??= await import(`../app/api/${path}/route.js`)
  const headers = { ...extra }
  if (as) headers.cookie = `stratum_session=${as}`
  if (body !== undefined) headers['content-type'] = 'application/json'
  const req = new NextRequest(`http://console.test/api/${path}${query}`, {
    method, headers, body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined),
  })
  const res = await mods[path][method](req, { params: Promise.resolve(params) })
  const buf = Buffer.from(await res.arrayBuffer())
  let parsed = null
  if ((res.headers.get('content-type') ?? '').includes('json') && buf.length) parsed = JSON.parse(buf.toString())
  return { status: res.status, body: parsed, bytes: buf, headers: res.headers }
}

async function org() {
  const id = randomUUID()
  orgs.push(id)
  await sql('INSERT INTO organizations (id, name) VALUES ($1, $2)', [id, `brand-${id.slice(0, 8)}`])
  const [team] = await sql(`INSERT INTO teams (org_id, name) VALUES ($1, 'Ventas') RETURNING id`, [id])
  const hash = await hashPassword(PASSWORD)
  const out = { id, team: team.id }
  for (const role of ['owner', 'admin', 'auditor', 'team_manager']) {
    const email = `${role}-${id.slice(0, 8)}@example.com`
    await sql(`INSERT INTO users (org_id, team_id, email, role, password_hash) VALUES ($1, $2, $3, $4, $5)`, [id, team.id, email, role, hash])
    const r = await (await import('../app/api/session/route.js')).POST(new NextRequest('http://console.test/api/session', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: PASSWORD }),
    }))
    const cookie = r.cookies.get('stratum_session').value
    await sql('UPDATE console_sessions SET enrollment_only = false WHERE token_hash = $1', [createHash('sha256').update(cookie).digest('hex')])
    out[role] = cookie
  }
  return out
}

function png(w = 320, h = 80) {
  const b = Buffer.alloc(64)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b)
  b.write('IHDR', 12, 'ascii'); b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20)
  return b
}

let A
before(async () => {
  if (!url) return
  db = new pg.Pool({ connectionString: url, max: 2 })
  A = await org()
})
after(async () => {
  if (!db) return
  await sql('DELETE FROM organizations WHERE id = ANY($1::uuid[])', [orgs])
  await db.end()
  await closeDb()
})

test('brand: an owner uploads, saves, publishes, goes back and removes; others read', { skip }, async () => {
  // Images, by their bytes.
  const up = (as, kind, raw, type = 'image/png') => call('brand/assets', 'POST', { as, query: `?kind=${kind}`, raw, headers: { 'content-type': type } })
  assert.equal((await up(A.admin, 'logo_light', png())).status, 403)
  const logo = await up(A.owner, 'logo_light', png())
  assert.equal(logo.status, 201, JSON.stringify(logo.body))
  assert.deepEqual([logo.body.mime, logo.body.width, logo.body.height], ['image/png', 320, 80])
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')
  assert.equal((await up(A.owner, 'logo_light', svg, 'image/png')).status, 400, 'an SVG named PNG is still an SVG')
  assert.equal((await up(A.owner, 'banner', png())).status, 400)
  // A logo with transparent margins comes back without them; an icon keeps its own.
  const { encodePng } = await import('../lib/png.js')
  const data = Buffer.alloc(100 * 40 * 4)
  for (let y = 10; y < 30; y++) for (let x = 20; x < 80; x++) data.set([31, 63, 174, 255], (y * 100 + x) * 4)
  const margins = encodePng({ width: 100, height: 40, data })
  const trimmed = await up(A.owner, 'logo_dark', margins)
  assert.equal(trimmed.status, 201, JSON.stringify(trimmed.body))
  assert.deepEqual([trimmed.body.width, trimmed.body.height, trimmed.body.trimmed], [60, 20, { top: 10, right: 20, bottom: 10, left: 20 }])
  const icon = await up(A.owner, 'icon', margins)
  assert.deepEqual([icon.body.width, icon.body.height, icon.body.trimmed], [100, 40, null])
  const big = Buffer.concat([png(), Buffer.alloc(600 * 1024)])
  assert.equal((await up(A.owner, 'icon', big)).status, 400)

  // Nothing published: Stratum's look.
  assert.deepEqual((await call('brand', 'GET', { as: A.owner })).body, { brand: null })
  assert.equal((await call('brand/publish', 'POST', { as: A.owner, body: {} })).status, 400, 'an empty brand')

  // The draft: Owners write it, Admins and Auditors read it, a Team manager neither.
  const spec = { primary: '#1F3FAE', assets: { logo_light: logo.body.sha256 }, messages: { es: { help: 'Mesa de ayuda: interno 4400' } } }
  assert.equal((await call('brand/draft', 'PUT', { as: A.admin, body: spec })).status, 403)
  const saved = await call('brand/draft', 'PUT', { as: A.owner, body: spec })
  assert.equal(saved.status, 200, JSON.stringify(saved.body))
  assert.equal(saved.body.draft.primary, '#1f3fae')
  assert.ok(saved.body.colors.report.length >= 6)
  assert.equal((await call('brand/draft', 'GET', { as: A.auditor })).status, 200)
  assert.equal((await call('brand/draft', 'GET', { as: A.team_manager })).status, 403)
  assert.equal((await call('brand/draft', 'PUT', { as: A.owner, body: { ...spec, assets: { icon: 'b'.repeat(64) } } })).status, 400, 'an image never uploaded')
  assert.equal((await call('brand/draft', 'PUT', { as: A.owner, body: { primary: 'azul' } })).status, 400)

  // Published: every page and app sees it; the same version answers 304.
  const v1 = await call('brand/publish', 'POST', { as: A.owner, body: { note: 'Lanzamiento' } })
  assert.deepEqual(v1.body, { published_version: 1 })
  const got = await call('brand', 'GET', { as: A.team_manager })
  assert.equal(got.status, 200)
  assert.equal(got.body.brand.version, 1)
  assert.equal(got.body.brand.tokens.light.accent, '#1f3fae')
  assert.equal(got.body.brand.assets.logo_light.sha256, logo.body.sha256)
  assert.equal(got.body.brand.messages.es.help, 'Mesa de ayuda: interno 4400')
  const etag = got.headers.get('etag')
  assert.equal((await call('brand', 'GET', { as: A.auditor, headers: { 'if-none-match': etag } })).status, 304)

  // The image, as an image that cannot run.
  const img = await call('brand/assets/[sha]', 'GET', { as: A.team_manager, params: { sha: logo.body.sha256 } })
  assert.equal(img.status, 200)
  assert.equal(img.headers.get('content-type'), 'image/png')
  assert.equal(img.headers.get('x-content-type-options'), 'nosniff')
  assert.ok(img.bytes.equals(png()))
  assert.equal((await call('brand/assets/[sha]', 'GET', { as: A.owner, params: { sha: 'c'.repeat(64) } })).status, 404)

  // A second version, then back to the first.
  await call('brand/draft', 'PUT', { as: A.owner, body: { ...spec, primary: '#c8f560' } })
  assert.deepEqual((await call('brand/publish', 'POST', { as: A.owner, body: {} })).body, { published_version: 2 })
  assert.notEqual((await call('brand', 'GET', { as: A.owner, headers: { 'if-none-match': etag } })).status, 304)
  assert.deepEqual((await call('brand/publish', 'POST', { as: A.owner, body: { version: 1 } })).body, { published_version: 1 })
  assert.equal((await call('brand/publish', 'POST', { as: A.owner, body: { version: 9 } })).status, 404)
  const versions = await call('brand/versions', 'GET', { as: A.admin })
  assert.deepEqual(versions.body.versions.map(v => v.number), [2, 1])
  assert.equal(versions.body.versions[1].note, 'Lanzamiento')
  assert.equal(versions.body.published_version, 1)

  // The session tells the side bar the logo and that Marca exists.
  const me = await call('session', 'GET', { as: A.admin })
  assert.equal(me.body.org.branding, true)
  assert.equal(me.body.brand.logo_light, logo.body.sha256)

  // Removed: Stratum's look again; the versions stay.
  assert.equal((await call('brand', 'DELETE', { as: A.admin })).status, 403)
  assert.equal((await call('brand', 'DELETE', { as: A.owner })).status, 200)
  assert.deepEqual((await call('brand', 'GET', { as: A.owner })).body, { brand: null })
  assert.equal((await call('brand/versions', 'GET', { as: A.owner })).body.versions.length, 2)

  const audit = await sql(`SELECT DISTINCT action FROM audit_log WHERE org_id = $1 AND action LIKE 'brand.%' AND result = 'ok'`, [A.id])
  assert.deepEqual(audit.map(a => a.action).sort(), ['brand.asset', 'brand.draft', 'brand.publish', 'brand.unpublish'])
})

test('brand: a plan without it shows none and refuses changes', { skip }, async () => {
  const B = await org()
  await call('brand/draft', 'PUT', { as: B.owner, body: { primary: '#1f3fae' } })
  await call('brand/publish', 'POST', { as: B.owner, body: {} })
  assert.equal((await call('brand', 'GET', { as: B.owner })).body.brand.version, 1)
  await sql(`UPDATE organizations SET features = ARRAY['portal'] WHERE id = $1`, [B.id])
  assert.deepEqual((await call('brand', 'GET', { as: B.owner })).body, { brand: null })
  const refused = await call('brand/draft', 'PUT', { as: B.owner, body: { primary: '#000000' } })
  assert.equal(refused.status, 403)
  assert.equal(refused.body.error, 'plan')
  assert.equal((await call('session', 'GET', { as: B.owner })).body.org.branding, false)
  await sql(`UPDATE organizations SET features = ARRAY['portal', 'branding'] WHERE id = $1`, [B.id])
  assert.equal((await call('brand/draft', 'PUT', { as: B.owner, body: { primary: '#000000' } })).status, 200)
})
