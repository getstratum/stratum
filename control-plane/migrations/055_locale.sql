-- ============================================================
--  Migration 055 — the language of each person and organization
-- ============================================================
--
-- From 1.1 the applications next to the console (the chat portal, Stratum
-- Enterprise) speak Spanish or English. Each person may choose (Mi cuenta);
-- whoever has not, gets the organization's (Mi organización), Spanish by
-- default. The console gives it to the applications in the OpenID Connect
-- claim `locale` (lib/oidc.js). The console itself and its emails follow in
-- a later release.
--
-- A language tag (BCP 47: "es", "en", "es-419"); which ones the
-- applications offer is lib/locale.js's list, not this check.
--
-- Additive.

BEGIN;

ALTER TABLE organizations ADD COLUMN IF NOT EXISTS locale TEXT NOT NULL DEFAULT 'es'
  CHECK (locale ~ '^[a-z]{2}(-[A-Za-z0-9]{2,8})?$');
ALTER TABLE users ADD COLUMN IF NOT EXISTS locale TEXT
  CHECK (locale IS NULL OR locale ~ '^[a-z]{2}(-[A-Za-z0-9]{2,8})?$');

COMMIT;
