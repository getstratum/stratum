import { tr, M } from './i18n.js'
/**
 * lib/sensitive.js — the names the console gives to what a policy's PII and
 * DLP look for (the gateway's detectors) and to what it does with them
 * (lib/policies.js, CONTENT_ACTIONS).
 */

export const DATA_TYPES = tr({
  email: 'email', phone: M('teléfono'), credit_card: M('tarjeta'), ssn: M('SSN'),
  ci_uy: M('cédula'), ip_address: M('dirección IP'), api_key: M('clave o token'),
})

export const typeLabel = (t) => DATA_TYPES[t] ?? t

// The kinds of personal data, which pii_type_actions may give an action of its own
// (migration 070); api_key is DLP's.
export const PII_TYPES = ['email', 'phone', 'credit_card', 'ssn', 'ci_uy', 'ip_address']

// What a policy does with them (migration 013): pii_action and dlp_action.
export const CONTENT_ACTIONS = ['off', 'log', 'redact', 'block']

export const ACTION_LABELS = tr({
  off:    M('No revisar'),
  log:    M('Solo registrar'),
  redact: M('Ocultar antes de enviar'),
  block:  M('Bloquear el pedido'),
})
