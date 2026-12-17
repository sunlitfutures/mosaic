# Mosaic

An open record of the world's knowledge, built by many people. Every change is kept, every change says who made it and why, and nothing is ever erased.

Mosaic is being built in stages. Each stage is one pull request, reviewed before the next begins.

| Stage | What it adds | Status |
|---|---|---|
| 1 | The record: tables, rows, links and versions | Done |
| — | A browse page: tables, rows, versions, what changed, what links here, the log | Done |
| 2 | Edit proposals: every change is proposed, checked, discussed and merged whole or not at all; suggestions stack on proposals | Done (with preview accounts) |
| 3 | A web API and a `mosaic` command line | Partly done: the command line, on the API the page uses (not yet documented or versioned on its own) |
| 4 | Stamps: every change signed by Mosaic, and by its author when they choose | Done |
| 5 | Accounts and levels | |
| 6 | Pages to browse and review | |
| 7 | Files: documents and sources attached to rows | Done |
| 8 | Running it on its own server | |

## Edit proposals

Nothing reaches the canon (the merged data everyone reads) except as an **edit proposal**: a set of changes (table changes, new rows, edits, deletes) with a message that says what, why and where it comes from. Every proposal is kept, even one whose checks fail.

- **Checks run on the end result.** Table changes apply first, then rows, so the order changes are listed in never matters and one change can make another valid. Checks list every problem at once, each pointing at the change it is about, and run again on every open proposal each time anything merges.
- **Out of date is per column.** A change names the version of the row it was read at. If the row moved on since, the change carries forward when none of the columns it sets were changed, and is out of date otherwise. Table changes work the same way: an edit to a table names the table's version, and is out of date only if the same part of the table (a column's options, its name) changed since.
- **Authors edit their own.** The author of an open proposal can edit it, which adds its next revision; every revision stays readable. Authors can also withdraw their own.
- **Only an admin account merges**, never while checks fail, and the whole proposal lands as one commit or nothing does. It can also reject, with a reason.
- **Suggestions stack.** Anyone can suggest a revision of an open proposal: a proposal of its own, built on that one, with its own checks and comments. The proposal's author or an admin account accepts it, and it becomes the proposal's next revision, or declines it with a reason. A suggestion left behind when its proposal gets a new revision can be brought up to date by its author. When a proposal closes, the suggestions still open on it close too, with the reason. Suggestions can stack on suggestions without limit. Each value keeps the person who wrote it.
- **Comments** go on the whole proposal or on one column of one change.
- **The database enforces the shape of it.** A commit must name the proposal it merges and who merged it, and is refused unless that merge is recorded in the same transaction, by an account marked admin, on a revision whose checks were recorded as passing against the canon exactly as it stood before the commit. Who may reject, withdraw, decline and close is checked there too. Proposals, revisions, outcomes, check runs and comments are append-only like the canon.
- **What the database does not check.** It does not apply a proposal's changes again to prove the commit matches them; the app does that inside the same transaction. And the app's own database role can mark accounts admin and record check runs, so these rules catch mistakes in the code, not someone who controls the app. Signed changes (stage 4) are what close that gap.
- **Limits.** One proposal holds at most 2,000 changes, its message at most 4,000 characters, and a request at most 2 MB, so a single mistake or abuse can't swamp the canon. A big change goes in several proposals. Stacks have no depth limit.

Every action is one transaction under the canon's lock, so two merges at once can't both land on the same rows.

## Accounts (preview)

Anyone can read Mosaic without an account, and anyone can make one. An account is a username, a real name shown with everything it does, a profile photo, an email and a password stored only as a scrypt hash. A browser can be signed in to several accounts and switch between them. A new account may open one proposal a minute.

People sign in with their username and password, or with a code sent to their email: enter the email, get a code, enter it (`POST /api/signin/code` with `{"email"}`, then `POST /api/signin` with `{"email", "code"}`). Asking for a code for an email no account has answers as if one did, and sends nothing.

## Emailed codes

Mosaic emails a 6-digit code to prove an email is yours, after signing up or changing it, and to sign in without a password.

