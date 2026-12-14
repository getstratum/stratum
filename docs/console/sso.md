# Signing in with the organization's identity provider (SSO)

People sign in to the console, and to the applications it signs people in
to (a chat portal, say), with their organization's account: Google
Workspace, or any OpenID Connect provider (Microsoft Entra ID, Okta,
Keycloak...). The console is an OpenID Connect client of that provider
(`lib/sso.js`, migration 034).

| | |
|---|---|
| Who gets in | Someone already in **Usuarios**, with that email, active. By default nobody is created by signing in: add people first. With **Quien entra y todavía no está en Usuarios → Queda pendiente de aprobación**, someone new is created waiting for approval (below). |
| Which provider | The one whose domains include the email's domain (one provider per organization). A public email domain (gmail.com, outlook.com, yahoo.com...) is refused: anyone can have an address there. Only a console on localhost accepts one, to try SSO with a personal account. |
| What is checked | Authorization code with PKCE (S256), a nonce, and a state bound to the browser that started; the ID token's signature (the provider's JWKS, RS256 or ES256), issuer, audience, expiry and nonce; `email_verified`; the email's domain. With Google, a Workspace account of that domain (`hd`): a personal Google account with the same address does not get in. |
| Second factor | The provider's. A sign-in this way counts as one with two factors, for Owners and Admins and for applications that ask for them (`amr: ["fed"]`). Make the provider require it: in Google Workspace, enforce 2-Step Verification. |
| Console or applications | The console takes its roles (Owner, Admin, Team manager, Auditor); applications take anyone with access to applications, as with a password. |
| Password | Keeps working, unless **Exigir SSO** is on: then it no longer works for the provider's domains, in the console and in applications, except for Owners, who keep it (with their second factor) as the way in if the provider fails. |
| Another person on the same browser | Signing out of Stratum ends the console's session and the applications', not the provider's. When the next person types their email and the provider answers for the one before (its own session), the console asks the provider again to sign in (`prompt=login`; Google, `prompt=select_account`), and takes the account chosen there (from 1.3; before, the person before got in). |
| Audit | Every sign-in with SSO, and every refusal with its reason, is in **Auditoría**; so is every change to the provider. |

Turning it on needs `STRATUM_CONSOLE_URL` (`console.publicUrl` in the
chart): the provider sends people back to `{STRATUM_CONSOLE_URL}/api/sso/callback`.
The console needs a way out to the provider on port 443.

## Google Workspace

1. In Google Cloud, a project of your organization (any: it only holds the
   client). **Google Auth Platform** (or *APIs & Services → OAuth consent
   screen*): audience **Internal**, so only accounts of your Workspace can
   use it. No scopes beyond the basic ones (`openid`, `email`, `profile`).
2. **Clients → Create client**: type **Web application**, authorized
   redirect URI the one **Ingreso con SSO** shows
   (`https://stratum.acme.com/api/sso/callback`). Keep the client ID and
   the client secret.
3. In the console, as an Owner: **Ingreso con SSO** → Google Workspace, the
   client ID and secret, and your Workspace's email domains
   (`acme.com`, and any alias domain people use). Save: the console checks
   it can read Google's configuration.
4. From another browser, sign in with **Entrar con SSO** as someone who is
   in Usuarios. When it works for a few people, turn on **Exigir SSO** if
   you want the password gone for that domain.
5. In the Google Admin console: enforce 2-Step Verification for the
   organization.

Taking someone's access away: suspend them in Google (they can no longer
sign in) and, in Stratum, deactivate them or take their access to
applications away, which also stops their keys and their requests through
the gateways (`docs/console/access-control.md`).

## People waiting for approval

With **Queda pendiente de aprobación** (`provision: "pending"`, migration
065, from 1.3), someone of the provider's domains who is not in Usuarios
and signs in is created there, and does not get in yet:

1. They sign in with SSO. The provider vouches for them as always
   (verified email, the domain, with Google a Workspace account). Stratum
   creates them as a Member, **inactive, without a team and without access
   to applications**, and tells them their access waits for approval.
   Until then their requests never reach a gateway (an inactive person is
   not synced) and no application can act for them.
2. Owners and Admins see them in **Usuarios → Esperan aprobación**, with
   when they signed in. Choose one or several, **the team** (required: it
   is what their policy and limits hang on) and the role (Member or Team
   manager), and **Aprobar**; or **Rechazar**, with an optional reason that
   stays in the audit log.
3. Approved, they sign in again and use Stratum like anyone else.
   Rejected, signing in tells them so; they stay under **Ver las
   rechazadas** and can still be approved later.

