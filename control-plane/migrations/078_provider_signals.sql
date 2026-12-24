-- ============================================================
--  Migration 078 — provider signals (ADR-0033)
-- ============================================================
--
-- What the organization says about a provider ahead of a failure: an
-- incident, a maintenance window. For one provider config, and one of its
-- models or all (model NULL):
--
--   avoid  the config goes after the other targets of each route, for new
--          conversations (one in progress keeps its prompt cache there);
--   out    routes leave it out.
--
-- Until a time, with a reason. A signal only reorders what a route and the
-- team's policy already allow; with every target out a route keeps its own
-- order. Requests to the provider by name are not affected.
--
-- Rows are kept when a signal ends (ended_at, ended_by), early or not:
-- they are the record of who moved traffic, when and why. Gateways get the
-- ones in force with each sync (provider_signals, not versioned).
-- Additive. Idempotent.

BEGIN;

CREATE TABLE IF NOT EXISTS provider_signals (
  id                  UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id              UUID        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  provider_config_id  TEXT        NOT NULL REFERENCES provider_configs(id) ON DELETE CASCADE,
  model               TEXT        CHECK (model IS NULL OR length(model) BETWEEN 1 AND 200),
  state               TEXT        NOT NULL CHECK (state IN ('avoid', 'out')),
  reason              TEXT        NOT NULL CHECK (length(reason) BETWEEN 1 AND 500),
  source              TEXT        NOT NULL DEFAULT 'manual' CHECK (source IN ('manual')),
  starts_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  until               TIMESTAMPTZ NOT NULL,
  created_by          TEXT,
  ended_at            TIMESTAMPTZ,
  ended_by            TEXT,
  CHECK (until > starts_at)
);

-- The ones in force, per organization (the sync and Proveedores).
CREATE INDEX IF NOT EXISTS provider_signals_active ON provider_signals (org_id, until) WHERE ended_at IS NULL;
CREATE INDEX IF NOT EXISTS provider_signals_recent ON provider_signals (org_id, starts_at DESC);

COMMIT;
