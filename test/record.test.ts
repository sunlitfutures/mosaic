// Stage 1: the record. Tables that mean something, rows that link to real rows, versions that are never lost.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startDb, type TestDb } from './db.ts';
import type { Author } from '../src/record.ts';
import { land as change } from './land.ts';
import { diff, history, linksHere, log, row, rows, tables } from '../src/read.ts';
import { MosaicError } from '../src/errors.ts';
import { canon, sha } from '../src/canon.ts';

let t: TestDb;
const ada: Author = { person: 'u_ada', name: 'Ada Example' };
const ben: Author = { person: 'u_ben', name: 'Ben Example' };
const ids: Record<string, string> = {};

before(async () => { t = await startDb(); });
after(async () => { await t.stop(); });

/** The error a change is refused with. */
/** The version a table is at now: a table change names it, like a row edit names the row's version. */
async function tv(name: string): Promise<number> { return (await tables(t.db)).find((x) => x.name === name)!.version; }

async function refused(p: Promise<unknown>, status: number, words: RegExp) {
  await assert.rejects(p, (e: unknown) => {
    assert.ok(e instanceof MosaicError, `not a MosaicError: ${String(e)}`);
    assert.equal(e.status, status, e.message);
    assert.match(e.message, words);
    return true;
  });
}

test('a table must say what it means, and so must each column', async () => {
  await refused(change(t.db, ada, 'places', [{ op: 'type_add', name: 'places', fields: [{ name: 'name', datatype: 'text', description: 'Its common English name' }] }]),
    400, /say what it means/);
  await refused(change(t.db, ada, 'places', [{ op: 'type_add', name: 'places', description: 'A country, state or other place with its own laws', fields: [{ name: 'name', datatype: 'text' }] }]),
    400, /column 1 \(name\): say what it means/);
});

test('a link column must name the table it points at', async () => {
  await refused(change(t.db, ada, 'laws', [{ op: 'type_add', name: 'laws', description: 'A law', fields: [
    { name: 'name', datatype: 'text', description: 'Its official name' },
    { name: 'where', datatype: 'link', description: 'The place it applies in' }] }]), 400, /must say which table it points at/);
});

test('places and laws: the law links to a real place, never loose text', async () => {
  const w = await change(t.db, ada, 'Start with places and laws', [
    { op: 'type_add', name: 'places', description: 'A country, state or other place that makes its own laws', fields: [
      { name: 'name', datatype: 'text', required: true, description: 'Its common English name' },
      { name: 'level', datatype: 'enum', options: ['union', 'country', 'state'], required: true, description: 'What kind of place it is' },
      { name: 'part_of', datatype: 'link', to: 'places', description: 'The bigger place it belongs to, if any' }] },
    { op: 'type_add', name: 'laws', description: 'A law, regulation or order in force or proposed somewhere', fields: [
      { name: 'name', datatype: 'text', required: true, description: 'Its official name' },
      { name: 'where', datatype: 'link', to: 'places', required: true, description: 'The place it applies in' },
      { name: 'kind', datatype: 'enum', options: ['statute', 'regulation', 'executive_order', 'treaty'], required: true, description: 'What sort of law it is' },
      { name: 'year', datatype: 'integer', description: 'The year it passed or was proposed' },
      { name: 'summary', datatype: 'text', description: 'What it does, in a few sentences' }] },
    { op: 'put', type: 'places', key: 'us', fields: { name: 'United States', level: 'country' } },
    { op: 'put', type: 'places', key: 'ca', fields: { name: 'California', level: 'state', part_of: '$us' } },
    { op: 'put', type: 'places', key: 'id', fields: { name: 'Indonesia', level: 'country' } },
    { op: 'put', type: 'places', key: 'eu', fields: { name: 'European Union', level: 'union' } },
  ]);
  assert.equal(w.seq, 1);
  for (const r of w.records) ids[r.key!] = r.id;
  assert.deepEqual(w.tables.map((x) => x.name).sort(), ['laws', 'places']);

  // "US_FEDERAL_LAW" is two answers: where (the United States) and kind (statute).
  const law = await change(t.db, ben, 'Add the EU AI Act', [
    { op: 'put', type: 'laws', key: 'act', fields: { name: 'AI Act', where: ids.eu, kind: 'regulation', year: 2024, summary: 'Risk-based rules for AI systems.' } }]);
  ids.act = law.records[0]!.id;

  await refused(change(t.db, ben, 'loose text', [{ op: 'put', type: 'laws', fields: { name: 'X', where: 'INDONESIA', kind: 'statute' } }]), 400, /where must be a link to one row/);
  await refused(change(t.db, ben, 'no such row', [{ op: 'put', type: 'laws', fields: { name: 'X', where: 'abcdefghjk', kind: 'statute' } }]), 400, /not a row/);
  await refused(change(t.db, ben, 'wrong table', [{ op: 'put', type: 'laws', fields: { name: 'X', where: ids.act, kind: 'statute' } }]), 400, /must point at a row of places, not laws/);
});

