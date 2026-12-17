'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'
import { usePathname } from 'next/navigation'
import { L, tr, M, currentLocale } from '../lib/i18n.js'
import { Logo } from './Logo.jsx'
import ThemeSwitch from './ThemeSwitch.jsx'

// Grouped as in the console prototype. Each entry shows only when the role
// has its permission (GET /api/session); hiding is a convenience, the API
// refuses what the role cannot do anyway.
const NAV = tr([
  { group: M('General'), items: [
    { href: '/',          label: M('Inicio'),      permission: 'usage.read' },
    // Only for an organization with a plan (ADR-0020): one installation
    // with one organization and no plan sees nothing of it.
    { href: '/organization', label: M('Mi organización'), permission: 'org.plan.read', managed: true },
    // The organization's brand (ADR-0031): Owners change it, Admins and Auditors see it.
    { href: '/brand', label: M('Marca'), permission: 'brand.read', orgWide: true, branding: true },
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

  const brandLogo = me?.brand?.logo_dark ?? me?.brand?.logo_light ?? null
  const groups = me
    ? NAV.map(g => ({ ...g, items: g.items.filter(n => me.permissions[n.permission] && (!n.managed || me.org?.managed)
        && (!n.orgWide || me.permissions[n.permission] === 'org') && (!n.branding || me.org?.branding)) })).filter(g => g.items.length)
    : []

  return (
    <>
      {/* Narrow screens: a top bar with the menu button */}
      <div className="md:hidden flex items-center justify-between h-14 px-4 bg-nav text-nav-text">
        {brandLogo ? <img src={`/api/brand/assets/${brandLogo}`} alt={me?.org?.name ?? ''} className="max-h-8 max-w-[10rem] object-contain object-left" /> : <Logo height={18} />}
        <button
          type="button"
          onClick={() => setOpen(o => !o)}
          aria-expanded={open}
          aria-controls="console-nav"
          className="min-h-[44px] px-3 rounded-md bg-nav-hover text-sm font-medium text-nav-text"
        >
          {open ? L('Cerrar menú') : L('Menú')}
        </button>
      </div>

      <aside
        id="console-nav"
        className={`${open ? 'flex' : 'hidden'} md:flex w-full md:w-60 flex-shrink-0 flex-col gap-4 bg-nav text-nav-text md:rounded-panel px-3.5 py-5 md:overflow-y-auto`}
      >
        <div className="hidden md:block px-1.5 pt-1 text-nav-text">
          {/* The organization's logo when its brand has one (ADR-0031): the side bar is dark, so the dark one first. */}
          {brandLogo ? <img src={`/api/brand/assets/${brandLogo}`} alt={me?.org?.name ?? ''} className="max-h-10 max-w-[11rem] object-contain object-left" data-testid="brand-logo" /> : <Logo height={19} />}
        </div>
        {me && (
          <div className="px-1.5">
            <div className="rounded-lg bg-nav-hover px-2.5 py-2">
              <div className="text-sm font-semibold text-nav-text truncate">{me.org.name}</div>
              <div className="text-xs text-nav-muted">{ROLE_LABEL[me.user.role] ?? me.user.role}</div>
            </div>
          </div>
        )}

        <nav aria-label={L('Consola')} className="flex flex-col gap-0.5">
          {me && groups.length === 0 && (
            // An Owner or Admin without a second factor: only the account page works.
            <p className="px-2.5 pt-3.5 text-[13px] text-nav-muted">
              {L('Configura la verificación en dos pasos en')} <Link href="/account" className="text-nav-active hover:underline">{L('Mi cuenta')}</Link> {L('para usar la consola.')}
            </p>
          )}
          {groups.map(g => (
            <div key={g.group} className="flex flex-col gap-0.5">
              <div className="px-2.5 pt-3.5 pb-1 text-[12px] font-medium text-nav-muted">{g.group}</div>
              {g.items.map(({ href, label }) => {
                const on = isActive(path, href)
                return (
                  <Link
                    key={href}
                    href={href}
                    aria-current={on ? 'page' : undefined}
                    className={`block px-2.5 py-2 rounded-md text-sm transition-colors ${
                      on ? 'bg-nav-active text-on-nav-active font-semibold' : 'text-nav-text hover:bg-nav-hover'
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
              <div className="px-2.5 pt-3.5 pb-1 text-[12px] font-medium text-nav-muted">{L('Aplicaciones')}</div>
              {me.links.map(l => (
                <a key={l.url} href={l.url} target="_blank" rel="noopener noreferrer"
                   className="block px-2.5 py-2 rounded-md text-sm text-nav-text hover:bg-nav-hover transition-colors">
                  {l.name} <span aria-hidden="true" className="text-nav-muted">↗</span>
                </a>
              ))}
            </div>
          )}
        </nav>

        <div className="mt-auto flex flex-col gap-2 px-1.5 pt-4">
          {me && (
            <div className="flex flex-col gap-0.5">
              <span className="text-sm font-medium text-nav-text truncate">{me.user.name ?? me.user.email}</span>
              <span className="text-xs text-nav-muted truncate">
                {me.user.email}{me.mfa?.enabled ? L(' · 2FA activo') : ''}
              </span>
            </div>
          )}
          <div className="flex flex-wrap gap-x-3.5 gap-y-1 text-[13px]">
            <Link href="/account" className="text-nav-active hover:underline">{L('Mi cuenta')}</Link>
            <button
              type="button"
              onClick={async () => {
                await fetch('/api/session', { method: 'DELETE' })
                window.location.href = '/login?signed_out=1'
              }}
              className="text-nav-active hover:underline"
            >
              {L('Cerrar sesión')}
            </button>
            <ThemeSwitch className="text-nav-muted hover:text-nav-text" />
          </div>
        </div>
      </aside>
    </>
  )
}
