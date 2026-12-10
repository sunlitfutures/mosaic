# Mosaic

An open record of the world's knowledge, built by many people. Every change is kept, every change says who made it and why, and nothing is ever erased.

Mosaic is being built in stages. Each stage is one pull request, reviewed before the next begins.

| Stage | What it adds | Status |
|---|---|---|
| 1 | The record: tables, rows, links and versions | Done |
| — | A browse page: tables, rows, versions, what changed, what links here, the log | This pull request |
| 2 | Edit proposals: every change is proposed, checked, discussed and merged whole or not at all | Next |
| 3 | A web API and a `mosaic` command line | |
| 4 | Stamps: every change signed by its author | |
| 5 | Accounts and levels | |
| 6 | Pages to browse and review | |
| 7 | Files | |
| 8 | Running it on its own server | |

## Try the browse page

`npm install`, then `node scripts/dev.ts`. It starts a throwaway database with a little example data and serves the page at http://localhost:8080. It reads only; nothing on the page can change the record. The page checks for new commits every few seconds and redraws, and reloads itself when the page's own code changes.

To run it against a real database: `DATABASE_URL=postgres://mosaic:...@host/mosaic node src/server.ts`, or build the `Dockerfile`. `scripts/seed-example.ts` fills an empty preview database with the same example data and refuses to touch one that has any commit.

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

The changes are `type_add`, `type_edit`, `field_add`, `field_edit`, `put` (a new row, or a new version of one with `base`), `delete` and `restore`. Column types are `text`, `number`, `integer`, `boolean`, `date`, `datetime`, `url`, `enum` (a picklist), `list`, `link` and `links`. `src/record.ts` has the details; `src/read.ts` reads tables, rows, history, differences, what links here, and the log.

## Running the tests

You need Node 22.18 or newer and Postgres 16 to 18 installed (the tests look in `/usr/lib/postgresql/<version>/bin`). Each run makes its own throwaway database and removes it after.

```sh
npm install
npm test
npm run check
```
