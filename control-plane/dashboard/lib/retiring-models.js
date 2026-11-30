/**
 * lib/retiring-models.js — telling an organization that a model it uses
 * retires (migration 053).
 *
 * The catalog says when a model retires (ai_models.deprecated_on, from the
 * feed). A model touches an organization when one of its policies names it
 * (by its ID or an alias, bare or as provider/model; a policy that allows
 * every model does not count), one of its routes has it as a target, or a
 * team used it in the last 30 days.
 *
 * Who is told, without setting anything up: the organization's Owners and
 * Admins, and the team managers of the teams it touches, by email
 * (STRATUM_SMTP_URL); also the active alerts of type "model_retiring" of
 * those teams, by their own channel (email or Slack). Twice: a month before
 * (31 days) and a week before (7 days); a model already retired that is
 * still named or used is told once, as "week". One message per
 * organization and round, listing every model newly due.
 *
 * Several control plane replicas claim each notice with an INSERT before
 * sending it. Modelos shows the same list whatever was sent.
 */

import { alertConfig, deliver } from './alert-delivery.js'
import { recipientLocale, withLocale } from './locale-server.js'
import { L, intlLocale } from './i18n.js'
import { emit } from './webhooks.js'

export const MONTH_DAYS = 31
export const WEEK_DAYS = 7
const USED_DAYS = 30

const fmt = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString(intlLocale(), { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })

/**
 * The models retiring within MONTH_DAYS (or retired in the last 30 days)
 * that touch `orgId`, soonest first:
 * [{ provider, model_id, name, deprecated_on, days, policies, routes, used, teams: [{ id, name }] }]
 */
export async function retiringFor(db, orgId, { today = new Date() } = {}) {
  const day = today.toISOString().slice(0, 10)
  const { rows } = await db.query(`
    WITH m AS (
      SELECT provider, model_id, display_name, deprecated_on::text AS deprecated_on,
             (deprecated_on - $2::date) AS days,
             ARRAY[model_id::text] || aliases::text[] AS names
        FROM ai_models
       WHERE deprecated_on IS NOT NULL
         AND deprecated_on <= $2::date + $3::int AND deprecated_on >= $2::date - $4::int
    )
    SELECT m.provider, m.model_id, m.display_name AS name, m.deprecated_on, m.days,
           ARRAY(SELECT p.id::text FROM policies p
                  WHERE p.org_id = $1 AND NOT COALESCE(p.revoked, false)
                    AND (p.default_model = ANY(ARRAY(SELECT m.provider || '/' || n FROM unnest(m.names) n))
                         OR (NOT COALESCE(p.allow_all_models, false)
                             AND p.allowed_models && (m.names || ARRAY(SELECT m.provider || '/' || n FROM unnest(m.names) n))))
                  ORDER BY p.name) AS policy_ids,
           ARRAY(SELECT a.name FROM model_aliases a
                  WHERE a.org_id = $1
                    AND EXISTS (SELECT 1 FROM jsonb_array_elements(a.targets) t
                                 WHERE t->>'provider' = m.provider AND t->>'model' = ANY(m.names))
                  ORDER BY a.name) AS routes,
           ARRAY(SELECT DISTINCT r.team_id::text FROM request_logs r
                  WHERE r.org_id = $1 AND r.provider = m.provider AND r.model_id = ANY(m.names)
                    AND r.team_id IS NOT NULL AND r.created_at > now() - make_interval(days => $4::int)) AS used_teams,
           (SELECT count(*) FROM request_logs r
             WHERE r.org_id = $1 AND r.provider = m.provider AND r.model_id = ANY(m.names)
               AND r.created_at > now() - make_interval(days => $4::int))::int AS used
      FROM m
     ORDER BY m.deprecated_on, m.provider, m.model_id`, [orgId, day, MONTH_DAYS, USED_DAYS])
  const touching = rows.filter(r => r.policy_ids.length || r.routes.length || r.used > 0)
  if (!touching.length) return []
  const { rows: policies } = await db.query(
    'SELECT id::text, name FROM policies WHERE org_id = $1', [orgId])
  const { rows: teams } = await db.query(
    'SELECT id::text, name, policy_id::text FROM teams WHERE org_id = $1', [orgId])
  const policyName = new Map(policies.map(p => [p.id, p.name]))
  return touching.map(r => {
    const ids = new Set([...r.used_teams, ...teams.filter(t => r.policy_ids.includes(t.policy_id)).map(t => t.id)])
    return {
      provider: r.provider, model_id: r.model_id, name: r.name, deprecated_on: r.deprecated_on, days: Number(r.days),
      policies: r.policy_ids.map(id => policyName.get(id)).filter(Boolean),
      routes: r.routes, used: r.used,
      teams: teams.filter(t => ids.has(t.id)).map(t => ({ id: t.id, name: t.name })),
    }
  })
}

/** The step a model is due for: 'week' within 7 days (or retired), 'month' within 31, else null. */
export const stageOf = (days) => (days <= WEEK_DAYS ? 'week' : days <= MONTH_DAYS ? 'month' : null)

