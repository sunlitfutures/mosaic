// The command line's one-line edits (set, add, delete), uploads, reading edits, filtering rows, keeping itself
// current (update), and the installer's PATH line, run as people and agents run them against the real server.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { startDb, type TestDb } from './db.ts';
import { startServer } from './server.ts';
import { admin, land } from './land.ts';
import { NEED_VOUCH, newKey, signup, vouch } from '../src/accounts.ts';
import { open } from '../src/proposals.ts';

// The server runs as Mosaic runs: an edit whose checks pass goes in at once, as its author's commit, and one whose
// checks fail is not saved (src/proposals.ts). The server copies this process's environment when it starts.
process.env.MOSAIC_DIRECT_MERGE = '1';

let t: TestDb;
let srv: { base: string; stop: () => Promise<void> };
let home = '';
let updateKey = ''; // the test server's throwaway stamp key, which signs its command line
let veeKey = '', unoKey = '', adminKey = '';
let lawId = '', euId = '', usId = '';
const CLI = join(process.cwd(), 'cli/mosaic.mjs');
const VERSION = readFileSync(CLI, 'utf8').match(/^const VERSION = '([^']+)';$/m)![1]!;
const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n');
const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');

before(async () => {
  t = await startDb();
  srv = await startServer(t.url);
  updateKey = ((await (await fetch(`${srv.base}/api/stamps/key`)).json()) as { current: { public_key: string } }).current.public_key;
  home = mkdtempSync(join(tmpdir(), 'mosaic-cliux-'));
  const w = await land(t.db, admin, 'Start places and laws', [
    { op: 'type_add', name: 'places', description: 'A country, state or other place that makes its own laws', fields: [
      { name: 'name', datatype: 'text', required: true, description: 'Its common English name' }] },
    { op: 'type_add', name: 'laws', description: 'A law, regulation or order in force or proposed somewhere', fields: [
      { name: 'name', datatype: 'text', required: true, description: 'Its official name' },
      { name: 'where', datatype: 'link', to: 'places', required: true, description: 'The place it applies in' },
      { name: 'kind', datatype: 'enum', options: ['statute', 'regulation'], required: true, description: 'What sort of law it is' },
      { name: 'year', datatype: 'integer', description: 'The year it passed' },
      { name: 'binding', datatype: 'boolean', description: 'Whether it binds anyone' },
      { name: 'signed', datatype: 'date', description: 'The day it was signed' },
      { name: 'summary', datatype: 'text', description: 'What it does, in a few sentences' },
      { name: 'tags', datatype: 'list', description: 'Words it is known by' },
      { name: 'text', datatype: 'file', description: 'Its official text, as published' },
      { name: 'sources', datatype: 'files', description: 'Documents this row comes from' }] },
    { op: 'put', type: 'places', key: 'eu', fields: { name: 'European Union' } },
    { op: 'put', type: 'places', key: 'us', fields: { name: 'United States' } },
    { op: 'put', type: 'laws', key: 'ai', fields: { name: 'AI Act', where: '$eu', kind: 'regulation', year: 2024, summary: 'Rules for AI systems in the Union.' } },
  ]);
  euId = w.records.find((r) => r.key === 'eu')!.id;
  usId = w.records.find((r) => r.key === 'us')!.id;
  lawId = w.records.find((r) => r.key === 'ai')!.id;
  const vee = await signup(t.db, { username: 'vee', name: 'Vee Example', password: 'correct horse' });
  const uno = await signup(t.db, { username: 'uno', name: 'Uno Example', password: 'correct horse' });
  await vouch(t.db, { id: admin.person, username: 'admin', name: 'Admin', admin: true }, vee.id);
  veeKey = (await newKey(t.db, vee.id, 'test')).key;
  unoKey = (await newKey(t.db, uno.id, 'test')).key;
  adminKey = (await newKey(t.db, admin.person, 'test')).key;
  writeFileSync(join(home, 'ai-act.pdf'), PDF);
  writeFileSync(join(home, 'notes.md'), '# Notes\nFrom the hearing.\n');
  writeFileSync(join(home, 'page.html'), '<html></html>');
  writeFileSync(join(home, 'big.txt'), 'all work and no play\n'.repeat(80_000));
});
after(async () => { await srv.stop(); await t.stop(); rmSync(home, { recursive: true, force: true }); });

