-- ============================================================
--  Migration 061 — external guardrails (ADR-0024)
-- ============================================================
--
-- Services the gateway asks about what goes to a model and what comes back
-- (lib/guardrails.js): Azure AI Content Safety, Amazon Bedrock Guardrails,
-- Lakera Guard, the OpenAI moderation API, or Llama Guard on the
-- customer's own servers.
--
--   guardrails          per organization: name, kind, address, settings,
--                       the credential encrypted (lib/secrets.js), how long
--                       gateways wait and what they do when it does not
--                       answer
--   policies.guardrails which of them a policy uses, in order:
--                       [{ name, stage: input|output, action: block|log }];
--                       empty, none
--
-- Gateways get the guardrails with every sync, the whole list of the ones
-- turned on (not versioned), like MCP servers; a change to a policy's
-- guardrails gives the policy a new version.
--
-- Additive.

BEGIN;

CREATE TABLE IF NOT EXISTS guardrails (
  id               TEXT PRIMARY KEY,
  org_id           UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name             VARCHAR(30) NOT NULL CHECK (name ~ '^[a-z0-9][a-z0-9_]{0,29}$'),
  kind             TEXT NOT NULL CHECK (kind IN ('azure_prompt_shields', 'azure_content_safety', 'aws_bedrock',
                                                 'lakera', 'openai_moderation', 'llama_guard')),
  description      TEXT NOT NULL DEFAULT '',
  url              TEXT,
  settings         JSONB NOT NULL DEFAULT '{}',
  secret_encrypted TEXT,
  secret_hint      TEXT,
  timeout_ms       INTEGER NOT NULL DEFAULT 2000 CHECK (timeout_ms BETWEEN 100 AND 30000),
  fail_closed      BOOLEAN NOT NULL DEFAULT false,
  enabled          BOOLEAN NOT NULL DEFAULT true,
  updated_by       TEXT,
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (org_id, name)
);

ALTER TABLE policies ADD COLUMN IF NOT EXISTS guardrails JSONB NOT NULL DEFAULT '[]';

COMMIT;
