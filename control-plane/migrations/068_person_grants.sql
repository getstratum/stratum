-- 068_person_grants.sql
--
-- Each person's own grant to their data, given when they sign in with the
-- organization's identity provider (ADR-0027): the console asks for the
-- provider's data scopes with the sign-in, keeps the grant encrypted, and
-- is the only one that refreshes it. Gateways ask the console for a
-- person's access token (POST /api/internal/person-token) for MCP servers
-- whose credential is the person's own account (auth_kind 'sso_person').
--
--   sso_providers.data_scopes  the scopes asked for besides signing in
--                              (Gmail, Drive...); null or empty: none
--   person_grants              one per person: the refresh token, the scopes
--                              granted, the current access token and when it
--                              expires, and the last failure
--   mcp_servers.person_scopes  the scopes a server of kind sso_person needs

BEGIN;

ALTER TABLE sso_providers ADD COLUMN IF NOT EXISTS data_scopes TEXT[];

CREATE TABLE IF NOT EXISTS person_grants (
  user_id                  UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  org_id                   UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  issuer                   TEXT NOT NULL,
  refresh_token_encrypted  TEXT NOT NULL,
  scopes                   TEXT[] NOT NULL DEFAULT '{}',
  access_token_encrypted   TEXT,
  access_expires_at        TIMESTAMPTZ,
  granted_at               TIMESTAMPTZ NOT NULL DEFAULT now(),
  refreshed_at             TIMESTAMPTZ,
  failed_at                TIMESTAMPTZ,
  failure                  TEXT
);
CREATE INDEX IF NOT EXISTS person_grants_org_idx ON person_grants (org_id);

ALTER TABLE mcp_servers ADD COLUMN IF NOT EXISTS person_scopes TEXT[];
ALTER TABLE mcp_servers DROP CONSTRAINT IF EXISTS mcp_servers_auth_kind_check;
ALTER TABLE mcp_servers ADD CONSTRAINT mcp_servers_auth_kind_check CHECK (
  auth_kind = 'header'
  OR (auth_kind = 'github_app' AND github_app_id ~ '^[0-9]{1,20}$' AND github_installation_id ~ '^[0-9]{1,20}$'
      AND secret_encrypted IS NOT NULL AND auth_header IS NULL)
  OR (auth_kind = 'google_sa' AND secret_encrypted IS NOT NULL AND auth_header IS NULL
      AND cardinality(google_scopes) > 0)
  OR (auth_kind = 'sso_person' AND secret_encrypted IS NULL AND auth_header IS NULL
      AND cardinality(person_scopes) > 0)
);

COMMIT;
