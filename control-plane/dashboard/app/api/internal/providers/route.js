/**
 * Provider configurations of the session's organization (provider_configs:
 * what gateways read in the sync).
 *
 * GET    /api/internal/providers            — list; never a credential, only its last 4 characters
 * POST   /api/internal/providers            — add one; or replace the one for that provider, when it has one
 *                                            and the body does not say { add: true }
 * PATCH  /api/internal/providers?id=pc_...  — change name, address, enabled, groups, data terms, routes only, or the credential
 * DELETE /api/internal/providers?id=pc_...  — revoke: the credential is discarded, gateways drop it in the next sync
 *
 * Credentials are stored encrypted (lib/secrets.js) and never returned.
 *
 * gateway_groups (ADR-0030): the gateway groups it is available in; null
 * for every group. A provider may have several configurations, as long as
 * no group has two enabled ones (lib/gateway-groups.js).
 *
 * zdr, no_training, data_terms_note (migration 074): what the organization
 * says its agreement with the provider promises (no data kept, no training
 * on it) and what backs it. Stratum cannot verify it; policies can require
 * it, and gateways hold teams to it.
 *
 * routes_only (migration 077): the configuration serves only the route
 * targets that name it, not requests to its provider by name. It does not
 * count for "one enabled configuration per provider in a group", so a
 * route can go from one region or account of a provider to another. A
 * configuration that a route names cannot be deleted under it.
 */

import { route, readJson, json, badRequest, notFound, conflict, HttpError } from '@/lib/route'
import { audit } from '@/lib/audit'
import { encryptSecret, secretHint } from '@/lib/secrets'
import { describe, providerName, baseUrl, extraConfig, testable, PROVIDERS, defaultBase, awsCredential } from '@/lib/providers'
import { googleKey } from '@/lib/mcp'
import { randomBytes } from 'crypto'
import { syncIntervalS } from '@/lib/sync-interval'
import { readGroupList, checkProviderGroups } from '@/lib/gateway-groups'
import { L } from '../../../../lib/i18n.js'

export const dynamic = 'force-dynamic'

const COLUMNS = `id, provider, display_name, base_url, extra_config, enabled, version, updated_at,
                 api_key_hint, key_updated_by, key_updated_at, gateway_groups::text[] AS gateway_groups,
                 zdr, no_training, data_terms_note, data_terms_updated_by, data_terms_updated_at, routes_only`

const NOTE_MAX = 500

function encrypt(value) {
  try {
    return encryptSecret(value)
  } catch {
    throw new HttpError(500, 'encryption_failed', L('No se pudo cifrar la credencial: revisa STRATUM_ENCRYPTION_KEY.'))
  }
}

function credential(value, info, { required }) {
  if (value == null || value === '') {
    if (required && info.key) throw badRequest(L('La API key es obligatoria para este proveedor.'))
    return null
  }
  // Claude on Google Cloud: a service account's JSON key (ADR-0032).
  if (info.google) return googleKey(value).json
  // Claude in Amazon Bedrock: an access key as JSON, or a Bedrock API key (ADR-0035).
  if (info.aws) return awsCredential(value).stored
  if (typeof value !== 'string' || value.trim().length > 4096) throw badRequest(L('API key inválida.'))
  return value.trim()
}

/** What the list shows of a credential: a service account's email, an access key's ID, or the key's end. */
function hintOf(key, info) {
  if (key && info.aws) return awsCredential(key).hint
  return key && info.google ? googleKey(key).clientEmail : secretHint(key)
}

function displayName(value, fallback) {
  if (value == null || value === '') return fallback
  if (typeof value !== 'string' || !value.trim()) throw badRequest(L('Nombre inválido.'))
  return value.trim().slice(0, 100)
}

function mark(value, name) {
  if (typeof value !== 'boolean') throw badRequest(L('{name} tiene que ser true o false.', { name }))
  return value
}

