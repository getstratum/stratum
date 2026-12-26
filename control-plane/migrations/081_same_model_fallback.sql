-- ============================================================
--  Migration 081 — the same model on another provider (ADR-0034)
-- ============================================================
--
-- ai_models.same_model: the catalog's key for one model and version that
-- several providers serve (Claude Opus 5.5 at Anthropic, on Vertex AI and
-- Anthropic managed on Google Cloud). Kept by the Catalogador in
-- catalog/models.json; models sharing a key are the same weights and
-- version, never a "similar" model.
--
-- policies.fallback_same_model: when a provider fails before anything
-- reached the client, a direct request goes on to the same model at
-- another provider the organization configured and the policy allows.
-- Gateways from 1.4 read it; older ones ignore it.
--
-- Additive: no model has a key until the next catalog refresh, every
-- policy starts without fallback.

BEGIN;

ALTER TABLE ai_models ADD COLUMN IF NOT EXISTS same_model TEXT;
ALTER TABLE policies  ADD COLUMN IF NOT EXISTS fallback_same_model BOOLEAN NOT NULL DEFAULT false;

COMMIT;
