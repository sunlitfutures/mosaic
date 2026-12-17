-- Vouching, and email in place of phone numbers.
--
-- Anyone can read, and anyone can make an account. To write to proposals (propose, suggest, comment, accept,
-- withdraw and the rest) an account needs a vouch from an account that is itself vouched. The admin account is
-- vouched to begin with; every other vouch traces back to it. Vouches are kept like the canon: never changed or
-- removed. An admin account takes one back by adding a revoke, and everyone vouched only through it loses their
-- vouch with it.
--
-- Phone numbers are gone: an account has an email instead, needed to sign up, used by one account only, and never
-- shown to anyone else. This file drops the phone columns; it is still safe to run again.

SET ROLE mosaic_owner;

ALTER TABLE acct.accounts DROP COLUMN IF EXISTS phone;
ALTER TABLE acct.accounts DROP COLUMN IF EXISTS phone_verified_at;

-- One account per email, whatever its case.
CREATE UNIQUE INDEX IF NOT EXISTS accounts_email ON acct.accounts (lower(email)) WHERE email IS NOT NULL;

CREATE TABLE IF NOT EXISTS acct.vouches (
  id       bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  voucher  text NOT NULL REFERENCES acct.accounts (id),
  vouchee  text NOT NULL REFERENCES acct.accounts (id),
  at       timestamptz NOT NULL DEFAULT now(),
  CHECK (voucher <> vouchee),
  UNIQUE (voucher, vouchee)
);
CREATE INDEX IF NOT EXISTS vouches_vouchee ON acct.vouches (vouchee);
CREATE INDEX IF NOT EXISTS vouches_voucher ON acct.vouches (voucher);

-- A vouch taken back, by an admin account. The vouch itself stays.
CREATE TABLE IF NOT EXISTS acct.vouch_revokes (
  vouch    bigint PRIMARY KEY REFERENCES acct.vouches (id),
  revoker  text NOT NULL REFERENCES acct.accounts (id),
  at       timestamptz NOT NULL DEFAULT now()
);

-- Every vouched account: the admin accounts, then whoever a vouched account vouches for, by vouches not taken back.
CREATE OR REPLACE VIEW acct.vouched AS
  WITH RECURSIVE v (account) AS (
    SELECT id FROM acct.accounts WHERE admin
    UNION
    SELECT x.vouchee FROM acct.vouches x JOIN v ON x.voucher = v.account
     WHERE NOT EXISTS (SELECT 1 FROM acct.vouch_revokes r WHERE r.vouch = x.id)
  )
  SELECT account FROM v;

-- Only a vouched account vouches, and only an admin account takes a vouch back.
CREATE OR REPLACE FUNCTION acct.vouch_rules() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM acct.vouched WHERE account = NEW.voucher) THEN
    RAISE EXCEPTION 'only a vouched account vouches' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS rules ON acct.vouches;
CREATE TRIGGER rules BEFORE INSERT ON acct.vouches FOR EACH ROW EXECUTE FUNCTION acct.vouch_rules();

CREATE OR REPLACE FUNCTION acct.vouch_revoke_rules() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM acct.accounts WHERE id = NEW.revoker AND admin) THEN
    RAISE EXCEPTION 'only an admin account takes back a vouch' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS rules ON acct.vouch_revokes;
CREATE TRIGGER rules BEFORE INSERT ON acct.vouch_revokes FOR EACH ROW EXECUTE FUNCTION acct.vouch_revoke_rules();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['vouches', 'vouch_revokes'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS no_update ON acct.%I', t);
    EXECUTE format('CREATE TRIGGER no_update BEFORE UPDATE OR DELETE ON acct.%I FOR EACH ROW EXECUTE FUNCTION ds.refuse()', t);
    EXECUTE format('DROP TRIGGER IF EXISTS no_truncate ON acct.%I', t);
    EXECUTE format('CREATE TRIGGER no_truncate BEFORE TRUNCATE ON acct.%I FOR EACH STATEMENT EXECUTE FUNCTION ds.refuse()', t);
  END LOOP;
END $$;

RESET ROLE;

GRANT SELECT, INSERT ON acct.vouches, acct.vouch_revokes TO mosaic;
GRANT SELECT ON acct.vouched TO mosaic;