- **Verify your email.** Signing up sends a code. Until it comes back, the account can read and sign in, but nobody can vouch for it, so it can't write. Its page says so, and the vouch API refuses with "<name> hasn't verified their email yet; you can vouch for them once they do". The database holds the same rule. Enter the code on the account page (`POST /api/email/verify` with `{"code"}`), or ask for another (`POST /api/email/send`). A key can't do either.
- **Changing your email** sends a code to the new one. The old one stays until the new one's code comes back; giving the old one again drops the change.
- **Accounts from before** with an email that isn't verified keep their vouch and keep writing; their account page asks them to verify. Accounts with no email, like the admin account, have nothing to verify.
- **Codes** work for 15 minutes and die after 5 wrong tries. Asking for a new one makes the older one useless. An account gets at most one code a minute and 10 an hour, and so does each address. A code is kept only as a scrypt hash (`acct.email_codes`, sql/10-email-codes.sql), and never goes in the event log. A sign-in code also proves the email.
- **Sending** goes through [Resend](https://resend.com) when `RESEND_API_KEY` is set, from `MOSAIC_MAIL_FROM` (default `Mosaic <no-reply@sunlitfutures.com>`). Without a key, a dev server and the tests print each code on the server's console instead, and say so on startup. In production (`NODE_ENV=production`) without a key, nothing is sent or printed: signing up works, but verifying and signing in by code don't.

## Registering

A new account needs a username, a first and last name, a profile photo, a password and an email, which it then verifies with an emailed code. One email belongs to one account, whatever its case. The name and photo show with everything the account does; the email is shown only to the account itself and never goes in the event log. It can be changed from the account page, once the new one is verified, but not removed.

## Vouching

To propose, suggest, comment, accept, withdraw or do anything else to proposals, an account needs a vouch from an account that is already vouched. The admin account is vouched from the start, so every vouch traces back to it. One vouch is enough. Only an account whose email is verified can be vouched for.

- **Every account has a page** (`#/people/<id>` on the site, `GET /api/person/<id>` in the API) with its name, photo, who vouched for it and its proposals. A new account shares its page with someone who knows it.
- **Only a vouched account vouches**, never for itself, and once for each person: `POST /api/vouch/<id>`. A key can't vouch.
- **Vouches are kept like the canon.** Nothing changes or removes one. An admin account takes vouches back with `POST /api/vouch/<id>/revoke`, which adds a revoke beside each vouch for that account. Everyone vouched only through it loses their vouch too; anyone another vouched account vouched for keeps theirs.
- **The database holds the same rules**: no vouching for yourself, only a vouched account vouches, only an admin account revokes. Who may write to proposals is checked by the app.
- An unvouched account, signed in or with a key, is refused with: "to propose, suggest or comment you need a vouch from someone already vouched; share your page with someone who knows you", or, while its email isn't verified, told to verify it first. `GET /api/me` says whether the current account is vouched and whether its email is verified (`email_verified`, null when it has none).

## Keys for agents

A key lets a program or an AI agent act as an account: send `Authorization: Bearer mk_...` with any request the page makes. Everything a key does shows under its account's name, and the event log notes which key. A key can propose, suggest, comment, merge if its account is an admin, and so on, if its account is vouched, but can't sign in, change the account, make keys or vouch. It is shown once, kept only as a hash, and stops working the moment it is revoked. Make and revoke them from Keys for agents in the account menu. Agents should use the `mosaic` command line rather than keys: it makes its own key when the person approves it, and keeps it safe.

## Command line

`mosaic` reads Mosaic and proposes changes from a terminal, for people and for AI agents. It is one file (`cli/mosaic.mjs`) that needs Node 20 or newer and nothing else. Install it:

```sh
curl -fsSL https://mosaic.sunlitfutures.com/install | sh
```

That puts the program in `~/.local/share/mosaic` and a `mosaic` command in `~/.local/bin` (or `$MOSAIC_BIN`). If that folder isn't on your `PATH`, it adds a line for it to your shell's startup file, once: `~/.zshrc` for zsh, `~/.bashrc` for bash (and `~/.bash_profile` on macOS), `config.fish` in fish's config folder for fish, and `~/.profile` for any other. It says which file it changed; a new shell picks it up, or run the `export PATH=...` line it prints to use `mosaic` in this one. `MOSAIC_NO_MODIFY_PATH=1` leaves your files alone and only prints that line. From a copy of this repository, `node cli/mosaic.mjs` works the same.

**Updating:** `mosaic update` downloads the current command line from the Mosaic it talks to, checks that it runs, and puts it in place of the old file in one step, printing `Updated mosaic 0.1.0 -> 0.2.0`. Once a day at most, other commands ask Mosaic (`GET /api/cli/version`) whether a newer one is out, and if so update themselves the same way after the command is done, printing one line on stderr: `Updated mosaic to 0.2.0`. A failed update changes nothing and prints `mosaic 0.2.0 is out (you have 0.1.0): run mosaic update` instead. They never ask with `--json`, and say nothing when Mosaic can't be reached. `MOSAIC_NO_UPDATE=1` keeps the check but only prints that line; `MOSAIC_NO_UPDATE_CHECK=1` turns the check off.

**Signing in** works like `gh auth login`. `mosaic login` prints a link and a short code. Open the link, sign in to Mosaic, check that the code matches, and approve. The command line then gets a key for your account and keeps it in `config.json` in `$XDG_CONFIG_HOME/mosaic` (by default `.config/mosaic` in your home folder), readable only by you. The key shows under Keys for agents, where you can revoke it, and `mosaic logout` revokes it too. An agent that can't wait can run `mosaic login --no-wait`, hand the link to its person, and run `mosaic login` again to finish. A key made on the site still works: `mosaic login --with-key < key.txt`, or `MOSAIC_KEY=mk_...` for one command.

Everything the command line does is what the page does, under your name, with the same rules: an account needs a vouch to propose, suggest or comment, and the command line says so in the server's words.

```
$ mosaic login
Open this link, sign in to Mosaic, and approve the code:

  https://mosaic.sunlitfutures.com/#/cli/PRMD-VVSN

Code: PRMD-VVSN (expires in 10 minutes)
Waiting for approval...
Signed in to https://mosaic.sunlitfutures.com as Ada Example (@ada). The key is saved in /home/ada/.config/mosaic/config.json.

$ mosaic table laws
laws: A law, regulation or order in force or proposed somewhere
5 rows, version 1, id t_2kr4pnr25b

Columns:
  name     text, required                                                 Its official name
  where    link to places, required                                       The place it applies in
  kind     enum (statute, regulation, executive_order, treaty), required  What sort of law it is
  year     integer, min 1000, max 2100                                    The year it passed
  summary  text, at most 600 long                                         What it does, in a few sentences

$ mosaic search privacy
laws  2t8nrcmcxv  California Consumer Privacy Act

$ mosaic propose --example > changes.json     # a changes file that fits the tables as they are now
$ $EDITOR changes.json
$ mosaic propose --file changes.json --message "Add the Colorado AI Act

Source: https://leg.colorado.gov/bills/sb24-205"
Opened #12: https://mosaic.sunlitfutures.com/#/p/12
checks pass

$ mosaic comment 12 "Is this its official name?" --change 1 --column name
Commented on #12.
```

### One-line edits

Simple changes need no changes file. `set` edits one row as it is now, `add` adds one, and `delete` deletes one; each opens a proposal and prints its number, its checks and its link, like `propose`.

```
$ mosaic set 2t8nrcmcxv year=2023 summary="Gives people the right to know what is collected" -m "Fix the year

Source: https://oag.ca.gov/privacy/ccpa"
Opened #14: https://mosaic.sunlitfutures.com/#/p/14
checks pass

$ mosaic add laws name="Colorado AI Act" where=k3j9p2m7qx kind=statute year=2024 text=@sb24-205.pdf -m "Add the Colorado AI Act"
Uploaded sb24-205.pdf: 3a7bd3e2360a3d29eea436fcfb7e44c735d117c42d1c1835420b6b9942dd4f1b
Opened #15: https://mosaic.sunlitfutures.com/#/p/15
checks pass

$ mosaic delete 9qzv2m4kxp -m "A duplicate of 2t8nrcmcxv"
Opened #16: https://mosaic.sunlitfutures.com/#/p/16
checks pass
```

Each value is read as its column's kind says: numbers, `true` or `false`, dates like `2026-12-07`, a row id for a link. A list, links or files column takes several, as `tags=a tags=b` or `tags='["a","b"]'`. `@path` uploads a file for a file or files column; a files column keeps the files the row has and adds the new ones, unless `--replace`. `field=` with nothing after clears a column. An unknown column, a value of the wrong kind, a missing required column or a missing `-m` is refused before anything is sent, with the columns there are or the values that would work.

### Reading proposals

`mosaic proposal 14` shows each change column by column: what a column was and what it becomes, and in text, the words that changed, red and green on a terminal and marked `[-removed-]{+added+}` when piped. New rows list their values, deletes say so, and files show their name and size. Comments show under the change and column they are on, then the revisions (`--rev n` shows an older one) and the suggestions stacked on it. `mosaic diff 14` prints only the changes.

```
$ mosaic diff 14
1. edit laws 2t8nrcmcxv "California Consumer Privacy Act", read at version 3
   year: [-2018-] -> {+2023+}
   summary: Gives [-consumers-]{+people+} the right to know what is collected

$ mosaic proposals --state open --table laws
#14  open  checks pass  Fix the year  Ada Example  2h ago  1 comment
```

`mosaic proposals` takes `--state`, `--by <username>`, `--table <name>`, `--mine` and `--limit`.

### Filtering rows

`mosaic rows <table>` filters on the server, so it works the same on a table of any size.

```
$ mosaic rows laws --where year>=2020 --where kind=statute --sort -year --fields name,year --format table
id          name                             year
k7m2p9q4rv  Colorado AI Act                  2024
2t8nrcmcxv  California Consumer Privacy Act  2023
```

- `--where` takes a column, an operator and a value, and may be repeated; a row must match all of them. The operators are `=`, `!=`, `<`, `<=`, `>`, `>=`, `~` (contains, in any case), `:empty` and `:not-empty`; `year=` alone means empty and `year!=` not empty. On a list, links or files column, `=` means it holds that item. Values are read as the column's kind: numbers, dates, `true` or `false`, row ids for links.
- `--sort year` sorts by a column, smallest first, and `--sort -year` largest first; empty values go last. The default is newest change first.
- `--fields name,year` picks columns. `--limit n` says how many (100 by default), and `--all` pages through every row that matches.
- `--format` is `table` (the default on a terminal), `csv`, `jsonl` (the default when piped: one row per line) or `json`. `--json` prints the API's own answer.

`mosaic search <words> --table laws` searches one table.

A changes file is a list of changes, or `{"message": "...", "changes": [...]}`, in the shape under "Changes, by example" below. `mosaic proposal 12 --changes` prints a proposal's own changes file, to edit and pass to `mosaic edit 12` (your own) or `mosaic suggest 12` (anyone's). A proposal is kept even when its checks fail; `propose` lists the problems and exits 0, and `mosaic edit` fixes it.

