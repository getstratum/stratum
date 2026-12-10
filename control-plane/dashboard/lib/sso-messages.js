import { tr, M } from './i18n.js'
// What the sign-in pages say when a sign-in with the organization's
// identity provider comes back refused (?sso=<reason>, app/api/sso/callback).
export const SSO_MESSAGES = tr({
  expired: M('El ingreso con SSO venció o empezó en otro navegador. Vuelve a intentarlo.'),
  provider: M('El proveedor de identidad no completó el ingreso. Vuelve a intentarlo; si sigue, avísale a quien administra Stratum.'),
  account: M('Esa cuenta no puede entrar: tiene que ser de tu organización, con el correo verificado y dada de alta en Stratum.'),
  no_console: M('Tu cuenta usa las aplicaciones de la organización, no la consola.'),
  pending: M('Tu acceso espera la aprobación de quien administra Stratum en tu organización. Cuando te aprueben, vuelve a entrar.'),
  rejected: M('Tu acceso a Stratum no fue aprobado. Si crees que es un error, consulta con quien lo administra en tu organización.'),
})
