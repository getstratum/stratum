-- ============================================================
--  Migration 083 — alerts for provider signals and gateway capacity
-- ============================================================
--
-- Two organization-wide alert types (alerts.team_id NULL, as the schema
-- always allowed): provider_signal, when a signal starts taking a
-- configuration out of the routes or to their end (by hand, by latency or
-- from an outside source, ADR-0033); gateway_capacity, when a gateway
-- turns requests away or takes more than 80 % of what it can (migration
-- 076). Until now both showed only in Proveedores and Gateways.
--
-- ops_notices: what was sent, so that of several replicas one sends each,
-- and a gateway near its capacity is told at most every six hours.

BEGIN;

CREATE TABLE IF NOT EXISTS ops_notices (
  org_id      UUID        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  kind        TEXT        NOT NULL CHECK (kind IN ('provider_signal', 'gateway_capacity')),
  key         TEXT        NOT NULL CHECK (length(key) BETWEEN 1 AND 200),
  notified_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, kind, key)
);
CREATE INDEX IF NOT EXISTS ops_notices_old ON ops_notices (notified_at);

COMMIT;
