-- ============================================================
--  Migration 056 — idempotency keys of the console API v1
-- ============================================================
--
-- A POST or PATCH to /api/v1 sent again with the same Idempotency-Key gets
-- the first answer back instead of doing the work twice
-- (docs/console/api-v1.md). One row per credential and key, kept 24 hours.
--
-- principal: SHA-256 of the credential that sent it (service token or
-- session cookie), so one client never sees another's answers.
-- request_hash: SHA-256 of the method, path, query and body; the same key
-- with another request is refused.
-- status/body: null while the first request is still running. A secret the
-- answer showed once (an API key) is not kept: a replay shows it as null.
--
-- Additive.

BEGIN;

CREATE TABLE IF NOT EXISTS api_idempotency (
  principal     TEXT        NOT NULL,
  key           TEXT        NOT NULL,
  request_hash  TEXT        NOT NULL,
  status        INTEGER,
  body          JSONB,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (principal, key)
);

CREATE INDEX IF NOT EXISTS idx_api_idempotency_created ON api_idempotency (created_at);

COMMIT;