type Run = { code: number; stdout: string; stderr: string };
/** Run the command line (or a copy of it) with its own home folder, as an agent would: stdout is not a terminal. */
function mosaic(args: string[], opts: { key?: string; cli?: string; home?: string; env?: Record<string, string> } = {}): Promise<Run> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('MOSAIC_') && k !== 'XDG_CONFIG_HOME' && k !== 'NO_COLOR') env[k] = v;
  Object.assign(env, { HOME: opts.home ?? home, MOSAIC_URL: srv.base, MOSAIC_NO_UPDATE_CHECK: '1', MOSAIC_TEST_UPDATE_URL: srv.base, MOSAIC_TEST_UPDATE_KEY: updateKey }, opts.key ? { MOSAIC_KEY: opts.key } : {}, opts.env ?? {});
  for (const [k, v] of Object.entries(env)) if (v === '') delete env[k];
  return new Promise((ok) => {
    const p = spawn(process.execPath, [opts.cli ?? CLI, ...args], { env, cwd: home });
    let stdout = '', stderr = '';
    p.stdout.on('data', (c) => { stdout += c; });
    p.stderr.on('data', (c) => { stderr += c; });
    p.stdin.end('');
    p.on('close', (code) => ok({ code: code ?? -1, stdout, stderr }));
  });
}
const saved = (r: Run) => Number(/^Saved as edit #(\d+) \(commit \d+\)\.$/m.exec(r.stdout)?.[1] ?? NaN);
const raw = async (n: number) => JSON.parse((await mosaic(['show', String(n), '--changes'])).stdout).changes;
const version = async (id: string) => JSON.parse((await mosaic(['show', id, '--json'])).stdout).version as number;
const filesKept = async () => (await t.admin.query('SELECT count(*)::int AS n FROM ds.files')).rows[0].n as number;

test('set: typed values, an edit of the row as it is now, in Mosaic at once', async () => {
  const r = await mosaic(['set', lawId, 'year=2025', 'binding=yes', 'signed=2024-06-13', 'summary=Rules for AI systems sold in the Union.', 'tags=AI', 'tags=risk', '-m', 'Fix the year\n\nSource: https://example.com'], { key: veeKey });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /^Saved as edit #\d+ \(commit \d+\)\.\n$/);
  assert.deepEqual(await raw(saved(r)), [{ op: 'put', record: lawId, base: 1, fields: { year: 2025, binding: true, signed: '2024-06-13', summary: 'Rules for AI systems sold in the Union.', tags: ['AI', 'risk'] } }]);
  assert.equal(await version(lawId), 2);
  // A JSON list works too, and field= clears a column that isn't required.
  const j = await mosaic(['set', lawId, 'tags=["a","b"]', 'summary=', '-m', 'Tidy', '--json'], { key: adminKey });
  assert.equal(j.code, 0, j.stderr);
  const out = JSON.parse(j.stdout);
  assert.equal(out.checks.ok, true);
  assert.equal(typeof out.merged.commit, 'number');
  assert.deepEqual((await raw(out.num))[0].fields, { tags: ['a', 'b'], summary: null });
  assert.equal(await version(lawId), 3);
});

test('set: mistakes are refused before anything is sent, and say what would work', async () => {
  const unknown = await mosaic(['set', lawId, 'yeer=2025', '-m', 'x'], { key: adminKey });
  assert.equal(unknown.code, 2);
  assert.match(unknown.stderr, /laws has no column "yeer"; its columns are name \(text, required\), where \(link, required\), kind \(enum, required\), year \(integer\), binding \(boolean\)/);
  const num = await mosaic(['set', lawId, 'year=twenty', '-m', 'x'], { key: adminKey });
  assert.deepEqual([num.code, num.stderr], [2, 'mosaic: year=twenty: year takes a whole number, not "twenty"\n']);
  assert.match((await mosaic(['set', lawId, 'binding=maybe', '-m', 'x'], { key: adminKey })).stderr, /binding takes true or false, not "maybe"/);
  assert.match((await mosaic(['set', lawId, 'kind=law', '-m', 'x'], { key: adminKey })).stderr, /kind takes one of: statute, regulation, not "law"/);
  assert.match((await mosaic(['set', lawId, 'where=Europe', '-m', 'x'], { key: adminKey })).stderr, /where takes a row id/);
  assert.match((await mosaic(['set', lawId, 'signed=2024-02-30', '-m', 'x'], { key: adminKey })).stderr, /signed takes a date like 2026-12-07/);
  assert.match((await mosaic(['set', lawId, 'name=', '-m', 'x'], { key: adminKey })).stderr, /name is required, so it can't be cleared/);
  assert.match((await mosaic(['set', lawId, 'year=1', 'year=2', '-m', 'x'], { key: adminKey })).stderr, /year holds one value, and it was given 2 times/);
  const noWhy = await mosaic(['set', lawId, 'year=2025'], { key: adminKey });
  assert.deepEqual([noWhy.code, /say why with -m/.test(noWhy.stderr)], [2, true]);
  assert.match((await mosaic(['set', lawId, '-m', 'x'], { key: adminKey })).stderr, /say what to set/);
  assert.match((await mosaic(['set', 'nope', 'year=1', '-m', 'x'], { key: adminKey })).stderr, /not a row id/);
  // An account without a vouch is told so in the server's words, with what to do.
  const unvouched = await mosaic(['set', lawId, 'year=2025', '-m', 'x'], { key: unoKey });
  assert.equal(unvouched.code, 1);
  assert.ok(unvouched.stderr.startsWith(`mosaic: ${NEED_VOUCH}`), unvouched.stderr);
  const signedOut = await mosaic(['set', lawId, 'year=2025', '-m', 'x']);
  assert.match(signedOut.stderr, /not signed in/);
});

test('set and add with @path: uploads the file, and a files column keeps what the row has unless --replace', async () => {
  const before = await filesKept();
  const bad = await mosaic(['set', lawId, 'sources=@page.html', '-m', 'x'], { key: adminKey });
  assert.equal(bad.code, 1);
  assert.match(bad.stderr, /page\.html: a \.html file is not taken; text goes in as \.txt, \.md, \.csv or \.json, and files can be PDF, PNG/);
  assert.match((await mosaic(['set', lawId, 'text=@gone.pdf', '-m', 'x'], { key: adminKey })).stderr, /no file at gone\.pdf/);
  assert.equal(await filesKept(), before, 'nothing was uploaded');

  const r = await mosaic(['set', lawId, 'text=@ai-act.pdf', 'sources=@notes.md', '-m', 'Add its text and a source'], { key: adminKey });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /^Uploaded ai-act\.pdf: [0-9a-f]{64}\nUploaded notes\.md: [0-9a-f]{64}\nSaved as edit #\d+ \(commit \d+\)\.\n$/);
  const notes = sha(readFileSync(join(home, 'notes.md')));
  assert.deepEqual((await raw(saved(r)))[0].fields, { text: sha(PDF), sources: [notes] });
  // Two more files in one go, added to the one the row has.
  writeFileSync(join(home, 'a.csv'), 'a,b\n1,2\n');
  const two = await mosaic(['set', lawId, 'sources=@ai-act.pdf', 'sources=@a.csv', '-m', 'Two more sources', '--json'], { key: adminKey });
  assert.equal(two.code, 0, two.stderr);
  const tj = JSON.parse(two.stdout);
  assert.deepEqual(tj.uploads.map((u: any) => [u.path, u.existed]), [['ai-act.pdf', true], ['a.csv', false]]);
  assert.deepEqual((await raw(tj.num))[0].fields.sources, [notes, sha(PDF), sha('a,b\n1,2\n')]);
  const replaced = await mosaic(['set', lawId, 'sources=@a.csv', '--replace', '-m', 'Only the table', '--json'], { key: adminKey });
  assert.deepEqual((await raw(JSON.parse(replaced.stdout).num))[0].fields.sources, [sha('a,b\n1,2\n')]);

  // add: a new row, with a file, typed values, and every required column.
  const add = await mosaic(['add', 'laws', 'name=Colorado AI Act', `where=${usId}`, 'kind=statute', 'year=2024', 'text=@ai-act.pdf', '-m', 'Add the Colorado AI Act'], { key: adminKey });
  assert.equal(add.code, 0, add.stderr);
  assert.match(add.stdout, /Saved as edit #\d+ \(commit \d+\)\.\n$/);
  assert.deepEqual(await raw(saved(add)), [{ op: 'put', type: 'laws', fields: { name: 'Colorado AI Act', where: usId, kind: 'statute', year: 2024, text: sha(PDF) } }]);
  assert.equal(JSON.parse((await mosaic(['rows', 'laws', '--q', 'Colorado', '--json'])).stdout).rows.length, 1, 'the new row is in Mosaic');
  const missing = await mosaic(['add', 'laws', 'name=X', '-m', 'x'], { key: adminKey });
  assert.deepEqual([missing.code, missing.stderr], [2, 'mosaic: laws needs where, kind too\n']);
  assert.match((await mosaic(['add', 'nope', 'name=X', '-m', 'x'], { key: adminKey })).stderr, /no table "nope"; mosaic tables lists them/);
  assert.match((await mosaic(['add', 'places', 'nmae=X', '-m', 'x'], { key: adminKey })).stderr, /places has no column "nmae"; its columns are name \(text, required\)/);
  assert.match((await mosaic(['add', 'places', 'name=X'], { key: adminKey })).stderr, /say why with -m/);
});

test('delete: an edit that deletes a row at the version it is now; a row others link to is not saved, with why', async () => {
  const colorado = JSON.parse((await mosaic(['rows', 'laws', '--q', 'Colorado', '--json'])).stdout).rows[0];
  const d = await mosaic(['delete', colorado.id, '-m', 'Not one this table follows'], { key: adminKey });
  assert.equal(d.code, 0, d.stderr);
  assert.match(d.stdout, /^Saved as edit #\d+ \(commit \d+\)\.\n$/);
  assert.deepEqual(await raw(saved(d)), [{ op: 'delete', record: colorado.id, base: colorado.version }]);
  assert.equal(JSON.parse((await mosaic(['show', colorado.id, '--json'])).stdout).deleted, true);
  // The AI Act links to the European Union, so deleting it fails its checks: nothing is saved, and the reasons say why.
  const linked = await mosaic(['delete', euId, '-m', 'x'], { key: adminKey });
  assert.equal(linked.code, 1);
  assert.match(linked.stderr, /^mosaic: not saved, its checks fail:\n {2}.*can't be deleted/);
  const lj = await mosaic(['delete', euId, '-m', 'x', '--json'], { key: adminKey });
  assert.equal(lj.code, 1);
  const e = JSON.parse(lj.stderr);
  assert.deepEqual([e.status, e.detail.checks.ok, /^not saved: /.test(e.error)], [400, false, true]);
  assert.equal(JSON.parse((await mosaic(['show', euId, '--json'])).stdout).deleted, false);
  assert.match((await mosaic(['delete', usId], { key: adminKey })).stderr, /say why with -m/);
  assert.match((await mosaic(['delete', '0000000000', '-m', 'x'], { key: adminKey })).stderr, /no row 0000000000/);
  assert.match((await mosaic(['delete', '--help'])).stdout, /^mosaic delete <row id>: Delete one row/);
});

test('upload: several files, a line each, checked here first; big ones say so on stderr', async () => {
  const r = await mosaic(['upload', 'ai-act.pdf', 'notes.md', 'big.txt'], { key: veeKey });
  assert.equal(r.code, 0, r.stderr);
  const big = sha(readFileSync(join(home, 'big.txt')));
  assert.equal(r.stdout, `ai-act.pdf  ${PDF.length} bytes  ${sha(PDF)}  already there\nnotes.md  26 bytes  ${sha(readFileSync(join(home, 'notes.md')))}  already there\nbig.txt  1.6 MB  ${big}\n`);
  assert.equal(r.stderr, 'Uploading big.txt (1.6 MB)...\n');
  const j = await mosaic(['upload', 'big.txt', 'notes.md', '--json'], { key: veeKey });
  assert.equal(j.stderr, '', 'nothing on stderr with --json');
  assert.deepEqual(JSON.parse(j.stdout).map((x: any) => [x.sha256, x.existed]), [[big, true], [sha(readFileSync(join(home, 'notes.md'))), true]]);
  // A file Mosaic would refuse stops all of them, with no request made.
  const before = await filesKept();
  writeFileSync(join(home, 'fresh.txt'), 'new words\n');
  const bad = await mosaic(['upload', 'fresh.txt', 'page.html'], { key: veeKey, env: { MOSAIC_URL: 'http://127.0.0.1:9' } });
  assert.deepEqual([bad.code, bad.stdout], [1, '']);
  assert.match(bad.stderr, /^mosaic: page\.html: a \.html file is not taken/);
  assert.match((await mosaic(['upload', 'nowhere.pdf'], { key: veeKey })).stderr, /^mosaic: no file at nowhere\.pdf\n$/);
  writeFileSync(join(home, 'huge.pdf'), Buffer.alloc(26 * 1024 * 1024, 0x25));
  assert.match((await mosaic(['upload', 'huge.pdf'], { key: veeKey })).stderr, /huge\.pdf is 26\.0 MB; a file can be at most 25 MB/);
  writeFileSync(join(home, 'broken.json'), '{');
  assert.match((await mosaic(['upload', 'broken.json'], { key: veeKey })).stderr, /broken\.json: that \.json file is not valid JSON/);
  assert.equal(await filesKept(), before);
  assert.match((await mosaic(['upload', 'a.pdf', 'b.pdf', '--name', 'x'], { key: veeKey })).stderr, /--name goes with one file/);
});

test('reading edits: changes column by column, comments in place, old edits that were not kept, filters', async () => {
  // The summary back as it was, so the next edit reads as a change of a few words.
  const back = await mosaic(['set', lawId, 'summary=Rules for AI systems in the Union.', '-m', 'Put the summary back'], { key: adminKey });
  assert.equal(back.code, 0, back.stderr);
  const base = await version(lawId);
  const p = await mosaic(['set', lawId, 'summary=Rules for AI models placed on the market in the Union.', 'year=2026', '-m', 'Say where it applies'], { key: adminKey });
  const n = saved(p);
  assert.ok(n > 0, p.stdout + p.stderr);
  await mosaic(['comment', String(n), 'Which', 'article?', '--change', '1', '--column', 'summary'], { key: veeKey });
  await mosaic(['comment', String(n), 'Looks right'], { key: veeKey });
  const d = await mosaic(['diff', String(n)]);
  assert.equal(d.code, 0, d.stderr);
  assert.equal(d.stdout, `1. edit laws ${lawId} "AI Act", read at version ${base}\n   year: [-2025-] -> {+2026+}\n   summary: Rules for AI [-systems-]{+models+} {+placed on the market +}in the Union.\n`);
  assert.equal(JSON.parse((await mosaic(['diff', String(n), '--json'])).stdout)[0].op, 'put');

  const shown = await mosaic(['show', String(n)]);
  assert.equal(shown.code, 0, shown.stderr);
  assert.match(shown.stdout, new RegExp(`^#${n} Say where it applies\nSaved as commit \\d+ on [^\n]+\\. By Admin\\.\n\nMessage:\n {2}Say where it applies\n\nChanges:\n`));
  assert.match(shown.stdout, /\n {5}summary: Rules for AI \[-systems-\]\{\+models\+\} \{\+placed on the market \+\}in the Union\.\n {7}> Vee Example, [^\n]*: Which article\?\n/);
  assert.match(shown.stdout, /year: \[-2025-\] -> \{\+2026\+\}/);
  assert.match(shown.stdout, /\nComments:\n {2}Vee Example, [^\n]*: Looks right\n$/);
  assert.doesNotMatch(shown.stdout, /Revisions:|Suggestions:|checks/);

  // An edit from before every edit went straight in, that never did, says it was not kept.
  const old = await open(t.db, admin, { message: 'Add Atlantis', changes: [{ op: 'put', type: 'places', fields: { name: 'Atlantis' } }] }, { noWait: true });
  const was = await mosaic(['show', String(old.num)]);
  assert.match(was.stdout, new RegExp(`^#${old.num} Add Atlantis\nNot kept\\. By Admin\\.\n`));
  assert.match((await mosaic(['edits', '--by', 'admin', '--limit', '2'])).stdout, new RegExp(`^#${old.num} +not kept +Add Atlantis +Admin +just now +0 comments\n#${n} +saved +Say where it applies +Admin +just now +2 comments\n$`));
  assert.deepEqual(JSON.parse((await mosaic(['edits', '--state', 'not-kept', '--json'])).stdout).map((x: any) => x.num), [old.num]);
  assert.ok(!JSON.parse((await mosaic(['edits', '--state', 'saved', '--json'])).stdout).some((x: any) => x.num === old.num));
  assert.match((await mosaic(['edits', '--state', 'pending'])).stderr, /--state is saved or not-kept/);

  // The list: one line each with what matters, and filters on the server.
  const l = await mosaic(['edits', '--by', 'vee']);
  assert.equal(l.code, 0, l.stderr);
  assert.match(l.stdout, /^#\d+ +saved +Fix the year +Vee Example +\S[^\n]* +0 comments\n$/);
  const places = await mosaic(['edits', '--table', 'places', '--json']);
  const nums = JSON.parse(places.stdout).map((x: any) => x.num);
  assert.ok(nums.length >= 2 && nums.includes(old.num) && !nums.includes(n), 'only edits that touch places or its rows');
  assert.match((await mosaic(['edits', '--by', 'nobody'])).stderr, /no account @nobody/);
  assert.match((await mosaic(['edits', '--table', 'nope'])).stderr, /no table "nope"/);
});

test('rows: filters, sort, fields and formats; search in one table', async () => {
  for (const [name, year] of [['Law one', 2001], ['Law two', 2002], ['Law three', 2003]] as const) {
    await land(t.db, admin, `Add ${name}`, [{ op: 'put', type: 'laws', fields: { name, where: euId, kind: 'statute', year, tags: ['x, y'] } }]);
  }
  const csv = await mosaic(['rows', 'laws', '--where', 'year<2010', '--where', 'kind=statute', '--sort', '-year', '--fields', 'name,year,tags', '--format', 'csv']);
  assert.equal(csv.code, 0, csv.stderr);
  assert.match(csv.stdout, /^id,name,year,tags\n[0-9a-z]{10},Law three,2003,"x, y"\n[0-9a-z]{10},Law two,2002,"x, y"\n[0-9a-z]{10},Law one,2001,"x, y"\n$/);
  const jsonl = await mosaic(['rows', 'laws', '--where', 'name~law t', '--sort', 'name', '--fields', 'name']);
  const lines = jsonl.stdout.trim().split('\n').map((x) => JSON.parse(x));
  assert.deepEqual(lines.map((x) => x.fields), [{ name: 'Law three' }, { name: 'Law two' }], 'jsonl when piped');
  assert.deepEqual(Object.keys(lines[0]), ['id', 'version', 'changed_at', 'fields']);
  const table = await mosaic(['rows', 'laws', '--where', 'year<2010', '--sort', 'year', '--fields', 'name,year', '--format', 'table', '--limit', '2']);
  assert.match(table.stdout, /^id {10}name {5}year\n[0-9a-z]{10} {2}Law one {2}2001\n[0-9a-z]{10} {2}Law two {2}2002\n$/);
  assert.equal(table.stderr, '2 of 3 rows; --all shows every one\n');
  const all = await mosaic(['rows', 'laws', '--where', 'year<2010', '--all', '--format', 'json']);
  assert.equal(JSON.parse(all.stdout).length, 3);
  const api = JSON.parse((await mosaic(['rows', 'laws', '--where', 'year<2010', '--json'])).stdout);
  assert.deepEqual([api.table, api.total, api.rows.length, api.next], ['laws', 3, 3, null]);
  const bad = await mosaic(['rows', 'laws', '--where', 'yaer>1']);
  assert.deepEqual([bad.code, /laws has no column "yaer"; its columns are name, where, kind, year/.test(bad.stderr)], [1, true]);
  assert.match((await mosaic(['rows', 'laws', '--where', 'kind<1'])).stderr, /kind is an enum column; it takes = != :empty :not-empty/);
  assert.match((await mosaic(['rows', 'laws', '--fields', 'name,nope'])).stderr, /laws has no column "nope"; its columns are name, where/);
  assert.match((await mosaic(['rows', 'laws', '--format', 'xml'])).stderr, /--format is table, csv, jsonl or json/);
  assert.match((await mosaic(['rows', 'laws', '--where', 'year>3000', '--format', 'table'])).stdout, /^No rows in laws match\.\n$/);
  const s = await mosaic(['search', 'union', '--table', 'places']);
  assert.match(s.stdout, new RegExp(`^places +${euId} +European Union\\n$`));
});

test('update: replaces the installed file with the current one, and says old -> new', async () => {
  const dir = join(home, 'installed');
  mkdirSync(dir);
  const old = join(dir, 'mosaic.mjs');
  writeFileSync(old, readFileSync(CLI, 'utf8').replace(`const VERSION = '${VERSION}';`, "const VERSION = '0.0.1';"), { mode: 0o755 });
  const u = await mosaic(['update'], { cli: old });
  assert.equal(u.code, 0, u.stderr);
  assert.equal(u.stdout, `Updated mosaic 0.0.1 -> ${VERSION} (${old})\n`);
  assert.ok(readFileSync(old).equals(readFileSync(CLI)));
  assert.equal(execFileSync(process.execPath, [old, '--version'], { encoding: 'utf8' }).trim(), VERSION);
  const again = await mosaic(['update'], { cli: old });
  assert.equal(again.stdout, `mosaic ${VERSION} is the newest; nothing to do.\n`);
  const fromRepo = await mosaic(['update']);
  assert.match(fromRepo.stderr, /runs from a copy of the repository .*; update it with git pull/);
  // Only signed, and only from where updates come.
  writeFileSync(old, readFileSync(CLI, 'utf8').replace(`const VERSION = '${VERSION}';`, "const VERSION = '0.0.1';"), { mode: 0o755 });
  const unsigned = await mosaic(['update'], { cli: old, env: { MOSAIC_TEST_UPDATE_KEY: '3Bnue1jGlFtasxwHulJtpUWmnnPs9+0tOYmq7g9Lqy0=' } });
  assert.match(unsigned.stderr, /is not signed by a key this mosaic trusts; nothing was changed/);
  const elsewhere = await mosaic(['update'], { cli: old, env: { MOSAIC_URL: 'http://127.0.0.1:9' } });
  assert.match(elsewhere.stderr, /updates come only from .*; this mosaic talks to http:\/\/127\.0\.0\.1:9, so nothing was changed/);
  assert.equal(execFileSync(process.execPath, [old, '--version'], { encoding: 'utf8' }).trim(), '0.0.1');
});

test('a newer version is noticed once a day and installed by itself, on stderr, never with --json', async () => {
  const old = join(home, 'old-mosaic.mjs');
  const oldText = readFileSync(CLI, 'utf8').replace(`const VERSION = '${VERSION}';`, "const VERSION = '0.0.1';");
  writeFileSync(old, oldText);
  const h = join(home, 'notice-home');
  const on = { MOSAIC_NO_UPDATE_CHECK: '' };
  const first = await mosaic(['tables'], { cli: old, home: h, env: on });
  assert.equal(first.code, 0, first.stderr);
  assert.equal(first.stderr, `Updated mosaic to ${VERSION}\n`);
  assert.match(first.stdout, /^laws /m);
  assert.ok(readFileSync(old).equals(readFileSync(CLI)));
  // Told not to, it only says a newer one is out.
  const off = join(home, 'notice-off');
  writeFileSync(old, oldText);
  const said = await mosaic(['tables'], { cli: old, home: off, env: { ...on, MOSAIC_NO_UPDATE: '1' } });
  assert.equal(said.stderr, `mosaic ${VERSION} is out (you have 0.0.1): run mosaic update\n`);
  assert.equal(readFileSync(old, 'utf8'), oldText);
  const second = await mosaic(['tables'], { cli: old, home: h, env: on });
  assert.equal(second.stderr, '', 'once a day');
  const h2 = join(home, 'notice-json');
  const json = await mosaic(['tables', '--json'], { cli: old, home: h2, env: on });
  assert.equal(json.stderr, '');
  assert.ok(Array.isArray(JSON.parse(json.stdout)));
  assert.equal(existsSync(join(h2, '.config/mosaic/update-check.json')), false, '--json never asks');
  const current = await mosaic(['tables'], { home: join(home, 'notice-current'), env: on });
  assert.equal(current.stderr, '', 'nothing to say when it is current');
  assert.equal(JSON.parse((await (await fetch(`${srv.base}/api/cli/version`)).text())).version, VERSION);
});

test('the installer adds the bin folder to PATH in the shell startup file, once, unless told not to', async () => {
  const install = (h: string, env: Record<string, string> = {}) => execFileSync('sh', ['-c', `curl -fsSL ${srv.base}/install | sh`],
    { env: { HOME: h, PATH: `/usr/bin:/bin:${dirname(process.execPath)}`, SHELL: '/bin/bash', ...env }, encoding: 'utf8' });
  const h = join(home, 'bash-home');
  const said = install(h);
  const rc = join(h, '.bashrc');
  const line = `export PATH="${h}/.local/bin:$PATH"`;
  assert.match(said, new RegExp(`Added ${h}/\\.local/bin to your PATH in: ${rc}\\nA new shell picks it up\\. To use mosaic in this one now, run:\\n  export PATH=`));
  assert.equal(readFileSync(rc, 'utf8'), `\n# Added by the mosaic installer\n${line}\n`);
  const again = install(h);
  assert.match(again, /is on your PATH in .*\.bashrc already/);
  assert.equal(readFileSync(rc, 'utf8').split(line).length - 1, 1, 'added once');
  // The line works: a new shell finds mosaic.
  assert.match(execFileSync('bash', ['-c', `. ${rc}; command -v mosaic`], { env: { HOME: h, PATH: '/usr/bin:/bin' }, encoding: 'utf8' }), /\.local\/bin\/mosaic/);

  const skip = join(home, 'skip-home');
  const s = install(skip, { MOSAIC_NO_MODIFY_PATH: '1' });
  assert.match(s, /is not on your PATH\. Add it, then sign in:/);
  assert.equal(existsSync(join(skip, '.bashrc')), false);

  const zh = join(home, 'zsh-home');
  install(zh, { SHELL: '/bin/zsh' });
  assert.match(readFileSync(join(zh, '.zshrc'), 'utf8'), /export PATH=".*\/zsh-home\/\.local\/bin:\$PATH"/);
  const fh = join(home, 'fish-home');
  install(fh, { SHELL: '/usr/bin/fish' });
  assert.match(readFileSync(join(fh, '.config/fish/config.fish'), 'utf8'), /^set -gx PATH ".*\/fish-home\/\.local\/bin" \$PATH$/m);
  const ph = join(home, 'sh-home');
  install(ph, { SHELL: '/bin/dash' });
  assert.ok(readFileSync(join(ph, '.profile'), 'utf8').includes(`export PATH="${ph}/.local/bin:$PATH"`));
});