| | |
|---|---|
| Who approves | Owners and Admins (`users.manage` with the organization's scope; a Team manager does not see them: they have no team yet), or a service token with `users.manage`: `POST /api/v1/users/approvals` `{ ids, team_id, role? }` and `POST /api/v1/users/rejections` `{ ids, reason? }`, several at once. |
| Activating by hand | Not for them: **Activar** (or `PATCH` with `is_active: true`) answers 409. They get in by approval, with a team. |
| Limits | At most 200 people waiting per organization; someone not approved in 30 days is forgotten (they can sign in and wait again). The plan's limit on people counts them once approved. |
| Telling someone | The webhook event `stratum.user.pending` (a channel, a ticket); approving them sends `stratum.user.created`. |
| Audit | `user.pending`, `user.approve`, `user.reject`. |

Combined with **Exigir SSO**, the provider decides who may ask and an
administrator who gets in, without creating anyone beforehand.

## Google Workspace's MCP servers

With SSO enforced, an MCP server whose credential is a Google service
account acts for each person as themselves: their Gmail, Drive and
Calendar ([providers and gateways](providers-and-gateways.md#mcp-tools-adr-0016),
ADR-0026). Gateways get the email of people this provider vouched for (they
signed in with it at least once), and only while SSO is enforced.

## Access to each person's own data

**Pedir también acceso a los datos de la persona** (migration 068,
[ADR-0027](../adr/0027-mcp-server-credentials-each-persons-own-account.md)):
scopes, one per line, asked for with every sign-in besides signing in. The
provider shows them on its consent screen once, and the person grants
them there: their mail, their files, their calendar. An MCP server whose
credential is **La cuenta de cada persona** then acts as that person, with
what they granted ([providers and gateways](providers-and-gateways.md#mcp-tools-adr-0016)).
For Google, the console proposes the scopes of Google's MCP servers.

| | |
|---|---|
| What is asked | The scopes, and offline access: Google, `access_type=offline` and `include_granted_scopes=true`; any other provider, the scope `offline_access`. The consent screen (`prompt=consent`) only when the person has no grant that covers the scopes or the provider refused theirs; otherwise the sign-in is as before. |
| What is kept | The provider's refresh token and the current access token, encrypted with `STRATUM_ENCRYPTION_KEY`, and the scopes it granted. Someone waiting for approval grants too; their grant is used once they are approved. |
| Who refreshes it | Only the console, with the grant's row locked: refresh tokens never leave it, and a provider that rotates them never sees two refreshes at once. Gateways ask the console for the access token (`POST /api/internal/person-token`, with their sync token) and keep it until two minutes before it expires. |
| When the provider refuses it | Revoked by the person, a changed password, a test grant past its days: the call is refused (`mcp_consent_required`) and the next sign-in shows the consent screen again. |
| When it ends | Deactivating or rejecting the person, emptying the scopes, changing the provider or its client, and removing SSO delete the grants and revoke them at the provider (Google's revoke endpoint, or the provider's `revocation_endpoint`). |

The provider has to be the one that holds the data. Google's data needs
Google itself as the provider (**Google Workspace**, or *Otro proveedor*
with the issuer `https://accounts.google.com`); a provider in front of it,
such as Auth0 with a Google connection, gives tokens for itself, not for
Google's APIs.

Google, step by step:

1. In the Google Cloud project of the SSO client, enable the MCP services
   and the product APIs (`gmailmcp.googleapis.com gmail.googleapis.com`,
   and so on), and in **Google Auth Platform → Data access**, add the
   scopes. Gmail's and Drive's are restricted: with audience **Internal**
   (a Workspace's own people) no verification is needed.
2. Mark the client as *used by an AI-powered agent* if Google asks for it.
3. In **Ingreso con SSO**: *Proponer los de Google Workspace*, or only the
   scopes your servers need. Save.
4. In **Servidores MCP**: each Google server with the credential **La cuenta
   de cada persona**, and its scopes (the console proposes them by URL).

To try it with a personal Gmail account: a console on `localhost`,
*Otro proveedor* with the issuer `https://accounts.google.com`, the domain
`gmail.com`, and a client whose audience is **External** in *Testing* with
your account as a test user. Google warns that the app is not verified,
and its test grants last seven days.

## Other providers (OpenID Connect)

**Ingreso con SSO** → *Otro proveedor*: the issuer (its configuration must
be at `<issuer>/.well-known/openid-configuration`), a client of type web
application with the redirect URI above, scopes `openid email profile`, and
the email domains. The provider must give a verified `email` claim.

| Provider | Issuer |
|---|---|
| Microsoft Entra ID | `https://login.microsoftonline.com/<tenant id>/v2.0` (an app registration with a client secret; `email` as an optional claim, from a verified domain) |
| Okta | `https://<your domain>.okta.com` (or a custom authorization server's) |
| Keycloak | `https://<host>/realms/<realm>` |
| Auth0 | `https://<tenant>.<region>.auth0.com/` (a Regular Web Application, *Token Endpoint Authentication Method* Client Secret (Post), signing algorithm RS256; the trailing slash is fine either way). Auth0 marks a new user's email as verified only once they follow its verification email, or through its Management API |

## Not here (Stratum Enterprise)

SAML, creating people with access when they first sign in or from the
directory (SCIM), and teams from the provider's groups.

## API

`GET /api/v1/sso` reads it (`sso.read`: Owner, Admin, Auditor, or a
service token). Setting it up and removing it is done in the console
(Owner), never by a token. The client secret is stored encrypted with
`STRATUM_ENCRYPTION_KEY` and never shown again (only its last characters).
A domain belongs to one organization's provider.
