-- ============================================================
--  Migration 074 — what a provider promises about the data
-- ============================================================
--
-- What an organization's agreement with a provider promises about its
-- data, as the organization says it (Stratum cannot verify a contract):
--
--   provider_configs.zdr          the provider keeps nothing (zero data
--                                 retention), also not for abuse monitoring;
--   provider_configs.no_training  the provider does not train on it;
--   provider_configs.data_terms_note  what backs it: a contract, a date, a
--                                 link (shown in the console, never synced).
--
-- And the policy rules that hold a team to them: policies.require_zdr and
-- policies.require_no_training. Gateways from 1.4 refuse a provider without
-- the mark (403 provider_not_zdr / provider_may_train) and a route skips it;
-- older gateways ignore both, so redeploy them before turning a rule on.
--
-- Additive: every provider starts unmarked, every policy without the rules.

BEGIN;

ALTER TABLE provider_configs ADD COLUMN IF NOT EXISTS zdr                   BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE provider_configs ADD COLUMN IF NOT EXISTS no_training           BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE provider_configs ADD COLUMN IF NOT EXISTS data_terms_note       TEXT;
ALTER TABLE provider_configs ADD COLUMN IF NOT EXISTS data_terms_updated_by TEXT;
ALTER TABLE provider_configs ADD COLUMN IF NOT EXISTS data_terms_updated_at TIMESTAMPTZ;

ALTER TABLE policies ADD COLUMN IF NOT EXISTS require_zdr         BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE policies ADD COLUMN IF NOT EXISTS require_no_training BOOLEAN NOT NULL DEFAULT false;

COMMIT;
