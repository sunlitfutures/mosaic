-- Arbitration (docs/arbitration.md): the admin account, renamed. It is an agent that works through the same API and
-- command line as anyone else, plus the admin's powers: merge, reject, and decide flags. Any vouched account flags a
-- row version, a proposal, a comment or a file it thinks must not be shown; Arbitration redacts it or dismisses the
-- flag, with a reason either way.
--
-- A redaction hides content where it is read, never where it is kept: the canon's rows, values, commits and hashes
-- stay exactly as they are, so the chain still verifies (src/verify.ts), and every read path shows "Redacted by
-- Arbitration: <reason>" in its place. A redaction is a row of its own, kept forever like the canon. Only an admin
-- account adds one, and only an admin account undoes one, by adding another row that names it.

-- The admin account is Arbitration from now on. Its earlier actions keep the name they were made under.
UPDATE acct.accounts SET name = 'Arbitration' WHERE admin AND username = 'admin';

CREATE SCHEMA IF NOT EXISTS arb AUTHORIZATION mosaic_owner;
GRANT USAGE ON SCHEMA arb TO mosaic;

SET ROLE mosaic_owner;

-- A flag: a vouched account asks Arbitration to look at something, and says why. target is
--   version   "<row id>@<version>"
--   proposal  its number
--   comment   its id
--   file      its sha256
CREATE TABLE IF NOT EXISTS arb.flags (
  id      bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at      timestamptz NOT NULL DEFAULT now(),
  person  text NOT NULL REFERENCES acct.accounts (id),
  name    text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
  kind    text NOT NULL CHECK (kind IN ('version', 'proposal', 'comment', 'file')),
  target  text NOT NULL CHECK (length(target) BETWEEN 1 AND 100),
  reason  text NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 1000)
);
CREATE INDEX IF NOT EXISTS flags_person ON arb.flags (person, at);
CREATE INDEX IF NOT EXISTS flags_target ON arb.flags (kind, target);

-- A redaction, or the undoing of one (undoes names it). hides lists the values it hides in rows, as
-- [{"record", "field", "hash"}]: wherever that row holds that value in that column, in any version, it reads as
-- redacted. A version's redaction hides that version's values; a proposal's also hides the values its merge wrote.
CREATE TABLE IF NOT EXISTS arb.redactions (
  id      bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at      timestamptz NOT NULL DEFAULT now(),
  kind    text NOT NULL CHECK (kind IN ('version', 'proposal', 'comment', 'file')),
  target  text NOT NULL CHECK (length(target) BETWEEN 1 AND 100),
  reason  text NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 1000),
  person  text NOT NULL REFERENCES acct.accounts (id),
  name    text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
  hides   jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(hides) = 'array'),
  undoes  bigint REFERENCES arb.redactions (id)
);
CREATE UNIQUE INDEX IF NOT EXISTS redactions_undone_once ON arb.redactions (undoes) WHERE undoes IS NOT NULL;
CREATE INDEX IF NOT EXISTS redactions_target ON arb.redactions (kind, target);

-- What Arbitration decided about a flag, once: it redacted the thing (naming the redaction), or dismissed the flag.
CREATE TABLE IF NOT EXISTS arb.flag_decisions (
  flag       bigint PRIMARY KEY REFERENCES arb.flags (id),
  at         timestamptz NOT NULL DEFAULT now(),
  kind       text NOT NULL CHECK (kind IN ('redacted', 'dismissed')),
  redaction  bigint REFERENCES arb.redactions (id),
  reason     text NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 1000),
  person     text NOT NULL REFERENCES acct.accounts (id),
  name       text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
  CHECK ((kind = 'redacted') = (redaction IS NOT NULL))
);

-- Only an admin account redacts, undoes a redaction, or decides a flag; and an undo names a redaction of the same thing.
CREATE OR REPLACE FUNCTION arb.admin_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM acct.accounts WHERE id = NEW.person AND admin) THEN
    RAISE EXCEPTION 'only an admin account redacts, undoes a redaction, decides a flag, or writes Arbitration''s log' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION arb.undo_rules() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.undoes IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM arb.redactions WHERE id = NEW.undoes AND undoes IS NULL AND kind = NEW.kind AND target = NEW.target) THEN
      RAISE EXCEPTION 'an undo names a redaction of the same thing, not another undo' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.hides <> '[]'::jsonb THEN
      RAISE EXCEPTION 'an undo hides nothing' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS rules ON arb.redactions;
