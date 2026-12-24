# Provider signals from an outside source

A gateway can take provider signals from a service the operator runs or
buys: an SLA predictor, a status page reader, a tool of its own. The
service says which route targets to avoid or leave out **before** they
fail, and the gateway reorders its routes at once, without the console
(ADR-0033). This page is the contract: anyone can write such a service.

## What a signal does

The same as one set in Proveedores:

- `avoid`: the target goes after the route's others, for new
  conversations; one in progress stays where its prompt cache is, unless
  the target fails.
- `out`: routes leave the target out.
- A signal only reorders what a route and the team's policy already allow:
  it never adds a provider, nor passes over ZDR or «Sin entrenamiento».
  With every target of a route out, the route keeps its order. A request to
  a provider by name is not affected.

## Configuration (each gateway)

| Variable | Default | |
|---|---|---|
| `STRATUM_SIGNAL_URL` | empty | Where the gateway POSTs. Empty: no polling (push only, with a token). |
| `STRATUM_SIGNAL_TOKEN` | empty | Sent as `Authorization: Bearer`; a push must carry it. Empty: push is off. |
| `STRATUM_SIGNAL_INTERVAL` | `5s` | Between polls, 1 s to 10 min. |
| `STRATUM_SIGNAL_TIMEOUT` | `2s` | Per poll, at most the interval. |

Chart: `signalSource.url`, `.interval`, `.timeout`, and `.tokenSecret` /
`.tokenSecretKey` for the token.

## Poll

Every interval, each replica sends:

```http
POST <STRATUM_SIGNAL_URL>
Authorization: Bearer <STRATUM_SIGNAL_TOKEN>
Content-Type: application/json

{
  "gateway": { "host": "stratum-gateway-7d9f-abcde", "version": "1.4.0" },
  "at": "2026-12-24T12:00:00Z",
  "targets": [
    {
      "provider": "azure", "config": "pc_3f…", "model": "gpt-4o",
      "routes": ["rapido", "regiones"],
      "requests_5m": 412, "errors_5m": 3, "rate_limited_5m": 11,
      "p95_ms_5m": 2310, "p95_ms_1h": 1180
    }
  ]
}
```

`targets` are the route targets of this replica, with what it saw of each:
attempts, failures (no answer or 5xx) and 429 over the last 5 minutes, and
the p95 of the time to the provider's response headers over the last 5
minutes and the 55 before. **Never a request's content, nor a hash of it.**
Each replica sees only its own traffic.

The answer is the whole set of signals in force; it replaces the last one:

```json
{
  "signals": [
    { "id": "azure-br-1", "config": "pc_3f…", "model": "gpt-4o", "state": "avoid",
      "ttl_s": 600, "reason": "p99 trending past the SLA" },
    { "provider": "groq", "state": "out", "until": "2026-12-24T13:00:00Z", "reason": "status page: major outage" }
  ]
}
```

- A signal names a `config` (as sent in `targets`) or a `provider` (every
  config of it), and optionally a `model` (else all).
- `state`: `avoid`, `out`, or `ok` (no signal).
- Its end: `ttl_s` (seconds from now) or `until` (RFC 3339), at most 24
  hours. One without an end, or ended, is left out.
- `id` is optional: it names the signal in the console's record.
- `reason` (up to 200 characters) is shown in Proveedores.
- Up to 500 signals; anything that does not read is left out, and an
  answer that does not read as JSON changes nothing.

## Push

When a signal cannot wait for the next poll, the service sends the same
answer to each replica's admin listener (`STRATUM_ADMIN_ADDR`, `:9090` by
default):

```http
PUT http://<replica>:9090/v1/stratum/signals
Authorization: Bearer <STRATUM_SIGNAL_TOKEN>

{ "signals": [ … ] }
```

204 when taken, 400 when it does not read, 401 with another token, 404 when
the gateway has no token. A push replaces the set, as a poll does, and
reaches only the replica it is sent to: through a Kubernetes Service it
would reach one. Send it to every pod (a headless Service lists them), or
rely on polling.

## When the service fails

The gateway keeps the last answer until each signal's end (fail-static,
ADR-0005) and logs `provider signal source failing` once, and `answering
again` when it does. Requests never wait for it: a signal is looked up in
memory.

## On record

Each replica reports its signals in force with every sync to the console,
which keeps them (`provider_signals`, `source = 'external'`, with the
replica) and shows them in Proveedores. Requests whose order a signal
changed carry the label `routed_signal`. The console does not send these
signals to other gateways, nor end them: the service does.