### For agents

Every command takes `--json` and then prints the API's own JSON; errors go to stderr as `{"error", "status", "hint"}`. Exit codes: 0 done, 1 refused or failed (the message says why), 2 the command was typed wrong. `mosaic --help`:

```
Sign in
  login                          Sign in through the site; keeps a key for this computer
  logout                         Forget this computer's key and revoke it
  whoami                         Who you are signed in as, and whether vouched and email verified
  stamp [key add|list|revoke]    Sign what you propose and merge with your own key

Read
  tables                         Every table and what it means
  table <name>                   A table's columns and what each means
  rows <table>                   Rows of a table, filtered and sorted (--where, --sort, --fields, --all)
  show <row id>                  One row as it is now, or at an older version
  history <row id>               Every version of a row: who, when, why, what changed
  links <row id>                 Rows that link to a row or mention it
  search <words>                 Rows in any table with these words in any value
  log                            The newest commits to the record

Propose
  proposals                      Proposals, newest first (--state, --by, --table, --mine)
  proposal <num>                 One proposal whole: message, checks, changes, comments, revisions
  diff <num>                     Only a proposal's changes, column by column, for reading or piping
  set <row id> <field=value>...  Propose an edit of one row, field=value for each column
  add <table> <field=value>...   Propose a new row, field=value for each column
  delete <row id>                Propose deleting one row
  propose                        Open a proposal from a changes file
  edit <num>                     Save a new revision of your own proposal
  suggest <num>                  Suggest a revision of someone's proposal
  comment <num> <text>           Comment on a proposal, or on one column of one change
  withdraw <num>                 Withdraw your own open proposal

Files
  upload <path>...               Upload files; prints the name, size and sha256 of each
  download <sha256>              Download a file by its sha256

Update
  update                         Replace this program with the newest version from Mosaic

Every command takes --json (machine output), --url (another Mosaic) and --help.
Settings: /home/ada/.config/mosaic/config.json. MOSAIC_URL and MOSAIC_KEY override them.
```

