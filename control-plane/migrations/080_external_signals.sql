-- ============================================================
--  Migration 080 — provider signals from an outside source (ADR-0033)
-- ============================================================
--
-- A gateway can take provider signals from a service the operator runs or
-- buys (an SLA predictor, a status page): STRATUM_SIGNAL_URL, polled every
-- few seconds, or pushed to the gateway's admin listener. The gateway
-- applies them itself, without the console, and reports the ones in force
-- with each sync, as it does its own by latency: they are kept here as the
-- record (source 'external', which replica, why, until when) and never
-- sent back to gateways.
--
-- Additive. Idempotent.

BEGIN;

ALTER TABLE provider_signals DROP CONSTRAINT IF EXISTS provider_signals_source_check;
ALTER TABLE provider_signals ADD CONSTRAINT provider_signals_source_check CHECK (source IN ('manual', 'latency', 'external'));

COMMIT;
