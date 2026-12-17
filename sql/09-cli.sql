-- Signing in a command line, like `gh auth login`: `mosaic login` asks for a code, the person opens a link, signs in
-- to Mosaic and approves it, and the command line gets a key for that account. Like sessions, a request changes as
-- it goes (approved or denied, then used once), so this table is not append-only. Only the sha256 of the token the
-- command line polls with is kept, and the key is made only when the command line collects it, so no key is ever
-- stored here.

SET ROLE mosaic_owner;

CREATE TABLE IF NOT EXISTS acct.cli_logins (
  code        text PRIMARY KEY CHECK (code ~ '^[B-DF-HJ-NP-TV-XZ]{4}-[B-DF-HJ-NP-TV-XZ]{4}$'),
  poll_hash   text NOT NULL UNIQUE CHECK (poll_hash ~ '^[0-9a-f]{64}$'),
  client      text NOT NULL CHECK (length(btrim(client)) BETWEEN 1 AND 60),
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  -- Who approved or denied it, and when. approved is null until then.
  account     text REFERENCES acct.accounts (id),
  approved    boolean,
  decided_at  timestamptz,
  -- The key made when the command line collected it; a request is used once.
  key_id      text REFERENCES acct.keys (id),
  used_at     timestamptz,
  CHECK ((approved IS NULL) = (decided_at IS NULL) AND (approved IS NULL) = (account IS NULL)),
  CHECK (used_at IS NULL OR approved)
);
CREATE INDEX IF NOT EXISTS cli_logins_created ON acct.cli_logins (created_at);

RESET ROLE;

GRANT SELECT, INSERT, UPDATE ON acct.cli_logins TO mosaic;
