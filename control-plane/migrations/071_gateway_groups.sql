-- 071_gateway_groups.sql
--
-- Gateway groups (ADR-0030): which gateways hold which agents, and with
-- which providers, MCP servers and guardrails.
--
-- - gateway_groups: an organization's groups besides "General", which is
--   not a row: NULL in a column that names a group, and the nil UUID
--   (00000000-0000-0000-0000-000000000000) in a list of groups.
-- - data_plane_instances.gateway_group_id: the gateway's group.
--   resync_version: when the gateway changed group, a version above what
--   it had; a sync that starts below it is built from scratch (every row,
--   out of scope as revocations), so it drops the old group's keys.
-- - agents.gateway_group_id: the agent's group; its key goes only there.
-- - provider_configs, mcp_servers, guardrails .gateway_groups: where each
--   is available; NULL = every group. Several configs of one provider may
--   exist, as long as no group has two enabled ones (the console checks
--   it): the unique index of migration 013 goes.
--
-- Idempotent.

BEGIN;

CREATE TABLE IF NOT EXISTS gateway_groups (
  id          UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      UUID        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name        TEXT        NOT NULL,
  description TEXT        NOT NULL DEFAULT '',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by  TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_gateway_groups_org_name ON gateway_groups (org_id, lower(name));

ALTER TABLE data_plane_instances ADD COLUMN IF NOT EXISTS gateway_group_id UUID REFERENCES gateway_groups(id);
ALTER TABLE data_plane_instances ADD COLUMN IF NOT EXISTS resync_version   BIGINT NOT NULL DEFAULT 0;
ALTER TABLE agents               ADD COLUMN IF NOT EXISTS gateway_group_id UUID REFERENCES gateway_groups(id);
ALTER TABLE provider_configs     ADD COLUMN IF NOT EXISTS gateway_groups   UUID[];
ALTER TABLE mcp_servers          ADD COLUMN IF NOT EXISTS gateway_groups   UUID[];
ALTER TABLE guardrails           ADD COLUMN IF NOT EXISTS gateway_groups   UUID[];
CREATE INDEX IF NOT EXISTS idx_agents_gateway_group ON agents (org_id, gateway_group_id) WHERE gateway_group_id IS NOT NULL;

DROP INDEX IF EXISTS idx_provider_configs_org_provider;

-- An agent that changes group (or team, while in a group other than
-- General) brings its key to the deltas of both groups (the version moves)
-- and its team's policy too: a group receives the policies of its agents'
-- teams. One that delegates also brings the people directory, which a
-- group receives only while one of its agents delegates.
CREATE OR REPLACE FUNCTION stratum_bump_agent_key_version()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.api_key_hash     IS DISTINCT FROM OLD.api_key_hash     OR
     NEW.team_id          IS DISTINCT FROM OLD.team_id          OR
     NEW.is_active        IS DISTINCT FROM OLD.is_active        OR
     NEW.default_provider IS DISTINCT FROM OLD.default_provider OR
     NEW.default_model    IS DISTINCT FROM OLD.default_model    OR
     NEW.delegates        IS DISTINCT FROM OLD.delegates        OR
     NEW.gateway_group_id IS DISTINCT FROM OLD.gateway_group_id
  THEN
    NEW.key_version := nextval('stratum_version_seq');
    IF OLD.api_key_hash IS NOT NULL AND NEW.api_key_hash IS NULL THEN
      NEW.key_revoked_at := now();
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION stratum_agent_group_scope()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  old_group UUID;
  old_team  UUID;
  old_deleg BOOLEAN := false;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    old_group := OLD.gateway_group_id; old_team := OLD.team_id; old_deleg := OLD.delegates;
  END IF;
  IF NEW.gateway_group_id IS DISTINCT FROM old_group OR
     (NEW.team_id IS DISTINCT FROM old_team AND (NEW.gateway_group_id IS NOT NULL OR old_group IS NOT NULL))
  THEN
    UPDATE teams SET policy_version = nextval('stratum_version_seq')
     WHERE id IN (NEW.team_id, old_team);
  END IF;
  IF (NEW.gateway_group_id IS DISTINCT FROM old_group OR NEW.delegates IS DISTINCT FROM old_deleg)
     AND ((NEW.delegates AND NEW.gateway_group_id IS NOT NULL) OR (old_deleg AND old_group IS NOT NULL))
  THEN
    UPDATE users SET key_version = nextval('stratum_version_seq') WHERE org_id = NEW.org_id;
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_agents_group_scope ON agents;
CREATE TRIGGER trg_agents_group_scope
  AFTER INSERT OR UPDATE ON agents
  FOR EACH ROW EXECUTE FUNCTION stratum_agent_group_scope();

-- A gateway that changed group: its next sync is built from scratch.
CREATE OR REPLACE FUNCTION stratum_sync_version(p_org UUID)
RETURNS BIGINT LANGUAGE sql STABLE AS $$
  SELECT GREATEST(
    COALESCE((SELECT MAX(version)        FROM policies                WHERE org_id = p_org), 0),
    COALESCE((SELECT MAX(policy_version) FROM teams                   WHERE org_id = p_org), 0),
    COALESCE((SELECT MAX(key_version)    FROM users                   WHERE org_id = p_org), 0),
    COALESCE((SELECT MAX(key_version)    FROM agents                  WHERE org_id = p_org), 0),
    COALESCE((SELECT MAX(version)        FROM provider_configs        WHERE org_id = p_org), 0),
    COALESCE((SELECT MAX(version)        FROM stratum_sync_tombstones WHERE org_id = p_org), 0),
    COALESCE((SELECT MAX(resync_version) FROM data_plane_instances    WHERE org_id = p_org), 0)
  )
$$;

COMMIT;
