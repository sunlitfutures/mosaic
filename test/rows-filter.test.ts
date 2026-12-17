// Filtering and sorting a table's rows on the server (src/read.ts, rows and parseFilter): each operator on each
// kind of column, paging, and values that try to break out of the SQL.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startDb, type TestDb } from './db.ts';
import { startServer } from './server.ts';
import { admin, land } from './land.ts';
import { rows, search } from '../src/read.ts';

let t: TestDb;
let srv: { base: string; stop: () => Promise<void> };
let eu = '', us = '';
const id: Record<string, string> = {};
const SHA_A = 'a'.repeat(64);

before(async () => {
  t = await startDb();
  srv = await startServer(t.url);
  const w = await land(t.db, admin, 'Places and laws to filter', [
    { op: 'type_add', name: 'places', description: 'A country, state or other place that makes its own laws', fields: [
      { name: 'name', datatype: 'text', required: true, description: 'Its common English name' }] },
    { op: 'type_add', name: 'laws', description: 'A law, regulation or order in force or proposed somewhere', fields: [
      { name: 'name', datatype: 'text', required: true, description: 'Its official name' },
      { name: 'year', datatype: 'integer', description: 'The year it passed' },
      { name: 'fine', datatype: 'number', description: 'The largest fine, in euros' },
      { name: 'binding', datatype: 'boolean', description: 'Whether it binds anyone' },
      { name: 'signed', datatype: 'date', description: 'The day it was signed' },
      { name: 'in_force', datatype: 'datetime', description: 'When it took force' },
      { name: 'home', datatype: 'url', description: 'Its official page' },
      { name: 'kind', datatype: 'enum', options: ['statute', 'regulation', 'order'], description: 'What sort of law it is' },
      { name: 'where', datatype: 'link', to: 'places', description: 'The place it applies in' },
      { name: 'also', datatype: 'links', to: 'places', description: 'Other places it applies in' },
      { name: 'tags', datatype: 'list', description: 'Words it is known by' }] },
    { op: 'put', type: 'places', key: 'eu', fields: { name: 'European Union' } },
    { op: 'put', type: 'places', key: 'us', fields: { name: 'United States' } },
    { op: 'put', type: 'laws', key: 'ai', fields: { name: 'AI Act', year: 2024, fine: 35000000, binding: true, signed: '2024-06-13', in_force: '2024-08-01T00:00:00Z', home: 'https://eur-lex.europa.eu/ai', kind: 'regulation', where: '$eu', tags: ['AI', 'risk'] } },
    { op: 'put', type: 'laws', key: 'gdpr', fields: { name: 'General Data Protection Regulation', year: 2016, fine: 20000000, binding: true, signed: '2016-04-27', kind: 'regulation', where: '$eu', also: ['$us'], tags: ['privacy'] } },
    { op: 'put', type: 'laws', key: 'eo', fields: { name: "Executive Order 14110 (it's 100% real_)", year: 2023, binding: false, signed: '2023-10-30', kind: 'order', where: '$us' } },
    { op: 'put', type: 'laws', key: 'draft', fields: { name: 'A draft with no year' } },
  ]);
  for (const r of w.records) if (r.key) id[r.key] = r.id;
  eu = id.eu!; us = id.us!;
});
after(async () => { await srv.stop(); await t.stop(); });

const names = async (where: string[], sort?: string) => (await rows(t.db, 'laws', { where, sort })).rows.map((r) => r.fields.name as string);
const keys = async (where: string[], sort?: string) => {
  const byName = new Map(Object.entries(id).map(([k, v]) => [v, k]));
  return (await rows(t.db, 'laws', { where, sort })).rows.map((r) => byName.get(r.id)).sort();
};

test('each operator on each kind of column', async () => {
  // numbers and whole numbers
  assert.deepEqual(await keys(['year>=2023']), ['ai', 'eo']);
  assert.deepEqual(await keys(['year>2023']), ['ai']);
  assert.deepEqual(await keys(['year<2023']), ['gdpr']);
  assert.deepEqual(await keys(['year<=2023']), ['eo', 'gdpr']);
  assert.deepEqual(await keys(['year=2016']), ['gdpr']);
  assert.deepEqual(await keys(['year!=2016']), ['ai', 'draft', 'eo'], '!= keeps rows with no value');
  assert.deepEqual(await keys(['fine>2.5e7']), ['ai']);
  assert.deepEqual(await keys(['fine:empty']), ['draft', 'eo']);
  assert.deepEqual(await keys(['fine:not-empty']), ['ai', 'gdpr']);
  assert.deepEqual(await keys(['fine=']), ['draft', 'eo'], '"field=" alone means empty');
  assert.deepEqual(await keys(['fine!=']), ['ai', 'gdpr'], '"field!=" alone means not empty');
  // booleans
  assert.deepEqual(await keys(['binding=true']), ['ai', 'gdpr']);
  assert.deepEqual(await keys(['binding=no']), ['eo']);
  // dates and times
  assert.deepEqual(await keys(['signed>=2023-01-01', 'signed<2024-12-31']), ['ai', 'eo']);
  assert.deepEqual(await keys(['in_force>2024-07-01']), ['ai']);
  // text, addresses, picklists
  assert.deepEqual(await keys(['name~DATA prot']), ['gdpr'], '~ is contains, in any case');
  assert.deepEqual(await keys(['name=AI Act']), ['ai']);
  assert.deepEqual(await keys(['home~europa']), ['ai']);
  assert.deepEqual(await keys(['kind=regulation']), ['ai', 'gdpr']);
  assert.deepEqual(await keys(['kind!=regulation']), ['draft', 'eo']);
  // links, by row id
  assert.deepEqual(await keys([`where=${us}`]), ['eo']);
  assert.deepEqual(await keys([`also=${us}`]), ['gdpr'], '= on a links column means it holds that row');
  assert.deepEqual(await keys([`also!=${us}`]), ['ai', 'draft', 'eo']);
  // lists
  assert.deepEqual(await keys(['tags=privacy']), ['gdpr']);
  assert.deepEqual(await keys(['tags~ris']), ['ai']);
  assert.deepEqual(await keys(['tags:empty']), ['draft', 'eo']);
  // several filters: a row matches all of them
  assert.deepEqual(await keys(['kind=regulation', 'year<2020']), ['gdpr']);
  // characters that mean something to LIKE are only themselves
  assert.deepEqual(await keys(['name~100%']), ['eo']);
  assert.deepEqual(await keys(['name~%']), ['eo']);
  assert.deepEqual(await keys(['name~l_']), ['eo']);
});

