-- An email belongs to an account only once a code sent to it came back (email_verified_at). Until then any number of
-- accounts may name the same address, and none of them can sign in with it by code; the first to prove it keeps it,
-- and the others lose it in the same step (src/email-codes.ts, checkCode). Safe to run again.

SET ROLE mosaic_owner;

DROP INDEX IF EXISTS acct.accounts_email;
CREATE UNIQUE INDEX IF NOT EXISTS accounts_email_verified ON acct.accounts (lower(email)) WHERE email IS NOT NULL AND email_verified_at IS NOT NULL;
