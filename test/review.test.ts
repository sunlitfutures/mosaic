// Review, as people expect it: every problem shown at once, authors edit their own proposals, suggestions can be
// declined or brought up to date, leftovers close with a reason, table edits can't undo each other, columns can
// refuse silly values, and the database itself checks who merges and that the checks passed.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startDb, type TestDb } from './db.ts';
import { admin } from './land.ts';
import { accept, decline, get, merge, open, revise, type Actor } from '../src/proposals.ts';
import { applyOps, finish, tx, Work, write } from '../src/record.ts';
import { commit, log, tables } from '../src/read.ts';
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
async function tv(name: string): Promise<number> { return (await tables(t.db)).find((x) => x.name === name)!.version; }
async function state(num: number) { return (await get(t.db, num)).state; }

test('setup: places and laws, with limits on year and summary', async () => {
  const p = await open(t.db, ada, { message: 'Places and laws', changes: [
    { op: 'type_add', name: 'places', description: 'A country or other place that makes laws', fields: [
      { name: 'name', datatype: 'text', required: true, description: 'Its common English name' }] },
    { op: 'type_add', name: 'laws', description: 'A law in force or proposed somewhere', fields: [
      { name: 'name', datatype: 'text', required: true, description: 'Its official name' },
      { name: 'where', datatype: 'link', to: 'places', required: true, description: 'The place it applies in' },
      { name: 'kind', datatype: 'enum', options: ['statute', 'regulation'], required: true, description: 'What sort of law it is' },
      { name: 'year', datatype: 'integer', min: 1000, max: 2100, description: 'The year it passed' },
      { name: 'summary', datatype: 'text', max_length: 500, description: 'What it does, in a few sentences' }] },
    { op: 'put', type: 'places', key: 'eu', fields: { name: 'European Union' } },
    { op: 'put', type: 'laws', key: 'act', fields: { name: 'AI Act', where: '$eu', kind: 'regulation', year: 2024 } }] }, fast);
  assert.equal(p.checks.ok, true, JSON.stringify(p.checks.problems));
  for (const r of (await merge(t.db, admin, p.num)).commit.records) ids[r.key!] = r.id;
});

test('checks list every problem at once, each pointing at its change', async () => {
  const p = await open(t.db, ben, { message: 'A messy row', changes: [
    { op: 'put', type: 'places', fields: { name: 'Chile' } },
    { op: 'put', type: 'laws', fields: { year: -99999, summary: 'x'.repeat(600) } }] }, fast);
  assert.equal(p.checks.ok, false);
  const msgs = p.checks.problems.map((x) => x.message).join('\n');
  for (const w of [/name is required/, /where is required/, /kind is required/, /year must be between 1000 and 2100/, /summary must be at most 500 characters/]) assert.match(msgs, w);
  assert.ok(p.checks.problems.every((x) => x.change === 1), JSON.stringify(p.checks.problems));
});