Read `mosaic table <name>` before proposing: every column says what it means. Changes are numbered from 1, as checks and `mosaic proposal` show them.

To put a document in, `--attach column=path` uploads it and sets that file column in the same proposal (`n:column=path` names change n when the file has several). A `files` column keeps what the row already holds and adds the new file. `edit` and `suggest` take `--attach` too.

```
$ mosaic propose --file changes.json --message "Add the Colorado AI Act, with its text" --attach text=sb24-205.pdf
Uploaded sb24-205.pdf: 3a7bd3e2360a3d29eea436fcfb7e44c735d117c42d1c1835420b6b9942dd4f1b
Opened #13: https://mosaic.sunlitfutures.com/#/p/13
checks pass

$ mosaic download 3a7bd3e2360a3d29eea436fcfb7e44c735d117c42d1c1835420b6b9942dd4f1b
Saved sb24-205.pdf (PDF, 413 KB)
```

### How the sign-in works

- `POST /api/cli/start` with `{"client": "<computer name>"}` needs no account and returns `{code, link, poll_token, expires_in, interval}`. A code is eight consonants like `PRMD-VVSN` and lasts 10 minutes. One address can start 30 an hour.
- The link opens `#/cli/<code>` on the site. Signed out, it asks you to sign in first and comes back. Signed in, it shows the code and the name the command line gave, with Approve and Deny. Only a person signed in on the site can approve, never a key.
- The command line polls `POST /api/cli/poll` with `{"poll_token"}` and gets `pending`, `denied`, `expired`, or once, `approved` with a new key and the account. After that the request is `used`. The key is made at that moment, labeled like "mosaic CLI on ada-laptop, 2026-12-17", so it is never stored anywhere but on your computer. Requests are kept in `acct.cli_logins` (sql/09-cli.sql) with only a hash of the poll token.
- `POST /api/cli/logout` with a key revokes that key.
- The event log keeps each start, approval, denial, collected key and logout, never a poll still waiting and never a key.

