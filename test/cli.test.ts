// The command line (cli/mosaic.mjs), run as people and agents run it, against the real server on a throwaway database.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { startDb, type TestDb } from './db.ts';
import { startServer } from './server.ts';
import { admin, land } from './land.ts';
import { keyAccount, NEED_VOUCH, newKey, signup, vouch, type Account } from '../src/accounts.ts';
import { decideLogin } from '../src/cli-login.ts';

// The server runs as Mosaic runs: an edit whose checks pass goes in at once, as its author's commit, and one whose
// checks fail is not saved (src/proposals.ts). The server copies this process's environment when it starts.
process.env.MOSAIC_DIRECT_MERGE = '1';

let t: TestDb;
let srv: { base: string; stop: () => Promise<void> };
let home = '';
let vee: Account, uno: Account;
let veeKey = '', unoKey = '', adminKey = '';
let lawId = '', placeId = '';

before(async () => {
  t = await startDb();
  srv = await startServer(t.url);
  home = mkdtempSync(join(tmpdir(), 'mosaic-cli-test-'));
  const w = await land(t.db, admin, 'Start places and laws', [
    { op: 'type_add', name: 'places', description: 'A country, state or other place that makes its own laws', fields: [
      { name: 'name', datatype: 'text', required: true, description: 'Its common English name' }] },
    { op: 'type_add', name: 'laws', description: 'A law, regulation or order in force or proposed somewhere', fields: [
      { name: 'name', datatype: 'text', required: true, description: 'Its official name' },
      { name: 'where', datatype: 'link', to: 'places', required: true, description: 'The place it applies in' },
      { name: 'kind', datatype: 'enum', options: ['statute', 'regulation'], required: true, description: 'What sort of law it is' }] },
    { op: 'put', type: 'places', key: 'eu', fields: { name: 'European Union' } },
    { op: 'put', type: 'laws', key: 'ai', fields: { name: 'AI Act', where: '$eu', kind: 'regulation' } },
  ]);
  placeId = w.records.find((r) => r.key === 'eu')!.id;
  lawId = w.records.find((r) => r.key === 'ai')!.id;
  vee = await signup(t.db, { username: 'vee', name: 'Vee Example', password: 'correct horse' });
  uno = await signup(t.db, { username: 'uno', name: 'Uno Example', password: 'correct horse' });
  await vouch(t.db, { id: admin.person, username: 'admin', name: 'Admin', admin: true }, vee.id);
  veeKey = (await newKey(t.db, vee.id, 'test')).key;
  unoKey = (await newKey(t.db, uno.id, 'test')).key;
  adminKey = (await newKey(t.db, admin.person, 'test')).key;
});
after(async () => { await srv.stop(); await t.stop(); rmSync(home, { recursive: true, force: true }); });

type Run = { code: number; stdout: string; stderr: string };
/** Run the command line with its own home folder, so it never reads or writes the real one. */
function mosaic(args: string[], opts: { key?: string; input?: string; onOut?: (s: string) => void } = {}): Promise<Run> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('MOSAIC_') && k !== 'XDG_CONFIG_HOME') env[k] = v;
  Object.assign(env, { HOME: home, MOSAIC_URL: srv.base }, opts.key ? { MOSAIC_KEY: opts.key } : {});
  return new Promise((ok) => {
    const p = spawn(process.execPath, ['cli/mosaic.mjs', ...args], { env });
    let stdout = '', stderr = '';
    p.stdout.on('data', (c) => { stdout += c; opts.onOut?.(stdout); });
    p.stderr.on('data', (c) => { stderr += c; });
    p.stdin.end(opts.input ?? '');
    p.on('close', (code) => ok({ code: code ?? -1, stdout, stderr }));
  });
}
const config = () => JSON.parse(readFileSync(join(home, '.config/mosaic/config.json'), 'utf8'));

