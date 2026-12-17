/**
 * lib/brand-store.js — where an organization's brand is kept (ADR-0031,
 * migration 072): its draft, its published versions and its images.
 * lib/brand.js says what a brand holds and derives its colors.
 */

import { createHash } from 'node:crypto'
import { HttpError } from './http-error.js'
import { L } from './i18n.js'
import { ASSETS, assetsOf, brandAllowed, deriveColors, emptySpec, sniffImage } from './brand.js'
import { hashToken } from './session.js'
import { trimTransparent } from './png.js'

const badRequest = (message) => new HttpError(400, 'bad_request', message)

/** Whether the organization's plan gives it a brand (ADR-0020: features null, the installation decides). */
export async function allowedFor(db, orgId) {
  const { rows: [o] } = await db.query('SELECT features FROM organizations WHERE id = $1', [orgId])
  return brandAllowed(o?.features ?? null)
}

export async function assertAllowed(db, orgId) {
  if (!(await allowedFor(db, orgId))) {
    throw new HttpError(403, 'plan', L('Tu plan no incluye la marca propia. Pídela a quien administra Stratum.'))
  }
}

/** The draft, and which version is in use. */
export async function loadBrand(db, orgId) {
  const { rows: [b] } = await db.query(
    `SELECT draft, draft_updated_at, draft_updated_by, published_version FROM org_brands WHERE org_id = $1`, [orgId])
  return {
    draft: b?.draft && Object.keys(b.draft).length ? { ...emptySpec(), ...b.draft } : emptySpec(),
    draftUpdatedAt: b?.draft_updated_at ?? null,
    draftUpdatedBy: b?.draft_updated_by ?? null,
    publishedVersion: b?.published_version ?? null,
  }
}

/** Fails unless every image the brand names is one the organization uploaded. */
async function assertAssets(db, orgId, spec) {
  const shas = assetsOf(spec)
  if (!shas.length) return
  const { rows } = await db.query(
    'SELECT sha256 FROM org_brand_assets WHERE org_id = $1 AND sha256 = ANY($2::text[])', [orgId, shas])
  if (rows.length !== shas.length) throw badRequest(L('Una de las imágenes no está subida: súbela de nuevo.'))
}

export async function saveDraft(db, orgId, spec, by) {
  await assertAssets(db, orgId, spec)
  await db.query(
    `INSERT INTO org_brands (org_id, draft, draft_updated_at, draft_updated_by) VALUES ($1, $2, now(), $3)
     ON CONFLICT (org_id) DO UPDATE SET draft = EXCLUDED.draft, draft_updated_at = now(), draft_updated_by = EXCLUDED.draft_updated_by`,
    [orgId, JSON.stringify(spec), by])
}

/**
 * Publishes the draft as a new version, or an earlier version again
 * (`number`). Returns the version now in use.
 */
export async function publish(db, orgId, { by, note = '', number = null }) {
  const client = await db.connect()
  try {
    await client.query('BEGIN')
    await client.query(
      `INSERT INTO org_brands (org_id) VALUES ($1) ON CONFLICT (org_id) DO NOTHING`, [orgId])
    const { rows: [b] } = await client.query('SELECT draft FROM org_brands WHERE org_id = $1 FOR UPDATE', [orgId])
    let n = number
    if (n == null) {
      const spec = { ...emptySpec(), ...b.draft }
      if (!spec.primary && !assetsOf(spec).length && !Object.keys(spec.messages ?? {}).length) {
        throw badRequest(L('La marca está vacía: elige un color, una imagen o un mensaje.'))
      }
      await assertAssets(client, orgId, spec)
      const { rows: [{ next }] } = await client.query(
        'SELECT COALESCE(max(number), 0) + 1 AS next FROM org_brand_versions WHERE org_id = $1', [orgId])
      n = next
      await client.query(
        `INSERT INTO org_brand_versions (org_id, number, spec, published_by, note) VALUES ($1, $2, $3, $4, $5)`,
        [orgId, n, JSON.stringify(spec), by, String(note ?? '').slice(0, 300)])
    } else {
      const { rows: [v] } = await client.query('SELECT 1 FROM org_brand_versions WHERE org_id = $1 AND number = $2', [orgId, n])
      if (!v) throw new HttpError(404, 'not_found', L('Esa versión no existe.'))
    }
    await client.query('UPDATE org_brands SET published_version = $2 WHERE org_id = $1', [orgId, n])
    await client.query('COMMIT')
      return n
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    throw err
  } finally {
    client.release()
  }
}

/** Stratum's own look again; the versions stay. Returns the version it left, or null. */
export async function unpublish(db, orgId) {
  const { rows: [b] } = await db.query(
    `UPDATE org_brands n SET published_version = NULL FROM org_brands o
      WHERE n.org_id = $1 AND o.org_id = n.org_id RETURNING o.published_version AS was`, [orgId])
  return b?.was ?? null
}

