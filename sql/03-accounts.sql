-- Accounts and sign-in, for the preview: a username, the real name shown with everything the account does,
-- and a password (stored only as a scrypt hash). Unlike the canon, accounts and sessions change: a session ends,
-- a name is corrected. Emailed sign-in codes replace passwords when accounts are built for real (stage 5).

CREATE SCHEMA IF NOT EXISTS acct AUTHORIZATION mosaic_owner;

SET ROLE mosaic_owner;

CREATE TABLE IF NOT EXISTS acct.accounts (
  id          text PRIMARY KEY CHECK (id ~ '^u_[0-9a-hjkmnp-tv-z]{10}$'),
  username    text NOT NULL UNIQUE CHECK (username ~ '^[a-z0-9_]{2,30}$'),
  name        text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 100),
  pass        text NOT NULL,
  admin       boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- A signed-in browser. Only the sha256 of the token is kept.
CREATE TABLE IF NOT EXISTS acct.sessions (
  token_hash  text PRIMARY KEY CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  account     text NOT NULL REFERENCES acct.accounts (id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  seen_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sessions_account ON acct.sessions (account);

RESET ROLE;

GRANT USAGE ON SCHEMA acct TO mosaic;
GRANT SELECT, INSERT, UPDATE ON acct.accounts TO mosaic;
GRANT SELECT, INSERT, UPDATE, DELETE ON acct.sessions TO mosaic;
