'use client'

import { useEffect, useState } from 'react'
import Modal from './Modal'
import { formatDateTime } from '../lib/format'
import { ACTION_LABELS, typeLabel } from '../lib/sensitive'
import { L, tr, M } from '../lib/i18n.js'

// The policy fields, as the policy dialog calls them (lib/policy-versions.js
// gives them in its order).
const FIELDS = tr({
  name: M('Nombre'),
  allow_all_models: M('Todos los modelos'),
  allowed_models: M('Modelos permitidos'),
  allowed_providers: M('Proveedores'),
  require_zdr: M('Solo proveedores sin retención de datos (ZDR)'),
  require_no_training: M('Solo proveedores sin entrenamiento'),
  fallback_same_model: M('Respaldo en otro proveedor con el mismo modelo'),
  default_model: M('Modelo predeterminado'),
  max_tokens_per_request: M('Máx. tokens por pedido'),
  monthly_token_quota: M('Cuota mensual de tokens'),
  monthly_budget_usd: M('Presupuesto mensual (USD)'),
  budget_enforced: M('Frena al pasar el presupuesto'),
  pii_action: M('Datos personales'),
  pii_type_actions: M('Excepciones por tipo de dato'),
  dlp_action: M('Secretos y credenciales'),
  guardrails: M('Guardrails'),
  mcp_tools: M('Herramientas MCP'),
  people_instructions: M('Instrucciones para personas'),
  revoked: M('Revocada'),
})

function show(field, v) {
  if (v == null || (Array.isArray(v) && !v.length) || (typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length)) {
    return <span className="text-subtle">—</span>
  }
  if (typeof v === 'boolean') return v ? L('Sí') : L('No')
  if (field === 'pii_action' || field === 'dlp_action') return ACTION_LABELS[v] ?? v
  if (field === 'pii_type_actions') return Object.entries(v).map(([t, a]) => `${typeLabel(t)}: ${ACTION_LABELS[a] ?? a}`).join(', ')
  if (field === 'guardrails' && Array.isArray(v)) return v.map(g => g?.name ?? g?.id ?? JSON.stringify(g)).join(', ')
  if (Array.isArray(v)) return v.join(', ')
  if (typeof v === 'object') return <code className="font-mono">{JSON.stringify(v)}</code>
  return String(v)
}

/**
 * A request's policy as it was when the request was made, and what
 * changed since (GET /api/policies/:id/versions/:version).
 */
export default function PolicyVersion({ policyId, version, onClose }) {
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let live = true
    fetch(`/api/policies/${policyId}/versions/${version}`)
      .then(async r => {
        const body = await r.json().catch(() => ({}))
        if (!r.ok) throw new Error(body.error ?? L('No se pudo cargar la política.'))
        if (live) setData(body)
      })
      .catch(e => { if (live) setError(e.message) })
    return () => { live = false }
  }, [policyId, version])

  const changed = new Set((data?.changes ?? []).map(c => c.field))
  const fields = data ? Object.keys(FIELDS).filter(f => f in data.content) : []
  return (
    <Modal title={data ? L('Política {name}', { name: data.content.name }) : L('Política')} onClose={onClose} width="max-w-2xl">
      {error && <p className="text-sm text-err" role="alert">{error}</p>}
      {!data && !error && <p className="text-sm text-muted">{L('Cargando…')}</p>}
      {data && (
        <div className="space-y-4" data-testid="policy-version">
          <p className="text-sm text-default">
            {L('Las reglas que decidieron el pedido: la versión del {at}.', { at: formatDateTime(data.at) })}{' '}
            {data.current == null
              ? <span className="text-warn">{L('La política se borró después.')}</span>
              : data.changes.length
                ? <span className="text-warn">{L('Cambió después: abajo, lo que es distinto hoy.')}</span>
                : data.current.later > 0
                  ? <span className="text-muted">{L('Se guardó otra vez después, sin cambios en sus reglas.')}</span>
                  : <span className="text-muted">{L('Es la versión de hoy.')}</span>}
          </p>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-muted text-left border-b border-border">
                  <th className="py-2 pr-3 font-semibold">{L('Regla')}</th>
                  <th className="py-2 pr-3 font-semibold">{L('En el pedido')}</th>
                  {data.changes.length > 0 && <th className="py-2 font-semibold">{L('Hoy')}</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {fields.map(f => {
                  const c = data.changes.find(x => x.field === f)
                  return (
                    <tr key={f} className={changed.has(f) ? 'bg-warn-light' : ''} data-changed={changed.has(f) ? 'true' : undefined}>
                      <td className="py-2 pr-3 text-muted align-top whitespace-nowrap">{FIELDS[f]}</td>
                      <td className="py-2 pr-3 text-strong align-top break-words">{show(f, data.content[f])}</td>
                      {data.changes.length > 0 && <td className="py-2 text-strong align-top break-words">{c ? show(f, c.after) : <span className="text-subtle">{L('igual')}</span>}</td>}
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-muted">{L('Quién la cambió y cuándo está en Auditoría.')}</p>
        </div>
      )}
    </Modal>
  )
}