`GET /api/search?q=words` finds live rows in every table with those words in any value (`&table=laws` for one table); the command line's `search` uses it.

`GET /api/rows?table=laws` lists a table's live rows. It takes `where` (repeat it; written like `year>=2020`, as above), `sort` (a column, or `-column`), `q` (words in any value), `limit` (at most 1000) and `offset`, and answers `{table, total, offset, rows, next}`, where `next` is the offset of the next page or null. Filters are checked against the table's columns and run as parameterized SQL over each row's current values. `GET /api/proposals` takes `state`, `by` (a username), `person`, `table`, `touches` (a row id) and `limit`, and each proposal says how many comments it has. `GET /api/cli/version` says which version of the command line the server has.

## Files

A row can carry the documents it comes from: a law's official text, a court's ruling, a dataset as published. A file is bytes that never change, named by their sha256, so the same bytes uploaded twice are the same file and anyone can check a download against its name.

- **Uploading** is `POST /api/files?name=report.pdf` with the file itself as the body (`content-type: application/octet-stream`). It needs a vouched account, signed in or with a key, and answers `{sha256, name, type, size, by, at, existed}`. A file is at most 25 MB, and one account may upload 100 files or 500 MB an hour. The first upload's name stands; `existed` says the bytes were there already.
- **Only a few kinds are taken**, told by the bytes, never by the name or type sent: PDF, PNG, JPEG, GIF, WebP, plain text (`.txt`, `.md`), CSV, JSON, and Word, Excel and PowerPoint files (docx, xlsx, pptx; not ones with macros). HTML, SVG, scripts and other zips are refused.
- **Uploading changes no row.** A table gets a `file` column (one file) or a `files` column (several), and a proposal sets it to the sha256. Its checks refuse a sha256 nobody uploaded. Diffs, history and proposals show each file by its name, kind and size.
- **Reading needs no account.** `GET /api/files/<sha256>` sends the bytes with the type Mosaic found, `X-Content-Type-Options: nosniff`, and a cache of an hour (a redaction can stop a file being sent). Images and PDFs open in the browser; anything else downloads. Nothing a file holds can run on Mosaic's own pages. `GET /api/files?ids=<sha256>,...` says what each file is.
- **What is known about each file** is in `ds.files` (sql/11-files.sql), append-only like the canon, and every upload goes in the event log.
- **Where the bytes go** is a setting (src/store.ts). With `MOSAIC_S3_BUCKET` they go in that S3 bucket under `files/<sha256>`, signed with the instance's role or `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY`, in `AWS_REGION`; the app needs `s3:PutObject` and `s3:GetObject` on `files/*`. Without it they go in the folder `MOSAIC_FILES_DIR` (by default `data/files`), as `<sha256>`. Moving them is a copy and a change of setting, since the database only holds sha256s.

## Stamps

