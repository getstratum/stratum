# ADR-0034: Fallback to the same model at another provider

- **Status:** Accepted
- **Date:** 2026-12-24

## Context

A route (ADR-0015) falls back from one target to the next, but only for a
request that names the route. Most applications name a model directly,
`anthropic/claude-opus-5-5`, and when that provider fails they get the
error, although the organization may have the very same model configured
elsewhere: Claude is served by Anthropic, by Vertex AI and, Anthropic
managed, through Google Cloud (ADR-0032). Asking every team to switch to a
route to get that is friction; making the gateway guess which models are
"the same" by their names is wrong: `gpt-4o` at OpenAI and at Azure may be
different versions, a Vertex ID carries its date after `@`.

## Decision

1. **The catalog says which models are the same.** `catalog/models.json`
   gives a model an optional `same_model`, a key the Catalogador sets: the
   models that share it are the same weights and version at several
   providers, never a "similar" model. The control plane keeps it
   (`ai_models.same_model`, migration 081) and sends it with each model,
   with its aliases, in the sync (`models[].same_model`, `aliases`).
2. **A policy turns it on.** *Respaldo en otro proveedor con el mismo
   modelo* (`policies.fallback_same_model`), off by default.
3. **Only where a route would fall back.** For a request that names a
   model directly, the gateway puts the same model at the organization's
   other providers behind it, one per provider, up to a route's four
   targets. They are tried as a route's next targets are: after retries,
   only while nothing reached the client, never after a timeout or a
   connection that broke once the request was sent (ADR-0015).
4. **Within the policy.** A candidate is kept only if the policy allows
   that provider's model, its provider meets the policy's terms (ZDR,
   *Sin entrenamiento*), it takes the request's API format (Messages only
   to Anthropic's kind; never OpenAI's format to Claude on Google Cloud)
   and it is configured for direct requests (not only for routes).
5. **Not for a request that names its provider's API.** `/proxy/{provider}/…`
   speaks that provider's own paths, and Azure picks the model by its
   deployment: neither falls back. Neither do forms (audio, images).
6. **Recorded like a route.** `X-Stratum-Routed-To` says which model
   answered, the usage record is that model's, a request that went past
   its own provider carries `routed_fallback`, and
   `stratum_same_model_fallbacks_total` counts them. The trace has
   `stratum.fallbacks`.
7. **Provider signals reorder them** (ADR-0033): with fallback on, a
   provider out or avoided goes behind the same model elsewhere, and the
   request carries `routed_signal`. Without fallback, signals still leave
   a direct request alone.

## Consequences

- An organization with Claude at Anthropic and on Google Cloud keeps
  serving direct requests when one fails, without touching applications.
- The same answer may cost differently at the other provider: usage is
  priced at the model that answered.
- A model with no `same_model` in the catalog, or one the organization
  added by hand, never falls back. The catalog decides, not the gateway.

## Alternatives considered

- **Matching by name** (same ID, or the ID before `@`): fails on versions
  that differ under the same name and on IDs that do not match.
- **Equivalences per organization in the console**: possible later for
  models outside the catalog; the catalog covers the cases that matter now
  and is reviewed once for everyone.
- **Similar models** (another model of the family when one fails): changes
  the answer the application asked for; that is what a route is for.