test('a picklist takes only the values on its list', async () => {
  await refused(change(t.db, ben, 'odd kind', [{ op: 'put', type: 'laws', fields: { name: 'X', where: ids.id, kind: 'US_FEDERAL_LAW' } }]), 400, /kind must be one of: statute, regulation/);
  // A reviewer adds a value to the list, then it works.
  await change(t.db, ada, 'Court rulings count as laws here', [{ op: 'field_edit', type: 'laws', base: await tv('laws'), field: 'kind', options: ['statute', 'regulation', 'executive_order', 'treaty', 'court_ruling'] }]);
  const w = await change(t.db, ben, 'A ruling', [{ op: 'put', type: 'laws', fields: { name: 'A ruling', where: ids.id, kind: 'court_ruling' } }]);
  ids.ruling = w.records[0]!.id;
});

test('required columns, unknown columns, and wrong values are refused', async () => {
  await refused(change(t.db, ben, 'no name', [{ op: 'put', type: 'laws', fields: { where: ids.id, kind: 'statute' } }]), 400, /name is required/);
  await refused(change(t.db, ben, 'typo', [{ op: 'put', type: 'laws', fields: { name: 'X', where: ids.id, kind: 'statute', yaer: 2020 } }]), 400, /no column "yaer"/);
  await refused(change(t.db, ben, 'bad year', [{ op: 'put', type: 'laws', fields: { name: 'X', where: ids.id, kind: 'statute', year: 'soon' } }]), 400, /year must be a whole number/);
});

test('an edit is a new version, and must say which version it was based on', async () => {
  await refused(change(t.db, ben, 'no base', [{ op: 'put', record: ids.act, fields: { year: 2025 } }]), 409, /say which version/);
  const w = await change(t.db, ben, 'It entered into force in 2024; the summary was thin', [
    { op: 'put', record: ids.act, base: 1, fields: { summary: 'Risk-based rules for AI systems sold or used in the EU.' } }]);
  assert.equal(w.records[0]!.version, 2);
  // Someone who read version 1 cannot overwrite a column changed in version 2 (different columns carry
  // forward; test/proposals.test.ts shows that).
  await refused(change(t.db, ada, 'stale', [{ op: 'put', record: ids.act, base: 1, fields: { summary: 'Rules for AI.' } }]), 409, /out of date: summary of AI Act changed since version 1 \(it is at version 2 now\)/);

  const now = await row(t.db, ids.act);
  assert.equal(now.version, 2);
  assert.equal(now.fields.summary, 'Risk-based rules for AI systems sold or used in the EU.');
  assert.equal(now.by.name, 'Ben Example');
  const old = await row(t.db, ids.act, 1);
  assert.equal(old.fields.summary, 'Risk-based rules for AI systems.');

  const h = await history(t.db, ids.act);
  assert.deepEqual(h.map((x) => x.version), [2, 1]);
  assert.deepEqual(h[0]!.changed, ['summary']);
  assert.match(h[0]!.why, /summary was thin/);

  const d = await diff(t.db, ids.act);
  assert.deepEqual(d.changes, [{ column: 'summary', from: 'Risk-based rules for AI systems.', to: 'Risk-based rules for AI systems sold or used in the EU.' }]);
});

