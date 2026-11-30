/**
 * lib/locale-server.js — the language of what the server is doing now
 * (lib/i18n.js), in an AsyncLocalStorage: a request's (lib/route.js), a
 * page's while the server renders it (app/layout.jsx), an email's
 * recipient's (withLocale).
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { LANG_COOKIE, localeOf, supported } from './i18n.js'

const als = (globalThis.__stratumConsoleLocale ??= new AsyncLocalStorage())

/** From here on in this request, and what it awaits, this language. */
export function enterLocale(locale) {
  const l = supported(locale) ?? 'es'
  als.enterWith(l)
  return l
}

/** A request's language before its session is known. */
export function requestLocale(req) {
  return localeOf(req?.cookies?.get?.(LANG_COOKIE)?.value, req?.headers?.get?.('accept-language'))
}

/**
 * An integration's (a service token, an application's back channel): English,
 * unless it asks for another language with Accept-Language.
 */
export function integrationLocale(req) {
  return localeOf(null, req?.headers?.get?.('accept-language'), 'en')
}

/** Runs fn in this language: an email to its recipient, a job for an organization. */
export const withLocale = (locale, fn) => als.run(supported(locale) ?? 'es', fn)

/** The language in effect for a person: theirs, else their organization's (migration 055). */
export async function localeOfUser(db, userId) {
  const { rows: [r] } = await db.query(
    `SELECT COALESCE(u.locale, o.locale) AS locale
       FROM users u JOIN organizations o ON o.id = u.org_id WHERE u.id = $1`, [userId])
  return supported(r?.locale) ?? 'es'
}

/**
 * Remembers the language in the browser, for the pages (app/layout.jsx) and
 * the sign-in before the next session. Not a secret, and the sign-in page
 * changes it itself (app/login/page.jsx): a year, like a setting.
 */
export function setLangCookie(res, locale) {
  res.cookies.set(LANG_COOKIE, supported(locale) ?? 'es', {
    httpOnly: false,
    secure:   process.env.SECURE_COOKIES !== 'false' && process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path:     '/',
    maxAge:   365 * 24 * 3600,
  })
  return res
}

/**
 * The language of a message's recipient: a person of the organization with
 * that address, theirs; anyone else (a shared mailbox, a Slack channel), the
 * organization's.
 */
export async function recipientLocale(db, orgId, destination) {
  const { rows: [r] } = await db.query(
    `SELECT COALESCE((SELECT u.locale FROM users u
                       WHERE u.org_id = o.id AND lower(u.email) = lower($2) LIMIT 1), o.locale) AS locale
       FROM organizations o WHERE o.id = $1`, [orgId, String(destination ?? '')])
  return supported(r?.locale) ?? 'es'
}