Every commit is signed. Mosaic signs each one with its own key, and a person can sign what they propose and merge with theirs. Anyone can check every signature with nothing but the public keys, offline.

- **Mosaic's stamp.** When a proposal merges, the server signs the commit in the same transaction: an Ed25519 signature over the canonical JSON `{"hash":"<commit hash>","seq":<seq>,"what":"mosaic.commit"}`. The commit's hash already covers its header and the hash of the commit before it, so one stamp vouches for the whole history up to it. Commits made before stamps existed were stamped once when the server first started with its key, and are marked `backfilled`.
- **The public key.** `GET /api/stamps/key` lists every key Mosaic has stamped with, oldest first, with the one in use as `current`. A stamp names its key by id, the sha256 of the raw 32-byte public key. A new key is added when the server starts with one it hasn't used; stamps made with an older key stay valid. Mosaic's key since December 17, 2026:
  - id `a14a3b4965027d88c695a3794a5da5836edf8f68cc8b0c0de53123a8ffbc2999`
  - public key (base64, raw 32 bytes) `3Bnue1jGlFtasxwHulJtpUWmnnPs9+0tOYmq7g9Lqy0=`
- **Where they show.** `GET /api/commit/<seq>` and each log entry have `stamp` (key, sig, at, backfilled), and the page shows a Stamped mark on the commit; tap it for who signed and with which key. Keys and stamps are only ever added (`ds.stamp_keys`, `ds.commit_stamps`, sql/14-stamps.sql).
- **Check it yourself.** `mosaic verify` downloads `GET /api/export` (every commit with its header, every row and table version, every value, every stamp and key) and checks it on your computer: each commit follows the one before, each hash is the sha256 of its header, every version and value matches the hash its commit names, Mosaic's stamp on each commit holds, and every person's stamp holds. It says plainly what passed, lists any problem and exits 1 if there is one. `mosaic verify -o export.json` keeps the export; `mosaic verify --file export.json` checks a saved one. `GET /api/verify` runs the same checks on the server, against the database itself.
- **Redactions.** An export leaves out what is redacted: a hidden value's text, and the header of a redacted proposal's commit (its note in its place). Their hashes stay, so the chain still links and every stamp still checks; `mosaic verify` says how many hashes it took as given.
- **Running it.** The server reads its key from `MOSAIC_STAMP_KEY`, the 32-byte Ed25519 seed in base64; in production it comes from Parameter Store (`/sunlit/prod/mosaic-stamp-key`). Without one, a dev or test server uses a throwaway key, and production stamps nothing until the key is set, then stamps what it missed at the next start.

### Person stamps

A person can sign what they write and merge with their own key, so anyone can check who wrote a revision and who merged it without trusting Mosaic.

- **One command sets it up.** `mosaic stamp key add` makes an Ed25519 key on this computer. The private key stays in the config folder as `stamp-<account id>.pem`, readable only by you. The public key goes to Mosaic with a proof that you hold it. From then on every proposal, edit, suggestion and merge the command line sends for that account is stamped. `mosaic stamp` shows the state; `mosaic stamp key list` and `mosaic stamp key revoke <id>` manage keys. Without a key, everything works as before, unstamped.
- **A stamp signs hashes, not content.** It signs a canonical JSON statement (src/canon.ts). A revision's says `{"at","changes":sha256(canonical changes),"message":sha256(message),"on":<the proposal it is on, or null>,"person","what":"mosaic.revision"}`; a merge's says `{"at","changes":sha256(the revision's changes),"person","proposal","rev","what":"mosaic.merge"}`. A redaction never needs to hide one.
- **The server checks it before keeping it.** A request carries `"stamp": {"key","statement","sig"}` on `POST /api/proposals`, `proposal/<n>/revise` or `proposal/<n>/merge`. The key must be the acting account's and not revoked, the signature must hold, every field must match what is stored, a merge must name the newest revision, and `at` must be within 10 minutes. Anything else is refused with 400 and nothing is written.
- **Accepted suggestions keep their stamp.** When a suggestion becomes a proposal's next revision, its author's stamp comes with it; it named that proposal as the one it is on.
- **Where they show.** Each revision in `GET /api/proposal/<n>` has `stamp` (name, person, key, at) and `changes_hash`. `GET /api/commit/<seq>` and the log have `stamped_by`: the merged revision's author and the merger. `GET /api/stamps/keys?person=<id>` lists anyone's keys, revoked ones too. `GET /api/verify` checks every stamp (`stamps.people`), and `GET /api/export` has `person_keys` and `person_stamps`, each checkable with the public key alone.
- **Keys are revoked, never removed.** A revoked key stamps nothing new; what it stamped before still checks. Keys and stamps live in `acct.stamp_keys` and `ds.person_stamps` (sql/15-person-stamps.sql), and the database refuses any other change.

