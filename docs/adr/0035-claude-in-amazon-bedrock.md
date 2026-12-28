# ADR-0035: Claude in Amazon Bedrock

- **Status:** Accepted
- **Date:** 2026-12-28

## Context

ADR-0032 gave Messages requests (Claude Code, most agents) a fallback for
when Anthropic's API fails: Claude on Google Cloud. Customers on AWS ask
for the same with their own cloud: their contract, their region, their
IAM, their bill.

Amazon Bedrock serves Claude in Anthropic's Messages API at the
**bedrock-mantle** endpoint (verified against Anthropic's and AWS's
documentation on 2026-12-28):

- `https://bedrock-mantle.{region}.api.aws/anthropic/v1/messages`, with the
  Claude API's body, headers and standard SSE streaming; token counting at
  `/v1/messages/count_tokens`. Model IDs carry a prefix:
  `anthropic.claude-opus-5-5`.
- Not offered: URL sources and the Files API, server-side tools, the MCP
  connector, Message Batches, the Models API, server-side fallback.
- Authentication: a **Bedrock API key** (`x-api-key` or a bearer token), or
  an **AWS Signature Version 4** for the service `bedrock-mantle`, with
  any AWS credentials (an IAM user's access key, or the temporary ones of a
  role). The IAM action is `bedrock-mantle:CreateInference`; a bearer token
  also needs `bedrock-mantle:CallWithBearerToken`.
- The global endpoint costs Anthropic's list price; regional ones about
  10 % more.

The older `bedrock-runtime` endpoint (InvokeModel, Converse) has its own
body and event-stream framing; the newest models are on it first.

## Decision

1. **One provider, `bedrock`, at bedrock-mantle, in Anthropic's format.**
   The gateway treats it as Anthropic's Messages API for everything it
   does to a request; only the address and the credential differ. As for
   Claude on Google Cloud, it takes only Messages requests (`400
   provider_format_mismatch` for OpenAI's format, and a route leaves it
   out of one), and only `/v1/messages` and `/v1/messages/count_tokens`
   (`404 unsupported_path` for the rest).
2. **Where.** `extra_config.region` (`us-east-1` by default); the gateway
   builds the address from it. A base URL is only for a private endpoint
   (PrivateLink).
3. **The credential, three ways.**
   - A **Bedrock API key**: sent as `x-api-key`, as Anthropic's.
   - An **IAM access key** as JSON (`access_key_id`, `secret_access_key`,
     optional `session_token`), kept encrypted like any key: the gateway
     signs every request with SigV4. Proveedores shows the key's ID, never
     the secret.
   - **None**: the gateway signs with the AWS identity it runs as, found
     the way AWS's SDKs do: the environment (`AWS_ACCESS_KEY_ID`, …), the
     container credentials endpoint (ECS task roles, EKS Pod Identity), or
     a web identity token exchanged at STS (EKS IAM roles for service
     accounts). Temporary credentials are kept until five minutes before
     they end. No key stored anywhere, which is what a regulated customer
     asks for, and the gateway asks AWS itself, so it keeps working while
     the console is down (ADR-0008).
4. **SigV4 in the gateway** (`internal/awscred`), with the standard
   library (ADR-0001), checked against signatures from botocore. It signs
   the final body, on every attempt (the signature carries the time), after
   the rest of the request is built.
5. **When there is no credential** (an access key that cannot be read, no
   identity), nothing is sent: `502 provider_credential_failed`, the
   reason in the gateway's log, and in a route the next model answers. It
   does not count against the provider's breaker.
6. **No automatic prompt cache.** Bedrock documents prompt caching with
   breakpoints, and says that `bedrock-runtime` does not take the
   top-level `cache_control` the gateway adds for Anthropic; bedrock-mantle
   does not say. The gateway does not add it to Bedrock requests (an
   application's own breakpoints pass as they are) until it is verified
   against Bedrock.
7. **Prices.** The catalog lists the models bedrock-mantle serves under
   `bedrock`, with Anthropic's IDs as `same_model` (ADR-0034), at
   Anthropic's list prices (the global endpoint's). An organization on a
   regional endpoint sets its price in Modelos.

## Considered

- **bedrock-runtime (InvokeModel, Converse).** A different body
  (`anthropic_version` in it, the model in the URL) and AWS's binary
  event-stream framing for streams, which the gateway would have to
  translate to SSE. bedrock-mantle is the same API as Anthropic's; models
  only on bedrock-runtime (Claude Fable 5.2 and Mythos 5.2 when this was
  written) can come later as a second provider.
- **AWS's SDK.** The gateway has no dependencies; SigV4 and the credential
  chain are a few hundred lines with tests.
- **Only API keys.** Simpler, but long-term API keys are what security
  teams forbid; roles are what AWS customers use.
- **Shared config and SSO profiles** (`~/.aws/config`). Not where a
  gateway runs; the environment covers a VM.

## Consequences

- A route can go from `anthropic/claude-…` to `bedrock/anthropic.claude-…`,
  and the automatic fallback (ADR-0034) finds the Bedrock model by its
  `same_model`.
- Feature gaps are Bedrock's: a request that uses something it does not
  offer fails there, with its own error.
- To verify against real Bedrock: the three credentials, the regions, and
  whether bedrock-mantle takes the top-level `cache_control`.

## ISO/IEC 42001

Records which operator serves each request (Requests shows the provider
and the configuration) and where (the region): evidence for the supplier
controls of Annex A (verify the control numbers against the standard).
