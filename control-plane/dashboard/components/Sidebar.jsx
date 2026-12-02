'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'
import { usePathname } from 'next/navigation'
import { L, tr, M, currentLocale } from '../lib/i18n.js'

// Grouped as in the console prototype. Each entry shows only when the role
// has its permission (GET /api/session); hiding is a convenience, the API
// refuses what the role cannot do anyway.
const NAV = tr([
  { group: M('General'), items: [
    { href: '/',          label: M('Inicio'),      permission: 'usage.read' },
    // Only for an organization with a plan (ADR-0020): one installation
    // with one organization and no plan sees nothing of it.
    { href: '/organization', label: M('Mi organización'), permission: 'org.plan.read', managed: true },
  ] },
  { group: M('Conexiones'), items: [
    { href: '/providers', label: M('Proveedores'), permission: 'providers.read' },
    { href: '/models',    label: M('Modelos'),     permission: 'models.read' },
    { href: '/mcp',       label: M('Herramientas MCP'), permission: 'providers.read' },
    { href: '/guardrails', label: M('Guardrails'), permission: 'providers.read' },
    { href: '/gateways',  label: M('Gateways'),    permission: 'gateways.read' },
    { href: '/apps',      label: M('Aplicaciones'), permission: 'apps.read' },
    { href: '/webhooks',  label: M('Webhooks'),    permission: 'webhooks.read' },
  ] },
  { group: M('Acceso'), items: [
    { href: '/users',     label: M('Usuarios'),    permission: 'users.read' },
    { href: '/agents',    label: M('Agentes'),     permission: 'users.read' },
    { href: '/teams',     label: M('Equipos'),     permission: 'teams.read' },
    { href: '/policy',    label: M('Políticas'),   permission: 'policies.read' },
  ] },
  { group: M('Uso'), items: [
    { href: '/usage',     label: M('Consumo'),     permission: 'usage.read' },
    { href: '/logs',      label: M('Requests'),    permission: 'logs.read' },
    { href: '/alerts',    label: M('Alertas'),     permission: 'alerts.read' },
  ] },
  { group: M('Seguridad'), items: [
    { href: '/sso',       label: M('Ingreso con SSO'), permission: 'sso.read' },
    { href: '/service-tokens', label: M('Tokens de servicio'), permission: 'tokens.read' },
    { href: '/machine-clients', label: M('Clientes OAuth'), permission: 'tokens.read' },
    { href: '/audit',     label: M('Auditoría'),   permission: 'audit.read' },
  ] },
])

const ROLE_LABEL = tr({
  owner: M('Owner'), admin: M('Admin'), team_manager: M('Gestor/a de equipo'), auditor: M('Auditor/a'),
})

const isActive = (path, href) => (href === '/' ? path === '/' : path === href || path.startsWith(href + '/'))

// Reloads once into the person's language; never twice in a row, in case the
// cookie did not stick.
function followLocale(locale) {
  if (!locale) return false
  if (locale === currentLocale()) {
    try { sessionStorage.removeItem('stratum-locale-reload') } catch {}
    return false
  }
  try {
    if (sessionStorage.getItem('stratum-locale-reload') === locale) return false
    sessionStorage.setItem('stratum-locale-reload', locale)
  } catch { return false }
  window.location.reload()
  return true
}

