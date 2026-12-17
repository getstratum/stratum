'use client'

// On Inicio, for Owners: a service token that was refused something its
// app now needs (the portal's brand.read, say), with the way to add it
// (Tokens de servicio). Nothing when every token has what it is asked for.

import { useEffect, useState } from 'react'
import { usePermissions } from './usePermissions'
import { L } from '../lib/i18n.js'

export default function TokenScopeNotice() {
  const { can } = usePermissions()
  const show = can('tokens.manage')
  const [names, setNames] = useState([])
  useEffect(() => {
    if (!show) return
    fetch('/api/service-tokens').then(r => (r.ok ? r.json() : null)).then(d => {
      setNames((d?.tokens ?? []).filter(t => t.missing?.length).map(t => t.name))
    }).catch(() => {})
  }, [show])
  if (!names.length) return null
  return (
    <div role="status" data-testid="token-scope-notice" className="rounded-card border border-warn/40 bg-warn-light text-warn px-4 py-3 text-sm">
      {names.length === 1
        ? L('El token de servicio «{name}» pidió algo para lo que no tiene permiso: la app que lo usa necesita uno más.', { name: names[0] })
        : L('{n} tokens de servicio pidieron algo para lo que no tienen permiso: las apps que los usan necesitan uno más.', { n: names.length })}
      {' '}<a href="/service-tokens" className="font-semibold underline underline-offset-2">{L('Revisar en Tokens de servicio')}</a>
    </div>
  )
}
