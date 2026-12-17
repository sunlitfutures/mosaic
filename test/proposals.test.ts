// Stage 2a: edit proposals are the only way into the canon. Kept even when failing, checked on the end result,
// merged whole by the admin account only, stacked suggestions accepted by the author, and safe under races.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startDb, type TestDb } from './db.ts';
import { admin } from './land.ts';
import { accept, comment, get, list, merge, open, reject, withdraw, type Actor } from '../src/proposals.ts';
import { applyOps, finish, tx, Work, write } from '../src/record.ts';
import { row } from '../src/read.ts';
import { endSession, newSession, sessions, signin, signup } from '../src/accounts.ts';
import { MosaicError } from '../src/errors.ts';

let t: TestDb;
const ada: Actor = { person: 'u_ada0000000', name: 'Ada Example' };
const ben: Actor = { person: 'u_ben0000000', name: 'Ben Example' };
const cy: Actor = { person: 'u_cy00000000', name: 'Cy Example' };
const fast = { noWait: true };
const ids: Record<string, string> = {};

before(async () => { t = await startDb(); });
after(async () => { await t.stop(); });

async function refused(p: Promise<unknown>, status: number, words: RegExp) {
  await assert.rejects(p, (e: unknown) => {
    assert.ok(e instanceof MosaicError, `not a MosaicError: ${String(e)}`);
    assert.equal(e.status, status, e.message);
    assert.match(e.message, words);
    return true;
  });
}

test('order never matters: rows can come before the table they go in', async () => {
  const p = await open(t.db, ada, { message: 'Start with places', changes: [
    { op: 'put', type: 'places', key: 'us', fields: { name: 'United States' } },
    { op: 'put', type: 'places', key: 'ca', fields: { name: 'California', part_of: '$us' } },
    { op: 'type_add', name: 'places', description: 'A country, state or other place that makes its own laws', fields: [
      { name: 'name', datatype: 'text', required: true, description: 'Its common English name' },
      { name: 'part_of', datatype: 'link', to: 'places', description: 'The bigger place it belongs to' },
      { name: 'note', datatype: 'text', description: 'Anything else worth knowing' }] }] }, fast);
  assert.equal(p.checks.ok, true, JSON.stringify(p.checks.problems));
  const m = await merge(t.db, admin, p.num);
  for (const r of m.commit.records) ids[r.key!] = r.id;
  assert.equal(m.commit.seq, 1);
});

test('a failing proposal is kept, with its reasons, and cannot merge, even by the admin account', async () => {
  const p = await open(t.db, ben, { message: 'Add Brazil as part of nowhere', changes: [
    { op: 'put', type: 'places', fields: { name: 'Brazil', part_of: 'Somewhere' } }] }, fast);
  assert.equal(p.checks.ok, false);
  assert.match(p.checks.problems[0]!.message, /part_of must be a link to one row/);
  const l = await list(t.db);
  assert.equal(l.find((x) => x.num === p.num)!.state, 'open');
  assert.equal(l.find((x) => x.num === p.num)!.checks!.ok, false);
  await refused(merge(t.db, admin, p.num), 409, /checks are failing/);
  await refused(merge(t.db, ben, p.num), 403, /only the admin account merges/);
  ids.brazil = String(p.num);
});

test('a suggestion stacks on a proposal, can fix it, and goes into it, never straight into the canon', async () => {
  const parent = Number(ids.brazil);
  const s = await open(t.db, cy, { parent, message: 'Brazil is not part of anything; drop part_of', changes: [
    { op: 'put', type: 'places', fields: { name: 'Brazil' } }] }, fast);
  assert.equal(s.checks.ok, true);
  await refused(merge(t.db, admin, s.num), 409, /goes into that proposal/);
  await refused(accept(t.db, cy, s.num), 403, /author or the admin account/);
  // Stacking goes on: a suggestion on the suggestion.
  const s2 = await open(t.db, ada, { parent: s.num, message: 'Add a note too', changes: [
    { op: 'put', type: 'places', fields: { name: 'Brazil', note: 'Largest country in South America' } }] }, fast);
  const fam = await get(t.db, s2.num);
  assert.deepEqual(fam.family.map((x) => [x.num, x.parent]), [[parent, null], [s.num, parent], [s2.num, s.num]]);
  // Ben, the author, accepts Cy's suggestion: it becomes revision 2 of his proposal, which now passes.
  const a = await accept(t.db, ben, s.num);
  assert.deepEqual(a, { num: s.num, into: parent, rev: 2 });
  const g = await get(t.db, parent);
  assert.equal(g.rev, 2);
  assert.equal(g.checks!.ok, true);
  assert.equal(g.revisions[1]!.from, s.num);
  assert.equal(g.credit['0.name'], ben.person, 'the name Ben wrote stays his');
  assert.equal(g.credit['0'], cy.person, 'the change as a whole is Cy\'s now: Cy took part_of out');
  assert.equal((await get(t.db, s.num)).state, 'accepted');
  assert.equal((await get(t.db, s2.num)).parent_state, 'accepted');
  const m = await merge(t.db, admin, parent);
  assert.equal(m.commit.records.length, 1);
  const h = (await t.db.query<{ header: string }>('SELECT header FROM ds.commits WHERE seq = $1', [m.commit.seq])).rows[0]!.header;
  const header = JSON.parse(h);
  assert.equal(header.v, 2);
  assert.deepEqual(header.proposal, { num: parent, rev: 2 });
  assert.equal(header.author.person, ben.person, 'the commit is by the proposal\'s author');
  assert.equal(header.merged_by.person, admin.person, 'the admin account shows only as merged by');
  assert.deepEqual(header.authors.map((x: { person: string }) => x.person).sort(), [ben.person, cy.person].sort(), 'everyone who took part is credited');
});