## Arbitration

The admin account is named Arbitration, and an AI agent acts as it: it reviews every edit proposal and each new revision, and decides flags. Any vouched account can flag a row version, a proposal, a comment or a file; Arbitration redacts it or dismisses the flag, with a reason. A redaction hides content on every read path, with "Redacted by Arbitration: <reason>" in its place, while the chain still verifies; only the admin account undoes one. Open proposals it hasn't acted on yet say "Waiting for Arbitration". Everything its agent does shows, read only, at `#/arbitration`. [docs/arbitration.md](docs/arbitration.md) has the commands, the API, the live feed and how its server signs in.

## Preview or real

The setting `mode` in `acct.settings` says whether the database holds the preview's example data or real data. The page shows its preview labels and example links only in preview mode, and the deploy refuses to reset a database marked real.

## Who wrote a row

Each row's page lists everyone whose words or values are still in it, most first, by what of theirs survives. Tapping a name highlights exactly what they wrote and lists their changes to the row. Text is credited by the characters each person added; other values go to whoever set them. A suggestion accepted into a proposal keeps its own author.

## Reading a commit

`GET /api/commit/<seq>` returns one commit whole: its message, the proposal and revision it merged, who merged it, everyone credited, and every row and table it changed. The log lists every author of each commit, not only who opened the proposal.

## The event log

Everything that happens is kept in `ev.events`, append-only like the canon, so later features (profiles, credit, how often data is used) can be built from real history. A write (signing up or in, proposing, merging, accepting, rejecting, withdrawing, commenting, vouching and taking a vouch back, each emailed code sent and each try at one) names the account that made it, its target, the rows it touched, and the reason if it was refused. A read never names an account: it carries only a reader id, a hash with a salt that changes every day, so readers can be counted without a record of what any one person looked at. Asking for a sign-in code names no account. No IP address, full user agent, password or code is stored. An app can name itself in an `x-mosaic-client` header.

## Try the browse page