CREATE TRIGGER rules BEFORE INSERT ON arb.redactions FOR EACH ROW EXECUTE FUNCTION arb.admin_only();
DROP TRIGGER IF EXISTS undo ON arb.redactions;
CREATE TRIGGER undo BEFORE INSERT ON arb.redactions FOR EACH ROW EXECUTE FUNCTION arb.undo_rules();
DROP TRIGGER IF EXISTS rules ON arb.flag_decisions;
CREATE TRIGGER rules BEFORE INSERT ON arb.flag_decisions FOR EACH ROW EXECUTE FUNCTION arb.admin_only();

-- Arbitration's own log: every step its agent takes, as its box reports it (src/agentlog.ts), for anyone to read on
-- #/arbitration. Only an admin account writes to it, nobody changes it, and what a redaction hides is taken out where
-- it is read. Each part is at most about 20 KB; the app cuts longer ones and says so.
CREATE TABLE IF NOT EXISTS arb.log (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at         timestamptz NOT NULL DEFAULT now(),
  time       timestamptz NOT NULL,
  person     text NOT NULL REFERENCES acct.accounts (id),
  run        text CHECK (run IS NULL OR length(run) BETWEEN 1 AND 100),
  kind       text NOT NULL CHECK (kind IN ('text', 'thinking', 'tool_call', 'tool_result', 'decision', 'system')),
  tool       text CHECK (tool IS NULL OR length(tool) BETWEEN 1 AND 200),
  text       text CHECK (text IS NULL OR length(text) <= 21000),
  input      text CHECK (input IS NULL OR length(input) <= 21000),
  output     text CHECK (output IS NULL OR length(output) <= 21000),
  item       text CHECK (item IS NULL OR item ~ '^(#[0-9]{1,12}|flag:[0-9]{1,15})$'),
  cost_usd   numeric(14, 6) CHECK (cost_usd IS NULL OR cost_usd >= 0),
  truncated  boolean NOT NULL DEFAULT false
);
CREATE INDEX IF NOT EXISTS log_item ON arb.log (item, id) WHERE item IS NOT NULL;
DROP TRIGGER IF EXISTS rules ON arb.log;
CREATE TRIGGER rules BEFORE INSERT ON arb.log FOR EACH ROW EXECUTE FUNCTION arb.admin_only();

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['flags', 'redactions', 'flag_decisions', 'log'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS no_update ON arb.%I', t);
    EXECUTE format('CREATE TRIGGER no_update BEFORE UPDATE OR DELETE ON arb.%I FOR EACH ROW EXECUTE FUNCTION ds.refuse()', t);
    EXECUTE format('DROP TRIGGER IF EXISTS no_truncate ON arb.%I', t);
    EXECUTE format('CREATE TRIGGER no_truncate BEFORE TRUNCATE ON arb.%I FOR EACH STATEMENT EXECUTE FUNCTION ds.refuse()', t);
  END LOOP;
END $$;

-- Redactions in force: not undone.
CREATE OR REPLACE VIEW arb.active AS
  SELECT r.id, r.at, r.kind, r.target, r.reason, r.person, r.name, r.hides FROM arb.redactions r
   WHERE r.undoes IS NULL AND NOT EXISTS (SELECT 1 FROM arb.redactions u WHERE u.undoes = r.id);

-- Every value hidden in a row, one line each.
CREATE OR REPLACE VIEW arb.hidden_values AS
  SELECT h->>'record' AS record, h->>'field' AS field, h->>'hash' AS hash, a.id AS redaction, a.reason, a.name
    FROM arb.active a, jsonb_array_elements(a.hides) h;

RESET ROLE;

GRANT SELECT, INSERT ON arb.flags, arb.redactions, arb.flag_decisions, arb.log TO mosaic;
GRANT SELECT ON arb.active, arb.hidden_values TO mosaic;
