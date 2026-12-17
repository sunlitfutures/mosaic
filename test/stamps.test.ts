// Stamps (src/stamps.ts): Mosaic signs every commit, old commits are stamped once and say so, a new key leaves the
// old stamps valid, and mosaic verify checks an export offline: it passes a true one, fails a tampered one, and
// still checks the stamps after a redaction.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startDb, type TestDb } from './db.ts';
import { startServer } from './server.ts';
import { admin, land } from './land.ts';
import * as stamps from '../src/stamps.ts';
import { exportAll } from '../src/export.ts';
import { redact } from '../src/redact.ts';
import { commit } from '../src/read.ts';

let t: TestDb;
let dir = '';
const keyA = stamps.signerFrom(stamps.newSeed());
const keyB = stamps.signerFrom(stamps.newSeed());
const put = (name: string) => [{ op: 'put', type: 'places', fields: { name } }];

/** mosaic verify on an export saved to a file: its words, its JSON and its exit code. */
function verifyFile(x: unknown) {
  const f = join(dir, `export-${Math.random().toString(36).slice(2)}.json`);
  writeFileSync(f, JSON.stringify(x));
  const words = spawnSync(process.execPath, ['cli/mosaic.mjs', 'verify', '--file', f], { encoding: 'utf8', env: { ...process.env, MOSAIC_NO_UPDATE_CHECK: '1' } });
  const json = spawnSync(process.execPath, ['cli/mosaic.mjs', 'verify', '--file', f, '--json'], { encoding: 'utf8', env: { ...process.env, MOSAIC_NO_UPDATE_CHECK: '1' } });
  return { words: words.stdout, status: words.status, out: JSON.parse(json.stdout) };
}

before(async () => {
  t = await startDb();
  dir = mkdtempSync(join(tmpdir(), 'mosaic-stamps-test-'));
  // Two commits before stamps: no key yet.
  await stamps.useKey(t.db, null);
  await land(t.db, admin, 'Start places', [{ op: 'type_add', name: 'places', description: 'A country, state or other place that makes its own laws', fields: [
    { name: 'name', datatype: 'text', required: true, description: 'Its common English name' }] }]);
  await land(t.db, admin, 'Add France', put('France'));
});
after(async () => { await t.stop(); rmSync(dir, { recursive: true, force: true }); });

test('commits from before stamps are stamped once, marked backfilled; a merge is stamped as it is made', async () => {
  assert.equal((await stamps.verifyStamps(t.db)).unstamped, 2);
  await stamps.useKey(t.db, keyA);
  assert.equal(await stamps.backfill(t.db), 2);
  assert.equal(await stamps.backfill(t.db), 0, 'only once');
  const w = await land(t.db, admin, 'Add Spain', put('Spain'));
  const c = await commit(t.db, w.seq);
  assert.equal(c.stamp!.key, keyA.id);
  assert.equal(c.stamp!.backfilled, false);
  assert.ok(stamps.verifyText(keyA.publicKey, stamps.commitStatement(w.seq, w.hash), c.stamp!.sig));
  assert.equal((await commit(t.db, 1)).stamp!.backfilled, true);
  assert.deepEqual(await stamps.verifyStamps(t.db), { ok: true, stamped: 3, backfilled: 2, unstamped: 0, problems: [] });
});

