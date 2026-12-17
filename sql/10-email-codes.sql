-- Emailed codes: six digits sent to an account's email, to prove the address (after signing up, or to change it) or
-- to sign in without a password.
--
-- An account with an email that isn't verified yet can read and sign in, but can't be vouched for, so it can't write
-- to proposals. Accounts vouched before this file keep their vouch and keep writing; their page asks them to verify.
-- An account with no email (the admin account, accounts made by scripts) has nothing to verify.
--
-- A new email waits in email_new until its code comes back; until then the old one stays. A code is kept only as a
-- scrypt hash, works for 15 minutes, and dies after 5 wrong tries. Like sessions, a code changes as it goes (tried,
-- then used), so this table is not append-only. This file is safe to run again.

SET ROLE mosaic_owner;

-- When the email was proven by a code sent to it. Null: not yet.
ALTER TABLE acct.accounts ADD COLUMN IF NOT EXISTS email_verified_at timestamptz;
-- A new email waiting for its code. The email above stays until this one is verified.
ALTER TABLE acct.accounts ADD COLUMN IF NOT EXISTS email_new text CHECK (email_new IS NULL OR (length(email_new) <= 254 AND email_new ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'));

CREATE TABLE IF NOT EXISTS acct.email_codes (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account     text NOT NULL REFERENCES acct.accounts (id),
  -- verify: proves the email it was sent to. signin: signs in to the account.
  purpose     text NOT NULL CHECK (purpose IN ('verify', 'signin')),
  -- The address it was sent to: a code for an address the account no longer has or wants does nothing.
  email       text NOT NULL,
  code_hash   text NOT NULL CHECK (code_hash ~ '^scrypt\$'),
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  tries       integer NOT NULL DEFAULT 0 CHECK (tries BETWEEN 0 AND 5),
  used_at     timestamptz
);
CREATE INDEX IF NOT EXISTS email_codes_account ON acct.email_codes (account, created_at);

-- Only an account with a verified email (or none at all) is vouched for.
CREATE OR REPLACE FUNCTION acct.vouch_rules() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM acct.vouched WHERE account = NEW.voucher) THEN
    RAISE EXCEPTION 'only a vouched account vouches' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM acct.accounts WHERE id = NEW.vouchee AND email IS NOT NULL AND email_verified_at IS NULL) THEN
    RAISE EXCEPTION 'only an account with a verified email is vouched for' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

RESET ROLE;

-- DELETE: a code whose email could not be sent is taken back, so it doesn't count against the limits.
GRANT SELECT, INSERT, UPDATE, DELETE ON acct.email_codes TO mosaic;
