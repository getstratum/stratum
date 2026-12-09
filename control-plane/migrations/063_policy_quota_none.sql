-- 063_policy_quota_none.sql
--
-- A policy without a monthly token quota. Until now the console could not
-- leave one empty (a new policy took 1,000,000 and a change kept the old
-- value), and a quota of 0, which its screens showed as "Sin límite", was
-- counted by the gateways as nothing allowed. From now on null (an empty
-- field, or 0) means no quota, as it always did for the gateways; the 0s
-- saved before become null, so those teams get what the console said.

BEGIN;

UPDATE policies SET monthly_token_quota = NULL WHERE monthly_token_quota = 0;

COMMIT;
