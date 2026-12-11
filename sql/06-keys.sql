-- Keys: a program or an agent acts as an account with a key, sent as "Authorization: Bearer mk_...". Everything it
-- does shows under that account's name. Only the sha256 of a key is kept; the key itself is shown once.
-- And a setting that says whether this database holds real data, so a deploy never resets it by mistake.

SET ROLE mosaic_owner;

CREATE TABLE IF NOT EXISTS acct.keys (
  id          text PRIMARY KEY CHECK (id ~ '^k_[0-9a-hjkmnp-tv-z]{10}$'),
  account     text NOT NULL REFERENCES acct.accounts (id),
  label       text NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 60),
  token_hash  text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  created_at  timestamptz NOT NULL DEFAULT now(),
  used_at     timestamptz,
  revoked_at  timestamptz
);
CREATE INDEX IF NOT EXISTS keys_account ON acct.keys (account);

-- mode: 'preview' (example data, may be reset) or 'real' (never reset). Set by whoever runs the database.
CREATE TABLE IF NOT EXISTS acct.settings (
  name   text PRIMARY KEY CHECK (name ~ '^[a-z_]{2,40}$'),
  value  text NOT NULL
);
INSERT INTO acct.settings (name, value) VALUES ('mode', 'preview') ON CONFLICT (name) DO NOTHING;

RESET ROLE;

GRANT SELECT, INSERT, UPDATE ON acct.keys TO mosaic;
GRANT SELECT ON acct.settings TO mosaic;