test('login: the person approves the code on the site, and the key is saved for this computer only', async () => {
  let approved = false;
  const r = await mosaic(['login', '--name', 'test-box'], {
    onOut: (s) => {
      const m = /Code: ([A-Z]{4}-[A-Z]{4})/.exec(s);
      if (m && !approved) { approved = true; void decideLogin(t.db, uno, m[1]!, true); }
    },
  });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, new RegExp(`${srv.base}/#/cli/[A-Z]{4}-[A-Z]{4}`));
  assert.match(r.stdout, /Signed in to .* as Uno Example \(@uno\)/);
  assert.match(r.stdout, /Not vouched yet/);
  const f = join(home, '.config/mosaic/config.json');
  assert.equal(statSync(f).mode & 0o777, 0o600);
  const saved = config().logins[srv.base];
  assert.equal(saved.account.id, uno.id);
  assert.equal((await keyAccount(t.db, saved.key))?.key.label.startsWith('mosaic CLI on test-box'), true);
  const who = await mosaic(['whoami']);
  assert.equal(who.code, 0, who.stderr);
  assert.match(who.stdout, /Uno Example \(@uno\)/);
  assert.match(who.stdout, new RegExp(`/#/people/${uno.id}`));
  const j = JSON.parse((await mosaic(['whoami', '--json'])).stdout);
  assert.deepEqual([j.account.id, j.vouched, j.email_verified], [uno.id, false, null]);
  assert.match(who.stdout, /Email: none on this account/);
  // whoami says whether the email is verified, and what to do when it isn't.
  await t.admin.query("UPDATE acct.accounts SET email = 'uno@example.com' WHERE id = $1", [uno.id]);
  const unverified = await mosaic(['whoami']);
  assert.match(unverified.stdout, new RegExp(`Email: not verified yet\\. Enter the code we emailed you on your account page: ${srv.base}/#/account`));
  assert.match(unverified.stdout, /Not vouched yet, and your email isn't verified/);
  await t.admin.query('UPDATE acct.accounts SET email_verified_at = now() WHERE id = $1', [uno.id]);
  assert.match((await mosaic(['whoami'])).stdout, /Email: verified\./);
  assert.equal(JSON.parse((await mosaic(['whoami', '--json'])).stdout).email_verified, true);

  // Unvouched, an edit is refused with what to do about it.
  writeFileSync(join(home, 'c.json'), JSON.stringify([{ op: 'put', type: 'places', fields: { name: 'Indonesia' } }]));
  const p = await mosaic(['edit', '--file', join(home, 'c.json'), '--message', 'Add Indonesia']);
  assert.equal(p.code, 1);
  assert.ok(p.stderr.startsWith(`mosaic: ${NEED_VOUCH}`), p.stderr);
  assert.match(p.stderr, new RegExp(`Your page: .*/#/people/${uno.id}`));
  const pj = await mosaic(['edit', '--file', join(home, 'c.json'), '--message', 'Add Indonesia', '--json']);
  assert.deepEqual(JSON.parse(pj.stderr), { error: NEED_VOUCH, status: 403, hint: `Your page: ${srv.base}/#/people/${uno.id}` });

  // Logging in again resumes a request it already started, and revokes the key it replaces.
  const first = await mosaic(['login', '--no-wait']);
  const code = /Code: ([A-Z]{4}-[A-Z]{4})/.exec(first.stdout)![1]!;
  await decideLogin(t.db, uno, code, true);
  const again = await mosaic(['login']);
  assert.equal(again.code, 0, again.stderr);
  assert.match(again.stdout, new RegExp(code));
  assert.equal(await keyAccount(t.db, saved.key), null, 'the replaced key no longer works');

  // Log out: forgotten here, revoked there.
  const now = config().logins[srv.base].key;
  const out = await mosaic(['logout']);
  assert.equal(out.code, 0, out.stderr);
  assert.match(out.stdout, /no longer works/);
  assert.equal(await keyAccount(t.db, now), null);
  const gone = await mosaic(['whoami']);
  assert.equal(gone.code, 1);
  assert.match(gone.stderr, /not signed in .*; run mosaic login/);
});

test('a denied sign-in fails plainly', async () => {
  let done = false;
  const r = await mosaic(['login'], { onOut: (s) => { const m = /Code: ([A-Z]{4}-[A-Z]{4})/.exec(s); if (m && !done) { done = true; void decideLogin(t.db, uno, m[1]!, false); } } });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /denied/);
});

