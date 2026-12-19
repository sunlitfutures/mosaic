# Redaction and flags

An admin account can hide something that must not be shown: a row version, an edit, a comment or a file. Any vouched account can flag one of those to ask an admin to look. The admin redacts it or dismisses the flag, with a reason either way.

## Naming things

Flags and redactions name a thing the same way everywhere (API, page, command line):

| Thing | Written as |
|---|---|
| A row version | `k3j9p2m7qx@2` (a row id alone means its newest version that holds values) |
| An edit | `#12` (also `p12`, `proposal:12`) |
| A comment | `comment:45` (also `c45`; reading an edit shows each comment's id) |
| A file | its sha256 (also `file:<sha256>`) |

## Redactions

A redaction hides content where it is read, never where it is kept. The canon's rows, values, commits and hashes stay as they are, so the chain still verifies (`GET /api/verify`, src/verify.ts). In place of what it hides, every read shows `Redacted by Admin: <reason>`.

- **A row version** hides that version's values (or only some columns) wherever the row still holds them, in any version, and in the edits that wrote them. A hidden value comes back from the API as a marker, never as the value: `{"redacted": true, "redaction": 3, "note": "Redacted by Admin: ...", "reason": "...", "by": "Admin"}`. No filter, sort or search ever matches a hidden value.
- **An edit** hides every revision's message and changes, its checks' words, the message of the commit it went in as, and the values that commit wrote. A redacted edit can still be commented on.
- **A comment** hides its words.
- **A file** hides its name, and its bytes are refused with status 451 and the note.
- Any hidden text quoted whole elsewhere (a commit or edit message, a comment, a check's problem) reads as `[redacted]`. A paraphrase is not caught; redact the edit or comment that holds it.
- Redactions are append-only (`arb.redactions`, sql/12-arbitration.sql). Only an admin account adds one, and only an admin account undoes one, by adding a row that names it. The database enforces both.

Covered read paths: rows, a row at any version, history, diffs, what links here, search, filters, titles, the log, commits, edits (list, whole, raw changes, older revisions), comments, files and the feed, through the page, the API and the command line.

An export leaves out what is redacted; its hashes stay, so `mosaic verify` still checks the chain (README.md, "Stamps").

## Flags

Any vouched account can flag a thing, with a reason. A flag stays open until an admin decides it: a redaction of the same thing decides every open flag on it, and a dismissal decides one flag, with a reason. Anyone sees their own flags; an admin sees them all.

## API

- `POST /api/flags` `{thing, reason}` flags a thing (any vouched account).
- `GET /api/flags?state=&mine=1` lists flags: `state` is `open`, `redacted`, `dismissed`, `decided` or `all`. Everyone's flags need an admin.
- `POST /api/flags/<id>/dismiss` `{reason}` dismisses a flag (admin).
- `POST /api/redactions` `{thing, reason, columns?, flag?}` redacts (admin). `columns` hides only those columns of a row version. `flag` alone names the thing too.
- `POST /api/redactions/undo` `{id | thing, reason}` (or `/api/redactions/<id>/undo`) undoes one (admin).
- `GET /api/redactions?thing=` lists redactions, each with what it hides, why, who, and whether it is still in force.

The command line has a command for each; `mosaic --help` lists them. Admin-only ones are refused for anyone else with status 403.
