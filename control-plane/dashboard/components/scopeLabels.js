// What each permission of a service token or a machine client lets it do,
// in words (lib/service-token-scopes.js).
import { tr, M } from '../lib/i18n.js'

export const SCOPE_LABEL = tr({
  'users.read':      M('Ver usuarios'),
  'users.manage':    M('Dar de alta, modificar y desactivar usuarios (nunca Owners, contraseñas ni keys de personas)'),
  'keys.manage':     M('Crear agentes y rotar sus keys'),
  'teams.read':      M('Ver equipos'),
  'teams.manage':    M('Crear y modificar equipos'),
  'teams.budget':    M('Cambiar presupuestos de equipos'),
  'policies.read':   M('Ver políticas'),
  'policies.manage': M('Crear y modificar políticas'),
  'alerts.read':     M('Ver alertas'),
  'alerts.manage':   M('Crear y modificar alertas'),
  'models.read':     M('Ver modelos'),
  'models.manage':   M('Modificar el catálogo de modelos'),
  'webhooks.read':   M('Ver webhooks y sus entregas'),
  'webhooks.manage': M('Crear, modificar y probar webhooks'),
  'providers.read':  M('Ver proveedores (sin sus claves)'),
  'gateways.read':   M('Ver gateways'),
  'agents.group':    M('Cambiar el grupo de gateways de un agente (con keys.manage)'),
  'apps.read':       M('Ver aplicaciones'),
  'sso.read':        M('Ver el ingreso con SSO'),
  'usage.read':      M('Ver consumo'),
  'logs.read':       M('Ver requests'),
  'audit.read':      M('Ver la auditoría'),
  'brand.read':      M('Ver la marca de la organización'),
})
