-- Person stamps (README.md, "Person stamps"): a person signs their own revisions and merges with an Ed25519 key that
-- only they hold. Mosaic keeps the public key and each signature, never a private key. A stamp signs a short
-- canonical JSON statement of hashes (src/person-stamps.ts), so it holds nothing a redaction could need to hide.
--
-- Keys are added and revoked, never removed: a revoked key's earlier stamps still check. Stamps are only ever added.

SET ROLE mosaic_owner;

-- An account's stamp keys. id is the sha256 of the raw 32-byte public key, in hex; public_key is those 32 bytes in
-- base64. A key belongs to one account for good.
CREATE TABLE IF NOT EXISTS acct.stamp_keys (
  id          text PRIMARY KEY CHECK (id ~ '^[0-9a-f]{64}$'),
  account     text NOT NULL REFERENCES acct.accounts (id),
  public_key  text NOT NULL UNIQUE CHECK (public_key ~ '^[A-Za-z0-9+/]{43}=$'),
  label       text NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 60),
  added_at    timestamptz NOT NULL DEFAULT now(),
  revoked_at  timestamptz
);
CREATE INDEX IF NOT EXISTS stamp_keys_account ON acct.stamp_keys (account);

-- One stamp per revision and kind: 'revision' is its author's stamp on what it says, 'merge' the merger's stamp on
-- merging it. statement is the exact text signed; sig the signature (base64, 64 bytes) by the key named.
CREATE TABLE IF NOT EXISTS ds.person_stamps (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  proposal   bigint NOT NULL,
  rev        int NOT NULL,
  kind       text NOT NULL CHECK (kind IN ('revision', 'merge')),
  person     text NOT NULL,
  name       text NOT NULL,
  key        text NOT NULL REFERENCES acct.stamp_keys (id),
  statement  text NOT NULL,
  sig        text NOT NULL CHECK (sig ~ '^[A-Za-z0-9+/]{86}==$'),
  at         timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (proposal, rev) REFERENCES ds.revisions (proposal, rev),
  UNIQUE (proposal, rev, kind)
);

-- A key is never deleted, and only its revoked_at changes (the column grant below), once.
CREATE OR REPLACE FUNCTION acct.stamp_key_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.revoked_at IS NOT NULL OR (NEW.id, NEW.account, NEW.public_key, NEW.label, NEW.added_at) IS DISTINCT FROM (OLD.id, OLD.account, OLD.public_key, OLD.label, OLD.added_at) THEN
    RAISE EXCEPTION 'a stamp key is only ever revoked, once' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS only_revoke ON acct.stamp_keys;
CREATE TRIGGER only_revoke BEFORE UPDATE ON acct.stamp_keys FOR EACH ROW EXECUTE FUNCTION acct.stamp_key_change();
DROP TRIGGER IF EXISTS no_delete ON acct.stamp_keys;
CREATE TRIGGER no_delete BEFORE DELETE ON acct.stamp_keys FOR EACH ROW EXECUTE FUNCTION ds.refuse();
DROP TRIGGER IF EXISTS no_truncate ON acct.stamp_keys;
CREATE TRIGGER no_truncate BEFORE TRUNCATE ON acct.stamp_keys FOR EACH STATEMENT EXECUTE FUNCTION ds.refuse();

DROP TRIGGER IF EXISTS no_update ON ds.person_stamps;
CREATE TRIGGER no_update BEFORE UPDATE OR DELETE ON ds.person_stamps FOR EACH ROW EXECUTE FUNCTION ds.refuse();
DROP TRIGGER IF EXISTS no_truncate ON ds.person_stamps;
CREATE TRIGGER no_truncate BEFORE TRUNCATE ON ds.person_stamps FOR EACH STATEMENT EXECUTE FUNCTION ds.refuse();

RESET ROLE;

GRANT SELECT, INSERT ON acct.stamp_keys TO mosaic;
GRANT UPDATE (revoked_at) ON acct.stamp_keys TO mosaic;
GRANT SELECT, INSERT ON ds.person_stamps TO mosaic;
