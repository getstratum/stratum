# ADR-0033: Provider signals: changing a route's order ahead of a failure

- **Status:** Accepted
- **Date:** 2026-12-23

## Context

A route (ADR-0015) has a fixed order, and the gateway changes it only after
a failure: retries, the breaker and the next target before the first byte
(ADR-0010). An organization often knows earlier: the provider announced an
incident or a maintenance window, or one region answers slowly. It should
be able to move traffic before requests fail, within what the route
already allows, and leave a record of who did it and why. Later sources
can say the same thing: the gateway's own latency, or an outside service
that predicts a provider will break its SLA.

## Decision

1. **A signal** is, for one provider config and one of its models or all,
   one of two states until a time, with a reason and its source:
   - **avoid**: the target goes after the route's others;
   - **out**: the route leaves it out.
2. **It only reorders.** It acts on the routes aliasRoutes already chose:
   targets the route names and the team's policy allows, ZDR and «Sin
   entrenamiento» included. It never adds a provider. With every target
   out, the route keeps its own order: a signal never leaves a route
   without service. A request to a provider by name is not affected; it
   has nowhere else to go, unless its policy falls back to the same model
   at another provider (ADR-0034).
3. **Conversations keep their place.** `avoid` applies to new
   conversations. A request that already carries an answer of the model (an
   assistant turn, or Responses' `previous_response_id`) stays on its
   target, where its prompt cache is (oss-0202), unless that target is out
   or fails. Only the roles are read, and only when a target is to avoid.
4. **Manual signals** are set in Proveedores (migration 078,
   `provider_signals`): Owners and Admins, with a reason, for 30 minutes to
   7 days in the console (up to 30 days through the API). They end at their
   time or earlier, from the console. Rows are kept when they end: the
   record of who moved traffic, when and why, besides the audit log
   (`provider_signal.create`, `.end`).
5. **To gateways** with every sync, the whole list in force
   (`provider_signals`, not versioned). A gateway drops each one at its end
   itself, so a console that is down cannot keep a signal alive past its
   time (fail-static, ADR-0005).
6. **What it leaves:** the label `routed_signal` on requests whose order a
   signal changed, `X-Stratum-Routed-To` as for any route, and a log line
   naming the signals.
7. **The gateway's own signal, by latency** (migration 079). Each replica
   measures, per target (config and model), the time from sending a
   request to the provider's response headers, for answers that succeeded,
   in per-minute histograms of the last hour. A target whose p95 over the
   last 5 minutes (20 answers or more) is more than twice its p95 over the
   55 minutes before (20 or more too), and at least 3 s above it, is to
   `avoid` for 10 minutes, renewed while it stays slow. It is compared only
   with itself: a whole answer takes as long as it writes, a stream as long
   as it takes to start.
   - Each replica judges its own traffic: its signals are not shared nor
     synced back. It reports the ones in force with each sync
     (`X-Stratum-Signals`), and the console keeps them with the
     organization's (`source = 'latency'`, which replica, why, until when).
     They are not ended from the console; they end at their time.
   - On by default; an organization turns it off in Proveedores
     (`organizations.latency_signals`, sent to gateways as
     `organization.latency_signals: false`), and a gateway with
     `STRATUM_PROVIDER_SIGNALS=false` (chart `gateway.providerSignals`).
   - Only `avoid`: a slow target is not a failing one. Failing is the
     breaker's (ADR-0010).
8. **An outside source** (migration 080, decided with Matías on
   2026-12-24: near real time, and independent of the control plane). The
   gateway itself talks to it: every few seconds it POSTs its route
   targets and what it saw of each (no content) to `STRATUM_SIGNAL_URL`,
   and the answer is the set of signals in force; the source may also push
   to the admin listener with the same token. The set lives in memory and
   stays when the source fails, until each signal's end. Each replica
   reports them with its own (`source = 'external'`). The contract is open:
   [docs/architecture/provider-signals.md](../architecture/provider-signals.md).

## Considered

- **Signals in the policy.** A team's policy decides what it may use; a
  signal is about a provider's state now, the same for every team.
- **Asking an outside service on each request.** Never: a signal is a map
  lookup in memory, nothing on the request path (the overhead goal).
- **The console asking the outside source**, one call per organization,
  and the sync carrying the answer. One place for the token and the
  record, but a signal would take a poll and a sync to arrive, and would
  stop when the console does: the point of the source is to arrive before
  the failure.
- **Moving conversations in progress on `avoid`.** Their prompt cache is on
  the target, and a slow target is not a failing one.

## Consequences

- An incident handled in the console reaches gateways in one sync
  interval at most, and ends by itself.
- The signal by latency measures what each replica sees: with little
  traffic per replica it waits for 20 answers in 5 minutes before saying
  anything.

## ISO/IEC 42001

Each signal and its end are records of a controlled change to how the AI
system is operated: who, when, why, and until when (verify the control
numbers against the standard).