test('a new key: old stamps stay valid under the old key, and the key history is published', async () => {
  await stamps.useKey(t.db, keyB);
  const w = await land(t.db, admin, 'Add Italy', put('Italy'));
  assert.equal((await commit(t.db, w.seq)).stamp!.key, keyB.id);
  assert.equal((await commit(t.db, 3)).stamp!.key, keyA.id);
  const k = await stamps.keys(t.db);
  assert.deepEqual(k.keys.map((x) => x.id), [keyA.id, keyB.id]);
  assert.equal(k.current!.id, keyB.id);
  assert.equal((await stamps.verifyStamps(t.db)).ok, true);
  const v = verifyFile(await exportAll(t.db));
  assert.equal(v.status, 0, v.words);
  assert.equal(v.out.stamps.valid, 4);
  assert.deepEqual(v.out.stamps.keys.sort(), [keyA.id, keyB.id].sort());
  assert.match(v.words, /Mosaic's stamps: 4 of 4 commits signed and valid \(2 stamped later, marked backfilled\)/);
  assert.match(v.words, /Everything checks out\./);
});

test('a tampered export fails verify, and says where', async () => {
  const x = await exportAll(t.db);
  // A commit's message changed: its hash no longer matches, so the stamp over the true hash proves the change.
  const edited = structuredClone(x);
  edited.commits[2]!.header = edited.commits[2]!.header!.replace('Add Spain', 'Add Portugal');
  let v = verifyFile(edited);
  assert.equal(v.status, 1);
  assert.ok(v.out.problems.some((p: string) => p === 'commit 3: its hash is not the sha256 of its header'), v.words);
  // The hash rewritten to match: the chain and Mosaic's stamp both break.
  const forged = structuredClone(edited);
  const { createHash } = await import('node:crypto');
  forged.commits[2]!.hash = createHash('sha256').update(forged.commits[2]!.header!).digest('hex');
  v = verifyFile(forged);
  assert.ok(v.out.problems.includes('commit 3: Mosaic\'s stamp does not match its hash'), v.words);
  assert.ok(v.out.problems.includes('commit 4: it does not follow commit 3'), v.words);
  // A value changed.
  const value = structuredClone(x);
  const b = value.values.find((y) => y.text === '"France"')!;
  b.text = '"Frankreich"';
  v = verifyFile(value);
  assert.ok(v.out.problems.some((p: string) => /its text doesn't match its hash/.test(p)), v.words);
  // A stamp's signature swapped for another commit's.
  const swapped = structuredClone(x);
  swapped.commits[0]!.stamp = swapped.commits[1]!.stamp;
  v = verifyFile(swapped);
  assert.ok(v.out.problems.includes('commit 1: Mosaic\'s stamp does not match its hash'), v.words);
});

test('a forged stamp in the database fails the server\'s check', async () => {
  const w = await land(t.db, admin, 'Add Greece', put('Greece'));
  // Someone with the database but not the key adds a stamp for a commit (here: as if it had none).
  await t.admin.query('ALTER TABLE ds.commit_stamps DISABLE TRIGGER no_update');
  await t.admin.query('DELETE FROM ds.commit_stamps WHERE seq = $1', [w.seq]);
  await t.admin.query('ALTER TABLE ds.commit_stamps ENABLE TRIGGER no_update');
  const other = stamps.signerFrom(stamps.newSeed());
  await t.admin.query('INSERT INTO ds.commit_stamps (seq, key, sig) VALUES ($1, $2, $3)', [w.seq, keyB.id, stamps.signText(other, stamps.commitStatement(w.seq, w.hash))]);
  const r = await stamps.verifyStamps(t.db);
  assert.equal(r.ok, false);
  assert.deepEqual(r.problems, [`commit ${w.seq}: its stamp does not match its hash`]);
  assert.equal(verifyFile(await exportAll(t.db)).status, 1);
  // Put it right, as the real key would.
  await t.admin.query('ALTER TABLE ds.commit_stamps DISABLE TRIGGER no_update');
  await t.admin.query('DELETE FROM ds.commit_stamps WHERE seq = $1', [w.seq]);
  await t.admin.query('ALTER TABLE ds.commit_stamps ENABLE TRIGGER no_update');
  await stamps.backfill(t.db);
  assert.equal((await stamps.verifyStamps(t.db)).ok, true);
});

test('a redaction leaves every stamp verifiable, and the export hides what it hides', async () => {
  const w = await land(t.db, admin, 'Add a secret place', put('Atlantis secret'));
  const num = (await commit(t.db, w.seq)).proposal!.num;
  await redact(t.db, { ...admin, admin: true }, { thing: `#${num}`, reason: 'test redaction' });
  const x = await exportAll(t.db);
  const c = x.commits.find((y) => y.seq === w.seq)!;
  assert.equal(c.header, null);
  assert.match(c.redacted!, /Redacted by Admin: test redaction/);
  assert.ok(!JSON.stringify(x).includes('Atlantis'), 'nothing redacted is in the export');
  const v = verifyFile(x);
  assert.equal(v.status, 0, v.words);
  assert.equal(v.out.headers.redacted, 1);
  assert.equal(v.out.stamps.valid, x.commits.length);
  assert.match(v.words, /1 redacted, so their hashes were taken as given/);
});

test('the server stamps merges, publishes its key and answers verify with the stamps', async () => {
  const srv = await startServer(t.url);
  try {
    const k = await (await fetch(`${srv.base}/api/stamps/key`)).json();
    assert.equal(k.keys.length, 3, 'the test server published its own throwaway key');
    assert.equal(k.current.id, k.keys[2].id);
    const v = await (await fetch(`${srv.base}/api/verify`)).json();
    assert.equal(v.ok, true, JSON.stringify(v.problems));
    assert.equal(v.stamps.unstamped, 0);
    const words = spawnSync(process.execPath, ['cli/mosaic.mjs', 'verify', '--url', srv.base], { encoding: 'utf8', env: { ...process.env, MOSAIC_NO_UPDATE_CHECK: '1', XDG_CONFIG_HOME: dir } });
    assert.equal(words.status, 0, words.stdout + words.stderr);
    assert.match(words.stdout, /Everything checks out\./);
  } finally { await srv.stop(); }
});