test('a suggestion built on an older revision must be revised before it can be accepted', async () => {
  const p = await open(t.db, ada, { message: 'Note on California', changes: [{ op: 'put', record: ids.ca, base: 1, fields: { note: 'A US state' } }] }, fast);
  const s1 = await open(t.db, ben, { parent: p.num, message: 'Sharper note', changes: [{ op: 'put', record: ids.ca, base: 1, fields: { note: 'The most populous US state' } }] }, fast);
  const s2 = await open(t.db, cy, { parent: p.num, message: 'Other note', changes: [{ op: 'put', record: ids.ca, base: 1, fields: { note: 'On the Pacific coast' } }] }, fast);
  await accept(t.db, ada, s1.num);
  const g = await get(t.db, s2.num);
  assert.equal(g.stale, true);
  await refused(accept(t.db, ada, s2.num), 409, /newer revision/);
  const pg2 = await get(t.db, p.num);
  assert.equal(pg2.credit['0.note'], ben.person, 'the note Ben wrote is credited to Ben');
  await merge(t.db, admin, p.num);
  assert.equal((await row(t.db, ids.ca)).fields.note, 'The most populous US state');
});

test('different columns carry forward; the same column goes out of date when another merge changes it', async () => {
  const a = await open(t.db, ada, { message: 'Rename', changes: [{ op: 'put', record: ids.us, base: 1, fields: { name: 'United States of America' } }] }, fast);
  const b = await open(t.db, ben, { message: 'Note', changes: [{ op: 'put', record: ids.us, base: 1, fields: { note: 'A federal republic' } }] }, fast);
  const c = await open(t.db, cy, { message: 'Other name', changes: [{ op: 'put', record: ids.us, base: 1, fields: { name: 'USA' } }] }, fast);
  await merge(t.db, admin, a.num);
  // The merge re-ran every open proposal's checks in the same transaction.
  assert.equal((await get(t.db, b.num)).checks!.ok, true);
  const gc = await get(t.db, c.num);
  assert.equal(gc.checks!.ok, false);
  assert.equal(gc.checks!.current, true);
  assert.match(gc.checks!.problems[0]!.message, /out of date: name of United States of America changed since version 1 \(it is at version 2 now\)/);
  await merge(t.db, admin, b.num);
  const us = await row(t.db, ids.us);
  assert.equal(us.version, 3);
  assert.equal(us.fields.name, 'United States of America');
  assert.equal(us.fields.note, 'A federal republic');
  await refused(merge(t.db, admin, c.num), 409, /out of date/);
});

test('reject needs the admin account and a reason; withdraw is the author\'s; a closed proposal stays closed', async () => {
  const p = await open(t.db, ben, { message: 'Note', changes: [{ op: 'put', record: ids.us, base: 3, fields: { note: 'A monarchy' } }] }, fast);
  await refused(reject(t.db, ben, p.num, 'nope'), 403, /admin/);
  await refused(reject(t.db, admin, p.num, ''), 400, /say why/);
  await reject(t.db, admin, p.num, 'The United States is a federal republic, not a monarchy.');
  await refused(merge(t.db, admin, p.num), 409, /is rejected/);
  const q = await open(t.db, ben, { message: 'Note again', changes: [{ op: 'put', record: ids.us, base: 3, fields: { note: 'A republic' } }] }, fast);
  await refused(withdraw(t.db, ada, q.num), 403, /author/);
  await withdraw(t.db, ben, q.num);
  assert.equal((await get(t.db, q.num)).state, 'withdrawn');
  await comment(t.db, ada, q.num, { body: 'Fair enough.' });
  await comment(t.db, cy, q.num, { body: 'Is this the right column?', change: 0, column: 'note' });
  const g = await get(t.db, q.num);
  assert.deepEqual(g.comments.map((x) => [x.by.name, x.change, x.column]), [['Ada Example', null, null], ['Cy Example', 0, 'note']]);
});

