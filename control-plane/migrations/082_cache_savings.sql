-- ============================================================
--  Migration 082 — what the prompt cache saved, per request
-- ============================================================
--
-- The gateway asks every provider that has one for its prompt cache (1.4,
-- always on). Reading a cached prefix costs about a tenth of the input
-- price; writing one costs more than the input (Anthropic: 1.25 ×). Whether
-- that pays off depends on how often each prefix comes back, so Consumo
-- shows the net per team, agent, policy...: what reads saved less what
-- writes cost on top, against the same tokens at the input price.
--
-- Both are priced when the request is recorded, at the prices that priced
-- its cost, and stay NULL when the request touched no cache or its model
-- has no price. Requests recorded before this migration have none.

BEGIN;

ALTER TABLE request_logs ADD COLUMN IF NOT EXISTS cache_saved_usd NUMERIC(12, 6);
ALTER TABLE request_logs ADD COLUMN IF NOT EXISTS cache_extra_usd NUMERIC(12, 6);

COMMIT;
