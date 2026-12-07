# ADR-0025: An MCP server's credential can be a GitHub App

- **Status:** Accepted
- **Date:** 2026-12-07

## Context

An MCP server's credential is one header and its value, kept encrypted in
the console and added by the gateway (ADR-0016). That fits an API key, or a
personal access token. It does not fit a GitHub App, the way GitHub wants
automation to reach a repository: the App's private key signs a JWT, GitHub
exchanges it for an installation token, and that token lasts an hour.

A personal access token falls short for agents that work on repositories:

- it is a person's: what an agent does looks like that person did it, and
  it stops when the person leaves;
- a fine-grained token cannot have the Checks permission, so on a private
  repository an agent cannot read whether a pull request's checks passed;
- it does not expire within the hour, so a leak lasts.

Matech's own update agents (stratum-ops) hit this: they could not merge an
approved pull request in a private repository. GitHub's remote MCP server
(`https://api.githubcopilot.com/mcp/`) takes an installation token as
`Authorization: Bearer`: tried on 2026-12-07 with an App installed on a
private repository, it read pull requests, check runs and workflow runs,
and a commit made through it was signed by GitHub.

## Decision

1. **A second kind of credential.** An MCP server's credential is a header
   and its value, as before, or a GitHub App: the App's id, its
   installation's id, the App's private key (PEM, kept encrypted like a
   header's value, shown only by the SHA-256 of its public key) and, for
   GitHub Enterprise Server, its API's address. Migration 062.
2. **The gateway asks for the token, not the console.** The private key
   travels with the sync to the gateways, as a header's value or a
   provider's key does, and the gateway signs the JWT (RS256, Go's
   standard library) and asks GitHub for the installation token. The
   console never calls GitHub, as it never calls an MCP server. A gateway
   keeps working while the console is down (ADR-0008) for as long as GitHub
   answers; with the console asking, its servers would stop an hour after
   the console did.
3. **Kept and renewed off the request's path.** A token is kept until two
   minutes before it expires, shared by every snapshot (a sync that
   changes nothing keeps it), and renewed in the background once less than
   ten minutes are left. A request waits for GitHub only for the first
   token, or after a renewal failed; twenty at once make one request to
   GitHub. After a failure GitHub is asked again only after ten seconds.
4. **When there is no token.** Nothing goes to the server: the request is
   refused with 502 `mcp_credential_unavailable`, saying why (the App's
   key could not be read, GitHub's answer), and recorded in Requests like
   any refused call.
5. **Older gateways** ignore `github_app` in the sync and reach the server
   without a credential, which answers them 401: upgrade the gateways
   before turning one on.

## Consequences

- An agent's work on a repository is the App's, with the App's
  permissions, chosen per repository when it is installed, and every call
  is in Requests with the agent that made it.
- The App's private key is on every gateway of the organization, in memory
  and in the encrypted snapshot, as provider keys are. Whoever reads a
  gateway's memory can mint installation tokens until the key is revoked
  in the App's settings.
- OAuth client credentials, for other servers that hand out short-lived
  tokens, would be a third kind on the same path: not done.

ISO/IEC 42001: A.6.2.6 (operation of AI systems), A.10.3 (suppliers).
