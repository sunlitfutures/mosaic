-- The record: tables, rows and their versions (README.md, "How the record works").
--
-- Nothing here is ever changed or removed. Every table takes new rows only: an edit to a row is a new version
-- of it, and a delete is a version marked deleted. The tables belong to mosaic_owner, a role nobody signs in
-- as; the app signs in as mosaic, which may read and add rows and nothing else. Triggers refuse updates,
-- deletes and truncates even to an owner or a superuser who forgets.
--
-- Run as a superuser in the Mosaic database. Safe to run again: it never drops anything.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mosaic_owner') THEN CREATE ROLE mosaic_owner NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mosaic') THEN CREATE ROLE mosaic LOGIN; END IF;
END $$;

DO $$ BEGIN EXECUTE format('REVOKE ALL ON DATABASE %I FROM PUBLIC', current_database()); END $$;
DO $$ BEGIN EXECUTE format('GRANT CONNECT, TEMPORARY ON DATABASE %I TO mosaic', current_database()); END $$;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;

CREATE SCHEMA IF NOT EXISTS ds AUTHORIZATION mosaic_owner;
GRANT USAGE ON SCHEMA ds TO mosaic;

SET ROLE mosaic_owner;

-- Values, kept by the sha256 of their exact text (canonical JSON, src/canon.ts). The same value written twice
-- is stored once.
CREATE TABLE IF NOT EXISTS ds.blobs (
  hash        text PRIMARY KEY CHECK (hash ~ '^[0-9a-f]{64}$'),
  text        text NOT NULL,
  bytes       integer NOT NULL CHECK (bytes >= 0),
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- Commits: one row per change, in order. A commit says who made it, when and why, and names every row it adds.
-- header is the exact text its hash covers (canonical JSON); the columns beside it repeat its parts for
-- reading, and are checked against it. Each commit names the hash of the one before it, so the history is a
-- chain: change an old commit and every hash after it stops matching.
CREATE TABLE IF NOT EXISTS ds.commits (
  seq       bigint PRIMARY KEY CHECK (seq >= 1),
  hash      text NOT NULL UNIQUE CHECK (hash ~ '^[0-9a-f]{64}$'),
  parent    text UNIQUE REFERENCES ds.commits (hash),
  header    text NOT NULL,
  header_j  jsonb GENERATED ALWAYS AS (header::jsonb) STORED,
  at        timestamptz NOT NULL,
  person    text NOT NULL CHECK (length(person) BETWEEN 1 AND 100),
  name      text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
  kind      text NOT NULL CHECK (kind IN ('change', 'schema')),
  message   text NOT NULL CHECK (length(btrim(message)) BETWEEN 1 AND 4000)
);
CREATE UNIQUE INDEX IF NOT EXISTS commits_one_root ON ds.commits ((true)) WHERE parent IS NULL;

-- Tables (called types in the code): every change to a table's shape is a new version of it. spec is
-- canonical JSON: its name, what it means, and its columns, each with what it means (src/schema.ts).
CREATE TABLE IF NOT EXISTS ds.type_versions (
  type        text NOT NULL CHECK (type ~ '^t_[0-9a-hjkmnp-tv-z]{10}$'),
  version     integer NOT NULL CHECK (version >= 1),
  commit_seq  bigint NOT NULL REFERENCES ds.commits (seq),
  spec        text NOT NULL,
  spec_hash   text NOT NULL CHECK (spec_hash ~ '^[0-9a-f]{64}$'),
  PRIMARY KEY (type, version)
);

-- Rows: every change is a whole new version, mapping each column's id to its value's hash. A delete is a
-- version too, with no values.
CREATE TABLE IF NOT EXISTS ds.versions (
  record        text NOT NULL CHECK (record ~ '^[0-9a-hjkmnp-tv-z]{10}$'),
  version       integer NOT NULL CHECK (version >= 1),
  commit_seq    bigint NOT NULL REFERENCES ds.commits (seq),
  type          text NOT NULL,
  type_version  integer NOT NULL,
  op            text NOT NULL CHECK (op IN ('put', 'delete')),
  fields_text   text NOT NULL,
  data_hash     text NOT NULL CHECK (data_hash ~ '^[0-9a-f]{64}$'),
  PRIMARY KEY (record, version),
  FOREIGN KEY (type, type_version) REFERENCES ds.type_versions (type, version)
);
CREATE INDEX IF NOT EXISTS versions_commit ON ds.versions (commit_seq);
CREATE INDEX IF NOT EXISTS versions_type ON ds.versions (type, record, version DESC);

-- ---- Nothing is ever changed or removed -------------------------------------------------------------------

CREATE OR REPLACE FUNCTION ds.refuse() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'the record is append-only: % on % is refused', TG_OP, TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
END $$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['blobs', 'commits', 'type_versions', 'versions'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS no_update ON ds.%I', t);
    EXECUTE format('CREATE TRIGGER no_update BEFORE UPDATE OR DELETE ON ds.%I FOR EACH ROW EXECUTE FUNCTION ds.refuse()', t);
    EXECUTE format('DROP TRIGGER IF EXISTS no_truncate ON ds.%I', t);
    EXECUTE format('CREATE TRIGGER no_truncate BEFORE TRUNCATE ON ds.%I FOR EACH STATEMENT EXECUTE FUNCTION ds.refuse()', t);
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION ds.sha(t text) RETURNS text LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT encode(sha256(convert_to(t, 'UTF8')), 'hex')
$$;

CREATE OR REPLACE FUNCTION ds.blob_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF ds.sha(NEW.text) <> NEW.hash THEN
    RAISE EXCEPTION 'a value''s hash must be the sha256 of its text' USING ERRCODE = 'check_violation';
  END IF;
  NEW.bytes := octet_length(NEW.text);
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS checked ON ds.blobs;
CREATE TRIGGER checked BEFORE INSERT ON ds.blobs FOR EACH ROW EXECUTE FUNCTION ds.blob_insert();

-- ---- The chain ---------------------------------------------------------------------------------------------

-- A commit goes on the head, one at a time: seq is the next number, parent is the head's hash, the hash is the
-- sha256 of the header, and the header says the same as the columns.
CREATE OR REPLACE FUNCTION ds.commit_insert() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  head ds.commits%ROWTYPE;
  h jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock(7316101);
  SELECT * INTO head FROM ds.commits ORDER BY seq DESC LIMIT 1;
  IF NEW.seq <> COALESCE(head.seq, 0) + 1 THEN
    RAISE EXCEPTION 'commit % is not next on the chain (head is %)', NEW.seq, COALESCE(head.seq, 0) USING ERRCODE = 'serialization_failure';
  END IF;
  IF NEW.parent IS DISTINCT FROM head.hash THEN
    RAISE EXCEPTION 'commit % does not follow the head', NEW.seq USING ERRCODE = 'serialization_failure';
  END IF;
  IF ds.sha(NEW.header) <> NEW.hash THEN
    RAISE EXCEPTION 'a commit''s hash must be the sha256 of its header' USING ERRCODE = 'check_violation';
  END IF;
  h := NEW.header::jsonb;
  IF (h->>'v') IS DISTINCT FROM '1'
     OR (h->>'seq')::bigint IS DISTINCT FROM NEW.seq
     OR (h->>'parent') IS DISTINCT FROM NEW.parent
     OR (h->>'at')::timestamptz IS DISTINCT FROM NEW.at
     OR (h->>'kind') IS DISTINCT FROM NEW.kind
     OR (h->>'message') IS DISTINCT FROM NEW.message
     OR (h->'author'->>'person') IS DISTINCT FROM NEW.person
     OR (h->'author'->>'name') IS DISTINCT FROM NEW.name THEN
    RAISE EXCEPTION 'a commit''s columns must match its header' USING ERRCODE = 'check_violation';
  END IF;
  IF head.seq IS NOT NULL AND NEW.at < head.at THEN
    RAISE EXCEPTION 'a commit cannot be older than the one before it' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.at > now() + interval '2 minutes' OR NEW.at < now() - interval '10 minutes' THEN
    RAISE EXCEPTION 'a commit''s time must be now' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS on_chain ON ds.commits;
CREATE TRIGGER on_chain BEFORE INSERT ON ds.commits FOR EACH ROW EXECUTE FUNCTION ds.commit_insert();

-- Every row a commit adds goes in with that commit, while it is the newest, and is named in its header.
CREATE OR REPLACE FUNCTION ds.part_insert() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  head bigint;
  h jsonb;
  part jsonb;
  key text;
BEGIN
  SELECT max(seq) INTO head FROM ds.commits;
  IF NEW.commit_seq IS DISTINCT FROM head THEN
    RAISE EXCEPTION 'rows go in only with the newest commit' USING ERRCODE = 'check_violation';
  END IF;
  SELECT header_j INTO h FROM ds.commits WHERE seq = NEW.commit_seq;
  IF TG_TABLE_NAME = 'versions' THEN
    IF ds.sha(NEW.fields_text) <> NEW.data_hash THEN
      RAISE EXCEPTION 'a version''s data hash must be the sha256 of its values' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.version <> COALESCE((SELECT max(version) FROM ds.versions WHERE record = NEW.record), 0) + 1 THEN
      RAISE EXCEPTION 'row % version % is not next', NEW.record, NEW.version USING ERRCODE = 'serialization_failure';
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_each_text(NEW.fields_text::jsonb) f WHERE NOT EXISTS (SELECT 1 FROM ds.blobs b WHERE b.hash = f.value)) THEN
      RAISE EXCEPTION 'every value a version names must be stored' USING ERRCODE = 'foreign_key_violation';
    END IF;
    key := 'versions';
    part := jsonb_build_object('record', NEW.record, 'version', NEW.version, 'type', NEW.type,
      'type_version', NEW.type_version, 'op', NEW.op, 'data', NEW.data_hash);
  ELSIF TG_TABLE_NAME = 'type_versions' THEN
    IF ds.sha(NEW.spec) <> NEW.spec_hash THEN
      RAISE EXCEPTION 'a table''s hash must be the sha256 of its spec' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.version <> COALESCE((SELECT max(version) FROM ds.type_versions WHERE type = NEW.type), 0) + 1 THEN
      RAISE EXCEPTION 'table % version % is not next', NEW.type, NEW.version USING ERRCODE = 'serialization_failure';
    END IF;
    key := 'types';
    part := jsonb_build_object('type', NEW.type, 'version', NEW.version, 'spec', NEW.spec_hash);
  END IF;
  IF NOT COALESCE(h->key, '[]'::jsonb) @> jsonb_build_array(part) THEN
    RAISE EXCEPTION 'a row must be named in its commit''s header (%)', key USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['versions', 'type_versions'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS on_chain ON ds.%I', t);
    EXECUTE format('CREATE TRIGGER on_chain BEFORE INSERT ON ds.%I FOR EACH ROW EXECUTE FUNCTION ds.part_insert()', t);
  END LOOP;
END $$;

-- At the end of the transaction: a commit has every row its header names, no fewer, and at least one.
CREATE OR REPLACE FUNCTION ds.commit_complete() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE h jsonb;
BEGIN
  h := NEW.header::jsonb;
  IF jsonb_array_length(COALESCE(h->'versions', '[]')) <> (SELECT count(*) FROM ds.versions WHERE commit_seq = NEW.seq)
     OR jsonb_array_length(COALESCE(h->'types', '[]')) <> (SELECT count(*) FROM ds.type_versions WHERE commit_seq = NEW.seq) THEN
    RAISE EXCEPTION 'commit % is missing rows its header names', NEW.seq USING ERRCODE = 'check_violation';
  END IF;
  IF jsonb_array_length(COALESCE(h->'versions', '[]')) + jsonb_array_length(COALESCE(h->'types', '[]')) = 0 THEN
    RAISE EXCEPTION 'an empty commit is refused' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS complete ON ds.commits;
CREATE CONSTRAINT TRIGGER complete AFTER INSERT ON ds.commits DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION ds.commit_complete();

RESET ROLE;

GRANT SELECT, INSERT ON ALL TABLES IN SCHEMA ds TO mosaic;
REVOKE UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON ALL TABLES IN SCHEMA ds FROM mosaic;
