# ADR-0028: Connectors: packages of MCP servers per provider, kept current by a feed

- **Status:** Accepted
- **Date:** 2026-12-14

## Context

With ADR-0027 a person signs in with Google and the chat uses their Gmail
and Calendar. Getting there took one MCP server per application, each
with:

- its URL;
- its credential;
- its scopes, which also have to be in the SSO's data scopes;
- a description good enough for the model to choose it;
- "always available";
- an entry in each team's policy.

Then, outside Stratum, the APIs enabled in the organization's Google Cloud
project: a missing one only showed as a 403 at the first call.

Every organization with Workspace repeats the same twenty settings, and so
will every one with Microsoft 365. The providers also change things:

- a new application (Meet, Chat);
- a scope;
- an endpoint version (`/mcp/v1` to `/mcp/v2`);
- the wording that tells the model what a server is for.

An installation that configured its servers by hand stays as it was.

We already keep the model catalog current without a release (ADR-0012): a
feed in the repository, changed by pull request and read daily by the
control plane. The same can carry these packages.

The risk is new, though. The model feed changes names and prices. A
connector feed would say where a person's access token goes. A feed that
moved Gmail's URL to another host would send every person's mail token
there: a malicious pull request, or a compromised account of the
repository, would be enough. The feed can keep the packages current, but
it cannot be what decides where tokens go.

## Decision

1. **A connector is a package of MCP servers for one provider**, tied to
   the identity provider whose tokens it uses: Google Workspace (issuer
   `https://accounts.google.com`, kind `google` or `oidc`), Microsoft 365
   (Entra ID) later. Per application it says:
   - its name (`gmail`), title and URL;
   - the scopes it needs;
   - the line the model reads to decide whether to open it (always
     available, ADR-0016 and the Enterprise portal: one line per
     application, its tools only once opened);
   - the provider's APIs to enable, and whether it is offered by default.

   Per connector it also says which credentials it supports: each person's
   own account (ADR-0027) and, for Google, the service account with
   domain-wide delegation (ADR-0026).
2. **The packages come in a feed, as models do (ADR-0012).**
   - Where: `catalog/connectors.json` in the repository, changed by pull
     request and checked by `catalog/check.mjs` with the console's own
     parser.
   - When: the control plane reads it once a day.
   - Elsewhere: `STRATUM_CONNECTOR_CATALOG_URL` points to an https mirror,
     or `off`. `stratum-admin connectors-update --file` applies a copy
     offline.
   - Anything malformed rejects the whole feed, which leaves things as
     they were and is shown in the console.
3. **Where tokens may go is fixed in the code, not in the feed.**
   - Each connector the console knows has its allowed hosts in a release:
     `*.googleapis.com` for Google; Microsoft's, when its connector comes.
   - A feed entry whose URL is outside its connector's hosts is refused,
     and the whole feed with it.
   - A connector the code does not know is not offered. A new provider
     needs a release; a new application or a change of an existing
     provider does not.
4. **Installing is offered, never automatic.**
   - When an SSO provider is saved that matches a connector, **Ingreso con
     SSO** offers it ("Instalar Google Workspace"), and **Herramientas
     MCP** lists it.
   - Whoever installs chooses the applications, the credential, and the
     teams whose policies allow them.
   - One step, audited, then does the rest:
     - creates the servers (always available);
     - adds their scopes to the SSO's data scopes;
     - adds `app/*` to the chosen policies;
     - shows the steps outside Stratum, with the exact APIs to enable.
   - Only an Owner installs: it changes what people are asked for at
     sign-in.
   - A server of the same name that already exists is offered to be taken
     over, never duplicated.
5. **The servers a connector creates are managed by it.**
   - They carry the connector, the application and the version that last
     set them (migration 069).
   - The connector sets their URL, scopes and credential kind. The
     organization keeps what is its own: on or off, always available, its
     policies, and a description of its own if it writes one, which then
     wins over the feed's.
   - Detaching a server makes it an ordinary one, kept as it is and no
     longer updated.
6. **What an update may do by itself depends on what it changes.**

   | The feed changes | The console |
   |---|---|
   | The description or the setup text | Applies it (unless the organization wrote its own) |
   | A new application | Offers it; does not install it |
   | Scopes | Waits for an Owner's approval; then people grant them at their next sign-in |
   | A URL, within the connector's hosts | Waits for an Owner's approval |
   | An application retired | Turns nothing off; offers to remove it |

   Every pending change is listed with its difference, approved or
   declined as a whole per connector, and audited.
7. **Turning the SSO off turns its servers off.** Removing the provider, or
   moving to one the connector does not match, turns off the servers of
   credential `sso_person` that a connector installed. Their grants are
   gone anyway (ADR-0027). Uninstalling a connector removes its servers,
   their entries in policies (audited), and the scopes only they needed.
8. **Gateways do not change.** A connector's servers are ordinary MCP
   servers by the time they reach the sync.

## Consequences

- Connecting Workspace becomes one decision: which applications, which
  teams. A provider's change reaches every installation within a day,
  without a release, except where tokens go.
- The model gets better lines to choose from, written once, reviewed in
  pull requests, and improved for everyone.
- Two lists have to agree: the hosts in the code and the URLs in the feed.
  `catalog/check.mjs` checks the feed against the code it ships with.
- The feed is trusted with descriptions, and a description is text the
  model reads. A malicious one could try to steer it (prompt injection).
  Descriptions go through review like code, have a length limit, and the
  organization can write its own.
- Organizations that do not want updates turn the feed off and apply
  copies by hand, as with models.
- Not covered: connectors whose servers have their own authorization
  server (Atlassian, Slack). The package format leaves room for them (a
  credential kind of their own), on top of the "connect" step ADR-0027
  left out.

ISO/IEC 42001: A.6.2.6 (operation of AI systems), A.8.2 (information for
interested parties), A.10.3 (suppliers).
