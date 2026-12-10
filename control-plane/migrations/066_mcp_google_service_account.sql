-- 066_mcp_google_service_account.sql
--
-- An MCP server whose credential is a Google service account with
-- domain-wide delegation (ADR-0026): Google Workspace's MCP servers (Gmail,
-- Drive, Calendar...) for each person, as that person. The account's JSON
-- key goes encrypted in secret_encrypted, as a header's value does. Gateways
-- from 1.3 sign a JWT for the person of each request and ask Google for
-- their access token; the console never calls Google.
--
--   auth_kind            also 'google_sa'
--   google_scopes        the scopes the Workspace administrator delegated
--   google_subject       the mailbox an agent alone acts as; null, none
--   google_client_email  the service account (from its key; not secret)
--   google_client_id     its client ID, the one to authorize in the
--                        Google Admin console (from its key; not secret)
--
-- users.sso_verified_at: when the organization's identity provider first
-- vouched for the person's email (lib/sso.js). Gateways get a person's
-- email only then, only with SSO enforced for their domain, and only while
-- the organization has such a server (lib/sync.js).

BEGIN;

ALTER TABLE mcp_servers
  ADD COLUMN IF NOT EXISTS google_scopes TEXT[],
  ADD COLUMN IF NOT EXISTS google_subject TEXT,
  ADD COLUMN IF NOT EXISTS google_client_email TEXT,
  ADD COLUMN IF NOT EXISTS google_client_id TEXT;

ALTER TABLE mcp_servers DROP CONSTRAINT IF EXISTS mcp_servers_auth_kind_check;
ALTER TABLE mcp_servers ADD CONSTRAINT mcp_servers_auth_kind_check CHECK (
  auth_kind = 'header'
  OR (auth_kind = 'github_app' AND github_app_id ~ '^[0-9]{1,20}$' AND github_installation_id ~ '^[0-9]{1,20}$'
      AND secret_encrypted IS NOT NULL AND auth_header IS NULL)
  OR (auth_kind = 'google_sa' AND secret_encrypted IS NOT NULL AND auth_header IS NULL
      AND cardinality(google_scopes) > 0)
);

ALTER TABLE users ADD COLUMN IF NOT EXISTS sso_verified_at TIMESTAMPTZ;

-- Whoever already signed in with SSO, as the audit log recorded it.
UPDATE users u SET sso_verified_at = l.first
  FROM (SELECT org_id, lower(actor_label) AS email, min(at) AS first
          FROM audit_log
         WHERE action IN ('session.login', 'app.login') AND result = 'ok' AND details->>'method' = 'sso'
         GROUP BY 1, 2) l
 WHERE u.sso_verified_at IS NULL AND u.org_id = l.org_id AND lower(u.email) = l.email;

COMMIT;