test('sorting, by any column, either way, empty values last', async () => {
  assert.deepEqual(await names([], 'year'), ['General Data Protection Regulation', "Executive Order 14110 (it's 100% real_)", 'AI Act', 'A draft with no year']);
  assert.deepEqual((await names([], '-year')).slice(0, 3), ['AI Act', "Executive Order 14110 (it's 100% real_)", 'General Data Protection Regulation']);
  assert.deepEqual(await names(['year:not-empty'], 'name'), ['AI Act', "Executive Order 14110 (it's 100% real_)", 'General Data Protection Regulation']);
  await assert.rejects(rows(t.db, 'laws', { sort: 'tags' }), /can't sort by tags: it holds a list/);
  await assert.rejects(rows(t.db, 'laws', { sort: 'nope' }), /no such column; its columns are name, year, fine/);
});

test('paging: limit, offset, total and next', async () => {
  const a = await rows(t.db, 'laws', { sort: 'name', limit: 3 });
  assert.deepEqual([a.total, a.rows.length, a.next], [4, 3, 3]);
  const b = await rows(t.db, 'laws', { sort: 'name', limit: 3, offset: a.next! });
  assert.deepEqual([b.rows.length, b.next], [1, null]);
  assert.deepEqual([...a.rows, ...b.rows].map((r) => r.id).sort(), Object.values(id).filter((x) => x !== eu && x !== us).sort());
  const f = await rows(t.db, 'laws', { where: ['binding=true'], limit: 1 });
  assert.deepEqual([f.total, f.next], [2, 1]);
  assert.equal((await rows(t.db, 'laws', { limit: 5000 })).rows.length, 4, 'a page is at most 1000');
});

test('mistakes say what is wrong and what would work', async () => {
  await assert.rejects(rows(t.db, 'laws', { where: ['nope=1'] }), /laws has no column "nope"; its columns are name, year, fine, binding, signed, in_force, home, kind, where, also, tags/);
  await assert.rejects(rows(t.db, 'laws', { where: ['kind<3'] }), /kind is an enum column; it takes = != :empty :not-empty/);
  await assert.rejects(rows(t.db, 'laws', { where: ['year>=abc'] }), /year is an integer column; "abc" is not a number/);
  await assert.rejects(rows(t.db, 'laws', { where: ['signed=2024-13-01'] }), /not a date like 2026-12-07/);
  await assert.rejects(rows(t.db, 'laws', { where: ['binding=maybe'] }), /not true or false/);
  await assert.rejects(rows(t.db, 'laws', { where: ['where=Europe'] }), /not a row id/);
  await assert.rejects(rows(t.db, 'laws', { where: ['kind=law'] }), /not one of: statute, regulation, order/);
  await assert.rejects(rows(t.db, 'laws', { where: ['name'] }), /is not a filter/);
  await assert.rejects(rows(t.db, 'laws', { where: ['name:empty x'] }), /:empty takes no value/);
});

test('over the web API, with values that try to break out of the SQL', async () => {
  const get = async (qs: string) => { const r = await fetch(`${srv.base}/api/rows?table=laws&${qs}`); return { status: r.status, out: await r.json() }; };
  const ok = await get(`where=${encodeURIComponent('year>=2020')}&where=${encodeURIComponent('binding=true')}&sort=-year`);
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.out.rows.map((r: any) => r.fields.name), ['AI Act']);
  for (const evil of ["name=x' OR '1'='1", "name~'; DROP TABLE ds.versions; --", 'name~\\', 'tags=privacy" OR true --']) {
    const r = await get(`where=${encodeURIComponent(evil)}`);
    assert.equal(r.status, 200, evil);
    assert.deepEqual(r.out.rows, [], evil);
  }
  const sortEvil = await get(`sort=${encodeURIComponent('year; DROP TABLE ds.versions')}`);
  assert.equal(sortEvil.status, 400);
  assert.equal((await get('limit=abc')).status, 400);
  assert.equal((await t.admin.query('SELECT count(*)::int AS n FROM ds.versions')).rows[0].n, 6, 'nothing was dropped');
  const s = await fetch(`${srv.base}/api/search?q=act&table=places`);
  assert.deepEqual((await s.json()).rows, []);
  assert.deepEqual((await search(t.db, 'united', { table: 'places' })).rows.map((r) => r.id), [us]);
  await assert.rejects(search(t.db, 'united', { table: 'nope' }), /no table "nope"/);
});
