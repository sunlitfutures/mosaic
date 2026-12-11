-- Profiles: people register with their first and last name, a profile photo and a phone number to verify.
-- An email can be added later. The phone number and email are private: only the account itself sees them.

SET ROLE mosaic_owner;

ALTER TABLE acct.accounts ADD COLUMN IF NOT EXISTS first_name text CHECK (first_name IS NULL OR length(btrim(first_name)) BETWEEN 1 AND 60);
ALTER TABLE acct.accounts ADD COLUMN IF NOT EXISTS last_name text CHECK (last_name IS NULL OR length(btrim(last_name)) BETWEEN 1 AND 60);
ALTER TABLE acct.accounts ADD COLUMN IF NOT EXISTS email text CHECK (email IS NULL OR (length(email) <= 254 AND email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'));
ALTER TABLE acct.accounts ADD COLUMN IF NOT EXISTS phone text CHECK (phone IS NULL OR phone ~ '^\+[1-9][0-9]{7,14}$');
ALTER TABLE acct.accounts ADD COLUMN IF NOT EXISTS phone_verified_at timestamptz;

-- One photo per account, small (the page shrinks it to 256 by 256 before sending).
CREATE TABLE IF NOT EXISTS acct.photos (
  account  text PRIMARY KEY REFERENCES acct.accounts (id),
  mime     text NOT NULL CHECK (mime IN ('image/jpeg', 'image/png', 'image/webp')),
  bytes    bytea NOT NULL CHECK (octet_length(bytes) BETWEEN 100 AND 524288),
  at       timestamptz NOT NULL DEFAULT now()
);

RESET ROLE;

GRANT SELECT, INSERT, UPDATE ON acct.photos TO mosaic;
