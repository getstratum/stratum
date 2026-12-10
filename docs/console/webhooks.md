# Webhooks

The console POSTs an organization's events to the URLs it subscribes: an
alert reached its threshold, a gateway stopped syncing, a person was
deactivated, every audit entry. Each request is signed as
[Standard Webhooks](https://www.standardwebhooks.com/) says, and its body
is a [CloudEvent](https://cloudevents.io/), so their libraries read it.

**Webhooks** (under Conexiones) manages them: Owner and Admin create,
change and test them; Auditor sees them and their deliveries. Through the
[API v1](api-v1.md): `/api/v1/webhooks`, with a service token with
`webhooks.manage` (or `webhooks.read` to look); the contract describes each
event under `webhooks`.

A subscription can also go to [PagerDuty, Opsgenie or Microsoft
Teams](#destinations) in their own format, with no code in between.

Alerts' own Slack or email destination ([teams.md](teams.md#alerts)) is
separate and stays as it is: a webhook is for a system, an alert's
destination is for people.

## A subscription

- **URL**: `https://`, on a public address (see [Where it may
  go](#where-it-may-go)).
- **Events**: one or more of the [catalog](#events).
- **Secret**: `whsec_...`, shown once when it is created and when it is
  rotated. The console keeps it encrypted with `STRATUM_ENCRYPTION_KEY`.

Up to 20 per organization. **Probar** sends a `stratum.webhook.test` event
to that subscription only; **Entregas** lists the last 30 days, with each
one's payload, status and last answer, and **Reenviar** sends one again
(the same `webhook-id`, so a receiver that already took it can skip it).

## What a request looks like

```http
POST /hooks/stratum HTTP/1.1
Content-Type: application/json
User-Agent: Stratum-Webhooks/1.0
webhook-id: evt_6f1c0e0b8f9a4d1c9a3e2b7d5c4f1a20
webhook-timestamp: 1764489600
webhook-signature: v1,K5oZfzN95Z9UVu1EsfQmfVNQhnkZ2pj9o9NDN/H/pI4=

{
  "specversion": "1.0",
  "id": "evt_6f1c0e0b8f9a4d1c9a3e2b7d5c4f1a20",
  "source": "urn:stratum:organization:4b7d0c52-...",
  "type": "stratum.user.deactivated",
  "time": "2026-11-30T08:00:00.000Z",
  "datacontenttype": "application/json",
  "subject": "a1f3...",
  "data": { "user_id": "a1f3...", "email": "ana@example.com", "by": "admin@example.com" }
}
```

`webhook-id` is the event's `id`: the same in every attempt and in a
resend, so use it to drop duplicates. Delivery is at least once.

## Verifying the signature

`webhook-signature` is `v1,` and the base64 HMAC-SHA256 of
`<webhook-id>.<webhook-timestamp>.<body>`, keyed with the secret's bytes
(the base64 after `whsec_`). It may carry more than one, separated by
spaces (after a [rotation](#rotating-the-secret)): accept the request if
any matches. Use the raw body, before parsing it, and refuse timestamps
more than five minutes away from your clock.

With the Standard Webhooks libraries:

```js
// npm install standardwebhooks
import { Webhook } from 'standardwebhooks'

const wh = new Webhook(process.env.STRATUM_WEBHOOK_SECRET)   // whsec_...
app.post('/hooks/stratum', express.raw({ type: 'application/json' }), (req, res) => {
  let event
  try {
    event = wh.verify(req.body, req.headers)   // throws if it does not match
  } catch {
    return res.sendStatus(401)
  }
  // event.type, event.data ...
  res.sendStatus(204)
})
```

```python
# pip install standardwebhooks
from standardwebhooks.webhooks import Webhook

wh = Webhook(os.environ["STRATUM_WEBHOOK_SECRET"])   # whsec_...

@app.post("/hooks/stratum")
def hook():
    try:
        event = wh.verify(request.get_data(), dict(request.headers))
    except Exception:
        return "", 401
    return "", 204
```

Without a library (Node):

```js
import { createHmac, timingSafeEqual } from 'node:crypto'

function verify(secret, headers, rawBody) {
  const id = headers['webhook-id'], ts = headers['webhook-timestamp']
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64')
  const expected = Buffer.from(createHmac('sha256', key).update(`${id}.${ts}.${rawBody}`).digest('base64'))
  return headers['webhook-signature'].split(' ').some((sig) => {
    const [version, value] = sig.split(',')
    const given = Buffer.from(value ?? '')
    return version === 'v1' && given.length === expected.length && timingSafeEqual(given, expected)
  })
}
```

## Answers, retries and turning off

- **2xx**: delivered. Answer fast (10 s at most) and do the work after.
- **Anything else, or no answer in 10 s**: tried again after 5 s, 5 min,
  30 min, 2 h, 5 h, 10 h and 10 h (±10%): eight attempts over about 27
  hours, then `failed`. Redirects are not followed: they count as a
  failure.
- **410 Gone**: the subscription is turned off at once.
- **A subscription that has delivered nothing for 5 days** is turned off
  after its next final failure.

A subscription turned off by the console says why in Webhooks (`gone` or
`failing`), and the audit log records `webhook.disabled` by `stratum`.
**Encender** turns it on again; what failed meanwhile can be resent from
Entregas.

The console sends from every replica without sending anything twice;
deliveries wait in PostgreSQL, so a restart loses nothing. They are kept
30 days.

## Rotating the secret

**Rotar secreto** gives a new one; the previous one keeps signing too for
24 hours (both signatures go in `webhook-signature`), so the receiver can
change it without losing events.

## Where it may go

The console posts only to public addresses, over https. It refuses
loopback, private networks (10/8, 172.16/12, 192.168/16, fc00::/7),
link-local (169.254/16, where the clouds' metadata service is), CGNAT and
multicast, checked on the address it connects to after DNS, so a public
name that resolves to a private address is refused too. For a receiver
inside your network:

| Variable | What it does |
| --- | --- |
| `STRATUM_WEBHOOK_ALLOW_NETWORKS` | CIDRs it may also post to, comma-separated: `10.20.0.0/16,fd00:20::/64` |
| `STRATUM_WEBHOOK_ALLOW_HTTP` | `true`: plain `http://` too. Only inside your network |

In the chart: `control-plane.console.webhooks.allowNetworks` and
`allowHttp`. With its NetworkPolicy the console reaches port 443 on any
address; a receiver on another port goes in
`networkPolicy.consoleEgressPorts`.

## Destinations

**Destino**, when creating one, says what its requests look like. The
event is the same; what changes is the body and where it goes. They are not
signed: the tool's own key is the credential, and the console keeps it
encrypted and never shows it again. Retries, deliveries, **Probar** and
**Reenviar** work as for a signed webhook. Each one is told in words, in the
organization's language, with a link to the console when
`STRATUM_CONSOLE_URL` is set.

| Destino | What you give | What it sends |
| --- | --- | --- |
| **PagerDuty** | The service's *Integration Key* (Integrations → Events API v2) and the region, US or EU | Events API v2: `trigger`, with `dedup_key`; `resolve` when the thing is over |
| **Opsgenie or Jira Service Management** | The *API key* of an API integration, and the region | Alert API: an alert with `alias`; `close` by alias when the thing is over. Atlassian keeps this API after moving Opsgenie into Jira Service Management, so the same subscription works after the move |
| **Microsoft Teams** | The URL of a workflow with the trigger *When a Teams webhook request is received* (in the channel: Workflows) | An Adaptive Card (1.2) to that URL. Its `sig=` is a credential: the console shows the URL without it |

What belongs together has one key, so the tool updates one incident
instead of opening one per event: a gateway (`gateway:<id>`), a policy's
default model (`default-model:<policy>`), a limit in a month, the refusals
of an hour. With PagerDuty and Opsgenie, `stratum.gateway.recovered` and
`stratum.default_model.recovered` close what `.unhealthy` and `.degraded`
opened: subscribing to one adds the other.

| Severity | Events | Opsgenie priority |
| --- | --- | --- |
| critical | a gateway not syncing; a default model that cannot work | P1 |
| error | a limit ran out; a default model that does not work as configured | P2 |
| warning | an alert; refusals by policy; a model retiring within a week | P3 |
| info | a model retiring within a month; people; tests | P5 |

`stratum.audit.entry` goes to none of them (one request per audit entry is
a SIEM's job), and people created or deactivated not to PagerDuty or
Opsgenie. Through the API v1: `POST /api/v1/webhook-destinations` with
`format`, `key` or `url`, and `region`; the rest at `/api/v1/webhooks/{id}`.

## Events

Every event has the envelope above; `data` is what changes. `subject` is
what the event is about (a team, a policy, a gateway, a person).

| Type | When | `data` |
| --- | --- | --- |
| `stratum.alert.triggered` | A budget or quota alert reached its threshold (once per period, as the alert's own message) | `alert_id`, `alert_type` (`budget`, `quota`), `threshold_pct`, `team_id`, `team`, `used`, `limit`, `pct`, `unit` (`usd`, `tokens`) |
| `stratum.limit.exhausted` | A team, or the organization, ran out of its monthly budget or token quota and the gateways started refusing its requests: told once a month for each one, at the first refusal | `scope` (`team`, `organization`), `team_id`, `team`, `limit` (`budget`, `quota`), `reason`, `month`, `first_refused_at` |
| `stratum.policy.violation` | Requests the gateways refused by policy (a model or provider not allowed, sensitive data, a team disabled, ...), added up each minute, one event per minute with any | `since`, `until`, `total`, `refusals` (by team and reason, most first: `team_id`, `team`, `reason`, `count`) |
| `stratum.default_model.degraded` | A policy's default model stopped working as configured | `policy_id`, `policy`, `default_model`, `state` (`degraded`, `falling_back`, `unusable`), `detail` |
| `stratum.default_model.recovered` | It works again | the same, `state` `ok`, `detail` null |
| `stratum.model.retiring` | A model the organization uses or allows is retired within a month, and again within a week | `provider`, `model_id`, `name`, `deprecated_on`, `days`, `stage` (`month`, `week`), `policies`, `routes`, `teams` |
| `stratum.gateway.unhealthy` | A gateway has not synced for 10 minutes | `gateway_id`, `name`, `last_seen_at` |
| `stratum.gateway.recovered` | It syncs again | `gateway_id`, `name`, `last_seen_at`, `unhealthy_since` |
| `stratum.user.created` | A person was created, or approved after signing in with SSO | `user_id`, `email`, `role`, `team_id`, `by` |
| `stratum.user.pending` | Someone signed in with the organization's SSO and waits for approval ([SSO](sso.md#people-waiting-for-approval)) | `user_id`, `email` |
| `stratum.user.deactivated` | A person was deactivated | `user_id`, `email`, `by` |
| `stratum.audit.entry` | Every entry of the audit log, for a SIEM without a connector | `id`, `at`, `actor`, `actor_role`, `action`, `target_type`, `target_id`, `result`, `ip`, `details` |
| `stratum.webhook.test` | **Probar** (not subscribable) | `message`, `webhook_id` |

An event is queued in the same transaction as what caused it: what is
rolled back is never sent.

The two events of refusals come from what the gateways report, when the
console stores it: a gateway that cannot reach the console tells them when
it can, and they are sent then. `stratum.policy.violation` leaves out the
limits, which have their own event: once a limit runs out every request is
refused until the month ends.
