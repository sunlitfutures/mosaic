// Files from the command line: mosaic upload, mosaic download, and --attach, which uploads a file and sets a row's
// file column in the same edit, so an agent puts a source in with one command.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startDb, type TestDb } from './db.ts';
import { startServer } from './server.ts';
import { admin, land } from './land.ts';
import { newKey, signup, vouch } from '../src/accounts.ts';

// The server runs as Mosaic runs: an edit whose checks pass goes in at once, as its author's commit, and one whose
// checks fail is not saved (src/proposals.ts). The server copies this process's environment when it starts.
process.env.MOSAIC_DIRECT_MERGE = '1';

let t: TestDb;
let srv: { base: string; stop: () => Promise<void> };
let home = '';
let key = '', adminKey = '';
let lawId = '';
const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n');
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

before(async () => {
  t = await startDb();
  srv = await startServer(t.url);
  home = mkdtempSync(join(tmpdir(), 'mosaic-files-cli-'));
  const w = await land(t.db, admin, 'Start laws, with their documents', [
    { op: 'type_add', name: 'laws', description: 'A law, regulation or order in force or proposed somewhere', fields: [
      { name: 'name', datatype: 'text', required: true, description: 'Its official name' },
      { name: 'text', datatype: 'file', description: 'Its official text, as published' },
      { name: 'sources', datatype: 'files', description: 'Documents this row comes from' }] },
    { op: 'put', type: 'laws', key: 'ai', fields: { name: 'AI Act' } },
  ]);
  lawId = w.records[0]!.id;
  const v = await signup(t.db, { username: 'vee', name: 'Vee Example', password: 'correct horse' });
  await vouch(t.db, { id: admin.person, username: 'admin', name: 'Admin', admin: true }, v.id);
  key = (await newKey(t.db, v.id, 'test')).key;
  adminKey = (await newKey(t.db, admin.person, 'test')).key;
  writeFileSync(join(home, 'ai-act.pdf'), PDF);
  writeFileSync(join(home, 'notes.md'), '# Notes\nFrom the hearing.\n');
  writeFileSync(join(home, 'page.html'), '<html></html>');
});
after(async () => { await srv.stop(); await t.stop(); rmSync(home, { recursive: true, force: true }); });

type Run = { code: number; stdout: string; stderr: string };
function mosaic(args: string[], opts: { key?: string } = { key }): Promise<Run> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('MOSAIC_') && k !== 'XDG_CONFIG_HOME') env[k] = v;
  Object.assign(env, { HOME: home, MOSAIC_URL: srv.base }, opts.key ? { MOSAIC_KEY: opts.key } : {});
  return new Promise((ok) => {
    const p = spawn(process.execPath, [join(process.cwd(), 'cli/mosaic.mjs'), ...args], { env, cwd: home });
    let stdout = '', stderr = '';
    p.stdout.on('data', (c) => { stdout += c; });
    p.stderr.on('data', (c) => { stderr += c; });
    p.stdin.end('');
    p.on('close', (code) => ok({ code: code ?? -1, stdout, stderr }));
  });
}

test('upload prints the sha256 and name; the same bytes again are the same file; refusals say why', async () => {
  const r = await mosaic(['upload', 'ai-act.pdf']);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout, `ai-act.pdf  ${PDF.length} bytes  ${sha(PDF)}\n`);
  const j = JSON.parse((await mosaic(['upload', 'ai-act.pdf', '--name', 'other.pdf', '--json'])).stdout);
  assert.deepEqual([j.sha256, j.name, j.type, j.size, j.existed], [sha(PDF), 'ai-act.pdf', 'application/pdf', PDF.length, true]);
  const h = await mosaic(['upload', 'page.html']);
  assert.equal(h.code, 1);
  assert.match(h.stderr, /\.html file is not taken/);
  const none = await mosaic(['upload', 'missing.pdf']);
  assert.deepEqual([none.code, none.stderr], [1, 'mosaic: no file at missing.pdf\n']);
  const out = await mosaic(['upload', 'ai-act.pdf'], {});
  assert.match(out.stderr, /not signed in/);
  assert.match((await mosaic(['--help'])).stdout, /Files\n {2}upload <path>\.\.\. +Upload files[^\n]*\n {2}download <sha256> +Download a file by its sha256/);
});

