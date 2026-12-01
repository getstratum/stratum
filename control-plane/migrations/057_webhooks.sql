-- ============================================================
--  Migration 057 — signed webhooks
-- ============================================================
--
-- An organization subscribes URLs to events (an alert fired, a gateway
-- stopped syncing, an audit entry, ...) and the console POSTs each event to
-- them, signed as Standard Webhooks says, with retries for about a day
-- (lib/webhooks.js, docs/console/webhooks.md).
--
-- webhook_subscriptions: the secret is kept encrypted with
-- STRATUM_ENCRYPTION_KEY, as providers' keys: the console needs it to
-- sign. After a rotation the previous one also signs for 24 hours.
-- webhook_deliveries: one row per event and subscription, its payload, and
-- how its attempts went; kept 30 days.
-- data_plane_instances.unhealthy_since: when the console told that a
-- gateway stopped syncing, so it tells once, and tells when it is back.
--
-- Additive.

BEGIN;

CREATE TABLE IF NOT EXISTS webhook_subscriptions (
  id                    UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id                UUID        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  url                   TEXT        NOT NULL,
  description           TEXT        NOT NULL DEFAULT '',
  event_types           TEXT[]      NOT NULL,
  secret_encrypted      TEXT        NOT NULL,
  secret_hint           TEXT,
  previous_secret_encrypted TEXT,
  previous_expires_at   TIMESTAMPTZ,
  enabled               BOOLEAN     NOT NULL DEFAULT true,
  disabled_reason       TEXT,
  last_success_at       TIMESTAMPTZ,
  last_failure_at       TIMESTAMPTZ,
  created_by            TEXT,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_webhook_subscriptions_org ON webhook_subscriptions (org_id) WHERE enabled;

CREATE TABLE IF NOT EXISTS webhook_deliveries (
  id               UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id           UUID        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  subscription_id  UUID        NOT NULL REFERENCES webhook_subscriptions(id) ON DELETE CASCADE,
  event_id         TEXT        NOT NULL,
  event_type       TEXT        NOT NULL,
  payload          JSONB       NOT NULL,
  status           TEXT        NOT NULL DEFAULT 'pending'
                   CHECK (status IN ('pending', 'sending', 'delivered', 'failed')),
  attempts         INTEGER     NOT NULL DEFAULT 0,
  next_attempt_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_status      INTEGER,
  last_error       TEXT,
  last_attempt_at  TIMESTAMPTZ,
  delivered_at     TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_due ON webhook_deliveries (next_attempt_at) WHERE status IN ('pending', 'sending');
CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_sub ON webhook_deliveries (subscription_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_created ON webhook_deliveries (created_at);

ALTER TABLE data_plane_instances ADD COLUMN IF NOT EXISTS unhealthy_since TIMESTAMPTZ;

COMMIT;
