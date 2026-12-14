# ADR-0027: An MCP server's credential can be each person's own account, granted when they sign in

- **Status:** Accepted
- **Date:** 2026-12-14

## Context

A Google service account with domain-wide delegation (ADR-0026) lets a
gateway act as anyone of a Google Workspace domain, by the administrator's
decision. Two needs are left out:

- **Each person decides what they grant.** The token is theirs, scoped to
  what they accepted, and a leaked one reaches one person, not the domain.
- **Accounts without delegation:** a personal Google account (for tests and
  demos), or a provider other than Google (Microsoft 365 through Entra ID,
  say).

The way people grant access is the OAuth consent screen. They already sign
in to the console and the portal with their organization's identity
provider (lib/sso.js, migration 034). That same sign-in can ask for the data
scopes too, so a person signs in and grants Gmail, Drive and Calendar on one
screen, without a separate "connect" step and without anyone pasting a
token.

Constraints:

- **Long-lived grants rotate.** A refresh token is kept, and some providers
  rotate it on each use: two parties refreshing it at once break it
  (BACKLOG-MCP-OAUTH).
- **Gateways keep working without the console** (ADR-0008), as far as they
  can.
- **Google's rules:** Gmail and Drive scopes are restricted. An app open to
  any account needs Google's verification and a yearly security assessment
  (CASA). An organization's own OAuth client, internal to its Workspace,
  needs neither. A client in testing mode takes up to 100 listed test users,
  shows an "unverified app" warning, and its grants expire after 7 days.
  Google's MCP servers also need the client marked "Use this client for an
  AI-powered agent".

## Decision

1. **The data scopes go with the sign-in.** The organization's SSO
   provider gets a list of data scopes ("Pedir también acceso a los datos
   de la persona"), and the console adds them to the authorization request
   of every SSO sign-in. Offline access is asked for:
   - with Google, `access_type=offline`;
   - with any other provider, the scope `offline_access`.

   The console asks for the consent screen again (`prompt=consent`) only
   when it has no working grant for the person, or the scopes changed: a
   provider gives a new refresh token only on consent.
2. **The grant is kept by the console, encrypted** (migration 068,
   `person_grants`). One per person:
   - the refresh token (encrypted like every secret);
   - the scopes granted;
   - the current access token (encrypted) and when it expires;
   - when it last failed, and why.

   It is the organization's own client (its SSO client): Stratum is never a
   Google app of its own.
3. **Only the console refreshes.** A grant's row is locked while it
   refreshes (`SELECT ... FOR UPDATE`), so several console replicas never
   refresh the same grant at once, and rotated refresh tokens are kept.
4. **Gateways ask the console for a person's access token.**
   - The route is `POST /api/internal/person-token`, authenticated with the
     gateway's sync token, with `{ person, server }`.
   - The console answers only for:
     - an active person of the gateway's organization, with access to
       applications;
     - a server of this kind;
     - granted scopes that include the server's.
   - The answer is `{ access_token, expires_at }`. A gateway keeps a
     person's token until two minutes before it expires: one request to
     the console for many at once, and after a failure, again only after
     ten seconds (as ADR-0025 and ADR-0026).
   - Refresh tokens never leave the console. Gateways only hold access
     tokens, for at most an hour, of people who use the server.
   - With the console down, tokens already held keep working until they
     expire. A person without one gets a refusal saying the console did not
     answer.
5. **A fourth kind of MCP server credential, `sso_person`** ("La cuenta de
   cada persona (la del ingreso con SSO)"), with the scopes the server
   needs.
   - Who it acts for: the person an application acts for
     (`X-Stratum-User`), or the owner of a person's own key. It sends their
     access token as `Authorization: Bearer`.
   - An agent alone has no person, and its calls are refused: there is no
     shared mailbox here, unlike ADR-0026.
   - Listing tools goes without a token, as with ADR-0026.
6. **When there is no grant, or the provider refused it, nothing reaches
   the server.**
   - Cases: never granted, revoked, a changed password, a testing grant
     past its 7 days.
   - The gateway answers 403 `mcp_consent_required`, recorded in Requests.
   - Applications tell the person to sign in again to grant access (the
     Enterprise portal: "Volvé a entrar para darle acceso a Gmail").
   - The console marks the grant failed (`invalid_grant`), so the next
     sign-in asks for consent.
7. **A grant ends with the person's access.** Deactivating, rejecting or
   deleting a person revokes the grant at the provider (Google's revoke
   endpoint; the provider's `revocation_endpoint` when its discovery
   document has one) and deletes it. Turning the data scopes off for the
   provider does the same for everyone.
8. **Approval comes first.** Someone waiting for approval (migration 065)
   may grant at sign-in. The grant is kept, but no gateway gets a token for
   them until they are approved: an inactive person is not in the
   directory.

## Consequences

- People sign in once and the chat can use their Gmail, Drive and
  Calendar as themselves, with every call in Requests, the team's policy,
  guardrails and approvals. The same works with Microsoft 365 through
  Entra ID: its Graph scopes are the data scopes.
- An organization chooses per server:
  - delegation (ADR-0026), where the administrator decides and nobody is
    asked;
  - each person's own grant (this ADR).
- Gateways now depend on the console for tokens they do not hold yet, which
  they never did for a credential. ADR-0008 holds for what they already
  have; a new person's first call needs the console.
- With a personal Google account the grant lasts 7 days (testing mode):
  fine for demos, never for production. Production needs the
  organization's own client, internal to its Workspace.
- Servers whose authorization server is not the SSO provider (Atlassian,
  Slack...) are not covered. They would reuse this token store and this
  gateway path, with a "connect" step of their own and per-server OAuth
  discovery (MCP 2026-07-28): not done.

ISO/IEC 42001: A.6.2.6 (operation of AI systems), A.7.2 (data for AI
systems), A.9.2 (responsible use), A.10.3 (suppliers).