export function retiringMessage(orgName, models, { consoleUrl = null } = {}) {
  const subject = models.length === 1
    ? (models[0].days < 0 ? L('[Stratum] {model} ya se retiró', { model: models[0].model_id }) : L('[Stratum] {model} se retira el {date}', { model: models[0].model_id, date: fmt(models[0].deprecated_on) }))
    : L('[Stratum] {length} modelos que usa {orgName} se retiran pronto', { length: models.length, orgName })
  const lines = [L('Modelos que {orgName} usa y que su proveedor retira:', { orgName }), '']
  for (const m of models) {
    const when = m.days < 0 ? L('se retiró el {deprecated_on}', { deprecated_on: fmt(m.deprecated_on) })
      : m.days === 0 ? L('se retira hoy')
        : m.days === 1 ? L('se retira el {date}, en 1 día', { date: fmt(m.deprecated_on) })
          : L('se retira el {date}, en {days} días', { date: fmt(m.deprecated_on), days: m.days })
    lines.push(`- ${m.model_id} (${m.provider}): ${when}.`)
    if (m.policies.length) lines.push('  ' + L('Políticas que lo nombran: {list}.', { list: m.policies.join(', ') }))
    if (m.routes.length) lines.push('  ' + L('Rutas que lo usan: {list}.', { list: m.routes.map(r => `stratum/${r}`).join(', ') }))
    if (m.used) lines.push('  ' + L('Pedidos en los últimos {days} días: {n}.', { days: USED_DAYS, n: m.used }))
  }
  lines.push('', L('Después de esa fecha el proveedor rechaza los pedidos a ese modelo. Pasa las políticas y las rutas a otro modelo antes.'))
  if (consoleUrl) lines.push(L('Modelos: {url}', { url: `${consoleUrl}/models` }))
  return { subject, text: lines.join('\n') }
}

/**
 * One round: for each active organization, the models newly due for a
 * notice, claimed and sent. Returns [{ orgId, models, sent, errors }].
 */
export async function evaluateRetiring(db, { cfg = alertConfig(), deps = {}, log = console, today = new Date() } = {}) {
  const { rows: orgs } = await db.query(
    `SELECT id::text, name FROM organizations WHERE status = 'active' AND delete_after IS NULL`)
  const results = []
  for (const org of orgs) {
    const due = (await retiringFor(db, org.id, { today })).filter(m => stageOf(m.days))
    if (!due.length) continue
    // Claim them: of several replicas, one sends each.
    const claimed = []
    for (const m of due) {
      const { rowCount } = await db.query(`
        INSERT INTO model_retirement_notices (org_id, provider, model_id, deprecated_on, stage)
        VALUES ($1, $2, $3, $4::date, $5) ON CONFLICT DO NOTHING`,
        [org.id, m.provider, m.model_id, m.deprecated_on, stageOf(m.days)])
      if (rowCount) claimed.push(m)
    }
    if (!claimed.length) continue
    for (const m of claimed) {
      await emit(db, org.id, 'stratum.model.retiring', {
        provider: m.provider, model_id: m.model_id, name: m.name ?? null, deprecated_on: m.deprecated_on, days: m.days,
        stage: stageOf(m.days), policies: (m.policies ?? []).map(p => p.name ?? p), routes: m.routes ?? [], teams: (m.teams ?? []).map(t => t.name ?? t),
      }, { subject: `${m.provider}/${m.model_id}` }).catch(err => log.error?.(`[webhooks] ${m.provider}/${m.model_id}: ${err.message}`))
    }
    results.push(await send(db, org, claimed, cfg, deps, log))
  }
  return results
}

async function send(db, org, models, cfg, deps, log) {
  const teamIds = [...new Set(models.flatMap(m => m.teams.map(t => t.id)))]
  // Each in their language (migration 055).
  const messageIn = (locale) => withLocale(locale, () =>
    retiringMessage(org.name, models, { consoleUrl: cfg.consoleUrl }))
  const { rows: people } = await db.query(`
    SELECT DISTINCT u.email, COALESCE(u.locale, o.locale) AS locale
      FROM users u JOIN organizations o ON o.id = u.org_id
     WHERE u.org_id = $1 AND COALESCE(u.is_active, true) AND u.email IS NOT NULL
       AND (u.role IN ('owner', 'admin') OR (u.role = 'team_manager' AND u.team_id = ANY($2::uuid[])))
     ORDER BY u.email`, [org.id, teamIds])
  const { rows: alerts } = await db.query(`
    SELECT id, channel, destination FROM alerts
     WHERE org_id = $1 AND is_active AND alert_type = 'model_retiring' AND team_id = ANY($2::uuid[])`,
  [org.id, teamIds])
  const seen = new Set()
  const targets = [
    ...(cfg.smtpUrl ? people.map(u => ({ channel: 'email', destination: u.email, locale: u.locale })) : []),
    ...alerts,
  ].filter(t => { const k = `${t.channel}:${t.destination}`; if (seen.has(k)) return false; seen.add(k); return true })
  const errors = []
  for (const t of targets) {
    try {
      const locale = t.locale ?? await recipientLocale(db, org.id, t.destination)
      await deliver(t, messageIn(locale), cfg, deps)
      if (t.id) await db.query('UPDATE alerts SET last_fired_at = now(), last_error = NULL, last_error_at = NULL WHERE id = $1', [t.id])
    } catch (err) {
      const reason = String(err?.message ?? err).slice(0, 300)
      errors.push(reason)
      if (t.id) await db.query('UPDATE alerts SET last_error = $2, last_error_at = now() WHERE id = $1', [t.id, reason])
    }
  }
  if (errors.length) log.error?.(`[retiring] ${org.name}: ${errors.length} of ${targets.length} not sent: ${errors[0]}`)
  return { orgId: org.id, models: models.map(m => `${m.provider}/${m.model_id}`), sent: targets.length - errors.length, errors }
}

