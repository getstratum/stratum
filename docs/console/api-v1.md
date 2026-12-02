# Console API v1

Everything an integration needs from a Stratum organization, through one
versioned API: people, teams, agents, policies, alerts, models, providers
and gateways, and the usage, the request log and the audit log. It is
served by the console, at the console's address:

    https://console.example.com/api/v1/...

- **Contract**: [`/api/v1/openapi.json`](../../control-plane/dashboard/openapi/v1.json)
  (OpenAPI 3.1), for code generators, Postman, Terraform providers.
- **Reference**: `/api/v1/docs`, a page made from the contract.
- **MCP**: the same operations as tools, at `/api/v1/mcp`, for agents
  ([mcp.md](mcp.md)).

Each operation runs the console's own route for it, with its access check,
its validation and its audit log: the API v1 is a stable contract over
them, not a second implementation. What it adds is what an integration
needs and the console's routes never promised: names that do not change,
`snake_case` everywhere, errors as problem details, cursors, entity tags,
idempotency keys and rate limit fields.

## Authentication

A [service token](access-control.md#service-tokens) of the organization,
or an access token of one of its [OAuth clients](#oauth-20-client-credentials):

    Authorization: Bearer stsvc_...
    Authorization: Bearer eyJ...

Each operation names, in the contract, the permission it needs
(`security` → `serviceToken` and `oauth2`, and `x-stratum-permission`); a
token without it gets 403. A token acts for the whole organization. A console session
(cookie) works too, with the permissions of its role: a team manager
reaches only their team.

The API v1 is what a token can do. What only a person does in the console
stays out: their own session and second factor, service tokens and OAuth
clients,
invitations, and anything that holds a secret of the organization
(providers' credentials, gateways' sync tokens, applications' client
secrets, the SSO setup). Those can be read (`GET /providers`,
`/gateways`, `/apps`, `/sso`), not written.

### OAuth 2.0 client credentials

For an integration that should not keep a long-lived token: Okta Workflows,
ServiceNow, Terraform Cloud, a CI job. **Clientes OAuth** (Owner) makes a
client with a name and the same permissions a service token can have, and
one of two ways to authenticate:

- **Secreto**: a `client_id` (`mc_...`) and a secret (`stcs_...`), shown
  once. **Rotar secreto** makes a new one; the previous one keeps working
  for 24 hours.
- **Clave pública** (`private_key_jwt`, RFC 7523): you paste the public key
  (PEM, JWK or a JWK set; RSA of 2048 bits or more, or EC P-256; up to 3,
  to rotate them without a gap) and the client signs each request for a
  token with its private key, which never leaves where it runs. No secret
  is stored anywhere.

The client asks the console's token endpoint (in discovery,
`/.well-known/oauth-authorization-server`) for an access token:

    curl -s https://console.example.com/api/oidc/token \
      -u "$CLIENT_ID:$CLIENT_SECRET" \
      -d grant_type=client_credentials \
      -d scope="teams.read teams.manage"     # optional: fewer than it has

    {"access_token": "eyJ...", "token_type": "Bearer", "expires_in": 900, "scope": "teams.read teams.manage"}

With a key, instead of `-u`: `client_assertion_type=urn:ietf:params:oauth:client-assertion-type:jwt-bearer`
and `client_assertion`, a JWT signed with RS256, PS256 or ES256 whose `iss`
and `sub` are the `client_id`, `aud` the console's address or the token
endpoint, `exp` at most 10 minutes ahead and a `jti` used once. Any OAuth
library does this.

The access token is a JWT (RFC 9068, `typ: at+jwt`) for
`https://console.example.com/api/v1`, signed with the console's key
(`/api/oidc/jwks`), and lasts 15 minutes: ask for another one when it
expires. On every request the console checks that the client is still
there: revoking it, or taking a scope away, stops its tokens at once. In
the audit log it is `client:<name>`, as a token is `token:<name>`, and so
is each token request refused (`machine_client.token`, result denied).
Each token it gets, too, with `STRATUM_AUDIT_CLIENT_TOKENS=all` (the
chart's `console.oauth.auditTokens`): off by default, since a client asks
for one every 15 minutes, about a hundred a day each. The rate
limit and the idempotency keys are the client's, whatever token it brings.

Needs `STRATUM_CONSOLE_URL`, the console's public address (the chart's
`console.publicUrl`): it is the tokens' issuer, as for applications that
sign people in.

## Versions and compatibility

Within v1 nothing is removed or renamed, and no field changes its type or
meaning. New operations, new optional parameters, new fields in answers and
new values of an enum may come in any release: clients ignore fields they do
not know. A change that breaks this is v2, and v1 then stays for at least
two minor releases.

The API v1 is the only way in for integrations. The routes under `/api`
(`/api/teams`, `/api/internal/providers`, ...) are the console's own: they
change with its screens, promise nothing, and refuse service tokens
(`404`, `use_api_v1`).

## Bodies and answers

JSON, `snake_case`: `team_id`, `monthly_budget_usd`, `is_active`. Amounts of money and prices are
**strings** (`"12.500000"`), and so are counts that may pass 2^53
(`requests_month`, `monthly_token_quota`): parse them as decimals. Times are
RFC 3339 in UTC.

`GET /metrics` is the exception: the organization's figures in the
Prometheus text format, for Prometheus, Grafana or Datadog
([metrics.md](metrics.md)).

A created object answers `201` with the object and `Location` where it is
read. Deleting answers `204`. A secret the API makes (an agent's API key)
comes once, in the answer that made it, as `api_key` (a webhook's
secret: `secret`).

The events the console POSTs to a subscription are in the contract under
`webhooks`, and how to verify them in [webhooks.md](webhooks.md).

## Collections and cursors

A list answers

```json
{ "data": [ ... ], "next_cursor": "eyJvIjo1MH0" }
```

`?limit=` from 1 to 200 (50 by default); the next page is
`?cursor=<next_cursor>` with the same filters; `next_cursor` is `null` on
the last page. The cursor is opaque: do not build or change it. The request
log and the audit log page by position (newest first), so new rows do not
shift the pages already read; other lists are small and page by offset.

`GET /teams/{id}` and the other single reads find the object in its list:
the same fields, and the same 404 when it is not there or belongs to
another organization.

## Entity tags

Every read answers with a weak `ETag`. Send it back in `If-None-Match` and
the answer is `304` when nothing changed: cheap polling.

`PATCH`, `PUT` and `DELETE` of an object take `If-Match` with the ETag of
`GET` on that object: if someone changed it since, the answer is `412` and
nothing changes. Read it again and decide. Usage counters (an agent's
requests this month, a gateway's last sync) are not part of an object's
ETag, so traffic does not make an `If-Match` fail. The check and the change
are two steps, not one transaction: it catches a change made since the
client read the object, not one made in the same instant.

## Idempotency keys

`POST` and `PATCH` take `Idempotency-Key` (1 to 255 visible ASCII
characters; a UUID). Sent again with the same request within 24 hours, the
first answer comes back, with `Idempotent-Replayed: true`, and nothing is
done twice: retrying after a timeout is safe. The same key with another
request is `422`; while the first is still running, `409`. Keys belong to
the credential that sent them. Errors are kept like successes, except 5xx:
after a server error the same key may be retried.

A secret the first answer showed (an `api_key`) is never stored: the replay
shows it as `null`. If the client lost it, it rotates the key.

## Rate limit

Every answer says the limit and what is left
([draft-ietf-httpapi-ratelimit-headers](https://datatracker.ietf.org/doc/draft-ietf-httpapi-ratelimit-headers/)):

    RateLimit-Policy: "default";q=600;w=60
    RateLimit: "default";r=599;t=60

600 requests per minute per credential by default
(`STRATUM_API_RATE_PER_MIN` in the console; `0` turns it off), in windows
of 60 seconds on the clock. Past it, `429` with `Retry-After` in seconds.

With more than one console replica, give the console the gateways' Valkey
(`STRATUM_VALKEY_URL`, `STRATUM_VALKEY_PASSWORD`; in the chart
`control-plane.valkey.url`) and the replicas count together. Without it,
or while it does not answer (it is given 250 ms), each replica counts on
its own: behind a balancer with N replicas a client may get up to N times
as much. The limit keeps a runaway script from taking the console down; it
is not a quota, and a public console still wants a limit at its proxy.

## Problems

Errors are problem details ([RFC 9457](https://www.rfc-editor.org/rfc/rfc9457)),
`Content-Type: application/problem+json`:

```json
{
  "type": "https://github.com/getstratum/stratum/blob/main/docs/console/api-v1.md#forbidden",
  "title": "Forbidden",
  "status": 403,
  "detail": "The token does not have permission for this.",
  "code": "forbidden",
  "error": "forbidden",
  "message": "The token does not have permission for this."
}
```

Programs read `code`; `detail` is for people, in English unless
`Accept-Language` asks for Spanish. `error` and `message` repeat them as
the console's routes name them.

| code | status | |
|------|--------|-|
| <a id="bad_request"></a>`bad_request` | 400 | A field is missing or invalid: `detail` says which. |
| <a id="invalid_json"></a>`invalid_json` | 400 | The body is not JSON. |
| <a id="invalid_limit"></a>`invalid_limit` | 400 | `limit` is not from 1 to 200. |
| <a id="invalid_cursor"></a>`invalid_cursor` | 400 | The cursor is not one this API gave. |
| <a id="invalid_idempotency_key"></a>`invalid_idempotency_key` | 400 | The key is not 1 to 255 visible ASCII characters. |
| <a id="unauthorized"></a>`unauthorized` | 401 | No credential. |
| <a id="invalid_token"></a>`invalid_token` | 401 | The token does not exist, expired or was revoked. |
| <a id="forbidden"></a>`forbidden` | 403 | The token lacks the permission, or the role cannot do it. |
| <a id="not_found"></a>`not_found` | 404 | No such object in the organization, or no such operation. |
| <a id="use_api_v1"></a>`use_api_v1` | 404 | A service token sent to the console's own routes (`/api/...` outside `/api/v1`). |
| <a id="method_not_allowed"></a>`method_not_allowed` | 405 | `Allow` lists what the path takes. |
| <a id="conflict"></a>`conflict` | 409 | It clashes with what exists (a name in use, a policy still assigned). |
| <a id="idempotency_key_in_use"></a>`idempotency_key_in_use` | 409 | The first request with this key is still running. |
| <a id="plan_limit"></a>`plan_limit` | 409 | The organization's plan allows no more of these (people, agents, teams). |
| <a id="precondition_failed"></a>`precondition_failed` | 412 | `If-Match`: the object changed since it was read. |
| <a id="body_too_large"></a>`body_too_large` | 413 | The body passes 1 MiB. |
| <a id="unsupported_media_type"></a>`unsupported_media_type` | 415 | The body is not `application/json`. |
| <a id="idempotency_key_reused"></a>`idempotency_key_reused` | 422 | The key was used for another request. |
| <a id="rate_limited"></a>`rate_limited` | 429 | Too many requests: wait `Retry-After` seconds. |
| <a id="too_many_requests"></a>`too_many_requests` | 429 | That operation's own limit (an alert's test, once a minute). |
| <a id="delivery_failed"></a>`delivery_failed` | 502 | An alert's test did not reach its destination. |
| <a id="internal_error"></a>`internal_error` | 500 | A fault of the console; the same Idempotency-Key may be retried. |
| <a id="encryption_failed"></a>`encryption_failed` | 500 | The console cannot encrypt: `STRATUM_ENCRYPTION_KEY` is missing or wrong. |

A code may be added in any release of v1: a client that does not know it
goes by the status.

## Examples

```sh
TOKEN=stsvc_...
API=https://console.example.com/api/v1

# Everyone, a page at a time
curl -s -H "Authorization: Bearer $TOKEN" "$API/users?limit=100"

# A team, once even if the request is retried
curl -s -X POST -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -H "Idempotency-Key: $(uuidgen)" \
  -d '{"name": "Data", "monthly_budget_usd": 200}' "$API/teams"

# Raise its budget only if nobody changed it since it was read
ETAG=$(curl -s -D - -o /dev/null -H "Authorization: Bearer $TOKEN" "$API/teams/$ID" | awk 'tolower($1)=="etag:"{print $2}' | tr -d '\r')
curl -s -X PATCH -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -H "If-Match: $ETAG" -d '{"monthly_budget_usd": 300}' "$API/teams/$ID"

# This month's cost per team
curl -s -H "Authorization: Bearer $TOKEN" "$API/usage?by=team"

# Errors of the last day, newest first
curl -s -H "Authorization: Bearer $TOKEN" "$API/requests?status=error&from=2026-11-29&to=2026-11-30"
```

## For whoever changes the console

`lib/api-v1/routes.js` says which route each operation runs, and
`openapi/v1.json` is the contract. `test/api-v1.test.mjs` fails when they
disagree, when an operation's permission is not its route's, when a route a
token can use is in neither the API nor its `EXCLUDED` list, and when an
answer has a field the contract does not name. CI also checks that the
contract is valid OpenAPI 3.1, and that a pull request breaks no client of
the branch it goes into (`scripts/openapi-breaking.mjs`).

A new field in a route's answer: add it to the contract. A new route a
token can use: add it to the API, or to `EXCLUDED` with the reason. A
change that would break a client: not in v1.
