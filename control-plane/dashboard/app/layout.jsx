import './globals.css'
import { cookies, headers } from 'next/headers'
import ConditionalLayout from '../components/ConditionalLayout'
import LocaleProvider from '../components/LocaleProvider'
import { L, LANG_COOKIE, localeOf } from '../lib/i18n.js'
import { enterLocale } from '../lib/locale-server.js'
import { THEME_COOKIE, themeOf } from '../lib/theme.js'

// The page's language: the cookie set at sign-in and when it is chosen (Mi
// cuenta, Mi organización), else the browser's (lib/i18n.js). Entered in the
// body of whoever uses it: what an awaited function enters stays in it.
async function pageLocale() {
  const [c, h] = await Promise.all([cookies(), headers()])
  return localeOf(c.get(LANG_COOKIE)?.value, h.get('accept-language'))
}

export async function generateMetadata() {
  enterLocale(await pageLocale())
  return { title: 'Stratum', description: L('Consola de Stratum') }
}

export default async function RootLayout({ children }) {
  const locale = await pageLocale()
  // The person's theme (lib/theme.js); none: the system's, by app/tokens.css.
  const theme = themeOf((await cookies()).get(THEME_COOKIE)?.value)
  return (
    <html lang={locale} {...(theme ? { 'data-theme': theme } : {})}>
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
