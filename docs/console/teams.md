# Teams, limits and alerts

Every person and every agent belongs to a team, and what a gateway enforces is
keyed by team: the team's policy decides which providers and models its keys
may use, and how many tokens per month.

## Teams

- Owners and Admins create teams from **Equipos** (`POST /api/v1/teams`), rename
  them and change their policy. Names are unique within the organization,
  ignoring case.
- A team without a policy is refused by gateways (`no_policy`): create the
  policy first, or assign one right after creating the team.
- A team is deleted only when it is empty: people and agents are moved to
  another team first (`DELETE /api/v1/teams/{id}` answers 409 and says how many
  are left). Its alerts are deleted with it; its usage history stays, and the
  console counts it as "Equipo eliminado". Gateways drop the team on their
  next sync.
- Team managers see their own team and may change its budget only.

## What is enforced and what is not

| Setting | Where | Enforced by the gateway |
|---|---|---|
| Allowed providers and models | Policy | yes, on every request |
| What providers must promise (*Qué deben prometer los proveedores*) | Policy | from 1.4, on every request: with *Solo proveedores sin retención de datos (ZDR)* or *Solo proveedores sin entrenamiento*, a provider not marked so in Proveedores is refused (403 `provider_not_zdr` or `provider_may_train`), a route skips it, and `GET /v1/models` leaves its models out |
| Fallback (*Respaldo en otro proveedor con el mismo modelo*) | Policy | from 1.4: when a provider fails before anything reached the client, a request that names a model directly goes on to the same model and version at another configured provider this policy allows, as the catalog says ([ADR-0034](../adr/0034-same-model-fallback.md)) |
| Monthly token quota | Policy, per team | yes: past 100 % the team's requests are refused until the next month (`quota_exceeded`, 429; ADR-0004). Empty (null, or 0): no quota |
| Monthly budget (US$) | Policy, or the team's own | when the policy says so (*Cortar los pedidos al llegar al presupuesto*): past 100 % the team's requests are refused until the next month (`budget_exceeded`, 429). Otherwise a reference the console compares spending against |
| Max tokens per request | Policy | yes: a request that asks for more output tokens is lowered to the limit, and one that asks for none gets it (`X-Stratum-Max-Tokens` in the response says so). Empty: no limit |
| Instructions for people | Policy | yes, on the requests an application makes for a person (`X-Stratum-User`): they go first in the system instruction (`X-Stratum-Instructions` in the response names them). Never on an agent's or a key's own requests. Up to 2,000 characters; empty: none |
| Sensitive data (*Datos sensibles*) | Policy | yes, on every request's body before it reaches the provider: personal data (emails, phones, cards, ID numbers, SSN, IP addresses) and credentials (API keys, tokens), each with its own action |

**What providers must promise.** The marks are the organization's own
([Providers](providers-and-gateways.md#providers)): Stratum holds teams to
them, but cannot check the agreement behind them. A provider counts as
marked when every enabled configuration of it is; a policy whose default
model would go to an unmarked provider is refused, as with any other rule
that leaves the default unusable. Gateways before 1.4 ignore both rules:
upgrade them before turning one on.

**Instructions for people** are for the organization's own words to the
model, for example *if context is missing, ask before answering*: they shape
how the model answers people without rewriting what people write. They are
not hidden. The gateway returns them to the application
(`GET /v1/stratum/instructions`), so a chat portal can show them, and every
change is a new version of the policy, in the audit log. They cost input
tokens on every request they go into; keep them short.

**Sensitive data.** Each policy says what its gateways do with personal
data (`pii_action`) and with credentials (`dlp_action`): *No revisar*
(`off`), *Solo registrar* (`log`: the request goes, and Requests says what
it carried), *Ocultar antes de enviar* (`redact`: each one is replaced by
`[REDACTED:TYPE]`) or *Bloquear el pedido* (`block`: refused, 403
`sensitive_data_detected`). Requests, and its CSV (*Sensitive data*), name
the kinds found, never the data. *Una acción distinta por tipo de dato
personal* (`pii_type_actions`, migration 070, gateways 1.4) gives a kind
an action of its own: mail addresses only logged, so the model can write
to someone or answer a mail (Gmail's tool results are full of them), while
ID documents and cards are blocked. The rule covers the whole
conversation, tool results included. Detection is by pattern: it catches the
usual shapes, not everything sensitive, and a request's attachments (an
audio, an image) are not read.

**Guardrails.** A policy can use the organization's external guardrails
(Conexiones → Guardrails, [ADR-0024](../adr/0024-external-guardrails.md)),
each on the request (*Pedido*), on the model's answer (*Respuesta*), or
both: *Registrar* lets a flagged one go and marks it in Requests
(`guardrail_flagged`, and `guardrail_<name>` among its sensitive data);
*Bloquear* refuses it (403 `guardrail_blocked`, or
`guardrail_blocked_output` for an answer, whose tokens still count). The
request is checked after its sensitive data is hidden. A streamed answer is
checked in parts as it comes: with *Bloquear*, each part waits for its check
(the answer shows in jumps of about 500 characters), and a flagged one
ends the stream with an error the application shows; with *Registrar*,
nothing waits. The text goes to each guardrail's service: the console says
where.

A team's own budget, when set, takes the place of its policy's. When the
policy cuts at the budget, a team manager may lower the team's budget but
not raise it past the policy's.

### The month's usage, from the control plane

Gateways count tokens themselves, but one gateway does not see another's
traffic, a replica without Valkey counts on its own, and a restart starts
from zero. So with every sync the control plane sends each team's usage this
month as it counted it from every gateway's reports (`month_usage`, from
`team_usage_monthly`), and gateways use:

- for the token quota, the larger of their own count and the control
  plane's;
- for the budget, the control plane's spend: it prices usage with the
  organization's rates, gateways do not.

The control plane's count arrives about a minute late (usage is reported
every 10 s, synced every 30 s), so a team can go past a limit by what it
spends in that time. Until a gateway gets its first report of the month,
it does not enforce budgets (`stratum_month_usage_age_seconds` is -1).
Gateways before 0.3 enforce only their own token count; standalone gateways
(a configuration file, no control plane) never get a report, so they do not
enforce budgets.

