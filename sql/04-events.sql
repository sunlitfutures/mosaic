-- Everything that happens, kept so later features (profiles, credit, use counts) can be built from real history.
-- The canon and proposals already keep every write forever; this log adds the rest: reads, sign-ins, refused
-- attempts, and which app asked. It is append-only like the canon.
--
-- Privacy: a write names the account that made it. A read never does: it carries only a reader id, a hash that
-- changes every day, so distinct readers can be counted without a record of what any one person looked at. No IP
-- address or password is ever stored.

CREATE SCHEMA IF NOT EXISTS ev AUTHORIZATION mosaic_owner;

SET ROLE mosaic_owner;

CREATE TABLE IF NOT EXISTS ev.events (
  id       bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at       timestamptz NOT NULL DEFAULT now(),
  kind     text NOT NULL CHECK (kind ~ '^[a-z_]{2,40}$'),
  account  text CHECK (account IS NULL OR account ~ '^u_[0-9a-hjkmnp-tv-z]{10}$'),
  reader   text CHECK (reader IS NULL OR reader ~ '^[0-9a-f]{16}$'),
  client   text CHECK (client IS NULL OR length(client) <= 100),
  path     text CHECK (path IS NULL OR length(path) <= 300),
  target   text CHECK (target IS NULL OR length(target) <= 100),
  ids      text[] CHECK (ids IS NULL OR cardinality(ids) <= 1000),
  status   integer,
  ms       integer,
  detail   jsonb,
  CHECK (account IS NULL OR reader IS NULL)
);
CREATE INDEX IF NOT EXISTS events_kind_at ON ev.events (kind, at);
CREATE INDEX IF NOT EXISTS events_account ON ev.events (account, at) WHERE account IS NOT NULL;
CREATE INDEX IF NOT EXISTS events_ids ON ev.events USING gin (ids) WHERE ids IS NOT NULL;

DROP TRIGGER IF EXISTS no_update ON ev.events;
CREATE TRIGGER no_update BEFORE UPDATE OR DELETE ON ev.events FOR EACH ROW EXECUTE FUNCTION ds.refuse();
DROP TRIGGER IF EXISTS no_truncate ON ev.events;
CREATE TRIGGER no_truncate BEFORE TRUNCATE ON ev.events FOR EACH STATEMENT EXECUTE FUNCTION ds.refuse();

RESET ROLE;

GRANT USAGE ON SCHEMA ev TO mosaic;
GRANT SELECT, INSERT ON ev.events TO mosaic;