test('an author edits their own proposal; nobody else can; credit stays with who wrote each part', async () => {
  const p = await open(t.db, ben, { message: 'Add Chile', changes: [{ op: 'put', type: 'places', fields: { name: 'Chille' } }] }, fast);
  await refused(revise(t.db, cy, p.num, { message: 'Add Chile', changes: [{ op: 'put', type: 'places', fields: { name: 'Chile' } }] }), 403, /only #\d+'s author can edit it/);
  const r = await revise(t.db, ben, p.num, { message: 'Add Chile (spelling fixed)', changes: [{ op: 'put', type: 'places', fields: { name: 'Chile' } }] });
  assert.equal(r.rev, 2);
  assert.equal(r.checks.ok, true);
  await refused(revise(t.db, ben, p.num, { message: 'Add Chile (spelling fixed)', changes: [{ op: 'put', type: 'places', fields: { name: 'Chile' } }] }), 409, /nothing changed/);
  const g = await get(t.db, p.num);
  assert.equal(g.rev, 2);
  assert.equal(g.revisions.length, 2);
  const old = await get(t.db, p.num, { rev: 1 });
  assert.equal(old.viewing_rev, 1);
  assert.equal((old.raw[0] as { fields: { name: string } }).fields.name, 'Chille', 'an older revision can still be read whole');
});

test('a suggestion that fell out of date is brought up to date by its author, then accepted; or declined with a reason', async () => {
  const p = await open(t.db, ada, { message: 'Add France', changes: [{ op: 'put', type: 'places', fields: { name: 'Frnace' } }] }, fast);
  const s = await open(t.db, ben, { message: 'Spelling', parent: p.num, changes: [{ op: 'put', type: 'places', fields: { name: 'France' } }] }, fast);
  const s2 = await open(t.db, cy, { message: 'Other idea', parent: p.num, changes: [{ op: 'put', type: 'places', fields: { name: 'French Republic' } }] }, fast);
  // Ada edits her own proposal, so both suggestions now stack on an older revision.
  await revise(t.db, ada, p.num, { message: 'Add France and Spain', changes: [
    { op: 'put', type: 'places', fields: { name: 'Frnace' } }, { op: 'put', type: 'places', fields: { name: 'Spain' } }] });
  assert.equal((await get(t.db, s.num)).stale, true);
  await refused(accept(t.db, ada, s.num), 409, /bring it up to date by editing it/);
  await refused(revise(t.db, ada, s.num, { message: 'x', changes: [] }), 400, /at least one/);
  await refused(revise(t.db, ada, s.num, { message: 'Spelling', changes: [{ op: 'put', type: 'places', fields: { name: 'France' } }] }), 403, /author/);
  const up = await revise(t.db, ben, s.num, { message: 'Spelling', changes: [
    { op: 'put', type: 'places', fields: { name: 'France' } }, { op: 'put', type: 'places', fields: { name: 'Spain' } }] });
  const g = await get(t.db, s.num);
  assert.equal(g.stale, false);
  assert.equal(g.parent_rev, 2);
  assert.equal(g.credit['1'], ada.person, 'Spain stays Ada\'s: it came from her revision');
  assert.equal(g.credit['0.name'], ben.person);
  assert.equal(up.rev, 2);
  // Decline: only the parent's author or the admin account, with a reason.
  await refused(decline(t.db, ben, s2.num, 'not this'), 403, /author or the admin account/);
  await refused(decline(t.db, ada, s2.num, ''), 400, /say why/);
  await refused(decline(t.db, ada, p.num, 'no thanks'), 409, /not a suggestion/);
  await decline(t.db, ada, s2.num, 'France is the common English name.');
  assert.equal(await state(s2.num), 'declined');
  const a = await accept(t.db, ada, s.num);
  assert.equal(a.rev, 3);
  assert.equal(await state(s.num), 'accepted');
});

test('suggestions left on a proposal that closes are closed with the reason', async () => {
  const p = await open(t.db, ada, { message: 'Add Peru', changes: [{ op: 'put', type: 'places', fields: { name: 'Peru' } }] }, fast);
  const s = await open(t.db, ben, { message: 'Republic of Peru', parent: p.num, changes: [{ op: 'put', type: 'places', fields: { name: 'Republic of Peru' } }] }, fast);
  const ss = await open(t.db, cy, { message: 'on top', parent: s.num, changes: [{ op: 'put', type: 'places', fields: { name: 'Peru (Republic)' } }] }, fast);
  await merge(t.db, admin, p.num);
  const g = await get(t.db, s.num);
  assert.equal(g.state, 'closed');
  assert.match(g.outcome!.reason!, /was merged into Mosaic/);
  assert.equal(await state(ss.num), 'closed', 'and what was stacked on it');
  // The database refuses closing a suggestion whose proposal is still open.
  const q = await open(t.db, ada, { message: 'Add Bolivia', changes: [{ op: 'put', type: 'places', fields: { name: 'Bolivia' } }] }, fast);
  const k = await open(t.db, ben, { message: 'Plurinational', parent: q.num, changes: [{ op: 'put', type: 'places', fields: { name: 'Bolivia (Plurinational State of)' } }] }, fast);
  await assert.rejects(t.db.query("INSERT INTO ds.outcomes (proposal, rev, kind, person, name, reason) VALUES ($1, 1, 'closed', $2, 'Ben', 'because')", [k.num, ben.person]), /closes on its own only once/);
});

test('two table edits can\'t undo each other: the second is out of date', async () => {
  const base = await tv('laws');
  const a = await open(t.db, ada, { message: 'Treaties count', changes: [{ op: 'field_edit', type: 'laws', base, field: 'kind', options: ['statute', 'regulation', 'treaty'] }] }, fast);
  const b = await open(t.db, ben, { message: 'Orders count', changes: [{ op: 'field_edit', type: 'laws', base, field: 'kind', options: ['statute', 'regulation', 'executive_order'] }] }, fast);
  const d = await open(t.db, cy, { message: 'Describe the year better', changes: [{ op: 'field_edit', type: 'laws', base, field: 'year', description: 'The year it first passed' }] }, fast);
  await merge(t.db, admin, a.num);
  const gb = await get(t.db, b.num);
  assert.equal(gb.checks!.ok, false);
  assert.match(gb.checks!.problems[0]!.message, /out of date: the options of table laws column kind changed/);
  await refused(merge(t.db, admin, b.num), 409, /out of date/);
  assert.equal((await get(t.db, d.num)).checks!.ok, true, 'a different part of the table carries forward');
  await merge(t.db, admin, d.num);
  await refused(open(t.db, ada, { message: 'no base', changes: [{ op: 'field_edit', type: 'laws', field: 'year', description: 'Year' }] }, fast).then((p) => { if (!p.checks.ok) throw new MosaicError(409, p.checks.problems[0]!.message); }), 409, /say which version of table laws/);
});

test('narrowing a limit is refused while rows would break it', async () => {
  const p = await open(t.db, ada, { message: 'Only this century', changes: [{ op: 'field_edit', type: 'laws', base: await tv('laws'), field: 'year', min: 2030 }] }, fast);
  assert.equal(p.checks.ok, false);
  assert.match(p.checks.problems[0]!.message, /would break rows already there.*year must be between 2030 and 2100/);
});

test('the database checks who merges and that the checks passed', async () => {
  const p = await open(t.db, ada, { message: 'Add Kenya', changes: [{ op: 'put', type: 'places', fields: { name: 'Kenya' } }] }, fast);
  const failing = await open(t.db, ada, { message: 'A law with no name', changes: [{ op: 'put', type: 'laws', fields: { kind: 'statute' } }] }, fast);
  const sneak = (person: Actor, check: boolean, num = p.num) => tx(t.db, async (c) => {
    const head = Number((await c.query<{ s: string }>('SELECT max(seq) AS s FROM ds.commits')).rows[0]!.s);
    const w = new Work(c);
    await w.load();
    await applyOps(w, [{ op: 'put', type: 'places', fields: { name: 'Kenya' } }]);
    await finish(w);
    if (check) await c.query("INSERT INTO ds.check_runs (proposal, rev, canon_seq, ok, problems) VALUES ($1, 1, $2, true, '[]')", [num, head]);
    const cm = await write(w, ada, 'Add Kenya', { proposal: { num, rev: 1 }, merged_by: person, authors: [ada] });
    await c.query("INSERT INTO ds.outcomes (proposal, rev, kind, person, name, commit_seq) VALUES ($1, 1, 'merged', $2, $3, $4)", [num, person.person, person.name, cm.seq]);
  });
  await assert.rejects(sneak(ben, true), /only an admin account merges/);
  // A proposal whose checks failed has no passing check to rest on, so even the admin account can't land it.
  await assert.rejects(sneak(admin, false, failing.num), /checks that passed against Mosaic just before it/);
  await assert.rejects(t.db.query("INSERT INTO ds.outcomes (proposal, rev, kind, person, name) VALUES ($1, 1, 'withdrawn', $2, 'Ben')", [p.num, ben.person]), /only a proposal's author withdraws it/);
  await assert.rejects(t.db.query("INSERT INTO ds.outcomes (proposal, rev, kind, person, name, reason) VALUES ($1, 1, 'rejected', $2, 'Ben', 'nope nope')", [p.num, ben.person]), /only an admin account rejects/);
  const m = await merge(t.db, admin, p.num);
  assert.ok(m.commit.seq > 0, 'the real merge goes through');
});

test('a commit opens whole, and the log credits everyone', async () => {
  const p = await open(t.db, ada, { message: 'Add Ghana', changes: [{ op: 'put', type: 'places', fields: { name: 'Gana' } }] }, fast);
  const s = await open(t.db, ben, { message: 'Add Ghana', parent: p.num, changes: [{ op: 'put', type: 'places', fields: { name: 'Ghana' } }] }, fast);
  await accept(t.db, ada, s.num);
  const m = await merge(t.db, admin, p.num);
  const c = await commit(t.db, m.commit.seq);
  assert.equal(c.proposal!.num, p.num);
  assert.equal(c.merged_by!.person, admin.person);
  assert.deepEqual(c.authors.map((x) => x.person).sort(), [ada.person, ben.person].sort());
  assert.equal(c.records.length, 1);
  assert.equal(c.records[0]!.title, 'Ghana');
  assert.equal(c.records[0]!.table, 'places');
  const top = (await log(t.db, { limit: 1 }))[0]!;
  assert.equal(top.proposal, p.num);
  assert.equal(top.authors.length, 2);
  await refused(commit(t.db, 99999), 404, /no commit/);
});
