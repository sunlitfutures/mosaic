// The admin account from the command line: signing in with no browser, flags and redactions, which hide what must
// not be shown on every read, and the live feed. Every command with --json prints the API's answer.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startDb, type TestDb } from './db.ts';
import { call, startServer } from './server.ts';
import { admin, land } from './land.ts';
import { newKey, signup, vouch, type Account } from '../src/accounts.ts';
import { decideLogin } from '../src/cli-login.ts';

// The server runs as Mosaic runs: an edit whose checks pass goes in at once, as its author's commit, and one whose
// checks fail is not saved (src/proposals.ts). The server copies this process's environment when it starts.
process.env.MOSAIC_DIRECT_MERGE = '1';

let t: TestDb;
let srv: { base: string; stop: () => Promise<void> };
let home = '';
let vee: Account, wes: Account;
let adminKey = '', veeKey = '', wesKey = '';
let lawId = '';
const adminAcct: Account = { id: admin.person, username: 'admin', name: 'Admin', admin: true };
const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n');
const pdfSha = createHash('sha256').update(PDF).digest('hex');
const SECRET = 'Grace Hopper, 401 Quiet Street';

before(async () => {
  t = await startDb();
  srv = await startServer(t.url);
  home = mkdtempSync(join(tmpdir(), 'mosaic-admin-cli-'));
  const w = await land(t.db, admin, 'Start laws', [
    { op: 'type_add', name: 'laws', description: 'A law, regulation or order in force or proposed somewhere', fields: [
      { name: 'name', datatype: 'text', required: true, description: 'Its official name' },
      { name: 'summary', datatype: 'text', description: 'What it does' },
      { name: 'year', datatype: 'integer', description: 'The year it passed' },
      { name: 'text', datatype: 'file', description: 'Its official text' }] },
    { op: 'put', type: 'laws', key: 'ai', fields: { name: 'AI Act', summary: 'Rules for AI systems.', year: 2024 } },
  ]);
  lawId = w.records[0]!.id;
  vee = await signup(t.db, { username: 'vee', name: 'Vee Example', password: 'correct horse' });
  wes = await signup(t.db, { username: 'wes', name: 'Wes Example', password: 'correct horse' });
  await vouch(t.db, adminAcct, vee.id);
  await vouch(t.db, adminAcct, wes.id);
  adminKey = (await newKey(t.db, admin.person, 'test')).key;
  veeKey = (await newKey(t.db, vee.id, 'test')).key;
  wesKey = (await newKey(t.db, wes.id, 'test')).key;
  writeFileSync(join(home, 'law.pdf'), PDF);
});
after(async () => { await srv.stop(); await t.stop(); rmSync(home, { recursive: true, force: true }); });

type Run = { code: number; stdout: string; stderr: string };
function env(key?: string) {
  const e: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('MOSAIC_') && k !== 'XDG_CONFIG_HOME') e[k] = v;
  return Object.assign(e, { HOME: home, MOSAIC_URL: srv.base, MOSAIC_NO_UPDATE_CHECK: '1' }, key ? { MOSAIC_KEY: key } : {});
}
/** Run the command line with its own home folder, as an account's key says (none: as saved by mosaic login). */
function mosaic(args: string[], opts: { key?: string | null; input?: string; onOut?: (s: string) => void } = {}): Promise<Run> {
  return new Promise((ok) => {
    const p = spawn(process.execPath, ['cli/mosaic.mjs', ...args], { env: env(opts.key === null ? undefined : opts.key ?? adminKey) });
    let stdout = '', stderr = '';
    p.stdout.on('data', (c) => { stdout += c; opts.onOut?.(stdout); });
    p.stderr.on('data', (c) => { stderr += c; });
    p.stdin.end(opts.input ?? '');
    p.on('close', (code) => ok({ code: code ?? -1, stdout, stderr }));
  });
}
const json = async (args: string[], opts: { key?: string | null; input?: string } = {}) => {
  const r = await mosaic([...args, '--json'], opts);
  assert.equal(r.code, 0, `${args.join(' ')}: ${r.stderr}`);
  return JSON.parse(r.stdout);
};
const api = (key: string | null, path: string, body?: unknown) => call(srv.base, key ? { cookie: '', key } : null, path, body);

