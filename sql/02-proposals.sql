-- Stage 2a: edit proposals are the only way into the canon (README.md, "Edit proposals").
-- Anyone proposes a set of changes with a message; checks run on the end result; only the admin account merges,
-- and a merge is one commit. Everything here is kept forever, like the canon itself: a proposal's state is
-- read from what happened to it, never written over. And the database itself refuses a commit that is not
-- the merge of an open proposal.

SET ROLE mosaic_owner;

-- A proposal: its number and who opened it. A suggested revision is a proposal too, stacked on another one
-- (parent, at the revision it was built on): it goes into that proposal, never straight into the canon.
CREATE TABLE IF NOT EXISTS ds.proposals (
  num         bigint PRIMARY KEY CHECK (num >= 1),
  at          timestamptz NOT NULL DEFAULT now(),
  person      text NOT NULL CHECK (length(person) BETWEEN 1 AND 100),
  name        text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
  parent      bigint REFERENCES ds.proposals (num),
  parent_rev  integer,
  CHECK ((parent IS NULL) = (parent_rev IS NULL)),
  CHECK (parent IS NULL OR parent < num)
);

-- What a proposal says and changes. Revision 1 comes with it; later ones (stage 2b) are kept beside it.
-- changes is canonical JSON: the list of changes. base_seq is the canon's newest commit when it was written.
CREATE TABLE IF NOT EXISTS ds.revisions (
  proposal  bigint NOT NULL REFERENCES ds.proposals (num),
  rev       integer NOT NULL CHECK (rev >= 1),
  at        timestamptz NOT NULL DEFAULT now(),
  person    text NOT NULL CHECK (length(person) BETWEEN 1 AND 100),
  name      text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
  message   text NOT NULL CHECK (length(btrim(message)) BETWEEN 1 AND 4000),
  changes   text NOT NULL,
  base_seq  bigint NOT NULL CHECK (base_seq >= 0),
  -- Who wrote each part, as JSON {"<change index>": person, "<change index>.<column>": person}: a revision folded
  -- in from a suggestion keeps the earlier authors on what it did not change.
  credit    text NOT NULL DEFAULT '{}',
  -- The suggestion this revision came from, if any.
  from_proposal bigint REFERENCES ds.proposals (num),
  PRIMARY KEY (proposal, rev)
);

-- What happened to a proposal, once: merged into the canon (with the commit it made), accepted into the proposal
-- it is stacked on (as that one's revision into_rev), rejected (with a reason) or withdrawn. Until then it is open.
CREATE TABLE IF NOT EXISTS ds.outcomes (
  proposal    bigint PRIMARY KEY,
  rev         integer NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('merged', 'accepted', 'rejected', 'withdrawn')),
  at          timestamptz NOT NULL DEFAULT now(),
  person      text NOT NULL CHECK (length(person) BETWEEN 1 AND 100),
  name        text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
  reason      text CHECK (reason IS NULL OR length(btrim(reason)) BETWEEN 3 AND 4000),
  commit_seq  bigint UNIQUE REFERENCES ds.commits (seq),
  into_rev    integer,
  FOREIGN KEY (proposal, rev) REFERENCES ds.revisions (proposal, rev),
  CHECK ((kind = 'accepted') = (into_rev IS NOT NULL)),
  CHECK ((kind = 'merged') = (commit_seq IS NOT NULL)),
  CHECK (kind <> 'rejected' OR reason IS NOT NULL)
);

-- Every time a proposal's checks run: against which commit of the canon, and what they found.
CREATE TABLE IF NOT EXISTS ds.check_runs (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  proposal   bigint NOT NULL,
  rev        integer NOT NULL,
  canon_seq  bigint NOT NULL CHECK (canon_seq >= 0),
  at         timestamptz NOT NULL DEFAULT now(),
  ok         boolean NOT NULL,
  problems   text NOT NULL,
  FOREIGN KEY (proposal, rev) REFERENCES ds.revisions (proposal, rev)
);
CREATE INDEX IF NOT EXISTS check_runs_latest ON ds.check_runs (proposal, id DESC);

