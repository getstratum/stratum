-- ============================================================
--  Migration 058 — webhook destinations and two more events
-- ============================================================
--
-- webhook_subscriptions.format: what a subscription's requests look like.
-- standard (migration 057: Standard Webhooks, a CloudEvent), pagerduty
-- (Events API v2), opsgenie (Alert API; also after a move to Jira Service
-- Management) or teams (a Workflows webhook, an Adaptive Card). For
-- pagerduty and opsgenie, secret_encrypted holds the integration's key and
-- region says which of their endpoints; for teams, the workflow's whole URL
-- (its sig= is a credential), and url shows it without that.
--
-- webhook_notices: what was told once per period (a team that ran out of
-- its budget or quota, once a month).
-- webhook_refusals: requests the gateways refused by policy, added up as
-- they are reported, until the next round sends them as one event.
--
-- Additive.

BEGIN;

ALTER TABLE webhook_subscriptions ADD COLUMN IF NOT EXISTS format TEXT NOT NULL DEFAULT 'standard';
ALTER TABLE webhook_subscriptions ADD COLUMN IF NOT EXISTS region TEXT;
DO $$ BEGIN
  ALTER TABLE webhook_subscriptions ADD CONSTRAINT webhook_subscriptions_format_check
    CHECK (format IN ('standard', 'pagerduty', 'opsgenie', 'teams'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE webhook_subscriptions ADD CONSTRAINT webhook_subscriptions_region_check
    CHECK (region IS NULL OR region IN ('us', 'eu'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS webhook_notices (
  org_id      UUID        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  kind        TEXT        NOT NULL,
  key         TEXT        NOT NULL,
  period      TEXT        NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, kind, key, period)
);

CREATE TABLE IF NOT EXISTS webhook_refusals (
  org_id    UUID        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  team_key  TEXT        NOT NULL,  -- the team's id, or '' without one
  reason    TEXT        NOT NULL,
  count     INTEGER     NOT NULL,
  first_at  TIMESTAMPTZ NOT NULL,
  last_at   TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (org_id, team_key, reason)
);

COMMIT;
