-- ============================================================
--  Migration 079 — the gateway's own provider signal (ADR-0033)
-- ============================================================
--
-- Each gateway replica measures how long its route targets take to answer
-- and puts one that answers much slower than usual at the end of its
-- routes for a while (source 'latency', state 'avoid'). It reports the ones
-- in force with each sync (X-Stratum-Signals); they are kept here with the
-- organization's own, as the record: which replica (instance_id, host),
-- why, until when. They are not sent back to gateways: each replica judges
-- its own traffic.
--
--   organizations.latency_signals  false: the organization turned the
--                                  gateway's signal off (Proveedores).
--
-- Additive. Idempotent.

BEGIN;

ALTER TABLE provider_signals DROP CONSTRAINT IF EXISTS provider_signals_source_check;
ALTER TABLE provider_signals ADD CONSTRAINT provider_signals_source_check CHECK (source IN ('manual', 'latency'));
ALTER TABLE provider_signals ADD COLUMN IF NOT EXISTS instance_id TEXT REFERENCES data_plane_instances(id) ON DELETE SET NULL;
ALTER TABLE provider_signals ADD COLUMN IF NOT EXISTS host        TEXT CHECK (host IS NULL OR length(host) <= 128);
ALTER TABLE provider_signals ADD COLUMN IF NOT EXISTS external_id TEXT CHECK (external_id IS NULL OR length(external_id) <= 64);
CREATE UNIQUE INDEX IF NOT EXISTS provider_signals_external ON provider_signals (org_id, external_id) WHERE external_id IS NOT NULL;

ALTER TABLE organizations ADD COLUMN IF NOT EXISTS latency_signals BOOLEAN NOT NULL DEFAULT true;

COMMIT;
