-- ============================================================
--  Migration 073 — which rules decided each request
-- ============================================================
--
-- From 1.4 gateways report, with each request, what decided it: the
-- team's policy and its version, the version of the configuration they
-- had (the sync's current_version) and the version each decision service
-- said its rules had (ADR-0014). A request can then be traced to its
-- rules months later, after the policy changed.
--
-- policy_versions keeps every version of every policy, as it was: the
-- trigger writes one row on each insert and update (an update always takes
-- a new version, migration 012). Requests shows a request's policy as it
-- was and what changed since. Rows stay when the policy is deleted, so an
-- old request still has its rules; they go with the organization.
--
-- Additive. Existing policies get their current version as the first row.

BEGIN;

ALTER TABLE request_logs ADD COLUMN IF NOT EXISTS policy_id         UUID;
ALTER TABLE request_logs ADD COLUMN IF NOT EXISTS policy_version    BIGINT;
ALTER TABLE request_logs ADD COLUMN IF NOT EXISTS config_version    BIGINT;
ALTER TABLE request_logs ADD COLUMN IF NOT EXISTS decision_versions TEXT[];

CREATE TABLE IF NOT EXISTS policy_versions (
  org_id     UUID        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  policy_id  UUID        NOT NULL,
  version    BIGINT      NOT NULL,
  at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- The policy's rules as they were: every column but its identity and
  -- bookkeeping (id, org_id, version, created_at, updated_at).
  content    JSONB       NOT NULL,
  PRIMARY KEY (policy_id, version)
);
CREATE INDEX IF NOT EXISTS policy_versions_org ON policy_versions (org_id, policy_id, version DESC);

CREATE OR REPLACE FUNCTION stratum_keep_policy_version()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO policy_versions (org_id, policy_id, version, at, content)
  VALUES (NEW.org_id, NEW.id, NEW.version, COALESCE(NEW.updated_at, now()),
          to_jsonb(NEW) - 'id' - 'org_id' - 'version' - 'created_at' - 'updated_at')
  ON CONFLICT (policy_id, version) DO NOTHING;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_policies_keep_version ON policies;
CREATE TRIGGER trg_policies_keep_version
  AFTER INSERT OR UPDATE ON policies
  FOR EACH ROW EXECUTE FUNCTION stratum_keep_policy_version();

INSERT INTO policy_versions (org_id, policy_id, version, at, content)
SELECT org_id, id, version, updated_at,
       to_jsonb(p) - 'id' - 'org_id' - 'version' - 'created_at' - 'updated_at'
  FROM policies p
ON CONFLICT (policy_id, version) DO NOTHING;

COMMIT;
