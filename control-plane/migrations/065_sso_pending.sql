-- 065: people who sign in with the organization's identity provider before
-- anyone created them (lib/sso.js). With sso_providers.provision 'pending',
-- the console creates them inactive, without a team, and waiting for an
-- Owner or Admin to approve them (with a team) or reject them. Their
-- requests never reach a gateway until then: an inactive person is not
-- synced. Additive.
ALTER TABLE sso_providers ADD COLUMN IF NOT EXISTS provision TEXT NOT NULL DEFAULT 'none';
ALTER TABLE sso_providers DROP CONSTRAINT IF EXISTS sso_providers_provision_check;
ALTER TABLE sso_providers ADD CONSTRAINT sso_providers_provision_check CHECK (provision IN ('none', 'pending'));

-- approval: NULL for everyone approved or created by hand; 'pending' or
-- 'rejected' for someone the provider brought.
ALTER TABLE users ADD COLUMN IF NOT EXISTS approval TEXT;
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_approval_check;
ALTER TABLE users ADD CONSTRAINT users_approval_check CHECK (approval IS NULL OR approval IN ('pending', 'rejected'));
ALTER TABLE users ADD COLUMN IF NOT EXISTS approval_reason TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS approval_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS users_approval_idx ON users (org_id, approval_at) WHERE approval IS NOT NULL;
