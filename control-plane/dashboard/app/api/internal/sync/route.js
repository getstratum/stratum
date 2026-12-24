/**
 * GET /api/internal/sync
 *
 * Canal de sync DP → CP para el data plane de stratum.
 * Autenticado con Bearer sync_token (generado al registrar la instancia).
 *
 * Query params:
 *   since_version  — versión monotónica desde la que el DP quiere delta
 *   instance_id    — ID de la instancia (dp_xxxx)
 *
 * v2: incluye provider_configs (con api_key en claro — solo para sync autenticado).
 * El cuerpo lo arma lib/sync.js (una transacción, todo cambio versionado).
 */

import { NextResponse } from 'next/server'
import { getDb } from '@/lib/db'
import { buildSyncResponse } from '@/lib/sync'
import { groupId } from '@/lib/gateway-groups'
import { decryptSecret } from '@/lib/secrets'
import { authenticateInstance, recordSync } from '@/lib/instance-auth'
import { recordReported } from '@/lib/provider-signals'

import { tokenRoute } from '@/lib/route'
import { syncIntervalS } from '@/lib/sync-interval'

export const dynamic = 'force-dynamic'

const SYNC_INTERVAL_S = syncIntervalS()

async function handleSync(request) {
  const instance = await authenticateInstance(getDb(), request.headers.get('authorization'))

  if (!instance) {
    return NextResponse.json(
      { error: { type: 'authentication_error', message: 'Invalid or missing sync token.' } },
      { status: 401 }
    )
  }

  const { searchParams } = new URL(request.url)
  const sinceVersion = parseInt(searchParams.get('since_version') ?? '0', 10)
  const instanceId   = searchParams.get('instance_id') ?? ''

  if (instanceId && instanceId !== instance.id) {
    return NextResponse.json(
      { error: { type: 'permission_error', message: 'instance_id does not match token.' } },
      { status: 403 }
    )
  }

  // A gateway that changed group (ADR-0030) and has not yet taken the
  // configuration of its new one: everything, with what is out of the new
  // group as revocations, so it drops the old group's keys now and not at
  // its next full resync.
  let since = Number.isFinite(sinceVersion) ? sinceVersion : 0
  if (since > 0 && since < Number(instance.resync_version)) since = 0

  const client = await getDb().connect()
  let body
  try {
    body = await buildSyncResponse(client, {
      orgId:         instance.org_id,
      group:         groupId(instance.gateway_group_id),
      sinceVersion:  since,
      syncIntervalS: SYNC_INTERVAL_S,
      decrypt:       decryptSecret,
    })
    client.release()
  } catch (err) {
    client.release(err) // drop the connection: it may be mid-transaction
    throw err
  }
  const currentVersion = body.current_version

  // Heartbeat, off the response path.
  recordSync(getDb(), instance.id, currentVersion, request.headers.get('user-agent'),
    request.headers.get('x-stratum-resources')).catch(err =>
    console.error('[sync] heartbeat update failed:', err)
  )
  // The replica's own provider signals, for Proveedores (migrations 079,
  // 080): every sync, so one it no longer reports ends.
  recordReported(getDb(), instance, request.headers.get('x-stratum-signals'))
    .catch(err => console.error('[sync] provider signals not recorded:', err))

  return NextResponse.json(body)
}

// Authenticated by the instance's sync token, checked above.
export const GET = tokenRoute(handleSync)
