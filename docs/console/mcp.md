# The console as an MCP server

The API v1 is also an MCP server, at the console's address:

    https://console.example.com/api/v1/mcp

An agent that administers Stratum (Claude, Copilot, an agent of your own)
connects to it as to any MCP server over HTTP, and gets each operation of
the [API v1](api-v1.md) as a tool: `listTeams`, `createPolicy`,
`getUsage`, `updateAlert`... It can answer "which teams are close to their
budget?" or, with permission, "raise Marketing's budget to 500".

## What it is

- **The same operations, the same rules.** A tool call runs the operation
  through the API v1 with the agent's own credential: its permissions, its
  rate limit, its validation, and the audit log, where the change is the
  credential's (`token:<name>` or `client:<name>`). There is nothing the
  agent can do here that the credential cannot do through the API.
- **Only what the credential may call.** `tools/list` shows the tools of
  the permissions it has: a token with `teams.read` and `usage.read` sees
  only reads of teams and usage. Give an agent the least it needs; a
  read-only token is the usual start.
- **No secrets.** The operations that hand one out are not tools: creating
  an agent or a person's key, rotating a key, creating a signed webhook or
  rotating its secret. A secret in a model's context ends up in its
  transcripts and logs; those stay in the console and the API.
- **Each tool says what it does**: its arguments are the operation's path
  and query parameters and its `body`, from the
  [contract](../../control-plane/dashboard/openapi/v1.json); reads are
  marked read-only, deletions destructive, so the client can ask before
  them. A refusal (no permission, a validation error, a conflict) comes
  back as a tool result with `isError`, with the API's message, which the
  model reads.
- **Protocol.** Streamable HTTP, `POST` only, JSON answers, no sessions.
  MCP 2026-07-28 (`server/discover`; each request's `MCP-Protocol-Version`,
  `Mcp-Method` and, for a call, `Mcp-Name`, which must say what the body
  says, or 400 `-32020`) and the versions before it (2025-03-26,
  2025-06-18, 2025-11-25, with `initialize`).

## Connecting

With a [service token](access-control.md#service-tokens) in the
`Authorization` header. Claude Code:

    claude mcp add --transport http stratum https://console.example.com/api/v1/mcp \
      --header "Authorization: Bearer stsvc_..."

Any client that takes a URL and headers (Cursor, VS Code, an agent made
with an MCP SDK):

```json
{
  "mcpServers": {
    "stratum": {
      "type": "http",
      "url": "https://console.example.com/api/v1/mcp",
      "headers": { "Authorization": "Bearer stsvc_..." }
    }
  }
}
```

An [OAuth client](api-v1.md#oauth-20-client-credentials) works too, for an
agent that gets its own access tokens (client credentials, 15 minutes).

Not yet: signing in as a person from the client (OAuth with a browser, as
the connectors of claude.ai ask for). The console is an MCP server for
machines, with the permissions of a token, not for people with their role.

## In the audit log

Each change is the credential's entry, as for the API v1. Name the token
after the agent that uses it (`agente-finops`), and revoke it in Acceso →
Tokens de servicio to cut the agent off at once.
