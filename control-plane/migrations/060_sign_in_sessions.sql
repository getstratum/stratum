-- ============================================================
--  Migration 060 — one sign-in for the console and its applications
-- ============================================================
--
-- Signing in once, at the console or at the sign-in page of one of its
-- applications (lib/oidc.js), is a sign-in session of the browser
-- (cookie stratum_signin, lib/signin.js): the console and every
-- application of the organization take it without asking again, with the
-- same limits as a console session (STRATUM_SESSION_MAX_HOURS, STRATUM_SESSION_IDLE_MINUTES).
-- It records how the person signed in (amr), so an application that asks
-- for a second factor still gets one. Signing out of the console or of an
-- application (the OIDC end_session_endpoint) ends it.
--
-- Additive.

BEGIN;

CREATE TABLE IF NOT EXISTS sign_in_sessions (
  token_hash    TEXT        PRIMARY KEY,
  user_id       UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  org_id        UUID        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  amr           TEXT[]      NOT NULL,
  auth_time     TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at    TIMESTAMPTZ NOT NULL,
  revoked_at    TIMESTAMPTZ,
  ip            TEXT,
  user_agent    TEXT
);

CREATE INDEX IF NOT EXISTS sign_in_sessions_user ON sign_in_sessions (user_id) WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS sign_in_sessions_expires ON sign_in_sessions (expires_at);

COMMIT;