### Which version of a policy decided a request

Every change to a policy makes a new version, and the console keeps them
all (`policy_versions`, migration 073), also after the policy is deleted.
Gateways from 1.4 record with each request the version of its team's policy
they applied, the version of their configuration and, with decision
services, the version of each service's rules
([Decision services](../architecture/decision-services.md)).

In **Requests**, a request's detail names its policy and the date of that
version, says when the policy changed or was deleted afterwards, and **Ver
reglas** shows the rules as they were, with what is different today. Who
made the change is in **Auditoría**. The API v1 has the same in each request
(`policy_id`, `policy_version`, `policy_current_version`,
`decision_versions`) and the rules of a version in
`GET /api/v1/policies/{id}/versions/{version}`; the request log's CSV has
them too. Requests through older gateways have none of this.

## Alerts

An alert is a team, a threshold (a percentage of its monthly token quota or
of its budget) and where to send the message: an email address, or a Slack
incoming webhook.

- The control plane checks every 5 minutes (`STRATUM_ALERTS_INTERVAL_S`; 0
  turns it off) the team's usage this month, UTC, against the quota of its
  policy or the budget (the team's own, or the policy's). The budget alert
  works whether or not the policy cuts at the budget.
- **One message per alert and month**, when the threshold is reached.
  *Reiniciar* lets it send again this month. With several control plane
  replicas each alert is claimed in the database before it is sent, so it
  goes out once.
- A send that fails is shown on the alert (*No se pudo enviar: ...*) and is
  tried again in the next round.
- **Probar** sends a test message now, with the team's usage so far (one per
  alert and minute).
- Team managers manage their own team's alerts.
- **Modelo predeterminado** (from 0.6) is another kind of alert: it has no
  threshold, and sends what Owners, Admins and team managers already get by
  email when the policy's default model stops working as set ([Default
  model](providers-and-gateways.md#default-model)), for example to a Slack
  channel.
- **Señal de proveedor** and **Capacidad de los gateways** (from 1.5,
  migration 083) are the whole organization's, with no team: only who
  manages alerts for the whole organization (Owner, Admin) sets them, and
  team managers do not see them. They have no threshold.
  - *Señal de proveedor*: a [provider signal](providers-and-gateways.md)
    started taking a configuration, or one of its models, to the end of the
    routes or out of them: by hand, by latency or from the outside source.
    Once per signal and start (a latency signal that ends and comes back is
    told again); signals more than an hour old when the alert first looks
    are not news.
  - *Capacidad de los gateways*: a gateway turned requests away for
    capacity, or takes more than 80 % of its capacity (*Uso y capacidad* in
    Gateways says 70 %; the PrometheusRule's `StratumGatewayNearCapacity`,
    80 %). At most every six hours per gateway and state, and only for
    gateways that synced in the last 15 minutes.
  Nobody gets them unasked: unlike the default model and retiring models,
  they go only to the alerts set up for them.

Sending, configured on the control plane:

| Variable (chart value) | Default | |
|---|---|---|
| `STRATUM_SMTP_URL` (in the secret) | none: email alerts are not sent, and Alertas says so | `smtp://user:password@host:587` (STARTTLS, required) or `smtps://user:password@host:465` |
| `STRATUM_ALERT_FROM` (`console.alerts.from`) | `alertas@<SMTP host>` | Sender address |
| `STRATUM_ALERT_WEBHOOK_HOSTS` (`console.alerts.webhookHosts`) | `hooks.slack.com` | Hosts the control plane posts webhooks to. A URL typed into the console must not reach the control plane's own network (cloud metadata, internal services), so other hosts are refused when the alert is saved and when it is sent. Add another chat tool's host only if it takes Slack's `{"text": ...}` |
| `STRATUM_CONSOLE_URL` (`console.publicUrl`) | none | Link to the console in the messages (also the OIDC issuer, see [applications.md](applications.md)) |
| `STRATUM_ALERTS_INTERVAL_S` (`console.alerts.intervalSeconds`) | `300` | Seconds between checks; 0 turns them off |