-- Comments: on the whole proposal, or on one change (its index) and column.
CREATE TABLE IF NOT EXISTS ds.comments (
  id        bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  proposal  bigint NOT NULL REFERENCES ds.proposals (num),
  rev       integer NOT NULL,
  change    integer CHECK (change IS NULL OR change >= 0),
  col       text CHECK (col IS NULL OR length(col) BETWEEN 1 AND 100),
  at        timestamptz NOT NULL DEFAULT now(),
  person    text NOT NULL CHECK (length(person) BETWEEN 1 AND 100),
  name      text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
  body      text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 4000),
  FOREIGN KEY (proposal, rev) REFERENCES ds.revisions (proposal, rev),
  CHECK (col IS NULL OR change IS NOT NULL)
);

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['proposals', 'revisions', 'outcomes', 'check_runs', 'comments'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS no_update ON ds.%I', t);
    EXECUTE format('CREATE TRIGGER no_update BEFORE UPDATE OR DELETE ON ds.%I FOR EACH ROW EXECUTE FUNCTION ds.refuse()', t);
    EXECUTE format('DROP TRIGGER IF EXISTS no_truncate ON ds.%I', t);
    EXECUTE format('CREATE TRIGGER no_truncate BEFORE TRUNCATE ON ds.%I FOR EACH STATEMENT EXECUTE FUNCTION ds.refuse()', t);
  END LOOP;
END $$;

-- An outcome closes an open proposal on its newest revision; a merge names the commit it made, and that
-- commit names the proposal back.
CREATE OR REPLACE FUNCTION ds.outcome_insert() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE h jsonb;
BEGIN
  IF NEW.rev <> (SELECT max(rev) FROM ds.revisions WHERE proposal = NEW.proposal) THEN
    RAISE EXCEPTION 'proposal % can only close on its newest revision', NEW.proposal USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.kind = 'merged' AND (SELECT parent FROM ds.proposals WHERE num = NEW.proposal) IS NOT NULL THEN
    RAISE EXCEPTION 'proposal % is stacked on another; it goes into that one, not the canon', NEW.proposal USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.kind = 'accepted' AND (NEW.into_rev IS DISTINCT FROM (SELECT max(rev) FROM ds.revisions r JOIN ds.proposals p ON p.parent = r.proposal WHERE p.num = NEW.proposal)
       OR NOT EXISTS (SELECT 1 FROM ds.revisions r JOIN ds.proposals p ON p.parent = r.proposal
                      WHERE p.num = NEW.proposal AND r.rev = NEW.into_rev AND r.from_proposal = NEW.proposal)) THEN
    RAISE EXCEPTION 'an accepted suggestion must be the newest revision of the proposal it is stacked on' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.kind = 'merged' THEN
    SELECT header_j INTO h FROM ds.commits WHERE seq = NEW.commit_seq;
    IF (h->'proposal'->>'num')::bigint IS DISTINCT FROM NEW.proposal OR (h->'proposal'->>'rev')::int IS DISTINCT FROM NEW.rev
       OR NEW.commit_seq <> (SELECT max(seq) FROM ds.commits) THEN
      RAISE EXCEPTION 'a merge must name the newest commit, and that commit must name the proposal' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS checked ON ds.outcomes;
CREATE TRIGGER checked BEFORE INSERT ON ds.outcomes FOR EACH ROW EXECUTE FUNCTION ds.outcome_insert();

-- From here on a commit is version 2 of the header: it names the proposal it merges and who merged it.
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
  IF (h->>'v') IS DISTINCT FROM '2'
     OR (h->>'seq')::bigint IS DISTINCT FROM NEW.seq
     OR (h->>'parent') IS DISTINCT FROM NEW.parent
     OR (h->>'at')::timestamptz IS DISTINCT FROM NEW.at
     OR (h->>'kind') IS DISTINCT FROM NEW.kind
     OR (h->>'message') IS DISTINCT FROM NEW.message
     OR (h->'author'->>'person') IS DISTINCT FROM NEW.person
     OR (h->'author'->>'name') IS DISTINCT FROM NEW.name THEN
    RAISE EXCEPTION 'a commit''s columns must match its header' USING ERRCODE = 'check_violation';
  END IF;
  IF jsonb_typeof(h->'proposal'->'num') IS DISTINCT FROM 'number' OR jsonb_typeof(h->'merged_by'->'person') IS DISTINCT FROM 'string' THEN
    RAISE EXCEPTION 'a commit must name the proposal it merges and who merged it' USING ERRCODE = 'check_violation';
  END IF;
  IF head.seq IS NOT NULL AND NEW.at < head.at THEN
    RAISE EXCEPTION 'a commit cannot be older than the one before it' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.at > now() + interval '2 minutes' OR NEW.at < now() - interval '10 minutes' THEN
    RAISE EXCEPTION 'a commit''s time must be now' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

-- At the end of the transaction: a commit is the merge its header names. Nothing reaches the canon any other way.
CREATE OR REPLACE FUNCTION ds.commit_merged() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM ds.outcomes WHERE commit_seq = NEW.seq AND kind = 'merged'
                   AND proposal = (NEW.header_j->'proposal'->>'num')::bigint) THEN
    RAISE EXCEPTION 'commit % is not the merge of a proposal: nothing reaches the canon any other way', NEW.seq USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS merged ON ds.commits;
CREATE CONSTRAINT TRIGGER merged AFTER INSERT ON ds.commits DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION ds.commit_merged();

RESET ROLE;

GRANT SELECT, INSERT ON ds.proposals, ds.revisions, ds.outcomes, ds.check_runs, ds.comments TO mosaic;
