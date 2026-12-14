# Connector: Google Workspace

The Google Workspace connector ([ADR-0028](../adr/0028-connectors-mcp-server-packages-per-provider.md))
installs Google's MCP servers: Gmail, Calendar, Drive, Docs, Sheets,
Slides and Tasks. Each one acts as the person of each request, with the
access they granted when they signed in with the organization's SSO
([ADR-0027](../adr/0027-mcp-server-credentials-each-persons-own-account.md)).
Nobody pastes a token.

What the console shows after installing (**Herramientas MCP → Conectores
→ Qué hay que hacer en el proveedor**) is built from the connector itself:
the redirect URI, the APIs and the scopes of what you installed. This
guide explains each step.

## What you need

- **Production:** a Google Workspace of your own and a Google Cloud
  project of your organization. The OAuth client is the organization's,
  internal to its Workspace. Stratum is never a Google app of its own.
- **Tests and demos:** a personal Google account (gmail.com) works, with
  limits (see [With a personal account](#with-a-personal-account)).

## 1. The OAuth client

The SSO client and the connector's client are the same one: the
sign-in asks for the data scopes too.

In the Google Cloud project, **Google Auth Platform**:

1. **Branding:** the app's name people see on the consent screen.
2. **Audience:**
   - **Internal** for production: only accounts of your Workspace. No
     verification by Google and no security assessment, even with
     restricted scopes.
   - **External** in **Testing** for tests (below).
3. **Clients → Create client**, type **Web application**. **Authorized
   redirect URIs**: exactly the console's callback, with its path:
   `https://<console>/api/sso/callback` (the one **Ingreso con SSO**
   shows). Google compares the whole URI: the console's host alone gives
   `Error 400: redirect_uri_mismatch`. Applications such as the portal
   sign in through the console, so their addresses are not needed here.
4. If Google asks, mark the client **Use this client for an AI-powered
   agent**: its MCP servers require it.

## 2. The APIs

Each application needs two APIs enabled in the client's project: its MCP
server and its product. Without them, Google answers 403 when an
application opens the server ("API has not been used in project ... or it
is disabled"), and the portal shows that message.

| Application | APIs |
|---|---|
| Gmail | `gmailmcp.googleapis.com`, `gmail.googleapis.com` |
| Calendar | `calendarmcp.googleapis.com`, `calendar-json.googleapis.com` |
| Drive | `drivemcp.googleapis.com`, `drive.googleapis.com` |
| Docs | `docsmcp.googleapis.com`, `docs.googleapis.com` |
| Sheets | `sheetsmcp.googleapis.com`, `sheets.googleapis.com` |
| Slides | `slidesmcp.googleapis.com`, `slides.googleapis.com` |
| Tasks | `tasksmcp.googleapis.com`, `tasks.googleapis.com` |

Enabling an API can take a few minutes to apply.

## 3. The scopes

In **Google Auth Platform → Data access**, add the scopes of the
applications you install; the console lists them. What each one is for:

| Scope | For |
|---|---|
| `gmail.readonly` | Searching and reading messages and threads |
| `gmail.compose` | Drafting and sending |
| `gmail.modify` | Labels and moving messages |
| `calendar.calendarlist.readonly`, `calendar.events.readonly` | Seeing calendars and events |
| `calendar.events.freebusy` | Finding free time |
| `calendar.events` | Creating and changing events |
| `drive.readonly` | Searching and reading files |
| `drive.file` | Files the applications create |
| `documents`, `spreadsheets`, `presentations` (and their `.readonly`) | Reading and editing Docs, Sheets, Slides |
| `tasks.readonly`, `tasks` | Seeing and changing tasks |

Gmail's and Drive's scopes are restricted: fine with an internal client,
and with a client in testing; an external client in production needs
Google's verification and a yearly security assessment.

## 4. In Stratum

1. **Ingreso con SSO:** Google Workspace (or *Otro proveedor* with the
   issuer `https://accounts.google.com`), the client ID and secret, and
   the domains. The provider must be Google itself: another provider in
   front of it, such as Auth0 with a Google connection, gives tokens for
   itself, not for Google's APIs.
2. **Herramientas MCP → Conectores → Google Workspace → Instalar:** the
   applications, and the policies whose teams may use them. This creates
   the servers, adds their scopes to the SSO and allows them in those
   policies.
3. People sign out and in again: Google asks them once for access to
   their data.

The servers are always available in applications: the model sees one line
of each and opens it when someone asks for something of it.

## With a personal account

To try it with a gmail.com account:

- the console on `localhost`: a public email domain is accepted only
  there;
- *Otro proveedor* with the issuer `https://accounts.google.com` and the
  domain `gmail.com`;
- a client whose audience is **External**, in **Testing**, with your
  account among the test users.

Google warns that the app is not verified, and a grant in testing expires
after seven days: then calls answer `mcp_consent_required`, and signing in
again grants it again.

## Revoking access

- **A person:** in their Google Account, under the third-party
  connections, removing the app. Their next call is refused, and their
  next sign-in asks again.
- **Stratum:** deactivating or rejecting the person, emptying the SSO's
  data scopes, changing the provider or its client, or removing SSO
  revokes the grants at Google and deletes them.
- **Uninstalling the connector** removes its servers, their entries in
  policies, and the data scopes no other server needs.

## Errors seen

| What you see | Why | What to do |
|---|---|---|
| `Error 400: redirect_uri_mismatch` | The redirect URI is not the console's whole callback | Register `https://<console>/api/sso/callback` |
| "calendar rechazó el pedido (403): ... API has not been used in project ..." | The application's API is not enabled | Enable both APIs of the application (step 2) |
| "Para usar gmail, sal de tu sesión y vuelve a entrar..." (`mcp_consent_required`) | The grant does not cover the server's scopes, or Google refused it (revoked, a test grant past seven days) | Sign out and in again; if scopes were added, approve them in Conectores first |
| A tool result with personal data refused | The policy blocks or hides personal data, and mail is full of addresses | See the policy's personal data settings |
| The connector cannot be installed | SSO is not Google's | Set up SSO with Google first |