/** The routes that name a configuration (migration 077), by name. */
async function routesNaming(db, orgId, id) {
  const { rows } = await db.query(
    `SELECT name FROM model_aliases
      WHERE org_id = $1 AND EXISTS (SELECT 1 FROM jsonb_array_elements(targets) t WHERE t->>'config' = $2)
      ORDER BY name`, [orgId, id])
  return rows.map(r => r.name)
}

function termsNote(value) {
  if (value == null || value === '') return null
  if (typeof value !== 'string') throw badRequest(L('El respaldo tiene que ser un texto.'))
  const text = value.trim()
  if (text.length > NOTE_MAX) throw badRequest(L('El respaldo tiene hasta {NOTE_MAX} caracteres.', { NOTE_MAX }))
  return text || null
}

/** The data terms a body sets, or null when it sets none. */
function dataTerms(body) {
  const out = {}
  if (body.zdr !== undefined) out.zdr = mark(body.zdr, 'zdr')
  if (body.no_training !== undefined) out.no_training = mark(body.no_training, 'no_training')
  if (body.data_terms_note !== undefined) out.data_terms_note = termsNote(body.data_terms_note)
  return Object.keys(out).length ? out : null
}

function withLabels(row) {
  const info = describe(row.provider)
  return {
    ...row,
    provider_label: info?.label ?? row.provider,
    protocol: info?.protocol ?? 'openai',
    default_base_url: defaultBase(row.provider, row.extra_config),
    testable: testable(row.provider, row.base_url),
  }
}

export const GET = route('providers.read', async (req, { session, db }) => {
  const { rows } = await db.query(
    `SELECT ${COLUMNS} FROM provider_configs
      WHERE org_id = $1 AND revoked = false
      ORDER BY provider, display_name`,
    [session.orgId])
  return json({
    providers: rows.map(withLabels),
    // How long a change takes to reach gateways, at most.
    sync_interval_s: syncIntervalS(),
    presets: Object.entries(PROVIDERS).map(([id, p]) => ({
      id, label: p.label, protocol: p.protocol, base: p.base, keyRequired: p.key, google: !!p.google, aws: !!p.aws,
      category: p.category, free: p.free, docs: p.docs, testable: testable(id),
    })),
  })
})