test('the admin account signs in like anyone, through the site, or with a key made for a server, no browser needed', async () => {
  let approved = false;
  const r = await mosaic(['login', '--name', 'admin-box'], {
    key: null,
    onOut: (s) => { const m = /Code: ([A-Z]{4}-[A-Z]{4})/.exec(s); if (m && !approved) { approved = true; void decideLogin(t.db, adminAcct, m[1]!, true); } },
  });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /Signed in to .* as Admin \(@admin\)/);
  const who = await json(['whoami'], { key: null });
  assert.deepEqual([who.account.id, who.account.admin, who.vouched], [admin.person, true, true]);
  assert.equal((await mosaic(['logout'], { key: null })).code, 0);

  // On a server: a key made where the database is, written to a file only its owner reads, then mosaic login --with-key.
  const keyFile = join(home, 'admin.key');
  const made = await new Promise<{ code: number; stderr: string }>((ok) => {
    execFile(process.execPath, ['scripts/agent-key.ts', 'admin', 'Admin server', keyFile], { env: { ...process.env, DATABASE_URL: t.url } },
      (e, _o, stderr) => ok({ code: e ? Number(e.code ?? 1) : 0, stderr }));
  });
  assert.equal(made.code, 0, made.stderr);
  assert.match(made.stderr, /made key k_[0-9a-z]{10} \(Admin server\) for @admin/);
  assert.doesNotMatch(made.stderr, /mk_/, 'the key itself is never printed');
  assert.equal(statSync(keyFile).mode & 0o777, 0o600);
  const signed = await mosaic(['login', '--with-key'], { key: null, input: readFileSync(keyFile, 'utf8') });
  assert.equal(signed.code, 0, signed.stderr);
  assert.equal((await json(['whoami'], { key: null })).key, 'Admin server');
  const cfg = JSON.parse(readFileSync(join(home, '.config/mosaic/config.json'), 'utf8'));
  assert.equal(cfg.logins[srv.base].account.id, admin.person);
  assert.equal(statSync(join(home, '.config/mosaic/config.json')).mode & 0o777, 0o600);
});

test('admin-only commands are refused for anyone else, in the server’s words', async () => {
  const cases: [string[], RegExp][] = [
    [['redact', `${lawId}@1`, '--reason', 'Not mine'], /only the admin account redacts/],
    [['unredact', `${lawId}@1`, '--reason', 'Not mine'], /only the admin account undoes a redaction/],
    [['flags'], /only the admin account sees every flag/],
    [['dismiss-flag', '1', '--reason', 'Not mine'], /only the admin account dismisses a flag/],
  ];
  for (const [args, msg] of cases) {
    const r = await mosaic([...args, '--json'], { key: veeKey });
    assert.equal(r.code, 1, args.join(' '));
    const e = JSON.parse(r.stderr);
    assert.equal(e.status, 403, args.join(' '));
    assert.match(e.error, msg);
  }
});

