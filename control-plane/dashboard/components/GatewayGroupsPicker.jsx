'use client'

// Where a provider, MCP server or guardrail is available (ADR-0030): every
// gateway group (null), or some of them. Shown only when there is more than
// General.

import { L } from '../lib/i18n.js'

/** The names a list of groups stands for: "Todos los grupos" for null. */
export function groupNames(value, groups) {
  if (value == null) return L('Todos los grupos')
  if (!value.length) return L('Ningún grupo')
  return value.map(id => groups.find(g => g.id === id)?.name ?? L('(grupo eliminado)')).join(', ')
}

export default function GatewayGroupsPicker({ groups, value, onChange, hint }) {
  if (groups.length <= 1) return null
  const all = value == null
  const toggle = (id) => {
    const set = new Set(value ?? [])
    if (set.has(id)) set.delete(id)
    else set.add(id)
    onChange([...set])
  }
  return (
    <fieldset className="space-y-2" data-testid="gateway-groups-picker">
      <legend className="text-xs font-semibold text-muted uppercase tracking-wide mb-1.5">{L('Grupos de gateways')}</legend>
      <label className="flex items-center gap-2 text-sm text-default">
        <input type="radio" name="gateway-groups" checked={all} onChange={() => onChange(null)} />
        {L('Todos los grupos')}
      </label>
      <label className="flex items-center gap-2 text-sm text-default">
        <input type="radio" name="gateway-groups" checked={!all} onChange={() => onChange(value ?? [])} />
        {L('Solo en estos:')}
      </label>
      {!all && (
        <div className="pl-6 flex flex-wrap gap-x-4 gap-y-1.5">
          {groups.map(g => (
            <label key={g.id} className="flex items-center gap-2 text-sm text-default">
              <input type="checkbox" checked={value.includes(g.id)} onChange={() => toggle(g.id)} data-testid={`gateway-group-${g.name}`} />
              {g.name}
            </label>
          ))}
        </div>
      )}
      {!all && !value.length && <p className="text-xs text-warn">{L('Elige al menos un grupo.')}</p>}
      {hint && <p className="text-xs text-muted">{hint}</p>}
    </fieldset>
  )
}
