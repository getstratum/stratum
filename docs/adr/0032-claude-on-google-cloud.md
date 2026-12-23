# ADR-0032: Claude on Google Cloud: Vertex AI and the Anthropic-managed API

- **Status:** Accepted
- **Date:** 2026-12-23

## Context

The agents of most customers, and Claude Code, speak Anthropic's Messages
API. A route (ADR-0015) can fall back to another model, but for Claude the
gateway knew only `api.anthropic.com`: when Anthropic's API fails, a
Messages request had nowhere else to go. OpenRouter serves Claude only in
OpenAI's format, which a Messages request cannot use.

Google Cloud serves Claude in two ways (verified against Anthropic's and
Google's documentation on 2026-12-23):

- **Google managed** (Vertex AI, "Agent Platform"). Google runs the models.
  The request is Messages' with two differences: the model is in the URL,
  `.../projects/{project}/locations/{location}/publishers/anthropic/models/{model}:rawPredict`
  (`:streamRawPredict` for a stream), and `anthropic_version` is in the body
  (`vertex-2023-10-16`), not a header. Token counting is
  `.../models/count-tokens:rawPredict`, with the model in the body. Its
  endpoints are global (`aiplatform.googleapis.com`), multi-region (`us`,
  `eu`: `aiplatform.{us|eu}.rep.googleapis.com`) or regional
  (`{region}-aiplatform.googleapis.com`). Google sets its rate limits and
  bills it. Not offered there: the Files API, URL sources, some
  server-side tools, Batches, the Models API, and server-side fallback.
- **Anthropic managed** (`claude.googleapis.com`). Anthropic runs the Claude
  API; Google handles access and billing (Marketplace). It is the Claude
  API under
  `.../projects/{project}/locations/global/workspaces/{workspace}/invoke`,
  with the same body, headers and streaming.

Both take a Google OAuth access token (scope `cloud-platform`) instead of
an API key: from a service account, or from the workload's own account on
Google Cloud.

## Decision

1. **Two providers, both in Anthropic's format.** `vertex` (Google
   managed) and `anthropic-gcp` (Anthropic managed). The gateway treats
   them as Anthropic's Messages API for everything it does to a request:
   instructions, the maximum output tokens, the prompt cache (automatic
   caching is available on both), usage, guardrails, streaming. Only the
   address, the credential and, for Vertex AI, two body fields differ
   (`provider.Target`, `provider.Authorize`, `provider.Adapt`).
2. **Messages only.** Neither has an OpenAI SDK compatibility endpoint the
   gateway can rely on, so an OpenAI-format request to them is refused
   (`400 provider_format_mismatch`); in a route, they are left out of such
   a request, as other providers are of a Messages one. Vertex AI takes
   only `/v1/messages` and `/v1/messages/count_tokens` (`404
   unsupported_path` for the rest); the client's query (Claude Code's
   `?beta=true`) is not Vertex's and is dropped.
3. **Where.** `extra_config` holds `project_id` and, for `vertex`,
   `location` (`global` by default, `us`, `eu`, or a region), and for
   `anthropic-gcp`, `workspace_id`. The gateway builds the address from
   them; a base URL is only for a private endpoint (Private Service
   Connect).
4. **The credential.** A service account's JSON key, kept encrypted like
   any key, from which the gateway signs its own JWT (`internal/gsa`,
   ADR-0026, now also for the account itself, with no person). With no
   key, the gateway asks the metadata server for the token of the account
   it runs as (GKE Workload Identity, Cloud Run, Compute Engine): no key
   stored anywhere, which is what a regulated customer asks for. Tokens
   are kept until shortly before they expire and renewed in the
   background, as the MCP ones. The gateway asks Google itself, so it
   keeps working while the console is down (ADR-0008).
5. **When it cannot get a token**, nothing is sent: `502
   provider_credential_failed`, the detail in the gateway's log, and in a
   route the next model is tried, as when a provider cannot be reached. It
   does not count against the provider's breaker: Google's token
   endpoint failing says nothing about the model.
6. **Prices.** The catalog lists every Claude model under both providers,
   at Anthropic's list prices: the global endpoint's. Vertex AI's
   multi-region and regional endpoints cost about 10 % more for Claude 4.5
   and later; an organization that uses them sets its price in Modelos.
   Vertex AI names models before Claude 4.6 with `@` before the date
   (`claude-haiku-4-5@20251001`); the catalog has that as the ID and
   Anthropic's as an alias.

## Considered

- **Only Vertex AI.** It is the one that is independent of Anthropic's
  API, so it is the fallback that matters. The Anthropic-managed API costs
  little once the Google token exists, and some customers buy Claude only
  through Google Cloud Marketplace.
- **Translating OpenAI's format to Messages for them.** Same reasons as in
  ADR-0015: tool calls, thinking and stream events do not map one to one.
- **Google's client libraries.** The gateway has no dependencies
  (ADR-0001); the JWT and the metadata server are a few dozen lines.
- **Workload Identity Federation from outside Google Cloud.** A gateway
  outside Google Cloud uses a key for now.

## Consequences

- A route can go from `anthropic/claude-…` to `vertex/claude-…`: Claude
  Code and Messages agents keep working when Anthropic's API fails, and
  the request goes to a provider with another contract and another
  operator. That is a governance decision: the route, the team's policy,
  ZDR and «Sin entrenamiento» decide it, as for any provider.
- Vertex AI's `us` and `eu` endpoints keep data in that area; the
  organization says so in the location, and Stratum shows it in
  Proveedores.
- Feature gaps are Vertex AI's: a request that uses something it does not
  offer fails there, with its own error.

## ISO/IEC 42001

Records which operator serves each request (Requests shows the provider
and the configuration, migration 077) and where it runs (the location):
evidence for the supplier controls of Annex A (verify the control numbers
against the standard).
