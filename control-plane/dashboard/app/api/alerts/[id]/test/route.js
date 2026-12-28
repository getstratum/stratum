/**
 * POST /api/alerts/:id/test — sends a test message now, with the team's
 * usage this month, so an administrator sees the webhook or the SMTP
 * settings work before the alert is needed. One per alert and minute.
 * Answers 200 { ok: true }, or 502 with the reason the send failed.
 */
export const dynamic = 'force-dynamic'
import { route, json, notFound, idParam, HttpError } from '../../../../../lib/route.js'
import { audit } from '../../../../../lib/audit.js'
import { alertConfig, buildMessage, deliver, measure, teamUsage } from '../../../../../lib/alert-delivery.js'
import { L } from '../../../../../lib/i18n.js'
import { recipientLocale, withLocale } from '../../../../../lib/locale-server.js'

export const POST = route('alerts.manage', async (req, { session, db, params }) => {
  const id = idParam(params)
  const { rows: [alert] } = await db.query(`
    SELECT a.id, a.team_id::text AS team_id, a.alert_type, a.threshold_pct, a.channel, a.destination,
           t.name AS team_name, p.monthly_token_quota AS quota,
           COALESCE(t.monthly_budget_usd, p.monthly_budget_usd) AS budget
      FROM alerts a
      LEFT JOIN teams t ON t.id = a.team_id AND t.org_id = a.org_id
      LEFT JOIN policies p ON p.id = t.policy_id
     WHERE a.id = $1 AND a.org_id = $2`, [id, session.orgId])
  if (!alert || (session.scope === 'team' && alert.team_id !== session.teamId)) throw notFound(L('Alerta no encontrada.'))

  const { rowCount } = await db.query(`
    UPDATE alerts SET last_test_at = now()
     WHERE id = $1 AND (last_test_at IS NULL OR last_test_at < now() - interval '1 minute')`, [id])
  if (!rowCount) throw new HttpError(429, 'too_many_requests', L('Ya se envió una prueba hace menos de un minuto.'))

  const cfg = alertConfig()
  const usage = alert.team_id ? (await teamUsage(db, [alert.team_id])).get(alert.team_id) : null
  const { used, limit } = alert.team_id ? measure(alert, usage) : { used: 0, limit: 0 }
  // In its recipient's language, like the real one.
  const message = withLocale(await recipientLocale(db, session.orgId, alert.destination), () => alert.alert_type === 'provider_signal'
    ? { subject: L('[Stratum] Prueba de la alerta de señales de proveedor'),
        text: L('Esta es una prueba: esta alerta avisa cuando una señal de proveedor lleva una configuración al final de las rutas o fuera de ellas, a mano, por latencia o desde la fuente externa.') }
    : alert.alert_type === 'gateway_capacity'
    ? { subject: L('[Stratum] Prueba de la alerta de capacidad de los gateways'),
        text: L('Esta es una prueba: esta alerta avisa cuando un gateway rechaza pedidos por capacidad o atiende más del 80 % de lo que puede, como mucho cada seis horas por gateway.') }
    : alert.alert_type === 'default_model'
    ? { subject: L('[Stratum] Prueba de la alerta de {team_name}', { team_name: alert.team_name }),
        text: L('Esta es una prueba de la alerta de {team_name}: avisa cuando el modelo predeterminado de su política no se puede usar o está usando su segundo modelo, y cuando vuelve a funcionar.', { team_name: alert.team_name }) }
    : buildMessage(alert, { used, limit: limit ?? 0, pct: limit ? (used / limit) * 100 : 0 },
      { consoleUrl: cfg.consoleUrl, test: true }))
  try {
    await deliver(alert, message, cfg)
  } catch (err) {
    const reason = String(err?.message ?? err).slice(0, 300)
    await audit(db, { req, session, action: 'alert.test', targetType: 'alert', targetId: id, details: { ok: false } })
    return json({ ok: false, message: L('No se pudo enviar: {reason}', { reason }) }, 502)
  }
  await audit(db, { req, session, action: 'alert.test', targetType: 'alert', targetId: id, details: { ok: true } })
  return json({ ok: true })
})
