import { L } from './i18n.js'
/**
 * lib/authz.js — the console's roles and what each one may do.
 *
 * One table, checked on the server by lib/route.js for every console API
 * route. The UI may hide what a role cannot do, but the table is what
 * decides.
 *
 * A permission maps each role that has it to a scope:
 *   'org'  — the whole organization of the session
 *   'team' — only the session user's own team
 *   'self' — only the session user
 * A role missing from a permission does not have it.
 */

export const ROLES = ['owner', 'admin', 'team_manager', 'auditor', 'member']

// Roles that can sign in to the console. Members only use API keys for now.
export const CONSOLE_ROLES = ['owner', 'admin', 'team_manager', 'auditor']

const ALL = { owner: 'org', admin: 'org', team_manager: 'team', auditor: 'org' }

export const PERMISSIONS = {
  // Organization
  'org.read':          { owner: 'org', admin: 'org', team_manager: 'org', auditor: 'org' },
  // "Mi organización": its plan, limits and usage against them (ADR-0020)
  'org.plan.read':     { owner: 'org', admin: 'org', auditor: 'org' },
  // Its settings: the language of whoever has not chosen one (migration 055)
  'org.manage':        { owner: 'org', admin: 'org' },

  // People and agents
  'users.read':        ALL,
  'users.manage':      { owner: 'org', admin: 'org', team_manager: 'team' },
  'keys.manage':       { owner: 'org', admin: 'org', team_manager: 'team' },

  // Teams and policies
  'teams.read':        ALL,
  'teams.manage':      { owner: 'org', admin: 'org' },
  'teams.budget':      { owner: 'org', admin: 'org', team_manager: 'team' },
  'policies.read':     ALL,
  'policies.manage':   { owner: 'org', admin: 'org' },
  'alerts.read':       ALL,
  'alerts.manage':     { owner: 'org', admin: 'org', team_manager: 'team' },

  // Connections
  'providers.read':    { owner: 'org', admin: 'org', auditor: 'org' },
  'providers.manage':  { owner: 'org', admin: 'org' },
  'gateways.read':     { owner: 'org', admin: 'org', auditor: 'org' },
  'gateways.manage':   { owner: 'org', admin: 'org' },
  // Which gateway group an agent's key goes to (ADR-0030): apart from the
  // rest of gateways.manage (their tokens) so a service token can carry it.
  'agents.group':      { owner: 'org', admin: 'org' },
  // Applications that sign people in with their console account (OIDC)
  'apps.read':         { owner: 'org', admin: 'org', auditor: 'org' },
  'apps.manage':       { owner: 'org', admin: 'org' },
  // Signing in with the organization's identity provider (SSO)
  'sso.read':          { owner: 'org', admin: 'org', auditor: 'org' },
  'sso.manage':        { owner: 'org' },
  'models.read':       ALL,
  'models.manage':     { owner: 'org', admin: 'org' },
  // Webhooks: events of the organization POSTed to URLs (lib/webhooks.js)
  'webhooks.read':     { owner: 'org', admin: 'org', auditor: 'org' },
  'webhooks.manage':   { owner: 'org', admin: 'org' },

  // Usage and records
  'usage.read':        ALL,
  'logs.read':         ALL,
  'audit.read':        { owner: 'org', admin: 'org', auditor: 'org' },
  // Service tokens: the console's API for automation (lib/service-tokens.js)
  'tokens.read':       { owner: 'org', admin: 'org', auditor: 'org' },
  'tokens.manage':     { owner: 'org' },

  // The organization's brand (ADR-0031): every page shows it; Owners change it.
  'brand.read':        ALL,
  'brand.manage':      { owner: 'org' },
}

/** The scope `role` has for `permission`, or null. */
export function scopeFor(role, permission) {
  const p = PERMISSIONS[permission]
  if (!p) throw new Error(L('unknown permission: {permission}', { permission }))
  return p[role] ?? null
}

/**
 * Roles `actorRole` may give to someone (and may change someone holding).
 * Only an owner makes or unmakes owners; a team manager only manages members
 * of their team.
 */
export function assignableRoles(actorRole) {
  if (actorRole === 'owner') return ROLES
  if (actorRole === 'admin') return ['admin', 'team_manager', 'auditor', 'member']
  if (actorRole === 'team_manager') return ['member']
  // A service token (lib/service-tokens.js) provisions people, never Owners.
  if (actorRole === 'service') return ['admin', 'team_manager', 'auditor', 'member']
  return []
}
