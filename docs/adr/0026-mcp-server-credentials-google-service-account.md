# ADR-0026: An MCP server's credential can be a Google service account acting for each person

- **Status:** Accepted
- **Date:** 2026-12-10

## Context

Google Workspace has remote MCP servers of its own: Gmail
(`https://gmailmcp.googleapis.com/mcp/v1`), Drive, Calendar, Docs, Sheets,
Slides, Chat, Tasks and People. A tool call needs an OAuth access token for
the person whose mail, files or calendar it reaches; listing tools needs
none. Google offers two ways to have one:

- **OAuth per person:** each person consents once, and the client keeps a
  refresh token for them. MCP's own way (ADR-0016 left it to a later
  release: an authorization server, consent screens, tokens kept per
  person and per server).
- **A service account with domain-wide delegation:** the Workspace
  administrator authorizes the account's client ID for some scopes, and the
  account then signs a JWT naming any user of the domain as its subject and
  gets that user's access token. No consent per person.

An organization that wants its people to use Gmail, Drive and Calendar from
an assistant with the governance Stratum gives (policies, guardrails,
approvals, every call in Requests) asked for the second: one decision by
the Workspace administrator, and Stratum decides who may use it.

Delegation can impersonate anyone of the domain. Which person a call is for
must come from something an administrator of Stratum cannot invent.

## Decision

1. **A third kind of credential**, `google_sa` (migration 066): the
   service account's JSON key, kept encrypted like a header's value, and
   the scopes delegated to it. Optionally a mailbox for agents that call
   alone. The console proposes the scopes each Google server asks for.
2. **The gateway asks for the token, as with a GitHub App (ADR-0025).** It
   signs a JWT (RS256) whose subject is the person's email and asks
   Google's token endpoint for their access token. It keeps each person's
   token until two minutes before it expires, renews it in the background,
   and sends one request to Google for many at once. The console never
   calls Google, and a gateway keeps working while the console is down
   (ADR-0008).
3. **Whom it acts for:**
   - the person an application acts for (`X-Stratum-User`), or the owner
     of a person's own key;
   - an agent's key alone, the server's mailbox; without one, its calls are
     refused;
   - listing tools and other requests without a tool call go without a
     token.
4. **A person's email reaches gateways only when the identity provider
   vouched for it.** Until now the people directory sent ids only. It now
   sends an email only when all of these hold:
   - the organization has a `google_sa` server turned on;
   - its SSO provider is on and **enforces SSO**;
   - the email is in the provider's domains;
   - the person signed in with that provider at least once
     (`users.sso_verified_at`, migration 066), or was created by signing in
     (people waiting for approval).

   Without it, a call for that person is refused, never sent as the
   server's mailbox. Enforced SSO matters: otherwise an administrator could
   give someone a password, sign in to an application as them, and read
   their mail. When any of these conditions changes, the whole directory
   is sent again with the next delta.
5. **When there is no token,** nothing goes to the server: 502
   `mcp_credential_unavailable`, saying why (no person, the person has no
   email, Google's answer such as `unauthorized_client` for scopes not
   delegated or `invalid_grant` for someone not in the Workspace), and
   recorded in Requests.
6. **Older gateways** ignore `google_service_account` and reach the server
   without a token, which refuses tool calls. Upgrade the gateways first.

## Consequences

- Who may use Gmail, Drive or Calendar, and which tools, is each team's
  policy (`gmail/*`, `gmail/search_threads`), as for any server. Sending a
  mail is a tool call the portal confirms with the person and that
  guardrails and approvals can stop.
- The service account's key can mint a token for anyone of the domain,
  within the delegated scopes. It is on every gateway of the organization,
  in memory and in the encrypted snapshot, as provider keys are. Revoke it
  in Google Cloud, or remove the delegation in the Admin console, if a
  gateway is compromised.
- People's emails are on the gateways while such a server exists. They
  are not sent otherwise.
- OAuth per person stays the way for servers without delegation; not done.

ISO/IEC 42001: A.6.2.6 (operation of AI systems), A.9.2 (responsible use),
A.10.3 (suppliers).
