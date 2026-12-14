-- 069_connectors.sql
--
-- Connectors (ADR-0028): packages of MCP servers per provider (Google
-- Workspace...), kept current by a feed (catalog/connectors.json), read
-- once a day like the model catalog (ADR-0012).
--
--   connector_catalog       the connectors of the feed, as last applied:
--                           one row per connector, its version and its
--                           definition (validated by lib/connector-feed.js)
--   connector_catalog_state the feed's last read: where from, when, and
--                           its error
--   org_connectors          what an organization installed: the
--                           connector, the definition it approved (applied),
--                           the credential, and a version it declined
--   mcp_servers.connector_id, connector_app
--                           a server a connector manages: its URL, scopes
--                           and credential kind come from the connector
--   mcp_servers.own_description
--                           the organization wrote its description: the
--                           feed's no longer replaces it

BEGIN;

CREATE TABLE IF NOT EXISTS connector_catalog (
  id          TEXT PRIMARY KEY,
  version     INTEGER NOT NULL,
  definition  JSONB NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS connector_catalog_state (
  singleton    BOOLEAN PRIMARY KEY DEFAULT true CHECK (singleton),
  source       TEXT,
  feed_updated TEXT,
  connectors   INTEGER NOT NULL DEFAULT 0,
  checked_at   TIMESTAMPTZ,
  applied_at   TIMESTAMPTZ,
  error        TEXT
);
INSERT INTO connector_catalog_state (singleton) VALUES (true) ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS org_connectors (
  org_id           UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  connector_id     TEXT NOT NULL,
  credential       TEXT NOT NULL CHECK (credential IN ('sso_person')),
  applied          JSONB NOT NULL,
  declined_version INTEGER,
  installed_by     TEXT,
  installed_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, connector_id)
);

ALTER TABLE mcp_servers ADD COLUMN IF NOT EXISTS connector_id TEXT;
ALTER TABLE mcp_servers ADD COLUMN IF NOT EXISTS connector_app TEXT;
ALTER TABLE mcp_servers ADD COLUMN IF NOT EXISTS own_description BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE mcp_servers DROP CONSTRAINT IF EXISTS mcp_servers_connector_check;
ALTER TABLE mcp_servers ADD CONSTRAINT mcp_servers_connector_check
  CHECK ((connector_id IS NULL) = (connector_app IS NULL));
CREATE INDEX IF NOT EXISTS mcp_servers_connector ON mcp_servers (org_id, connector_id) WHERE connector_id IS NOT NULL;

COMMIT;