test('text can mention a row as [[id|words]], checked like a link', async () => {
  await refused(change(t.db, ben, 'bad mention', [{ op: 'put', record: ids.act, base: 2, fields: { summary: 'Compare [[abcdefghjk|nothing]].' } }]), 400, /mentions abcdefghjk, which is not a row/);
  await change(t.db, ben, 'Point to the Indonesian ruling', [
    { op: 'put', record: ids.act, base: 2, fields: { summary: `Risk-based rules for AI systems sold or used in the EU. Compare [[${ids.ruling}|the Indonesian ruling]].` } }]);
  const here = await linksHere(t.db, ids.ruling);
  assert.deepEqual(here, [{ record: ids.act, type: 'laws', field: 'summary', how: 'mention' }]);
  const eu = await linksHere(t.db, ids.eu);
  assert.deepEqual(eu, [{ record: ids.act, type: 'laws', field: 'where', how: 'link' }]);
});

test('a links column holds several links, each to a real row of its table', async () => {
  await change(t.db, ada, 'Laws can also apply in more places', [
    { op: 'field_add', type: 'laws', name: 'also_in', datatype: 'links', to: 'places', description: 'Other places it applies in' }]);
  await refused(change(t.db, ben, 'dupes', [{ op: 'put', record: ids.ruling, base: 1, fields: { also_in: [ids.us, ids.us] } }]), 400, /links to different rows/);
  await refused(change(t.db, ben, 'wrong table', [{ op: 'put', record: ids.ruling, base: 1, fields: { also_in: [ids.us, ids.act] } }]), 400, /must point at a row of places/);
  await change(t.db, ben, 'Applies in two more', [{ op: 'put', record: ids.ruling, base: 1, fields: { also_in: [ids.us, ids.ca] } }]);
  assert.deepEqual((await linksHere(t.db, ids.ca)).map((x) => x.how), ['link']);
});

test('a row others link to or mention cannot be deleted until they change', async () => {
  await refused(change(t.db, ada, 'remove Indonesia', [{ op: 'delete', record: ids.id, base: 1 }]), 400, /links to it in where/);
  await refused(change(t.db, ada, 'remove the ruling', [{ op: 'delete', record: ids.ruling, base: 2 }]), 400, /mentions it in summary/);
});

test('a delete is a version, and restore brings an older version back', async () => {
  const del = await change(t.db, ada, 'Remove the ruling and the mention of it', [
    { op: 'put', record: ids.act, base: 3, fields: { summary: 'Risk-based rules for AI systems sold or used in the EU.' } },
    { op: 'delete', record: ids.ruling, base: 2 }]);
  assert.deepEqual(del.records.map((r) => r.op).sort(), ['delete', 'put']);
  const gone = await row(t.db, ids.ruling);
  assert.equal(gone.deleted, true);
  assert.deepEqual(gone.fields, {});
  assert.equal((await row(t.db, ids.ruling, 2)).fields.name, 'A ruling');
  assert.ok(!(await rows(t.db, 'laws')).rows.some((r) => r.id === ids.ruling));

  await change(t.db, ada, 'It was right after all', [{ op: 'restore', record: ids.ruling, base: 3, version: 2 }]);
  const back = await row(t.db, ids.ruling);
  assert.equal(back.version, 4);
  assert.equal(back.fields.name, 'A ruling');
});

test('renaming a column keeps the old name working, and values follow', async () => {
  await change(t.db, ada, 'Call it title', [{ op: 'field_edit', type: 'laws', base: await tv('laws'), field: 'name', name: 'title' }]);
  assert.equal((await row(t.db, ids.act)).fields.title, 'AI Act');
  await change(t.db, ben, 'Old name still works', [{ op: 'put', record: ids.act, base: 4, fields: { name: 'Artificial Intelligence Act' } }]);
  assert.equal((await row(t.db, ids.act)).fields.title, 'Artificial Intelligence Act');
});

