-- 062_mcp_github_app.sql
--
-- An MCP server whose credential is a GitHub App (ADR-0025): the App's and
-- the installation's ids here, its private key encrypted in
-- secret_encrypted, as a header's value is. Gateways from 1.1 sign a JWT
-- with it and ask GitHub for the installation token; the console never
-- calls GitHub.
--
--   auth_kind               'header' (one header and its value, as before)
--                           or 'github_app'
--   github_app_id           the App's id
--   github_installation_id  its installation in the organization's account
--   github_api_url          GitHub Enterprise Server's API; null, github.com

BEGIN;

ALTER TABLE mcp_servers
  ADD COLUMN IF NOT EXISTS auth_kind TEXT NOT NULL DEFAULT 'header',
  ADD COLUMN IF NOT EXISTS github_app_id TEXT,
  ADD COLUMN IF NOT EXISTS github_installation_id TEXT,
  ADD COLUMN IF NOT EXISTS github_api_url TEXT;

ALTER TABLE mcp_servers DROP CONSTRAINT IF EXISTS mcp_servers_auth_kind_check;
ALTER TABLE mcp_servers ADD CONSTRAINT mcp_servers_auth_kind_check CHECK (
  auth_kind = 'header'
  OR (auth_kind = 'github_app' AND github_app_id ~ '^[0-9]{1,20}$' AND github_installation_id ~ '^[0-9]{1,20}$'
      AND secret_encrypted IS NOT NULL AND auth_header IS NULL)
);

COMMIT;
