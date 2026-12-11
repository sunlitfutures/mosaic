-- Review, tightened: authors edit their own proposals, suggestions can be declined, suggestions left on a closed
-- proposal close with a reason, and the database itself checks who may close a proposal and how.

SET ROLE mosaic_owner;

-- The revision of its parent a suggestion's revision was built on. Editing a suggestion rebuilds it on the parent's
-- newest revision, so this moves with each revision; ds.proposals.parent_rev keeps where it started.
ALTER TABLE ds.revisions ADD COLUMN IF NOT EXISTS parent_rev integer CHECK (parent_rev IS NULL OR parent_rev >= 1);

-- Two more ways a proposal closes: declined (a suggestion turned down by the author of the proposal it stacks on),
-- and closed (a suggestion whose proposal closed first). Both carry a reason.
ALTER TABLE ds.outcomes DROP CONSTRAINT IF EXISTS outcomes_kind_check;
ALTER TABLE ds.outcomes ADD CONSTRAINT outcomes_kind_check CHECK (kind IN ('merged', 'accepted', 'rejected', 'withdrawn', 'declined', 'closed'));
DO $$ BEGIN
  ALTER TABLE ds.outcomes ADD CONSTRAINT outcomes_reason_needed CHECK (kind NOT IN ('declined', 'closed') OR reason IS NOT NULL);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- A revision of a suggestion names a real revision of its parent.
CREATE OR REPLACE FUNCTION ds.revision_insert() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE par bigint;
BEGIN
  SELECT parent INTO par FROM ds.proposals WHERE num = NEW.proposal;
  IF NEW.parent_rev IS NOT NULL AND (par IS NULL OR NOT EXISTS (SELECT 1 FROM ds.revisions WHERE proposal = par AND rev = NEW.parent_rev)) THEN
    RAISE EXCEPTION 'revision % of proposal % names a parent revision that does not exist', NEW.rev, NEW.proposal USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.rev > 1 AND NEW.rev <> (SELECT max(rev) + 1 FROM ds.revisions WHERE proposal = NEW.proposal) THEN
    RAISE EXCEPTION 'revisions of proposal % are numbered one after another', NEW.proposal USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM ds.outcomes WHERE proposal = NEW.proposal) THEN
    RAISE EXCEPTION 'proposal % is closed; it takes no new revisions', NEW.proposal USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS checked ON ds.revisions;
CREATE TRIGGER checked BEFORE INSERT ON ds.revisions FOR EACH ROW EXECUTE FUNCTION ds.revision_insert();

-- Who may close a proposal, and how. On top of what sql/02 checks:
--   merged: by an account marked admin, which the commit names as its merger, on a revision whose checks passed
--           against Mosaic exactly as it stood before the commit;
--   rejected: by an admin account;  withdrawn: by the proposal's own author;
--   declined: a suggestion only, by the author of the proposal it stacks on or an admin account;
--   closed: a suggestion only, once the proposal it stacks on has closed.
CREATE OR REPLACE FUNCTION ds.outcome_rules() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  p ds.proposals%ROWTYPE;
  is_admin boolean;
BEGIN
  SELECT * INTO p FROM ds.proposals WHERE num = NEW.proposal;
  SELECT EXISTS (SELECT 1 FROM acct.accounts WHERE id = NEW.person AND admin) INTO is_admin;
  IF NEW.kind = 'merged' THEN
    IF NOT is_admin THEN
      RAISE EXCEPTION 'only an admin account merges' USING ERRCODE = 'check_violation';
    END IF;
    IF (SELECT header_j->'merged_by'->>'person' FROM ds.commits WHERE seq = NEW.commit_seq) IS DISTINCT FROM NEW.person THEN
      RAISE EXCEPTION 'a merge''s commit must name who merged it' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM ds.check_runs WHERE proposal = NEW.proposal AND rev = NEW.rev AND ok AND canon_seq = NEW.commit_seq - 1) THEN
      RAISE EXCEPTION 'proposal % can only merge on checks that passed against Mosaic just before it', NEW.proposal USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW.kind = 'rejected' AND NOT is_admin THEN
    RAISE EXCEPTION 'only an admin account rejects' USING ERRCODE = 'check_violation';
  ELSIF NEW.kind = 'withdrawn' AND NEW.person <> p.person THEN
    RAISE EXCEPTION 'only a proposal''s author withdraws it' USING ERRCODE = 'check_violation';
  ELSIF NEW.kind = 'declined' THEN
    IF p.parent IS NULL THEN
      RAISE EXCEPTION 'only a suggestion can be declined' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT is_admin AND NEW.person <> (SELECT person FROM ds.proposals WHERE num = p.parent) THEN
      RAISE EXCEPTION 'only the author of the proposal a suggestion stacks on, or an admin account, declines it' USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW.kind = 'closed' AND (p.parent IS NULL OR NOT EXISTS (SELECT 1 FROM ds.outcomes WHERE proposal = p.parent)) THEN
    RAISE EXCEPTION 'a suggestion closes on its own only once the proposal it stacks on has closed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS rules ON ds.outcomes;
CREATE TRIGGER rules BEFORE INSERT ON ds.outcomes FOR EACH ROW EXECUTE FUNCTION ds.outcome_rules();

RESET ROLE;