test('a table change that would break rows already there is refused', async () => {
  await refused(change(t.db, ada, 'year required', [{ op: 'field_edit', type: 'laws', base: await tv('laws'), field: 'year', required: true }]), 400, /would break rows already there/);
});

test('a commit is all or nothing', async () => {
  const before = (await log(t.db, { limit: 1 }))[0]!.seq;
  await refused(change(t.db, ben, 'two changes, one bad', [
    { op: 'put', type: 'places', fields: { name: 'Brazil', level: 'country' } },
    { op: 'put', type: 'places', fields: { name: 'Nowhere', level: 'planet' } }]), 400, /level must be one of/);
  assert.equal((await log(t.db, { limit: 1 }))[0]!.seq, before);
  assert.ok(!(await rows(t.db, 'places', { q: 'Brazil' })).rows.length);
});

test('a table that looks like one already there comes back with a warning', async () => {
  const w = await change(t.db, ada, 'oops', [{ op: 'type_add', name: 'place', description: 'A place', fields: [{ name: 'name', datatype: 'text', description: 'Its name' }] }]);
  assert.deepEqual(w.look_alike_tables, [{ name: 'place', like: ['places'] }]);
});

test('the tables list says what each table means and how many rows it has', async () => {
  const all = await tables(t.db);
  const laws = all.find((x) => x.name === 'laws')!;
  assert.match(laws.description, /law, regulation or order/);
  assert.equal(laws.rows, 2);
  assert.equal(all.find((x) => x.name === 'places')!.rows, 4);
});

test('the history is a chain: each commit names the one before, and its hash covers its header', async () => {
  const r = await t.admin.query<{ seq: string; hash: string; parent: string | null; header: string }>('SELECT seq, hash, parent, header FROM ds.commits ORDER BY seq');
  let prev: string | null = null;
  for (const c of r.rows) {
    assert.equal(c.parent, prev);
    assert.equal(sha(c.header), c.hash);
    assert.equal(canon(JSON.parse(c.header)), c.header);
    prev = c.hash;
  }
});

test('nothing is ever changed or removed, not even by a superuser', async () => {
  await assert.rejects(t.db.query('UPDATE ds.versions SET op = $1', ['delete']), /permission denied/);
  await assert.rejects(t.db.query('DELETE FROM ds.commits'), /permission denied/);
  await assert.rejects(t.admin.query('UPDATE ds.versions SET op = $1', ['delete']), /append-only/);
  await assert.rejects(t.admin.query('DELETE FROM ds.blobs'), /append-only/);
  await assert.rejects(t.admin.query('TRUNCATE ds.commits CASCADE'), /append-only/);
  // A commit slipped in by hand with a hash that does not cover its header is refused.
  const head = (await t.admin.query<{ seq: string; hash: string }>('SELECT seq, hash FROM ds.commits ORDER BY seq DESC LIMIT 1')).rows[0]!;
  await assert.rejects(t.admin.query(
    `INSERT INTO ds.commits (seq, hash, parent, header, at, person, name, kind, message) VALUES ($1, $2, $3, '{}', now(), 'x', 'x', 'change', 'x')`,
    [Number(head.seq) + 1, 'a'.repeat(64), head.hash]), /hash must be the sha256/);
});