The page is a React app in `web/` (Vite, TypeScript, Tailwind and [shadcn/ui](https://ui.shadcn.com) with its stock theme, light or dark as the device is set). The server serves what it builds, `web/dist`, as plain files.

`npm install`, `npm run web` (builds the page), then `node scripts/dev.ts`. It starts a throwaway database with a little example data and serves the page at http://localhost:8080. The admin account's password there is `admin-dev-only`. `MOSAIC_EMPTY=1` starts it with no tables or proposals. The page checks for new commits every few seconds and redraws, and reloads itself when the page's own code changes.

To work on the page, run `node scripts/dev.ts` and, in `web/`, `npm run dev`: Vite serves the page at http://localhost:5173 with changes showing as you save, and passes the API through to the server on 8080 (`API_PORT` to change it). `npm run check` in `web/` type-checks it.

How it is laid out: `web/src/components/ui` holds the shadcn components, added with its CLI (`npx shadcn@latest add <name>`) and left as shadcn writes them; `web/src/components/mosaic` holds Mosaic's own components built on them (state badges, tables, diffs, proposal cards, the log entry, empty and error states, file links, redactions, form fields); `web/src/pages` the screens, by area; `web/src/app` the frame (header, account menu, routes, live updates). Addresses are hash routes (`#/t/laws`, `#/r/<id>`, `#/p/12`), so links keep working.

To run it against a real database: `DATABASE_URL=postgres://mosaic:...@host/mosaic node src/server.ts` after `npm run web`, or build the `Dockerfile`, which builds the page too. `scripts/admin-account.ts` makes the admin account (password on stdin). `scripts/seed-example.ts` fills an empty preview with example accounts and proposals in every state, and refuses to touch one that has any proposal.

## How the record works

Mosaic holds **tables**, like spreadsheets. A `laws` table has columns like name, where and kind, and each **row** is one law.

**Nothing is overwritten.** When someone edits a row, the old version stays and a new one goes on top: version 1, 2, 3. You can read any row as it was at any version, see who changed it, when and why, and see exactly what changed between two versions. Deleting a row adds a version marked deleted; its earlier versions stay readable, and it can be restored.

**Changes come in commits.** A commit is a list of changes with a message saying why. It goes in whole or not at all. Each commit records the hash of the one before it, so the history is a chain: altering an old commit would break every hash after it.

**Two people can't overwrite each other.** An edit says which version it was based on. If the row changed since, the edit is refused and tells you the version it is at now, so you can read it again and redo your change.

**The database enforces this.** The tables accept new rows only. The app's database role cannot update or delete anything, and triggers refuse updates and deletes even from a superuser.

## Every table means something

A dataset like this rots when its tables and values stop meaning anything: a column holding `US_FEDERAL_LAW` next to `INDONESIA` next to `Indonesia (Republic of)`. Mosaic refuses that shape of mess in code:

- **Every table and every column must say what it means**, in plain words, or it is refused.
- **Links point at real rows.** A law's `where` column holds the id of a row in the `places` table, never loose text. Mosaic checks that the row exists and is in the right table. A `links` column holds several, like a bill's co-sponsors.
- **Columns can refuse silly values.** A number or date column may set a smallest and largest value (`min`, `max`), and a text or list column a longest (`max_length`), like a year between 1000 and 2100 or a summary of at most 600 characters.
- **Picklists take only the values on their list.** A column like `kind` (statute, regulation, executive order, treaty) refuses anything else until the value is added to the list.
- **Text can mention a row** as `[[id|words]]`, like `[[k3j9p2m7qx|Indonesia]]`. The id is checked on save, and every row can list what links to it or mentions it. Mentions use the id, not the name, so renaming a row never breaks them.
- **Nothing can point at a deleted row.** A row that others link to or mention can't be deleted until they change.
- **Changing a table can't break its rows.** Making a column required, or narrowing a picklist, is refused while rows exist that wouldn't fit.
- **Look-alike tables are flagged.** Adding `place` next to `places` comes back with a warning.

Three questions decide the shape of new data:

1. **Does it have facts of its own?** (Indonesia has a population and a government.) Then it is its own table, and other rows link to it.
2. **Do many other rows point at it?** Same answer: its own table.
3. **Would two of them share the same columns?** (A US law and an Indonesian law do.) Then they are one table, and what differs between them is a column.

A relationship with facts of its own is a table too. "Company X invested $2B in Lab Y in 2023" is a row in an `investments` table, with an investor link, a company link, an amount and a date.

Names are labels: a table or column has a stable id, so renaming one keeps the old name working and never touches a row.

## Changes, by example

```js
import { change } from './src/record.ts';

await change(db, { person: 'u_ada', name: 'Ada' }, 'Start with places and laws', [
  { op: 'type_add', name: 'places', description: 'A country, state or other place that makes its own laws', fields: [
    { name: 'name', datatype: 'text', required: true, description: 'Its common English name' },
    { name: 'part_of', datatype: 'link', to: 'places', description: 'The bigger place it belongs to, if any' }] },
  { op: 'type_add', name: 'laws', description: 'A law, regulation or order in force or proposed somewhere', fields: [
    { name: 'name', datatype: 'text', required: true, description: 'Its official name' },
    { name: 'where', datatype: 'link', to: 'places', required: true, description: 'The place it applies in' },
    { name: 'kind', datatype: 'enum', options: ['statute', 'regulation', 'executive_order', 'treaty'], required: true, description: 'What sort of law it is' }] },
  { op: 'put', type: 'places', key: 'eu', fields: { name: 'European Union' } },
  { op: 'put', type: 'laws', fields: { name: 'AI Act', where: '$eu', kind: 'regulation' } },
]);
```

The changes are `type_add`, `type_edit`, `field_add`, `field_edit`, `field_remove` (takes a column off; its values stay in every row's history), `field_restore`, `type_remove` (a table with no rows that nothing links to), `type_restore`, `put` (a new row, or a new version of one with `base`), `delete` and `restore`. Column types are `text`, `number`, `integer`, `boolean`, `date`, `datetime`, `url`, `enum` (a picklist), `list`, `link`, `links`, `file` and `files` (a sha256 from an upload, or several). `src/record.ts` has the details; `src/read.ts` reads tables, rows, history, differences, what links here, and the log.

## Running the tests

You need Node 22.18 or newer and Postgres 16 to 18 installed (the tests look in `/usr/lib/postgresql/<version>/bin`). Each run makes its own throwaway database and removes it after.

```sh
npm install
npm test
npm run check
```
