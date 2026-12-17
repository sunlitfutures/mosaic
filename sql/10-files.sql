-- Files: documents and sources attached to rows (README.md, "Files").
--
-- A file is bytes that never change, named by their sha256. The bytes themselves live outside the database, in
-- S3 or a folder, under files/<sha256>, so moving them is a copy and a setting. This table keeps what is known
-- about each one: the name it was uploaded with, its type, its size, who uploaded it and when. The same bytes
-- uploaded again are the same file, so the first upload's row stands. Like the canon, it is append-only.
--
-- A row points at a file only through an edit proposal that sets a file column to its sha256; checks refuse a
-- sha256 with no row here.

SET ROLE mosaic_owner;

CREATE TABLE IF NOT EXISTS ds.files (
  sha256       text PRIMARY KEY CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  name         text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200 AND name !~ '[/\\[:cntrl:]]'),
  type         text NOT NULL CHECK (type IN (
                 'application/pdf', 'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'text/plain', 'text/csv', 'application/json',
                 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
                 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                 'application/vnd.openxmlformats-officedocument.presentationml.presentation')),
  size         integer NOT NULL CHECK (size BETWEEN 1 AND 26214400),
  uploaded_by  text NOT NULL REFERENCES acct.accounts (id),
  at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS files_uploaded_by ON ds.files (uploaded_by, at);

DROP TRIGGER IF EXISTS no_update ON ds.files;
CREATE TRIGGER no_update BEFORE UPDATE OR DELETE ON ds.files FOR EACH ROW EXECUTE FUNCTION ds.refuse();
DROP TRIGGER IF EXISTS no_truncate ON ds.files;
CREATE TRIGGER no_truncate BEFORE TRUNCATE ON ds.files FOR EACH STATEMENT EXECUTE FUNCTION ds.refuse();

RESET ROLE;

GRANT SELECT, INSERT ON ds.files TO mosaic;