test('reading: tables, a table, rows, a row, its history and links, search, the log', async () => {
  const tables = await mosaic(['tables']);
  assert.equal(tables.code, 0, tables.stderr);
  assert.match(tables.stdout, /^laws +1 row +A law/m);
  assert.match(tables.stdout, /^places +1 row/m);
  const table = await mosaic(['table', 'laws']);
  assert.match(table.stdout, /where +link to places, required +The place it applies in/);
  assert.match(table.stdout, /kind +enum \(statute, regulation\), required/);
  assert.equal((await mosaic(['table', 'nope'])).stderr, 'mosaic: no table "nope"; mosaic tables lists them\n');
  const rows = await mosaic(['rows', 'laws', '--q', 'AI', '--format', 'table']);
  assert.match(rows.stdout, /^id +name +where +kind$/m);
  assert.match(rows.stdout, new RegExp(`^${lawId}  AI Act  ${placeId}  regulation$`, 'm'));
  assert.deepEqual(JSON.parse((await mosaic(['rows', 'laws', '--json'])).stdout).rows.map((x: { id: string }) => x.id), [lawId]);
  const show = await mosaic(['show', lawId]);
  assert.match(show.stdout, new RegExp(`^laws ${lawId}, version 1 of 1`));
  assert.match(show.stdout, new RegExp(`where +European Union \\(${placeId}\\)`));
  assert.match(show.stdout, /by Admin, .* commit 1: Start places and laws/);
  assert.equal(JSON.parse((await mosaic(['show', lawId, '--json'])).stdout).fields.kind, 'regulation');
  assert.match((await mosaic(['history', lawId])).stdout, /^v1 .* Admin {2}#1 {2}made: Start places and laws$/m);
  assert.match((await mosaic(['links', placeId])).stdout, new RegExp(`^laws ${lawId} AI Act: links here in where$`, 'm'));
  assert.match((await mosaic(['search', 'european'])).stdout, new RegExp(`^places +${placeId} +European Union$`, 'm'));
  assert.match((await mosaic(['log'])).stdout, /^commit 1 .* #1 Start places and laws \(2 rows, 2 tables\)$/m);
  // Mistakes say what is wrong and exit non-zero.
  const bad = await mosaic(['show', 'nope']);
  assert.deepEqual([bad.code, bad.stderr.includes('not a row id')], [2, true]);
  const none = await mosaic(['show', '0000000000']);
  assert.deepEqual([none.code, none.stderr], [1, 'mosaic: no row 0000000000\n']);
  assert.equal((await mosaic(['frobnicate'])).code, 2);
});

test('editing: an edit whose checks pass goes in at once; one whose checks fail is not saved and says why', async () => {
  const ex = await mosaic(['edit', '--example']);
  assert.equal(ex.code, 0, ex.stderr);
  const file = JSON.parse(ex.stdout);
  assert.equal(file.changes[0].op, 'put');
  assert.equal(file.changes[0].fields.where, placeId, 'links point at a real row');
  assert.deepEqual(file.changes[1], { op: 'put', record: lawId, base: 1, fields: { name: 'AI Act (corrected)' } });
  writeFileSync(join(home, 'ex.json'), ex.stdout);

  const p = await mosaic(['edit', '--file', join(home, 'ex.json')], { key: veeKey });
  assert.equal(p.code, 0, p.stderr);
  const saved = /^Saved as edit #(\d+) \(commit (\d+)\)\.\n$/.exec(p.stdout);
  assert.ok(saved, p.stdout);
  const n = Number(saved[1]);
  assert.equal(saved[2], '2', 'the commit after the first');
  // It is in Mosaic now, as Vee's own commit, and the row's history names the edit.
  const row = await mosaic(['show', lawId]);
  assert.match(row.stdout, /^ +name +AI Act \(corrected\)$/m);
  assert.match(row.stdout, /^Version 2 by Vee Example, .*, commit 2: Add a row to laws and correct another$/m);
  assert.match((await mosaic(['history', lawId])).stdout, new RegExp(`^v2 .* Vee Example {2}#${n} {2}changed name: Add a row to laws and correct another$`, 'm'));

  // An edit reads whole with mosaic show <num>: when it went in, its changes, and the comments on it.
  const c = await mosaic(['comment', String(n), 'Where', 'is', 'this', 'from?', '--change', '2', '--column', 'name'], { key: veeKey });
  assert.equal(c.code, 0, c.stderr);
  assert.equal(c.stdout, `Commented on edit #${n}.\n`);
  const shown = await mosaic(['show', String(n)]);
  assert.equal(shown.code, 0, shown.stderr);
  assert.match(shown.stdout, new RegExp(`^#${n} Add a row to laws and correct another\\nSaved as commit 2 on \\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2} UTC\\. By Vee Example\\.\\n`));
  assert.match(shown.stdout, new RegExp(`2\\. edit laws ${lawId} "AI Act", read at version 1\n +name: AI Act\\{\\+ \\(corrected\\)\\+\\}\n +> Vee Example, .*: Where is this from\\?`));
  assert.equal((await mosaic(['proposal', String(n)])).stdout, shown.stdout, 'the old name still works');
  assert.deepEqual(JSON.parse((await mosaic(['show', `#${n}`, '--changes'])).stdout), { message: file.message, changes: file.changes });
  assert.deepEqual(JSON.parse((await mosaic(['edits', '--by', 'vee', '--json'])).stdout).map((x: { num: number }) => x.num), [n]);
  assert.match((await mosaic(['edits', '--mine'], { key: veeKey })).stdout, new RegExp(`^#${n} +saved +Add a row to laws and correct another +Vee Example +just now +1 comment$`, 'm'));
  assert.deepEqual(JSON.parse((await mosaic(['edits', '--state', 'not-kept', '--json'])).stdout), []);
  assert.deepEqual(JSON.parse((await mosaic(['proposals', '--state', 'merged', '--json'])).stdout).map((x: { num: number }) => x.num), [n, 1], 'the old name still works');

  // Review is gone: its commands say so and change nothing, and a saved edit is never changed.
  for (const gone of ['suggest', 'accept', 'decline', 'reject', 'withdraw', 'merge', 'queue']) {
    const r = await mosaic([gone, String(n)], { key: adminKey });
    assert.equal(r.code, 2, gone);
    assert.equal(r.stderr, `mosaic: ${gone} is gone: every edit goes into Mosaic as soon as its checks pass. To change something, make a new edit.\n`);
  }
  const again = await mosaic(['edit', String(n), '--file', join(home, 'ex.json')], { key: veeKey });
  assert.equal(again.code, 2);
  assert.match(again.stderr, new RegExp(`an edit can't be changed once it is saved; make a new one \\(mosaic show ${n} --changes`));

  // An edit whose checks fail is not saved: the reasons come back, it exits 1, and nothing is kept.
  const before = JSON.parse((await mosaic(['edits', '--json'])).stdout).length;
  writeFileSync(join(home, 'bad.json'), JSON.stringify([{ op: 'delete', record: placeId, base: 1 }]));
  const bad = await mosaic(['edit', '--file', join(home, 'bad.json'), '-m', 'Take the EU out'], { key: adminKey });
  assert.equal(bad.code, 1);
  assert.equal(bad.stdout, '');
  assert.match(bad.stderr, /^mosaic: not saved, its checks fail:\n {2}.*can't be deleted/);
  const bj = await mosaic(['edit', '--file', join(home, 'bad.json'), '-m', 'Take the EU out', '--json'], { key: adminKey });
  assert.equal(bj.code, 1);
  const e = JSON.parse(bj.stderr);
  assert.equal(e.status, 400);
  assert.match(e.error, /^not saved: .*can't be deleted/);
  assert.equal(e.detail.checks.ok, false);
  assert.ok(e.detail.checks.problems.length >= 1);
  assert.equal(JSON.parse((await mosaic(['edits', '--json'])).stdout).length, before, 'nothing was kept');
  assert.equal(JSON.parse((await mosaic(['show', placeId, '--json'])).stdout).deleted, false);

  // No file, no message, a broken file: each says what to do.
  assert.match((await mosaic(['edit'], { key: veeKey })).stderr, /--file/);
  assert.match((await mosaic(['edit', '--file', join(home, 'c.json')], { key: veeKey })).stderr, /--message/);
  writeFileSync(join(home, 'broken.json'), '{');
  assert.match((await mosaic(['edit', '--file', join(home, 'broken.json'), '-m', 'x'], { key: veeKey })).stderr, /is not JSON/);
  // Changes from stdin work too, under the old name as well.
  const fromStdin = await mosaic(['propose', '--file', '-', '-m', 'Add Indonesia', '--json'], { key: adminKey, input: JSON.stringify([{ op: 'put', type: 'places', fields: { name: 'Indonesia' } }]) });
  const sj = JSON.parse(fromStdin.stdout);
  assert.equal(sj.checks.ok, true);
  assert.ok(sj.merged.commit > 2);
});

test('help for every command, in words about edits, with nothing of review left', async () => {
  // The words help prints, without the settings folder's random name.
  const words = (s: string) => s.split(home).join('');
  const old = /arbitrat|propos|suggest|withdraw|merg|review|queue|accept|declin|reject|revis/i;
  const h = await mosaic(['--help']);
  assert.doesNotMatch(words(h.stdout), old);
  for (const c of ['login', 'logout', 'whoami', 'stamp', 'verify', 'tables', 'table', 'rows', 'show', 'history', 'links', 'search', 'log', 'watch',
    'set', 'add', 'delete', 'schema', 'edit', 'edits', 'diff', 'comment', 'upload', 'download', 'file', 'flag', 'flags', 'redactions', 'dismiss-flag', 'redact', 'unredact', 'update']) {
    assert.match(h.stdout, new RegExp(`^  ${c}\\b`, 'm'), c);
    const one = await mosaic([c, '--help']);
    assert.equal(one.code, 0);
    assert.match(one.stdout, new RegExp(`^mosaic ${c}`));
    assert.doesNotMatch(words(one.stdout), old, c);
  }
  // The old names work for scripts, but help leaves them out; the agent's log is gone.
  for (const c of ['proposals', 'proposal', 'propose', 'agent-log']) assert.doesNotMatch(h.stdout, new RegExp(`^  ${c}\\b`, 'm'), c);
  assert.equal((await mosaic(['agent-log'])).stderr, 'mosaic: no command "agent-log"; mosaic --help lists them\n');
  assert.match((await mosaic(['--version'])).stdout, /^\d+\.\d+\.\d+\n$/);
  assert.equal((await mosaic(['rows', 'laws', '--mine'])).code, 2, 'an option another command takes is refused');
});

test('the install script puts a working mosaic command in ~/.local/bin', async () => {
  const h = join(home, 'install-home');
  const env = { HOME: h, PATH: `/usr/bin:/bin:${dirname(process.execPath)}` };
  const said = execFileSync('sh', ['-c', `curl -fsSL ${srv.base}/install | sh`], { env, encoding: 'utf8' });
  assert.match(said, /Installed mosaic \d+\.\d+\.\d+ as .*\/\.local\/bin\/mosaic/);
  assert.match(said, /Added .*\/\.local\/bin to your PATH in: .*\/install-home\/\.profile/);
  assert.equal(statSync(join(h, '.local/bin/mosaic')).mode & 0o111, 0o111);
  // The command it installs talks to the Mosaic it came from, with no settings.
  const t2 = execFileSync(join(h, '.local/bin/mosaic'), ['tables'], { env, encoding: 'utf8' });
  assert.match(t2, /^laws /m);
  const bin = join(home, 'other-bin');
  execFileSync('sh', ['-c', `curl -fsSL ${srv.base}/install | sh`], { env: { ...env, MOSAIC_BIN: bin, PATH: `${bin}:${env.PATH}` }, encoding: 'utf8' });
  assert.equal(execFileSync(join(bin, 'mosaic'), ['--version'], { env, encoding: 'utf8' }).trim(), readFileSync('cli/mosaic.mjs', 'utf8').match(/VERSION = '([^']+)'/)![1]);
});

test('schema: one command per table and column change, each an edit', async () => {
  const r = await mosaic(['schema', 'remove-column', 'laws', 'kind', '-m', 'Kinds belong in their own table'], { key: adminKey });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /^Saved as edit #\d+ \(commit \d+\)\.\n$/);
  const num = Number(/#(\d+)/.exec(r.stdout)![1]);
  const p = JSON.parse((await mosaic(['show', String(num), '--json'])).stdout);
  assert.equal(p.state, 'merged');
  assert.equal(p.raw[0].op, 'field_remove');
  assert.equal(p.raw[0].field, 'kind');
  assert.equal(typeof p.raw[0].base, 'number');
  assert.match((await mosaic(['schema', 'bogus', 'laws', '-m', 'x'], { key: adminKey })).stderr, /no action "bogus"/);
  assert.match((await mosaic(['schema', 'remove-table', 'nope', '-m', 'x'], { key: adminKey })).stderr, /no table "nope"/);
  assert.match((await mosaic(['schema', 'rename-column', 'laws', 'kind', '-m', 'x'], { key: adminKey })).stderr, /needs the new name/);
});
