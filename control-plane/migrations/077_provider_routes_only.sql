-- ============================================================
--  Migration 077 — several configs of one provider in a route
-- ============================================================
--
-- A route (model_aliases, migration 037) can go to one config of a
-- provider and not just to the provider: two Azure OpenAI regions, two
-- OpenAI accounts. A target may carry "config" (a provider_configs id)
-- next to provider and model; without it, as before, the target goes to
-- the config that serves the provider's requests in the gateway's group.
--
--   provider_configs.routes_only  the config serves only the route targets
--                                 that name it: not requests to its
--                                 provider by name, nor GET /v1/models. It
--                                 does not count for "one enabled config
--                                 per provider in a group" (ADR-0030), so
--                                 a group can hold the provider's config
--                                 and as many route-only ones as it needs.
--
--   request_logs.provider_config_id  the config that answered, as the
--                                 gateway reports it (from 1.4), so Requests
--                                 shows which of two configs did.
--
-- Gateways before 1.4 ignore both: they take a route-only config as one
-- more config of the provider. Redeploy them before marking one.
--
-- Additive: every config starts as it was, and model_aliases.targets is
-- JSONB already. Idempotent.

BEGIN;

ALTER TABLE provider_configs ADD COLUMN IF NOT EXISTS routes_only BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE request_logs     ADD COLUMN IF NOT EXISTS provider_config_id TEXT;

COMMIT;
