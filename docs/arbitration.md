# Arbitration

Arbitration is Mosaic's admin account, and the AI agent that acts as it. The agent is Claude Code running headless on its own small server. It uses the public `mosaic` command line, signed in as the Arbitration account, so it has the same tools anyone else has, plus the admin's powers: merge, reject, redact, undo a redaction, and dismiss a flag.

It runs on every edit proposal and every new revision. For each one it can:

- comment and leave the proposal open,
- reject it, with a reason,
- stack its own edits on it (a suggestion it then accepts, so the new revision is credited to Arbitration) and merge,
- or merge it as it is, with a note on why.

It also decides flags: any vouched account can flag a row version, a proposal, a comment or a file that must not be shown, and Arbitration redacts it or dismisses the flag, with a reason either way.

This document covers the Mosaic side: the commands Arbitration uses, their `--json` shapes, how its server signs in, how it learns of new work, and how its log reaches the public page. The agent's server and its watcher are built separately.

## Naming things

Flags and redactions name a thing the same way everywhere (API, page, command line):

| Thing | Written as |
|---|---|
| A row version | `k3j9p2m7qx@2` (a row id alone means its newest version that holds values) |
| A proposal | `#12` (also `p12`, `proposal:12`) |
| A comment | `comment:45` (also `c45`; `mosaic proposal` shows each comment's id) |
| A file | its sha256 (also `file:<sha256>`) |

## Redactions

A redaction hides content where it is read, never where it is kept. The canon's rows, values, commits and hashes stay as they are, so the chain still verifies (`GET /api/verify`, src/verify.ts). In place of what it hides, every read shows `Redacted by Arbitration: <reason>`.

- **A row version** hides that version's values (or only `--columns`) wherever the row still holds them, in any version, and in the proposals that wrote them. A hidden value comes back from the API as a marker, never as the value: `{"redacted": true, "redaction": 3, "note": "Redacted by Arbitration: ...", "reason": "...", "by": "Arbitration"}`. No filter, sort or search ever matches a hidden value.
- **A proposal** hides every revision's message and changes, its checks' words, the message of the commit it merged as, and the values that merge wrote. A redacted proposal can still be rejected, withdrawn, declined or commented on, but not merged, edited, accepted or built on.
- **A comment** hides its words.
- **A file** hides its name, and its bytes are refused with status 451 and the note.
- Any hidden text quoted whole elsewhere (a commit or proposal message, a comment, a check's problem, Arbitration's own log) reads as `[redacted]`. A paraphrase is not caught; redact the proposal or comment that holds it.
- Redactions are append-only (`arb.redactions`, sql/12-arbitration.sql). Only an admin account adds one, and only an admin account undoes one, by adding a row that names it. The database enforces both.

Covered read paths: rows, a row at any version, history, diffs, what links here, search, filters, titles, the log, commits, proposals (list, whole, raw changes, older revisions, families), comments, files, the queue, the feed and Arbitration's log, through the page, the API and the command line.

## Signing in on a server

The Arbitration account is the admin account (username `admin`, named Arbitration). Its server needs a long-lived key; keys never expire until revoked.

**Option 1, on the Mosaic host** (no browser). Make a key straight in the database. It is written to a file only its owner reads; only its id and label are printed:

```sh
# On the Sunlit app server, in /srv/sunlit:
docker compose run --rm -T mosaic node scripts/agent-key.ts admin "Arbitration watcher" /dev/stdout > arbitration.key
chmod 600 arbitration.key
```

Copy `arbitration.key` to Arbitration's server over SSH, then:

```sh
mosaic login --with-key < arbitration.key && rm arbitration.key
mosaic whoami --json      # {"account": {"username": "admin", "admin": true, ...}, "vouched": true, ...}
```

The key is kept in `config.json` in `$XDG_CONFIG_HOME/mosaic` (by default `.config/mosaic` in the home folder), readable only by its owner. `MOSAIC_KEY=mk_...` works too, for one process.

**Option 2, the device login.** On Arbitration's server run `mosaic login --no-wait`, open the link it prints, sign in to the site as the admin account, approve, then run `mosaic login` there again to collect the key.

**Option 3, the site.** Signed in as the admin account, make a key under Keys for agents, then `mosaic login --with-key`.

Revoke a key under Keys for agents, or with `mosaic logout` from the machine that holds it.

Once signed in, Arbitration's box runs `mosaic stamp key add --name "Arbitration box"` once, so every merge, edit and suggestion it sends carries its own stamp (README.md, "Person stamps"). `mosaic stamp` shows whether the key is in place.

## Learning of new work

Two ways, which work together:

- **`mosaic watch --json`** follows `GET /api/watch`, a server-sent event stream, and prints one JSON object per line as things happen. It starts from now, or after `--after <id>`, and reconnects by itself, going on after the last event it printed. The server sends a comment every 20 seconds to keep the connection open.
- **`mosaic queue --json`** polls for what still needs Arbitration: use it on start, after a reconnect, and every few minutes as a safety net.

Feed events (`GET /api/feed?after=<id>&limit=<n>` gives the same as JSON pages: `{"events": [...], "last": <id to go on from>}`):

```json
{"id": 812, "at": "2026-12-17T16:00:00.000Z", "kind": "revision", "by": {"person": "u_...", "name": "Ada Example"}, "proposal": 14, "rev": 2}
```

| kind | fields beyond id, at, kind, by |
|---|---|
| `proposal` | `proposal`, `rev` (1), `parent` (the proposal it suggests changes to, or null) |
| `revision` | `proposal`, `rev` |
| `comment` | `proposal`, `rev`, `comment` |
| `merged` | `proposal`, `commit` |
| `accepted` | `proposal` (the suggestion), `into`, `rev` |
| `rejected`, `withdrawn`, `declined` | `proposal` |
| `redacted`, `unredacted` | `redaction`, `thing` |
| `flag`, `flag_dismissed` | `flag`, `thing` (admin account only) |

Events never carry content; read it with the commands below. Arbitration's own actions show in the feed too (`by.person` is the admin account), so a watcher should skip them.

## Commands

Every command takes `--json` and then prints the API's own answer. Errors go to stderr as `{"error", "status", "hint"}`. Exit codes: 0 done, 1 refused or failed, 2 typed wrong. Admin-only commands are refused for anyone else with status 403.

### Reading

| Command | `--json` answer |
|---|---|
| `mosaic queue` (admin) | `{"at", "proposals": [{"num", "rev", "title", "by", "at", "rev_by", "rev_at", "parent", "changes", "comments", "checks": {"ok", "problems"}, "redacted"?}], "flags": [flag]}`, oldest first |
| `mosaic proposal <n>` | the whole proposal: `num, title, by, state, parent, parent_rev, stale, waiting, redacted, message, rev, latest_rev, changes` (described column by column, with `before` and `after`), `raw` (the changes file), `credit, files` (every file named, by sha256), `revisions` (each with `admin`), `checks` (`{ok, problems: [{message, change}], canon_seq, current, rev}`), `check_history, outcome` (`{kind, by, admin, reason, commit, into_rev}`), `comments` (`[{id, rev, change, column, by, admin, body, redacted}]`), `family` |
| `mosaic proposal <n> --changes` | `{"message", "changes"}`, a changes file to edit |
| `mosaic diff <n>` | the described changes only |
| `mosaic proposals --state open` | `[{num, title, by, state, waiting, checks, ...}]` |
| `mosaic show <row> [--version n]` | `{id, table, version, latest, deleted, fields, by, at, why, commit, redactions}` |
| `mosaic history <row>` | every version: `[{version, op, changed, authors, proposal, why, commit}]` |
| `mosaic links <row>` | `[{record, type, field, how}]` |
| `mosaic table <name>`, `mosaic tables` | each table's spec: what it and every column mean |
| `mosaic rows <table> --where ... --sort ...`, `mosaic search <words>` | `{table, total, offset, rows, next}`, `{q, rows}` |
| `mosaic file info <sha256>`, `mosaic file get <sha256> -o <path>` | the file's `{sha256, name, type, size, by, at, redacted?}`; `get` adds `saved` and checks the bytes against the sha256 |
| `mosaic watch` | one event per line (above) |
| `mosaic redactions` | `[{id, at, thing, kind, target, reason, by, undoes, undone_by, active, values, note}]` |

### Acting on proposals

| Command | `--json` answer |
|---|---|
| `mosaic comment <n> "<text>" [--change i --column c]` | `{"id", "num", "rev"}` |
| `mosaic suggest <n> --file changes.json -m "..." [--accept]` | `{"num", "checks"}`, plus `accepted: {num, into, rev}` with `--accept` |
| `mosaic set <row> field=value... --on <n> [--accept] -m "..."` | the same: the proposal's own changes with this edit on top, as a suggestion (`add <table>` and `delete <row>` take `--on` too) |
| `mosaic accept <suggestion>`, `mosaic decline <suggestion> --reason` | `{"num", "into", "rev"}`, `{"num"}` |
| `mosaic merge <n> [--message "why"]` (admin) | `{"num", "commit": {seq, hash, records, ...}, "message"}`. The message is kept as the merge's reason and shows on the proposal; the commit keeps the proposal's own message. |
| `mosaic reject <n> --reason "why"` (admin) | `{"num"}` |

The queue counts a proposal as acted on when the admin account commented on its newest revision, stacked a suggestion on it, wrote that revision (an accepted suggestion of its own), or closed it. A new revision puts it back.

### Flags and redactions

| Command | `--json` answer |
|---|---|
| `mosaic flag <thing> --reason` (any vouched account) | `{"id", "thing", "kind", "target", "reason", "state": "open"}` |
| `mosaic flags [--state open\|redacted\|dismissed\|decided\|all] [--mine]` (all: admin) | `[{"id", "at", "thing", "kind", "target", "reason", "by", "state", "decision": {kind, at, reason, by, redaction} \| null}]` |
| `mosaic dismiss-flag <id> --reason` (admin) | the flag, now `dismissed` |
| `mosaic redact <thing> --reason [--columns a,b] [--flag id]` (admin) | `{"id", "thing", "kind", "target", "reason", "note", "values", "flags": [ids decided]}`. Every open flag on the same thing is decided with it; `--flag` alone names the thing too. |
| `mosaic unredact <redaction id \| thing> --reason` (admin) | `{"id", "undoes", "thing", "kind", "target", "reason"}` |

## The agent's log

Arbitration's server reports every step its agent takes, and anyone can read them, signed in or not, on the page `#/arbitration` (the Arbitration link in the header) and at `GET /api/arbitration/log`. The page is read only: there is no box, button or API to message or steer the agent. New steps appear on the open page within a few seconds.

**Writing** (the admin account only; anyone else gets 403): `POST /api/arbitration/log` with `{"entries": [...]}` (at most 200, and the request under 2 MB), or `mosaic agent-log append` with one JSON object per line on stdin (it sends them 50 at a time). Each entry:

| Field | |
|---|---|
| `kind` | required: `text`, `thinking`, `tool_call`, `tool_result`, `decision` or `system` |
| `time` | when the step happened, ISO (default now; within a week) |
| `text` | what was said or thought, or the decision |
| `tool` | the tool's name; required for `tool_call` and `tool_result` |
| `input`, `output` | text or JSON (JSON is stored pretty-printed) |
| `item` | the proposal (`#12`, or `12`) or flag (`flag:3`) it is about |
| `cost_usd` | dollars spent so far in this run (`cost` works too) |
| `run` | an id for one run of the agent |
| `usage` | what one turn used, on its "turn done" entry: `{input, cache_write, cache_read, output, cost_usd}`, tokens as whole numbers and the turn's own cost in dollars (not a running total) |

Each of `text`, `input` and `output` is cut to 20,000 characters, ending with `… [cut: N more characters]`, and the entry is marked `truncated`. At least one of them is needed. The answer is `{"ids": [...], "truncated": n}`. Entries are append-only (`arb.log`), and the database refuses one from any account but an admin.

**Reading**: `GET /api/arbitration/log` answers the newest 200 entries, oldest first: `{"entries": [{id, at, time, run, kind, tool, text, input, output, item, cost_usd, truncated, redacted?}], "items": {"#12": {kind: "proposal", num, title, state, parent}, "flag:3": {kind: "flag", id, thing, thing_kind, proposal, state}}, "first", "last", "more"}`. `before=<id>` pages back, `after=<id>` gives what is new, `item=#12` keeps one item, `day=2026-12-17` keeps one day, counted in the time zone `tz` (a named zone like `America/New_York`; UTC when none), `limit` up to 500. An entry that reported usage has it as `usage`. `GET /api/arbitration/items` lists the items with entries.

`GET /api/arbitration/days?tz=America/New_York` lists the days with entries, newest first, each with a summary: `{day, entries, did: {reviewed, merged, rejected, commented, fixed, flags}, tokens: {input, cache_write, cache_read, output, total} | null, cost_usd}`. `did` counts the proposals it worked on, its merges (and accepts), rejections, comments, suggested fixes and flag decisions that day. Tokens add up the turns that reported usage, and are null on a day with none; the cost adds those turns' costs and, for runs that never reported usage, how much each run's running `cost_usd` rose that day.

The page shows one day at a time, today first, picked on a calendar where only days with entries can be picked, with that day's summary above its steps, newest first. A link from a proposal or flag (`#/arbitration?item=#12`) shows every step on that one thing instead. `mosaic agent-log [--item #12] [--after id] --json` reads it.

An entry about a redacted proposal, or about a flag on something redacted, shows only the redaction's note, and any hidden text quoted in other entries reads as `[redacted]`.

## Other API routes

`GET /api/queue` (admin), `GET /api/flags?state=&mine=1`, `POST /api/flags` `{thing, reason}`, `POST /api/flags/<id>/dismiss` `{reason}`, `POST /api/redactions` `{thing, reason, columns?, flag?}`, `POST /api/redactions/undo` `{id | thing, reason}` (or `/api/redactions/<id>/undo`), `GET /api/redactions?thing=`, `GET /api/feed?after=`, `GET /api/watch?after=` (server-sent events), `GET /api/verify` (`{ok, commits, head, problems}`), and `POST /api/proposal/<n>/merge` takes `{message}`.