export async function listVersions(db, orgId) {
  const { rows } = await db.query(
    `SELECT number, spec, published_at, published_by, note FROM org_brand_versions
      WHERE org_id = $1 ORDER BY number DESC LIMIT 50`, [orgId])
  return rows
}

// A published version never changes (its images are named by their
// hash), so it is kept by organization and number. Which number is in use
// is read every time: one row by its key, and every instance of the
// console, and each of its bundles, sees a publication at once.
const cache = new Map()
const CACHE_MAX = 500

/**
 * The brand in use: its version, what it holds, its colors for both
 * themes and its images. Null without one, or when the plan does not give
 * it.
 */
export async function publishedBrand(db, orgId) {
  const { rows: [r] } = await db.query(
    `SELECT b.published_version AS number, o.features
       FROM organizations o LEFT JOIN org_brands b ON b.org_id = o.id
      WHERE o.id = $1`, [orgId])
  if (!r?.number || !brandAllowed(r.features ?? null)) return null
  const key = `${orgId}:${r.number}`
  if (cache.has(key)) return cache.get(key)
  const { rows: [v] } = await db.query(
    'SELECT spec, published_at FROM org_brand_versions WHERE org_id = $1 AND number = $2', [orgId, r.number])
  if (!v) return null
  const spec = { ...emptySpec(), ...v.spec }
  const shas = assetsOf(spec)
  const { rows: meta } = shas.length
    ? await db.query('SELECT sha256, mime, width, height FROM org_brand_assets WHERE org_id = $1 AND sha256 = ANY($2::text[])', [orgId, shas])
    : { rows: [] }
  const byHash = Object.fromEntries(meta.map(m => [m.sha256, { sha256: m.sha256, mime: m.mime, width: m.width, height: m.height }]))
  const value = {
    version: r.number,
    published_at: v.published_at,
    primary: spec.primary,
    secondary: spec.secondary,
    colors: deriveColors(spec),
    assets: Object.fromEntries(Object.entries(spec.assets).filter(([, sha]) => byHash[sha]).map(([k, sha]) => [k, byHash[sha]])),
    messages: spec.messages,
  }
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value)
  cache.set(key, value)
  return value
}

/** The organization of a console session cookie, without touching the session. */
export async function orgOfSessionToken(db, token) {
  if (typeof token !== 'string' || token.length < 32 || token.length > 128) return null
  const { rows: [s] } = await db.query(
    `SELECT org_id FROM console_sessions WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > now()`,
    [hashToken(token)])
  return s?.org_id ?? null
}

/**
 * Stores an uploaded image, told by its bytes (lib/brand.js sniffImage),
 * within the size of its kind. A PNG logo without its transparent
 * margins. Returns what it is, and what was trimmed (null: nothing).
 */
export async function putAsset(db, orgId, kind, buf, by) {
  const limit = ASSETS[kind]
  if (!limit) throw badRequest(L('Imagen desconocida: {k}.', { k: kind }))
  if (!buf?.length) throw badRequest(L('El archivo está vacío.'))
  if (buf.length > limit.max) throw badRequest(L('La imagen pesa más de {kb} KB.', { kb: Math.round(limit.max / 1024) }))
  let img = sniffImage(buf)
  if (!img) throw badRequest(L('Solo PNG, WebP o JPEG, de hasta 4096 px por lado.'))
  // A logo's transparent margins go: wherever it is shown, its height is
  // bounded, and margins made it small (lib/png.js; PNG only).
  let trimmed = null
  if (img.mime === 'image/png' && (kind === 'logo_light' || kind === 'logo_dark')) {
    const t = trimTransparent(buf)
    if (t && t.buf.length <= limit.max) {
      buf = t.buf
      img = { mime: 'image/png', width: t.width, height: t.height }
      trimmed = t.trimmed
    }
  }
  const sha256 = createHash('sha256').update(buf).digest('hex')
  await db.query(
    `INSERT INTO org_brand_assets (org_id, sha256, mime, bytes, width, height, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (org_id, sha256) DO NOTHING`,
    [orgId, sha256, img.mime, buf, img.width, img.height, by])
  return { sha256, ...img, bytes: buf.length, trimmed }
}

export async function getAsset(db, orgId, sha256) {
  if (!/^[0-9a-f]{64}$/.test(sha256 ?? '')) return null
  const { rows: [a] } = await db.query(
    'SELECT mime, bytes, width, height FROM org_brand_assets WHERE org_id = $1 AND sha256 = $2', [orgId, sha256])
  return a ?? null
}