test('one proposal a minute for an account, for now', async () => {
  const dee: Actor = { person: 'u_dee0000000', name: 'Dee Example' };
  await open(t.db, dee, { message: 'One', changes: [{ op: 'put', type: 'places', fields: { name: 'Chile' } }] });
  await refused(open(t.db, dee, { message: 'Two', changes: [{ op: 'put', type: 'places', fields: { name: 'Peru' } }] }), 429, /one proposal a minute/);
});

test('nothing reaches the canon any other way: a commit with no merge is refused by the database', async () => {
  await assert.rejects(tx(t.db, async (c) => {
    const w = new Work(c);
    await w.load();
    await applyOps(w, [{ op: 'put', type: 'places', fields: { name: 'Sneaky' } }]);
    await finish(w);
    await write(w, ada, 'sneak in', { proposal: { num: 1, rev: 1 }, merged_by: admin, authors: [ada] });
  }), /not the merge of a proposal/);
  const n = (await t.db.query<{ n: string }>("SELECT count(*) AS n FROM ds.blobs WHERE text = '\"Sneaky\"'")).rows[0]!.n;
  assert.equal(Number(n), 0, 'nothing of it was kept');
});

test('two merges at once: one wins, the other finds it already merged or out of date', async () => {
  const p = await open(t.db, ada, { message: 'Note', changes: [{ op: 'put', record: ids.ca, base: 2, fields: { note: 'Golden State' } }] }, fast);
  const r1 = await Promise.allSettled([merge(t.db, admin, p.num), merge(t.db, admin, p.num)]);
  assert.deepEqual(r1.map((x) => x.status).sort(), ['fulfilled', 'rejected']);
  const a = await open(t.db, ada, { message: 'A', changes: [{ op: 'put', record: ids.ca, base: 3, fields: { note: 'A' } }] }, fast);
  const b = await open(t.db, ben, { message: 'B', changes: [{ op: 'put', record: ids.ca, base: 3, fields: { note: 'B' } }] }, fast);
  const r2 = await Promise.allSettled([merge(t.db, admin, a.num), merge(t.db, admin, b.num)]);
  assert.deepEqual(r2.map((x) => x.status).sort(), ['fulfilled', 'rejected']);
  assert.match(String((r2.find((x) => x.status === 'rejected') as PromiseRejectedResult).reason.message), /out of date/);
  assert.equal((await row(t.db, ids.ca)).version, 4);
});

test('accounts: sign up, sign in, several sessions, wrong password refused', async () => {
  const a = await signup(t.db, { username: 'Ada_X', name: 'Ada Example', password: 'correct horse' });
  assert.equal(a.username, 'ada_x');
  await refused(signup(t.db, { username: 'ada_x', name: 'Other', password: 'correct horse' }), 409, /taken/);
  await refused(signup(t.db, { username: 'b', name: 'B', password: 'short' }), 400, /username/);
  await refused(signin(t.db, 'ada_x', 'wrong password'), 401, /do not match/);
  const b = await signup(t.db, { username: 'ben_x', name: 'Ben Example', password: 'battery staple' });
  const ta = await newSession(t.db, (await signin(t.db, 'ada_x', 'correct horse')).id);
  const tb = await newSession(t.db, b.id);
  assert.deepEqual((await sessions(t.db, [ta, tb, 'nonsense'])).map((s) => s.account.username), ['ada_x', 'ben_x']);
  await endSession(t.db, ta);
  assert.deepEqual((await sessions(t.db, [ta, tb])).map((s) => s.account.username), ['ben_x']);
});

test('a merged table change still shows the table as it read it; a long title ends at its first sentence', async () => {
  const msg = 'Say more about what a place is, so people know which places belong here and which do not belong at all. It was too short to tell, and two people asked about cities this week alone.';
  const p = await open(t.db, cy, { message: msg, changes: [{ op: 'type_edit', type: 'places', base: 1, description: 'A country, state, city or other place that makes its own laws' }] }, fast);
  assert.equal(p.checks.ok, true, JSON.stringify(p.checks.problems));
  await merge(t.db, admin, p.num);
  const g = await get(t.db, p.num);
  assert.equal((g.changes[0] as { was?: { description: string } }).was?.description, 'A country, state or other place that makes its own laws');
  assert.equal(g.title, 'Say more about what a place is, so people know which places belong here and which do not belong at all.');
});