test('edit --attach uploads a file and sets the column, for a new row and for an edit of one', async () => {
  writeFileSync(join(home, 'new.json'), JSON.stringify([{ op: 'put', type: 'laws', fields: { name: 'Colorado AI Act' } }]));
  const r = await mosaic(['edit', '--file', 'new.json', '--message', 'Add the Colorado AI Act, with its text', '--attach', 'text=ai-act.pdf', '--attach', 'sources=notes.md']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /^Uploaded ai-act.pdf: [0-9a-f]{64}\nUploaded notes.md: [0-9a-f]{64}\nSaved as edit #(\d+) \(commit \d+\)\.\n$/);
  const num = Number(/Saved as edit #(\d+)/.exec(r.stdout)![1]);
  const notes = sha(readFileSync(join(home, 'notes.md')));
  const shown = await mosaic(['show', String(num)]);
  assert.match(shown.stdout, new RegExp(`\n +text: ai-act.pdf \\(\\d+ bytes, ${sha(PDF).slice(0, 12)}\\)\n +sources: notes.md`));
  // It is in Mosaic already: the new row holds the files.
  const id = JSON.parse((await mosaic(['rows', 'laws', '--q', 'Colorado', '--json'])).stdout).rows[0].id;
  const row = await mosaic(['show', id]);
  assert.match(row.stdout, /text +ai-act.pdf \(\d+ bytes, [0-9a-f]{12}\)/);
  assert.match(row.stdout, /sources +notes.md/);

  // An edit adds to a files column what the row already holds, read at the version the change names. (As the admin
  // account, which may make more than one edit a minute.)
  await land(t.db, admin, 'A source for the AI Act', [{ op: 'put', record: lawId, base: 1, fields: { sources: [notes] } }]);
  writeFileSync(join(home, 'edit.json'), JSON.stringify({ message: 'Add the official text', changes: [{ op: 'put', record: lawId, base: 2, fields: {} }] }));
  const e = await mosaic(['edit', '--file', 'edit.json', '--attach', 'sources=ai-act.pdf', '--json'], { key: adminKey });
  assert.equal(e.code, 0, e.stderr);
  const ej = JSON.parse(e.stdout);
  assert.equal(ej.checks.ok, true);
  assert.equal(typeof ej.merged.commit, 'number');
  assert.deepEqual(ej.uploads.map((u: any) => [u.path, u.sha256, u.existed]), [['ai-act.pdf', sha(PDF), true]]);
  const raw = JSON.parse((await mosaic(['show', String(ej.num), '--changes'])).stdout);
  assert.deepEqual(raw.changes[0].fields, { sources: [notes, sha(PDF)] });

  // Wrong uses say what to do, and upload nothing.
  writeFileSync(join(home, 'two.json'), JSON.stringify([{ op: 'put', type: 'laws', fields: { name: 'A' } }, { op: 'put', type: 'laws', fields: { name: 'B' } }]));
  const two = await mosaic(['edit', '--file', 'two.json', '-m', 'x', '--attach', 'text=ai-act.pdf']);
  assert.equal(two.code, 2);
  assert.match(two.stderr, /2 new rows or edits; say which with n:text=ai-act.pdf/);
  const col = await mosaic(['edit', '--file', 'two.json', '-m', 'x', '--attach', '2:name=ai-act.pdf']);
  assert.match(col.stderr, /name is a text column, not a file or files column/);
  const dup = await mosaic(['edit', '--file', 'new.json', '-m', 'x', '--attach', 'text=ai-act.pdf', '--attach', 'text=notes.md']);
  assert.match(dup.stderr, /text holds one file/);
});

test('download saves a file under its name, checks its bytes, and never writes over one', async () => {
  unlinkSync(join(home, 'ai-act.pdf'));
  const d = await mosaic(['download', sha(PDF)]);
  assert.equal(d.code, 0, d.stderr);
  assert.equal(d.stdout, `Saved ai-act.pdf (PDF, ${PDF.length} bytes)\n`);
  const again = await mosaic(['download', sha(PDF)]);
  assert.match(again.stderr, /ai-act.pdf is already here; say where to save it with -o/);
  const o = await mosaic(['download', sha(PDF), '-o', 'copy.pdf']);
  assert.equal(o.code, 0, o.stderr);
  assert.ok(readFileSync(join(home, 'copy.pdf')).equals(PDF));
  const out = await mosaic(['download', sha(PDF), '-o', '-'], {});
  assert.equal(out.stdout, PDF.toString());
  const none = await mosaic(['download', '0'.repeat(64)]);
  assert.match(none.stderr, /Mosaic has no file 0{64}/);
  assert.equal((await mosaic(['download', 'abc'])).code, 2);
});
