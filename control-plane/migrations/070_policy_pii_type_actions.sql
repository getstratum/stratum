-- 070_policy_pii_type_actions.sql
--
-- An action per kind of personal data (policies.pii_type_actions; not
-- pii_types, migration 010's list of kinds, which nothing reads): mail addresses
-- only logged, so a model can write to them (Gmail's tool results are full
-- of them), while ID documents or cards are blocked. Keys: email, phone,
-- credit_card, ssn, ci_uy, ip_address; values: off, log, redact, block. A
-- kind not named takes pii_action. Gateways before 1.4 ignore it and apply
-- pii_action to every kind.

BEGIN;

ALTER TABLE policies ADD COLUMN IF NOT EXISTS pii_type_actions JSONB NOT NULL DEFAULT '{}'::jsonb;

COMMIT;