test('removing a column: it stops showing and taking values, its values stay in history', async () => {
  const [made] = await change(t.db, ada, 'Notes on places', [
    { op: 'type_add', name: 'notes', description: 'A short note', fields: [
      { name: 'text', datatype: 'text', description: 'What it says' },
      { name: 'source', datatype: 'text', description: 'Where it comes from' }] },
    { op: 'put', type: 'notes', key: 'n', fields: { text: 'A note', source: 'A book' } }]).then((w) => w.records);
  const id = made!.id;
  await refused(change(t.db, ada, 'no base', [{ op: 'field_remove', type: 'notes', field: 'source' }]), 409, /say which version of table notes/);
  await change(t.db, ada, 'Sources go in files', [{ op: 'field_remove', type: 'notes', base: await tv('notes'), field: 'source' }]);
  const r = await row(t.db, id);
  assert.deepEqual(r.fields, { text: 'A note' });
  assert.equal((await tables(t.db)).find((x) => x.name === 'notes')!.spec.removed![0]!.name, 'source');
  await refused(change(t.db, ben, 'put it back', [{ op: 'put', record: id, base: r.version, fields: { source: 'x' } }]), 400, /no column "source"/);
  await refused(change(t.db, ada, 'the last one', [{ op: 'field_remove', type: 'notes', base: await tv('notes'), field: 'text' }]), 400, /no columns left/);
  // The name is free again, as a new column with its own id.
  await change(t.db, ada, 'Sources again', [{ op: 'field_add', type: 'notes', name: 'source', datatype: 'url', description: 'A link to where it comes from' }]);
  assert.deepEqual((await row(t.db, id)).fields, { text: 'A note' });
  assert.equal((await row(t.db, id, 1)).fields.text, 'A note');
});

test('removing a table: only once it has no rows and nothing points at it; restoring brings it back', async () => {
  const w = await change(t.db, ada, 'Tags and things', [
    { op: 'type_add', name: 'tags', description: 'A short label', fields: [{ name: 'label', datatype: 'text', description: 'The words' }] },
    { op: 'type_add', name: 'things', description: 'Something tagged', fields: [{ name: 'tag', datatype: 'link', to: 'tags', description: 'Its tag' }] },
    { op: 'put', type: 'tags', key: 'a', fields: { label: 'old' } }]);
  const tag = w.records[0]!.id;
  await refused(change(t.db, ada, 'go', [{ op: 'type_remove', type: 'tags', base: await tv('tags') }]), 400, /while it has rows: 1 left/);
  await refused(change(t.db, ada, 'go', [{ op: 'delete', record: tag, base: 1 }, { op: 'type_remove', type: 'tags', base: await tv('tags') }]), 400, /things\.tag points at it/);
  await change(t.db, ada, 'Tags are not needed', [
    { op: 'field_remove', type: 'things', base: await tv('things'), field: 'tag' },
    { op: 'field_add', type: 'things', name: 'note', datatype: 'text', description: 'A note' },
    { op: 'field_add', type: 'things', name: 'size', datatype: 'integer', description: 'How big' },
    { op: 'delete', record: tag, base: 1 },
    { op: 'type_remove', type: 'tags', base: await tv('tags') }]);
  assert.ok(!(await tables(t.db)).some((x) => x.name === 'tags'));
  assert.equal((await tables(t.db, { removed: true })).find((x) => x.name === 'tags')!.spec.deleted, true);
  await refused(change(t.db, ben, 'a new tag', [{ op: 'put', type: 'tags', fields: { label: 'x' } }]), 400, /was removed; restore it first/);
  await refused(rows(t.db, 'tags'), 400, /no table "tags"/);
  const gone = (await tables(t.db, { removed: true })).find((x) => x.name === 'tags')!.version;
  await change(t.db, ada, 'Tags are back', [{ op: 'type_restore', type: 'tags', base: gone }, { op: 'restore', record: tag, base: 2, version: 1 }]);
  assert.equal((await row(t.db, tag)).fields.label, 'old');
  // A removed column comes back with the values rows still hold in it.
  const thing = (await change(t.db, ada, 'a thing', [{ op: 'put', type: 'things', fields: { note: 'hi' } }])).records[0]!.id;
  await change(t.db, ada, 'drop note', [{ op: 'field_remove', type: 'things', base: await tv('things'), field: 'note' }]);
  assert.deepEqual((await row(t.db, thing)).fields, {});
  await change(t.db, ada, 'note back', [{ op: 'field_restore', type: 'things', base: await tv('things'), field: 'note' }]);
  assert.equal((await row(t.db, thing)).fields.note, 'hi');
});
