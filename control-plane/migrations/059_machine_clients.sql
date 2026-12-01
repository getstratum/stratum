-- ============================================================
--  Migration 059 — machine clients (OAuth 2.0 client credentials)
-- ============================================================
--
-- What a service token does, without a long-lived secret on the caller's
-- side: a machine client authenticates at the console's token endpoint
-- (grant_type=client_credentials, RFC 6749 §4.4) with a secret or with a
-- JWT signed by its own private key (private_key_jwt, RFC 7523), and gets
-- an access token for /api/v1 of 15 minutes (a JWT, RFC 9068), with the
-- scopes it was given. lib/machine-clients.js, docs/console/api-v1.md.
--
-- machine_clients: the secret only as its hash (and the previous one, for
-- 24 hours after a rotation); public_keys, a JWK set the client signs with.
-- machine_client_assertions: the jti of each signed assertion until it
-- expires, so none is used twice.
--
-- Additive.

BEGIN;

CREATE TABLE IF NOT EXISTS machine_clients (
  id                    UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id                UUID        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  client_id             TEXT        NOT NULL UNIQUE,
  name                  TEXT        NOT NULL,
  auth_method           TEXT        NOT NULL CHECK (auth_method IN ('client_secret', 'private_key_jwt')),
  secret_hash           TEXT,
  secret_hint           TEXT,
  previous_secret_hash  TEXT,
  previous_expires_at   TIMESTAMPTZ,
  public_keys           JSONB,
  scopes                TEXT[]      NOT NULL,
  created_by            UUID        REFERENCES users(id) ON DELETE SET NULL,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at          TIMESTAMPTZ,
  revoked_at            TIMESTAMPTZ,
  CHECK ((auth_method = 'client_secret') = (secret_hash IS NOT NULL)),
  CHECK ((auth_method = 'private_key_jwt') = (public_keys IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS machine_clients_org ON machine_clients (org_id, created_at DESC);

CREATE TABLE IF NOT EXISTS machine_client_assertions (
  client_id   TEXT        NOT NULL,
  jti         TEXT        NOT NULL,
  expires_at  TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (client_id, jti)
);

CREATE INDEX IF NOT EXISTS machine_client_assertions_expires ON machine_client_assertions (expires_at);

COMMIT;