test('flag, flags, redact, unredact, dismiss-flag, redactions and file get, with --json', async () => {
  const up = await json(['upload', join(home, 'law.pdf')], { key: veeKey });
  assert.equal(up.sha256, pdfSha);
  const f1 = await json(['flag', `${lawId}@1`, '--reason', 'Checking a version flag'], { key: veeKey });
  assert.deepEqual(Object.keys(f1).sort(), ['id', 'kind', 'reason', 'state', 'target', 'thing']);
  const f2 = await json(['flag', pdfSha, '--reason', 'Not the law it says'], { key: wesKey });
  assert.equal((await mosaic(['flag', `${lawId}@1`], { key: veeKey })).code, 2, 'a reason is required');
  assert.match((await mosaic(['flag', '#1', '--reason', 'Checking an edit flag'], { key: wesKey })).stdout, /^Flagged #1 for an admin \(flag \d+\)\.\n$/);
  const mine = await json(['flags', '--mine'], { key: veeKey });
  assert.deepEqual(mine.map((x: { id: number }) => x.id), [f1.id]);
  const all = await json(['flags']);
  assert.ok([f1.id, f2.id].every((id) => all.some((x: { id: number }) => x.id === id)));
  const d = await json(['dismiss-flag', String(f1.id), '--reason', 'The version holds only public facts']);
  assert.deepEqual([d.id, d.state, d.decision.reason], [f1.id, 'dismissed', 'The version holds only public facts']);

  const r = await json(['redact', '--flag', String(f2.id), '--reason', 'Not the law it says']);
  assert.deepEqual(Object.keys(r).sort(), ['flags', 'id', 'kind', 'note', 'reason', 'target', 'thing', 'values']);
  assert.deepEqual([r.thing, r.flags], [pdfSha, [f2.id]]);
  assert.match(r.note, /^Redacted by .+: Not the law it says$/);
  assert.doesNotMatch(r.note, /Arbitration/);
  const get = await mosaic(['file', 'get', pdfSha, '-o', join(home, 'got.pdf'), '--json']);
  assert.equal(get.code, 1);
  assert.deepEqual(JSON.parse(get.stderr), { error: r.note, status: 451 });
  assert.equal((await json(['file', 'info', pdfSha])).redacted.note, r.note);
  assert.equal((await json(['redactions']))[0].thing, pdfSha);
  const u = await json(['unredact', pdfSha, '--reason', 'It is the law after all']);
  assert.deepEqual([u.undoes, u.thing], [r.id, pdfSha]);
  const saved = await json(['file', 'get', pdfSha, '-o', join(home, 'got.pdf')]);
  assert.equal(saved.saved, join(home, 'got.pdf'));
  assert.ok(readFileSync(join(home, 'got.pdf')).equals(PDF));

  // A redacted value reads as its note in the command line too, wherever it shows: the row, its history, the edit.
  const e = await json(['set', lawId, `summary=${SECRET}`, '-m', 'Who wrote it'], { key: veeKey });
  assert.equal(typeof e.merged.commit, 'number');
  const latest = (await json(['show', lawId])).version;
  const hidden = await json(['redact', `${lawId}@${latest}`, '--columns', 'summary', '--reason', 'A private person’s home address']);
  const show = await mosaic(['show', lawId]);
  assert.ok(show.stdout.includes(`(${hidden.note})`), show.stdout);
  assert.doesNotMatch(show.stdout, /Quiet Street/);
  for (const args of [['show', lawId], ['history', lawId], ['rows', 'laws'], ['search', 'Hopper'], ['show', String(e.num)], ['diff', String(e.num)], ['log']]) {
    const x = await mosaic([...args, '--json']);
    assert.equal(x.code, 0, `${args.join(' ')}: ${x.stderr}`);
    assert.doesNotMatch(x.stdout, /Quiet Street/, args.join(' '));
  }
  assert.doesNotMatch((await mosaic(['diff', String(e.num)])).stdout, /Quiet Street/);
});

test('mosaic watch --json prints one line per event as it happens; in words, a line names the edit', async () => {
  // The feed: start after now, then act, and the events come.
  const start = (await api(null, 'feed?limit=1')).out.last;
  const base = (await json(['show', lawId])).version;
  const lines: string[] = [];
  const w = spawn(process.execPath, ['cli/mosaic.mjs', 'watch', '--json', '--after', String(start)], { env: env(adminKey) });
  let buf = '';
  w.stdout.on('data', (c) => { buf += c; const parts = buf.split('\n'); buf = parts.pop()!; lines.push(...parts.filter(Boolean)); });
  let num = 0;
  try {
    // Someone with no edit in the last minute, so the API takes this one at once.
    const zed = await signup(t.db, { username: 'zed', name: 'Zed Example', password: 'correct horse' });
    await vouch(t.db, adminAcct, zed.id);
    const p = await api((await newKey(t.db, zed.id, 'test')).key, 'proposals', { message: 'Watch me', changes: [{ op: 'put', record: lawId, base, fields: { year: 2026 } }] });
    assert.equal(p.status, 200, JSON.stringify(p.out));
    assert.equal(typeof p.out.merged?.commit, 'number', 'it went in at once');
    num = p.out.num;
    await api(adminKey, `proposal/${num}/comment`, { body: 'Looking' });
    await api(veeKey, 'flags', { thing: `#${num}`, reason: 'Watch the flag' });
    for (let i = 0; i < 100 && lines.length < 3; i++) await new Promise((r) => setTimeout(r, 100));
    const events = lines.map((l) => JSON.parse(l));
    assert.deepEqual(events.map((e) => e.kind), ['proposal', 'comment', 'flag']);
    assert.deepEqual([events[0].proposal, events[1].proposal, events[1].by.name, events[2].thing], [num, num, 'Admin', `#${num}`]);
    assert.ok(events.every((e) => Number.isSafeInteger(e.id) && e.id > start));
  } finally { w.kill('SIGINT'); }

  // In words: one line each, about the edit by its number.
  const words: string[] = [];
  const ww = spawn(process.execPath, ['cli/mosaic.mjs', 'watch', '--after', String(start)], { env: env(adminKey) });
  let wbuf = '';
  ww.stdout.on('data', (c) => { wbuf += c; const parts = wbuf.split('\n'); wbuf = parts.pop()!; words.push(...parts.filter(Boolean)); });
  try {
    for (let i = 0; i < 100 && words.length < 3; i++) await new Promise((r) => setTimeout(r, 100));
    assert.match(words[0]!, new RegExp(`^\\d+  \\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2} UTC  edit #${num} by Zed Example$`));
    assert.match(words[1]!, new RegExp(`^\\d+  .* UTC  comment:\\d+ on edit #${num} by Admin$`));
    assert.match(words[2]!, new RegExp(`^\\d+  .* UTC  #${num} flagged \\(flag \\d+\\) by Vee Example$`));
  } finally { ww.kill('SIGINT'); }
});
