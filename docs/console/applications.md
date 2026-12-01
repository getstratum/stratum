# Applications: signing in with the console account

The console is an OpenID Connect provider for the organization's own
applications, such as a chat portal or an internal tool. People sign in to
them with their Stratum account (password, and the second factor when the
application asks for it), and the application gets an ID token with who they
are, their organization and their team.

It is meant for applications that call the gateway on behalf of people
(`X-Stratum-User`, see the README): the ID token's `sub` is the id the
gateway's people directory knows.

## Turning it on

Set `STRATUM_CONSOLE_URL` (`console.publicUrl` in the chart) to the console's
public address, with https (http only on localhost, for development). It is
the issuer; discovery is at `{STRATUM_CONSOLE_URL}/.well-known/openid-configuration`.
Without it the endpoints answer 404 and **Aplicaciones** says how to turn it on.

## Registering an application

**Aplicaciones → Nueva aplicación** (Owner or Admin): a name, the exact
redirect URIs (https, or http on localhost), and whether it asks for a second
factor (on by default). The answer shows the `client_id` and the
`client_secret` once; the console keeps only a hash of the secret. **Nuevo
secreto** replaces it at once; **Dar de baja** stops new sign-ins and voids
codes not yet redeemed.

**Mostrar en el menú de la consola** puts a link to the application (the
origin of its first redirect URI) in the menu of everyone who enters the
console, under Aplicaciones; it opens apart. For an application the people
who administer use, such as a governance tool, not the chat everyone uses.
The console knows only its name and address (migration 051).

## What applications get

| | |
|---|---|
| Flow | Authorization code with PKCE (`S256`, required). No implicit flow, no refresh tokens. |
| Client authentication | `client_secret_basic` or `client_secret_post`. |
| ID token | RS256, 5 minutes. `iss`, `sub` (the person's id), `aud` (the client_id), `iat`, `exp`, `auth_time`, `nonce`, `amr` (`pwd`, plus `otp` with a second factor; `fed` when they signed in with the organization's identity provider, [sso.md](sso.md)), `org_id`, `team_id` (`null` without a team); `email` with scope `email`; `name` and `locale` (`es` or `en`: the person's language, or else the organization's; migration 055) with scope `profile`. |
| Access token | A JWT for `userinfo` only, 5 minutes. |
| Usage reports | With the client secret, when the application may ask for them (below). |
| Keys | `/api/oidc/jwks`. Made on first use, the private key encrypted with `STRATUM_ENCRYPTION_KEY`. If that key changes, the signing key is replaced on the next sign-in. |

People of an organization with its own identity provider can sign in with
it here too (**Entrar con SSO**, [sso.md](sso.md)).

Applications keep their own session after the sign-in.

## One sign-in

Signing in once, at the console or at the sign-in page of one of the
organization's applications, is enough for the console and every
application of the organization in that browser (migration 060,
`lib/signin.js`): opening the portal after the console, or the console
after the portal, asks nothing.

| | |
|---|---|
| What it is | A sign-in session of the browser (cookie `stratum_signin`, HttpOnly, SameSite=Lax), kept as a SHA-256 in `sign_in_sessions`, with how the person signed in (`amr`) and when (`auth_time`, which the application gets as it was, not the time of this sign-in). |
| How long | As a console session: 12 hours since the sign-in, 30 minutes without use (`STRATUM_SESSION_MAX_HOURS`, `STRATUM_SESSION_IDLE_MINUTES`). Using an application's own session does not count as using it. |
| When it is asked again | `prompt=login`; `max_age` passed; an application that asks for a second factor (`requireMfa`, the default) and a sign-in with a password alone; an application of another organization; a person deactivated, without access to applications, or of a suspended organization. `prompt=none` never asks: `login_required`, or `interaction_required` for a second factor. |
| The console | Takes it for its roles; Owners and Admins only after a second factor or the organization's provider. Not with a password where the organization now asks for its provider. |
| Signing out | Of the console (**Cerrar sesión**) or of an application: both end it, and the console session of that browser. An application signs out by sending the browser to the `end_session_endpoint` (`/api/oidc/logout`, OpenID Connect RP-Initiated Logout) with its `client_id` or `id_token_hint`, and `post_logout_redirect_uri` on the origin of one of its redirect URIs; elsewhere, the browser stays on a page that says it signed out. Other applications keep their own sessions until they end. |
| Ended at once | When the person's console sessions are: deactivated, their role, team or password changed (this browser's stays), a second factor set up, turned off or reset. |
| Audit | A sign-in this way is `app.login` (or `session.login`) with `method: sign_in_session`; signing out, `app.logout`. |