export const POST = route('providers.manage', async (req, { session, db }) => {
  const body = await readJson(req)
  const provider = providerName(body.provider)
  const info = describe(provider)
  const key = credential(body.api_key, info, { required: true })
  const values = {
    display_name: displayName(body.display_name, info.custom ? provider.slice('custom-'.length) : info.label),
    base_url:     baseUrl(body.base_url, info),
    extra_config: extraConfig(body.extra_config, provider),
  }

  const groups = await readGroupList(db, session.orgId, body.gateway_groups)
  const add = body.add === true
  const routesOnly = body.routes_only === undefined ? null : mark(body.routes_only, 'routes_only')
  // Replacing keeps the marks the configuration had, unless the body says.
  const terms = dataTerms(body)

  // Without { add: true }, as before several configurations of one provider
  // existed: the one it has is replaced (scripts that set a provider up
  // again stay as they were); with several, which one is not clear.
  const { rows: existing } = add ? { rows: [] } : await db.query(
    'SELECT id, gateway_groups::text[] AS gateway_groups, routes_only FROM provider_configs WHERE org_id = $1 AND provider = $2 AND revoked = false',
    [session.orgId, provider])
  if (existing.length > 1) {
    throw conflict(L('Este proveedor tiene varias configuraciones: cambia una (PATCH con su id) o agrega otra ({ add: true }).'))
  }
  // Replacing keeps where it was available, unless the body says.
  const where = body.gateway_groups !== undefined ? groups : (existing[0]?.gateway_groups ?? null)
  // Replacing keeps whether it serves only routes, unless the body says.
  const onlyRoutes = routesOnly ?? existing[0]?.routes_only ?? false
  await checkProviderGroups(db, session.orgId, { id: existing[0]?.id ?? null, provider, groups: where, routesOnly: onlyRoutes })

  let row
  try {
    if (existing[0]) {
      ;({ rows: [row] } = await db.query(
        `UPDATE provider_configs
            SET display_name = $3, api_key_encrypted = $4, base_url = $5, extra_config = $6::jsonb,
                enabled = true, api_key_hint = $7, key_updated_by = $8, key_updated_at = now(),
                gateway_groups = $9::uuid[], routes_only = $10
          WHERE id = $1 AND org_id = $2
          RETURNING ${COLUMNS}`,
        [existing[0].id, session.orgId, values.display_name, encrypt(key ?? ''), values.base_url,
         JSON.stringify(values.extra_config), hintOf(key, info), session.email, where, onlyRoutes]))
    } else {
      ;({ rows: [row] } = await db.query(
        `INSERT INTO provider_configs
           (id, org_id, provider, display_name, api_key_encrypted, base_url, extra_config,
            api_key_hint, key_updated_by, key_updated_at, gateway_groups, routes_only)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, now(), $10::uuid[], $11)
         RETURNING ${COLUMNS}`,
        [`pc_${randomBytes(16).toString('hex')}`, session.orgId, provider, values.display_name, encrypt(key ?? ''),
         values.base_url, JSON.stringify(values.extra_config), hintOf(key, info), session.email, where, onlyRoutes]))
    }
  } catch (err) {
    if (err.code === '23505') throw conflict(L('Otra persona acaba de configurar este proveedor. Recarga la página.'))
    throw err
  }
  if (terms) {
    ;({ rows: [row] } = await db.query(
      `UPDATE provider_configs
          SET zdr = COALESCE($3, zdr), no_training = COALESCE($4, no_training),
              data_terms_note = CASE WHEN $5 THEN $6 ELSE data_terms_note END,
              data_terms_updated_by = $7, data_terms_updated_at = now()
        WHERE id = $1 AND org_id = $2
        RETURNING ${COLUMNS}`,
      [row.id, session.orgId, terms.zdr ?? null, terms.no_training ?? null,
       'data_terms_note' in terms, terms.data_terms_note ?? null, session.email]))
  }

  await audit(db, {
    req, session, action: existing[0] ? 'provider.replace' : 'provider.create',
    targetType: 'provider_config', targetId: row.id,
    details: { provider, displayName: values.display_name, baseUrl: values.base_url, credential: key ? 'set' : 'none', gatewayGroups: where,
               routesOnly: onlyRoutes, ...(terms ? { dataTerms: terms } : {}) },
  })
  return json(withLabels(row), existing[0] ? 200 : 201)
})

