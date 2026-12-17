-- Stamps (README.md, "Stamps"): every commit is signed by Mosaic's own key, an Ed25519 signature over the commit's
-- hash, which already covers the whole history before it. Anyone can check a stamp with the public key alone.
--
-- The signing key is never here: the server holds it (MOSAIC_STAMP_KEY) and adds a stamp in the same transaction as
-- the commit. Commits made before stamps existed are stamped once when the server first starts with a key, and say
-- so (backfilled). Like the canon, keys and stamps are only ever added.

SET ROLE mosaic_owner;

-- Every key Mosaic has stamped with, in order: a new key is added when the server starts with one it hasn't used.
-- id is the sha256 of the raw 32-byte public key, in hex; public_key is those 32 bytes in base64.
CREATE TABLE IF NOT EXISTS ds.stamp_keys (
  id          text PRIMARY KEY CHECK (id ~ '^[0-9a-f]{64}$'),
  public_key  text NOT NULL UNIQUE CHECK (public_key ~ '^[A-Za-z0-9+/]{43}=$'),
  added_at    timestamptz NOT NULL DEFAULT now()
);

-- One stamp per commit: the signature (base64, 64 bytes) over the canonical JSON
-- {"hash":"<commit hash>","seq":<seq>,"what":"mosaic.commit"}, by the key named.
CREATE TABLE IF NOT EXISTS ds.commit_stamps (
  seq         bigint PRIMARY KEY REFERENCES ds.commits (seq),
  key         text NOT NULL REFERENCES ds.stamp_keys (id),
  sig         text NOT NULL CHECK (sig ~ '^[A-Za-z0-9+/]{86}==$'),
  at          timestamptz NOT NULL DEFAULT now(),
  backfilled  boolean NOT NULL DEFAULT false
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['stamp_keys', 'commit_stamps'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS no_update ON ds.%I', t);
    EXECUTE format('CREATE TRIGGER no_update BEFORE UPDATE OR DELETE ON ds.%I FOR EACH ROW EXECUTE FUNCTION ds.refuse()', t);
    EXECUTE format('DROP TRIGGER IF EXISTS no_truncate ON ds.%I', t);
    EXECUTE format('CREATE TRIGGER no_truncate BEFORE TRUNCATE ON ds.%I FOR EACH STATEMENT EXECUTE FUNCTION ds.refuse()', t);
  END LOOP;
END $$;

RESET ROLE;

GRANT SELECT, INSERT ON ds.stamp_keys, ds.commit_stamps TO mosaic;
