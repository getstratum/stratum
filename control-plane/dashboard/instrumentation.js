/**
 * instrumentation.js — runs once when the control plane server starts
 * (Next.js). Keeps request_logs' monthly partitions created two years ahead
 * (migration 019): now and every 24 hours. Failures are logged, never fatal:
 * the default partition still takes the rows. Also keeps the model catalog
 * current from its feed, sends alerts, also when a policy's default model
 * stops working as set, deletes requests older than an organization's plan
 * keeps them, deletes organizations whose 30 days to undo a deletion
 * are over, lists every day the models of each organization's providers,
 * tells organizations when a model they use retires, and sends their
 * webhooks.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs' || !process.env.DATABASE_URL) return
  const { getDb } = await import('./lib/db.js')
  const ensure = async () => {
    try {
      const { rows } = await getDb().query('SELECT stratum_ensure_request_log_partitions(24) AS created')
      if (rows[0]?.created > 0) console.log(`[partitions] created ${rows[0].created} request_logs partitions`)
    } catch (err) {
      console.error(`[partitions] could not create request_logs partitions: ${err.message}`)
    }
  }
  ensure() // not awaited: a slow database must not hold up the server start
  setInterval(ensure, 24 * 60 * 60 * 1000).unref()

  // Retention by plan (lib/org-limits.js) and organizations due for
  // deletion (lib/org-deletion.js), ADR-0020: ten minutes after the start,
  // then every 24 hours. Two replicas doing it at once only delete the same
  // rows, or skip the organization the other one is deleting.
  const { applyRetention } = await import('./lib/org-limits.js')
  const { purgeDue } = await import('./lib/org-deletion.js')
  const retain = async () => {
    try {
      for (const d of await applyRetention(getDb())) {
        console.log(`[retention] org ${d.orgId}: deleted ${d.requests} requests and ${d.outcomes} task results older than ${d.days} days`)
      }
    } catch (err) {
      console.error(`[retention] failed: ${err.message}`)
    }
    try {
      for (const d of await purgeDue(getDb())) {
        console.log(`[deletion] organization ${d.name} (${d.orgId}) deleted, as marked 30 days ago`)
      }
    } catch (err) {
      console.error(`[deletion] failed: ${err.message}`)
    }
  }
  setTimeout(retain, 10 * 60 * 1000).unref()
  setInterval(retain, 24 * 60 * 60 * 1000).unref()

  // The model catalog feed (lib/model-feed.js, ADR-0012): a minute after the
  // start, then every 24 hours. A failure keeps the catalog as it was and is
  // shown in the console's Modelos page.
  const { refreshCatalog, feedUrl } = await import('./lib/model-feed.js')
  if (feedUrl()) {
    const refresh = async () => {
      const r = await refreshCatalog(getDb())
      if (r.ok && r.changed > 0) console.log(`[catalog] ${r.changed} of ${r.models} models changed`)
      if (!r.ok) console.error(`[catalog] model catalog not updated: ${r.message}`)
    }
    setTimeout(refresh, 60 * 1000).unref()
    setInterval(refresh, 24 * 60 * 60 * 1000).unref()
  }

  // The connector feed (lib/connectors.js, ADR-0028): two minutes after the
  // start, then every 24 hours. A failure keeps the connectors as they were
  // and is shown in Herramientas MCP.
  const { refreshConnectors, connectorFeedUrl } = await import('./lib/connector-catalog.js')
  if (connectorFeedUrl()) {
    const refreshPackages = async () => {
      const r = await refreshConnectors(getDb())
      if (r.ok && r.changed > 0) console.log(`[connectors] ${r.changed} of ${r.connectors} connectors changed`)
      if (!r.ok) console.error(`[connectors] connectors not updated: ${r.message}`)
    }
    setTimeout(refreshPackages, 2 * 60 * 1000).unref()
    setInterval(refreshPackages, 24 * 60 * 60 * 1000).unref()
  }

  // The models each organization's providers offer (lib/provider-models.js):
  // fifteen minutes after the start, then every 24 hours.
  const { refreshProviderModels } = await import('./lib/provider-models.js')
  const listModels = async () => {
    try {
      const r = await refreshProviderModels(getDb())
      const failed = r.filter(x => !x.ok)
      if (r.length) console.log(`[provider-models] ${r.length - failed.length} of ${r.length} providers listed`)
      for (const f of failed) console.warn(`[provider-models] org ${f.orgId} ${f.provider}: ${f.message}`)
    } catch (err) {
      console.error(`[provider-models] failed: ${err.message}`)
    }
  }
  setTimeout(listModels, 15 * 60 * 1000).unref()
  setInterval(listModels, 24 * 60 * 60 * 1000).unref()

  // Alerts (lib/alert-delivery.js): every STRATUM_ALERTS_INTERVAL_S (300 s),
  // the first round up to two minutes after the start. Replicas coordinate
  // per alert.
  const { evaluateAlerts, alertConfig } = await import('./lib/alert-delivery.js')
  const { evaluateDefaults } = await import('./lib/default-model-notices.js')
  const { evaluateRetiring } = await import('./lib/retiring-models.js')
  const { evaluateOps } = await import('./lib/ops-alerts.js')
  let retiringAt = 0 // models that retire: at most once an hour
  const { intervalS } = alertConfig()
  if (intervalS > 0) {
    let running = false
    const round = async () => {
      if (running) return
      running = true
      try {
        const results = await evaluateAlerts(getDb())
        const sent = results.filter(r => r.sent).length
        if (sent) console.log(`[alerts] ${sent} sent`)
        // Policies whose default model stopped working as set (H-09).
        const notices = await evaluateDefaults(getDb())
        if (notices.length) console.log(`[default-model] ${notices.length} notices`)
        // Provider signals and gateways near their capacity (migration 083).
        for (const r of await evaluateOps(getDb())) console.log(`[ops-alerts] org ${r.orgId}: ${r.kind} ${r.key} (${r.sent} sent)`)
        if (Date.now() - retiringAt >= 60 * 60 * 1000) {
          retiringAt = Date.now()
          for (const r of await evaluateRetiring(getDb())) console.log(`[retiring] org ${r.orgId}: ${r.models.join(', ')} (${r.sent} sent)`)
        }
      } catch (err) {
        console.error(`[alerts] round failed: ${err.message}`)
      } finally {
        running = false
      }
    }
    setTimeout(round, Math.min(120, intervalS) * 1000).unref()
    setInterval(round, intervalS * 1000).unref()
  }

  // Webhooks (lib/webhooks.js): what is due every 5 s, and at once when
  // this replica queues something; replicas share the work (SKIP LOCKED).
  // Gateways that stopped syncing and refusals by policy, every minute;
  // deliveries older than 30 days, every hour.
  const webhooks = await import('./lib/webhooks.js')
  let sending = false
  let again = false
  const deliver = async () => {
    if (sending) { again = true; return }
    sending = true
    try {
      do {
        again = false
        const done = await webhooks.deliverDue(getDb())
        if (done.length === webhooks.BATCH) again = true
      } while (again)
    } catch (err) {
      console.error(`[webhooks] delivery round failed: ${err.message}`)
    } finally {
      sending = false
    }
  }
  webhooks.onQueued(deliver)
  setInterval(deliver, 5000).unref()
  setInterval(async () => {
    try {
      const r = await webhooks.checkGateways(getDb())
      if (r.down || r.back) console.log(`[webhooks] gateways: ${r.down} stopped syncing, ${r.back} back`)
    } catch (err) {
      console.error(`[webhooks] gateway check failed: ${err.message}`)
    }
    // Requests refused by policy in the last minute, one event per organization.
    await webhooks.flushRefusals(getDb()).catch(err => console.error(`[webhooks] refusals round failed: ${err.message}`))
  }, 60 * 1000).unref()
  setInterval(() => webhooks.prune(getDb()).catch(err => console.error(`[webhooks] prune failed: ${err.message}`)), 60 * 60 * 1000).unref()
}
