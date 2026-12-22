-- ============================================================
--  Migration 075 — what the gateway itself added to a request
-- ============================================================
--
-- Gateways from 1.4 report, with each request that went to a provider,
-- their own time on it in microseconds (overhead_us): their checks before
-- the provider and their handling of the answer after, without the
-- provider, decision services, guardrails or reading the client's body.
-- Requests shows it next to the provider's time; Gateways shows each
-- gateway's p50 and p99. Microseconds, since it is expected well under a
-- millisecond: latency_ms could not tell 30 µs from 900 µs.
--
-- Additive. NULL: a request that did not reach a provider, or one from a
-- gateway before 1.4.

BEGIN;

ALTER TABLE request_logs ADD COLUMN IF NOT EXISTS overhead_us INTEGER;

-- Gateways reads each gateway's last hour.
CREATE INDEX IF NOT EXISTS idx_rl_instance_overhead
  ON request_logs (instance_id, created_at DESC) WHERE overhead_us IS NOT NULL;

COMMIT;
