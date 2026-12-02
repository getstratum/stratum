# ADR-0024: External guardrails

- **Status:** Accepted
- **Date:** 2026-12-02

## Context

The gateway already checks what goes to a model: PII and DLP by pattern,
in the gateway, and decision services (ADR-0014) on metadata and a hash of
the content, never the text. What a security team asks for next needs the
text and a model to read it:

- **prompt injection**: instructions hidden in a document, a web page or
  what a tool returned, which an agent then follows;
- **harmful content** going in or coming out: hate, violence, self-harm;
- **the organization's own topics**: no investment advice, no talk of
  competitors.

Customers already pay for services that do this, or run their own: Azure
AI Content Safety (Prompt Shields and harm categories), Amazon Bedrock
Guardrails (`ApplyGuardrail`), Lakera Guard, the OpenAI moderation API,
Llama Guard on their own servers. What they lack is a place where every
model request of every team goes through the one their policy says,
without each application calling it.

The decision services could not do it: they never see the text, and that
is a promise worth keeping. A guardrail is the one place where the text
leaves for someone else, so it has to be a choice the organization makes,
per policy, knowing where it goes.

## Decision

The gateway asks external guardrails, configured in the console and used
by policies:

1. **What a guardrail is.** One of six kinds (`azure_prompt_shields`,
   `azure_content_safety`, `aws_bedrock`, `lakera`, `openai_moderation`,
   `llama_guard`), with its address, settings and credential (kept
   encrypted, sent to the gateways with every sync, like an MCP server's),
   how long gateways wait for it (2 s by default) and what they do when it
   does not answer: let the request go, labeled `guardrail_skipped`, or
   refuse it (503 `guardrail_unavailable`). The console says for each kind
   what it checks and where the text goes; Llama Guard behind an
   OpenAI-compatible API on the customer's servers keeps it inside.
2. **What a policy says.** Which guardrails, on the request (`input`) or
   on the model's answer (`output`), and whether one that flags blocks
   (403 `guardrail_blocked`, or `guardrail_blocked_output` for an answer)
   or only logs (label `guardrail_flagged`). Prompt Shields checks only
   the input. Empty: none.
3. **What is checked.** The text of chat, completions, Responses,
   Anthropic Messages and Gemini requests, by role: what the system says,
   what a person writes, what tools returned (which Prompt Shields takes as
   documents, where injected instructions come from), what the model said
   before. Images, audio, embeddings and transcriptions are not. The input
   is checked after PII and DLP, so a guardrail sees the text redacted, and
   before the decision services. The whole conversation, not only its last
   turn: the client writes the history, and a check of the last turn only
   is one an attacker can step around. A text longer than a service takes
   goes in pieces, at most ten; longer than that is an error, handled as
   not answering, so length is not a way past.
4. **The answer.** When it is not streamed, the gateway holds it (up to
   8 MB), asks the output guardrails with what the person asked, and
   passes it on or withholds it; its tokens count either way. A streamed
   answer, with a guardrail that blocks, is held in parts: the events wait
   until the text they carry reaches a window
   (`STRATUM_GUARDRAIL_STREAM_CHARS`, 500 characters; the first one 120,
   so the answer starts sooner), the guardrails are asked about it with the
   end of the part before (200 characters, so what is split between two
   parts is read together), and the events are released. A flagged part is
   never released: the stream ends with an error event in the client's API
   format (OpenAI's `error` chunk, Anthropic's and the Responses API's
   `error` event, Gemini's error), which SDKs raise; the record says 403
   `guardrail_blocked_output`. With guardrails that only log, nothing is
   held: the whole answer is checked once it went. Waiting for the whole
   answer would take away what streaming is for; this is how Azure
   OpenAI's own content filter streams too. A stream that is not
   server-sent events (Gemini without `alt=sse`) goes as it comes,
   unchecked (`guardrail_output_unchecked`).
5. **At once, in order.** A stage's guardrails are asked in parallel; in
   the policy's order, the first that blocks decides. The wait adds to the
   request's: each guardrail's timeout bounds it.
6. **Recorded.** A flagged request has `guardrail_<name>` in its content
   flags, whatever the action; refusals are policy refusals in Consumo and
   in the `stratum.policy.violation` webhook. Never the text. Metrics:
   `stratum_guardrail_checks_total`, `_flagged_total`, `_errors_total`.
7. **Turned off** in the console, a guardrail stops applying in every
   policy with the next sync: the way out when its service fails and it
   fails closed. One a policy uses cannot be deleted.

Amazon Bedrock is signed with AWS Signature Version 4 in the gateway, with
no SDK (the gateway has no dependencies); the credential is an access key
id and secret, with a session token for temporary ones. Google Cloud Model
Armor is left for later: it needs OAuth tokens from a service account,
which the gateway does not mint today.

ISO/IEC 42001: A.6.2.6 (operating and monitoring the AI system: what goes
in and comes out is checked as the organization decided), A.6.2.8
(recording: each flag and refusal, by guardrail) and A.10.3 (suppliers:
each guardrail says which supplier gets the text).

## Consequences

- An organization brings the guardrail it already pays for, or its own,
  and every team's requests go through it by policy, without changing an
  application.
- The text leaves Stratum for the first time, by the organization's
  choice: the console says where, and the audit log records who set it.
- Each guardrail adds its latency to every request of the policies that
  use it, and its cost per call. Fail closed turns its outages into
  Stratum's.
- A streamed answer checked by a guardrail that blocks arrives in parts:
  each one when its check comes back, one round trip to the guardrail
  later, and the first one after 120 characters. An answer of 4,000
  characters is about nine questions to each guardrail: their price and
  their rate limits count per part. A larger window costs less and arrives
  in larger jumps.
- What a part released said stays said: a guardrail judges each part with
  the end of the one before, not with the whole answer.
- Gateways before 1.1 ignore a policy's guardrails: upgrade them before
  relying on one.
