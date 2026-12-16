import './globals.css'
import { cookies, headers } from 'next/headers'
import ConditionalLayout from '../components/ConditionalLayout'
import LocaleProvider from '../components/LocaleProvider'
import { L, LANG_COOKIE, localeOf } from '../lib/i18n.js'
import { enterLocale } from '../lib/locale-server.js'
import { THEME_COOKIE, themeOf } from '../lib/theme.js'
import { getDb } from '../lib/db.js'
import { COOKIE } from '../lib/session-cookie.js'
import { brandCss } from '../lib/brand.js'
import { orgOfSessionToken, publishedBrand } from '../lib/brand-store.js'

// The page's language: the cookie set at sign-in and when it is chosen (Mi
// cuenta, Mi organización), else the browser's (lib/i18n.js). Entered in the
// body of whoever uses it: what an awaited function enters stays in it.
async function pageLocale() {
  const [c, h] = await Promise.all([cookies(), headers()])
  return localeOf(c.get(LANG_COOKIE)?.value, h.get('accept-language'))
}

// The brand of the signed-in person's organization (ADR-0031): none on the
// sign-in page, where nobody is known yet. Never fails a page.
async function brandOfRequest() {
  try {
    const token = (await cookies()).get(COOKIE)?.value
    const orgId = token ? await orgOfSessionToken(getDb(), token) : null
    return orgId ? await publishedBrand(getDb(), orgId) : null
  } catch {
    return null
  }
}

export async function generateMetadata() {
  enterLocale(await pageLocale())
  const brand = await brandOfRequest()
  const icon = brand?.assets?.icon?.sha256
  return { title: 'Stratum', description: L('Consola de Stratum'), ...(icon ? { icons: { icon: `/api/brand/assets/${icon}` } } : {}) }
}

export default async function RootLayout({ children }) {
  const locale = await pageLocale()
  // The person's theme (lib/theme.js); none: the system's, by app/tokens.css.
  const theme = themeOf((await cookies()).get(THEME_COOKIE)?.value)
  // Its colors over app/tokens.css; the secondary is the charts' second series.
  const css = brandCss((await brandOfRequest())?.colors, { 'brand-secondary': 'chart-2', 'on-brand-secondary': null })
  return (
    <html lang={locale} {...(theme ? { 'data-theme': theme } : {})}>
      {css && <head><style id="stratum-brand" dangerouslySetInnerHTML={{ __html: css }} /></head>}
      <body>
        <LocaleProvider locale={locale}>
          <ConditionalLayout>
            {children}
          </ConditionalLayout>
        </LocaleProvider>
      </body>
    </html>
  )
}