A shared computer: sign out of the application, or of the console, before
leaving it. Closing the tab does not.

## Who may sign in

An active person of the application's organization, with a password and
access to applications (People → Quitar aplicaciones takes it away). Their
console role does not matter: Members, who cannot use the console, sign in to
applications. A team is not required either: Owners and Auditors usually have
none, and `team_id` comes as `null`. Whether the application needs one is its
own decision; Stratum's chat portal does, since it spends from a team's
budget, and Stratum Enterprise does not.

A person of another organization gets the same refusal as a wrong password.
One with the right password but deactivated or without access to applications
is told so (`403 no_app_access`), since they already proved who they are.
Either way the reason goes to the audit log (`app.login`).

When the application asks for a second factor and the person has none, they
set it up during the sign-in (QR code, first code, recovery codes) and it
stays on their account. Failed attempts count against the same lockout as
the console's sign-in.

Userinfo refuses a token as soon as the person loses access; an ID token
already issued stays valid for its 5 minutes, so applications should check
it right after the sign-in, not hold on to it.

## Usage reports

An application may also ask for usage reports on behalf of the people it
signed in, for a chat portal to offer a PDF of them, say. It is off until an
Owner or Admin turns on **Reportes de consumo** for that application.

    GET /api/oidc/usage-report?person=<id>&kind=scopes|self|team&month=AAAA-MM
    Authorization: Basic <client_id:client_secret>

| `kind` | |
|---|---|
| `scopes` | Which reports the person may have: `{ person, self: true, team: { id, name } \| null }`. |
| `self` | Their own usage in the month (UTC): what they did with their keys and what applications did on their behalf. Totals, by model, by day, by label, estimated emissions. |
| `team` | Only for a Team manager: their team's usage added up, the same views plus how many people used it, people against agents, and the team's budget and token quota. Never who used how much: no person's name, id or share. |

The console decides, not the application: the person has to be active, in
the application's organization and allowed to use applications, and for a
team report a Team manager now. A team report is refused (`403
too_few_people`) while fewer than 3 people used anything in the month: with
two, the total less one's own is the other's. Months go back two years.

Every report given, or refused for lack of permission, is in the audit log
(`usage_report.read`, by `app:<name>`), with the person and the kind.

## Conversation audit

An application that keeps people's conversations, such as a chat portal,
may let an Auditor read a person's history. The application keeps the
conversations and the requests; the console decides who may do what and
keeps the record. It is off until an Owner or Admin turns on **Auditoría de
conversaciones** for that application.

    GET  /api/oidc/history-audit?person=<id>&kind=roles
    GET  /api/oidc/history-audit?person=<id>&kind=people&q=<text>
    GET  /api/oidc/history-audit?person=<id>&kind=subject&subject=<id>
    POST /api/oidc/history-audit   { person, action, subject, details }
    Authorization: Basic <client_id:client_secret>

| | |
|---|---|
| `kind=roles` | What the person signed in may do: `{ person, audit, approve }`. `audit` for an Auditor; `approve` for an Auditor or an Owner. |
| `kind=people` | Up to 10 people of the organization whose name or email has `q` (two characters at least), people who left included. Only for an Auditor; never themselves. |
| `kind=subject` | One person of the organization, for an Auditor or an Owner. |
| `POST` | Records an action in the audit log, as the person's, about the subject: `history.request` (with `from`, `to`, `reason`), `history.approve` and `history.deny` (with `requester`), `history.revoke`, `history.read` (with `request`, and the `conversation` read). |

The console holds these rules whatever the application does: only an
Auditor asks and reads; an Auditor or an Owner approves, refuses or
revokes; nobody asks for their own history, and nobody decides on a request
of their own. What it refuses is recorded too (`denied`). Details are kept
only in known shapes: ids, dates (`AAAA-MM-DD`), the reason (up to 1,000
characters) and a note (up to 500). No conversation text ever reaches the
console.
