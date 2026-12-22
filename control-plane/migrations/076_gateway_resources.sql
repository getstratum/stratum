-- ============================================================
--  Migration 076 — what each gateway runs on and can take
-- ============================================================
--
-- Gateways from 1.4 say with each sync, in X-Stratum-Resources, per
-- replica: its CPUs (the cgroup limit, capped by GOMAXPROCS), memory limit,
-- capacity (its CPUs times the capacity bench's requests per second per
-- CPU), its admission limit, the requests per second of the last minute,
-- and how many it turned away. Gateways shows them against each other.
--
--   { "<host>": { "cpus": 0.5, "limited": true, "memory": 268435456,
--                 "capacity_rps": 500, "max_rps": 0, "rps": 12.4,
--                 "rejected": 0, "overloaded": 0, "at": "<timestamptz>" } }
--
-- Keyed by host (the pod's name): the replicas of one release share a
-- registration. A replica not heard from in 15 minutes is dropped, as with
-- gateway_versions. Additive.

BEGIN;

ALTER TABLE data_plane_instances ADD COLUMN IF NOT EXISTS gateway_resources JSONB NOT NULL DEFAULT '{}'::jsonb;

COMMIT;