export default function Sidebar() {
  const path = usePathname()
  const [me, setMe] = useState(null)
  const [open, setOpen] = useState(false) // the menu on narrow screens

  useEffect(() => {
    fetch('/api/session').then(r => (r.ok ? r.json() : null)).then(me => {
      // A language chosen elsewhere (another browser, Mi organización): the
      // response set its cookie, so one reload shows the console in it.
      if (me && followLocale(me.user?.effectiveLocale)) return
      setMe(me)
    }).catch(() => {})
  }, [])
  useEffect(() => { setOpen(false) }, [path])

  const groups = me
    ? NAV.map(g => ({ ...g, items: g.items.filter(n => me.permissions[n.permission] && (!n.managed || me.org?.managed)) })).filter(g => g.items.length)
    : []

  return (
    <>
      {/* Narrow screens: a top bar with the menu button */}
      <div className="md:hidden flex items-center justify-between h-14 px-4 bg-nav border-b border-border">
        <span className="text-[17px] font-semibold text-strong tracking-tight">{L('Stratum')}</span>
        <button
          type="button"
          onClick={() => setOpen(o => !o)}
          aria-expanded={open}
          aria-controls="console-nav"
          className="min-h-[44px] px-3 rounded-md border border-border-strong bg-card text-sm font-medium text-strong"
        >
          {open ? L('Cerrar menú') : L('Menú')}
        </button>
      </div>

      <aside
        id="console-nav"
        className={`${open ? 'flex' : 'hidden'} md:flex w-full md:w-60 flex-shrink-0 flex-col gap-4 bg-nav border-b md:border-b-0 md:border-r border-border px-3.5 py-5 md:overflow-y-auto`}
      >
        <div className="hidden md:block px-1.5 text-[17px] font-semibold text-strong tracking-tight">{L('Stratum')}</div>
        {me && (
          <div className="px-1.5">
            <div className="rounded-md border border-border-strong bg-card px-2.5 py-2">
              <div className="text-sm font-semibold text-strong truncate">{me.org.name}</div>
              <div className="text-xs text-muted">{ROLE_LABEL[me.user.role] ?? me.user.role}</div>
            </div>
          </div>
        )}

        <nav aria-label={L('Consola')} className="flex flex-col gap-0.5">
          {me && groups.length === 0 && (
            // An Owner or Admin without a second factor: only the account page works.
            <p className="px-2.5 pt-3.5 text-[13px] text-muted">
              {L('Configura la verificación en dos pasos en')} <Link href="/account" className="text-accent hover:text-accent-hover">{L('Mi cuenta')}</Link> {L('para usar la consola.')}
            </p>
          )}
          {groups.map(g => (
            <div key={g.group} className="flex flex-col gap-0.5">
              <div className="px-2.5 pt-3.5 pb-1 text-[11px] font-semibold uppercase tracking-[0.06em] text-subtle">{g.group}</div>
              {g.items.map(({ href, label }) => {
                const on = isActive(path, href)
                return (
                  <Link
                    key={href}
                    href={href}
                    aria-current={on ? 'page' : undefined}
                    className={`block px-2.5 py-2 rounded-md text-sm text-strong transition-colors ${
                      on ? 'bg-card font-semibold shadow-[0_0_0_1px_#d5d9e0]' : 'hover:bg-card/60'
                    }`}
                  >
                    {label}
                  </Link>
                )
              })}
            </div>
          ))}
          {me?.links?.length > 0 && groups.length > 0 && (
            // Applications an Owner or Admin put here (Aplicaciones): they open apart.
            <div className="flex flex-col gap-0.5" data-testid="console-links">
              <div className="px-2.5 pt-3.5 pb-1 text-[11px] font-semibold uppercase tracking-[0.06em] text-subtle">{L('Aplicaciones')}</div>
              {me.links.map(l => (
                <a key={l.url} href={l.url} target="_blank" rel="noopener noreferrer"
                   className="block px-2.5 py-2 rounded-md text-sm text-strong hover:bg-card/60 transition-colors">
                  {l.name} <span aria-hidden="true" className="text-subtle">↗</span>
                </a>
              ))}
            </div>
          )}
        </nav>

        <div className="mt-auto flex flex-col gap-2 px-1.5 pt-4">
          {me && (
            <div className="flex flex-col gap-0.5">
              <span className="text-sm font-medium text-strong truncate">{me.user.name ?? me.user.email}</span>
              <span className="text-xs text-muted truncate">
                {me.user.email}{me.mfa?.enabled ? L(' · 2FA activo') : ''}
              </span>
            </div>
          )}
          <div className="flex gap-3.5 text-[13px]">
            <Link href="/account" className="text-accent hover:text-accent-hover">{L('Mi cuenta')}</Link>
            <button
              type="button"
              onClick={async () => {
                await fetch('/api/session', { method: 'DELETE' })
                window.location.href = '/login?signed_out=1'
              }}
              className="text-accent hover:text-accent-hover"
            >
              {L('Cerrar sesión')}
            </button>
          </div>
        </div>
      </aside>
    </>
  )
}
