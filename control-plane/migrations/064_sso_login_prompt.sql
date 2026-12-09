-- 064: a sign-in sent back to the identity provider to sign in again
-- (lib/sso.js). When the provider answers for someone other than the email
-- the person typed (its own session from an earlier person, on a shared
-- browser), the console asks the provider again with prompt=login
-- (select_account with Google); this column says it already did, so the
-- second answer stands. Additive.
ALTER TABLE sso_logins ADD COLUMN IF NOT EXISTS prompt TEXT;