export const PATCH = route('providers.manage', async (req, { session, db }) => {
  const id = new URL(req.url).searchParams.get('id')
  if (!id) throw badRequest(L('id es obligatorio.'))
  const { rows: [cur] } = await db.query(
    'SELECT id, provider, enabled, routes_only, gateway_groups::text[] AS gateway_groups FROM provider_configs WHERE id = $1 AND org_id = $2 AND revoked = false', [id, session.orgId])
  if (!cur) throw notFound(L('Proveedor no encontrado.'))
  const info = describe(cur.provider) ?? { label: cur.provider, protocol: 'openai', base: null, key: false, custom: true }
  const body = await readJson(req)

  const fields = []
  const values = []
  const changed = []
  const set = (col, val, label) => { values.push(val); fields.push(`${col} = $${values.length}`); if (label) changed.push(label) }

  if (body.display_name !== undefined) set('display_name', displayName(body.display_name, info.label), 'displayName')
  if (body.base_url !== undefined) set('base_url', baseUrl(body.base_url, info), 'baseUrl')
  if (body.extra_config !== undefined) set('extra_config', JSON.stringify(extraConfig(body.extra_config, cur.provider)), 'extraConfig')
  if (body.enabled !== undefined) {
    if (typeof body.enabled !== 'boolean') throw badRequest(L('enabled tiene que ser true o false.'))
    set('enabled', body.enabled, 'enabled')
  }
  // Where it is available (ADR-0030); null: every group.
  let groups = cur.gateway_groups
  if (body.gateway_groups !== undefined) {
    groups = await readGroupList(db, session.orgId, body.gateway_groups)
    set('gateway_groups', groups, 'gatewayGroups')
    fields[fields.length - 1] += '::uuid[]'
  }
  // Only for routes that name it (migration 077), or for the provider too.
  let routesOnly = cur.routes_only
  if (body.routes_only !== undefined) {
    routesOnly = mark(body.routes_only, 'routes_only')
    set('routes_only', routesOnly, 'routesOnly')
  }
  if (body.gateway_groups !== undefined || body.enabled === true || body.routes_only === false) {
    await checkProviderGroups(db, session.orgId, { id, provider: cur.provider, groups, enabled: body.enabled ?? cur.enabled, routesOnly })
  }
  // The data terms, with who said them and when (ISO/IEC 42001: suppliers).
  const terms = dataTerms(body)
  if (terms) {
    if ('zdr' in terms) set('zdr', terms.zdr, 'zdr')
    if ('no_training' in terms) set('no_training', terms.no_training, 'noTraining')
    if ('data_terms_note' in terms) set('data_terms_note', terms.data_terms_note, 'dataTermsNote')
    set('data_terms_updated_by', session.email)
    fields.push('data_terms_updated_at = now()')
  }
  if (body.api_key !== undefined) {
    const key = credential(body.api_key, info, { required: true })
    set('api_key_encrypted', encrypt(key ?? ''), 'credential')
    set('api_key_hint', hintOf(key, info))
    set('key_updated_by', session.email)
    fields.push('key_updated_at = now()')
  }
  if (!changed.length) throw badRequest(L('Nada para actualizar.'))

  values.push(id, session.orgId)
  const { rows: [row] } = await db.query(
    `UPDATE provider_configs SET ${fields.join(', ')}
      WHERE id = $${values.length - 1} AND org_id = $${values.length} AND revoked = false
      RETURNING ${COLUMNS}`,
    values)
  if (!row) throw notFound(L('Proveedor no encontrado.'))
  await audit(db, {
    req, session, action: 'provider.update', targetType: 'provider_config', targetId: id,
    details: {
      provider: cur.provider, changed,
      ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
      ...(body.gateway_groups !== undefined ? { gatewayGroups: groups } : {}),
      ...(body.routes_only !== undefined ? { routesOnly } : {}),
      ...(terms ? { dataTerms: terms } : {}),
    },
  })
  return json(withLabels(row))
})

export const DELETE = route('providers.manage', async (req, { session, db }) => {
  const id = new URL(req.url).searchParams.get('id')
  if (!id) throw badRequest(L('id es obligatorio.'))
  // A route that names it would lose a target without anyone deciding it.
  const routes = await routesNaming(db, session.orgId, id)
  if (routes.length) {
    throw conflict(L('La usan estas rutas: {v1}. Quítala de ellas primero.', { v1: routes.map(n => `stratum/${n}`).join(', ') }))
  }
  const { rows } = await db.query(
    `UPDATE provider_configs SET revoked = true, api_key_encrypted = '', api_key_hint = NULL
      WHERE id = $1 AND org_id = $2 AND revoked = false
      RETURNING id, provider`,
    [id, session.orgId])
  if (!rows[0]) throw notFound(L('Proveedor no encontrado.'))
  await audit(db, { req, session, action: 'provider.revoke', targetType: 'provider_config', targetId: id, details: { provider: rows[0].provider } })
  return json({ revoked: id, provider: rows[0].provider })
})
