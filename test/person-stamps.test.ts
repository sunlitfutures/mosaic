// Person stamps (README.md, "Person stamps"; src/person-stamps.ts): people sign what they propose and merge with their
// own keys, from the command line, and the server checks each stamp against exactly what it stores.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify, type KeyObject } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startDb, type TestDb } from './db.ts';
import { call, startServer } from './server.ts';
import { admin, land } from './land.ts';
import { newKey, signup, vouch, type Account } from '../src/accounts.ts';
import { canon, sha } from '../src/canon.ts';

let t: TestDb;
let srv: { base: string; stop: () => Promise<void> };
let home = '';
let vee: Account, wes: Account, yul: Account;
let adminKey = '', veeKey = '', wesKey = '', yulKey = '';
let lawId = '';
let veeNum = 0, commitSeq = 0;
const adminAcct: Account = { id: admin.person, username: 'admin', name: 'Arbitration', admin: true };

before(async () => {
  t = await startDb();
  await t.admin.query("UPDATE acct.accounts SET name = 'Arbitration' WHERE id = $1", [admin.person]);
  srv = await startServer(t.url);
  home = mkdtempSync(join(tmpdir(), 'mosaic-pstamps-'));
  const w = await land(t.db, admin, 'Start laws', [
    { op: 'type_add', name: 'laws', description: 'A law, regulation or order in force or proposed somewhere', fields: [
      { name: 'name', datatype: 'text', required: true, description: 'Its official name' },
      { name: 'summary', datatype: 'text', description: 'What it does' }] },
    { op: 'put', type: 'laws', key: 'ai', fields: { name: 'AI Act', summary: 'Rules for AI systems.' } },
  ]);
  lawId = w.records[0]!.id;
  vee = await signup(t.db, { username: 'vee', name: 'Vee Example', password: 'correct horse' });
  wes = await signup(t.db, { username: 'wes', name: 'Wes Example', password: 'correct horse' });
  yul = await signup(t.db, { username: 'yul', name: 'Yul Example', password: 'correct horse' });
  for (const x of [vee, wes, yul]) await vouch(t.db, adminAcct, x.id);
  adminKey = (await newKey(t.db, admin.person, 'test')).key;
  veeKey = (await newKey(t.db, vee.id, 'test')).key;
  wesKey = (await newKey(t.db, wes.id, 'test')).key;
  yulKey = (await newKey(t.db, yul.id, 'test')).key;
});
after(async () => { await srv.stop(); await t.stop(); rmSync(home, { recursive: true, force: true }); });

type Run = { code: number; stdout: string; stderr: string };
function env(key: string) {
  const e: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('MOSAIC_') && k !== 'XDG_CONFIG_HOME') e[k] = v;
  return Object.assign(e, { HOME: home, MOSAIC_URL: srv.base, MOSAIC_NO_UPDATE_CHECK: '1', MOSAIC_KEY: key });
}
function mosaic(args: string[], key: string): Promise<Run> {
  return new Promise((ok) => {
    const p = spawn(process.execPath, ['cli/mosaic.mjs', ...args], { env: env(key) });
    let stdout = '', stderr = '';
    p.stdout.on('data', (c) => { stdout += c; });
    p.stderr.on('data', (c) => { stderr += c; });
    p.stdin.end('');
    p.on('close', (code) => ok({ code: code ?? -1, stdout, stderr }));
  });
}
const json = async (args: string[], key: string) => {
  const r = await mosaic([...args, '--json'], key);
  assert.equal(r.code, 0, `${args.join(' ')}: ${r.stderr}`);
  return JSON.parse(r.stdout);
};
const api = (key: string | null, path: string, body?: unknown) => call(srv.base, key ? { cookie: '', key } : null, path, body);
const count = async (sql: string) => Number((await t.admin.query<{ n: string }>(sql)).rows[0]!.n);

/** A stamp key made here, as a test signs with it, registered for an account. */
async function testKey(key: string, person: string) {
  const { privateKey } = generateKeyPairSync('ed25519');
  const public_key = createPublicKey(privateKey).export({ format: 'der', type: 'spki' }).subarray(12).toString('base64');
  const proof = sign(null, Buffer.from(canon({ person, public_key, what: 'mosaic.key' })), privateKey).toString('base64');
  const r = await api(key, 'stamps/keys', { public_key, label: 'test key', proof });
  assert.equal(r.status, 200, JSON.stringify(r.out));
  return { id: r.out.id as string, privateKey };
}
function stampFor(k: { id: string; privateKey: KeyObject }, st: Record<string, unknown>, signText?: string) {
  const statement = canon({ at: new Date().toISOString(), ...st });
  return { key: k.id, statement, sig: sign(null, Buffer.from(signText ?? statement), k.privateKey).toString('base64') };
}
const revStatement = (person: string, message: string, changes: unknown, on: number | null) =>
  ({ changes: sha(canon(changes)), message: sha(message), on, person, what: 'mosaic.revision' });

test('mosaic stamp key add makes a key only you can read and registers it; mosaic stamp shows it', async () => {
  const before = await json(['stamp'], veeKey);
  assert.equal(before.key, null);
  assert.match(before.mosaic_key, /^[0-9a-f]{64}$/);
  const k = await json(['stamp', 'key', 'add', '--name', 'laptop'], veeKey);
  assert.match(k.id, /^[0-9a-f]{64}$/);
  assert.equal(k.label, 'laptop');
  const dir = join(home, '.config', 'mosaic');
  assert.equal(statSync(join(dir, `stamp-${vee.id}.pem`)).mode & 0o777, 0o600);
  assert.equal(statSync(dir).mode & 0o777, 0o700);
  const now = await json(['stamp'], veeKey);
  assert.equal(now.key.id, k.id);
  assert.equal(now.key.registered, true);
  const listed = await api(null, `stamps/keys?person=${vee.id}`);
  assert.deepEqual(listed.out.map((x: { id: string }) => x.id), [k.id]);
  const words = await mosaic(['stamp'], veeKey);
  assert.match(words.stdout, /This computer's stamp key: [0-9a-f]{64} \(laptop\), on the server/);
  // A key the proof doesn't match, or one already registered, is refused.
  const { privateKey } = generateKeyPairSync('ed25519');
  const pk = createPublicKey(privateKey).export({ format: 'der', type: 'spki' }).subarray(12).toString('base64');
  const wrong = sign(null, Buffer.from(canon({ person: wes.id, public_key: pk, what: 'mosaic.key' })), privateKey).toString('base64');
  assert.equal((await api(veeKey, 'stamps/keys', { public_key: pk, label: 'x', proof: wrong })).status, 400);
  const held = createPrivateKey(readFileSync(join(dir, `stamp-${vee.id}.pem`), 'utf8'));
  const again = sign(null, Buffer.from(canon({ person: vee.id, public_key: now.keys[0].public_key, what: 'mosaic.key' })), held).toString('base64');
  assert.equal((await api(veeKey, 'stamps/keys', { public_key: now.keys[0].public_key, label: 'x', proof: again })).status, 409);
});

test('a proposal sent from a computer with a stamp key is stamped, and the revision shows it', async () => {
  const r = await json(['set', lawId, 'summary=Rules for high-risk AI systems.', '-m', 'Sharper summary\n\nSource: https://example.com/ai-act'], veeKey);
  veeNum = r.num;
  const p = (await api(null, `proposal/${veeNum}`)).out;
  const s = p.revisions[0].stamp;
  assert.equal(s.person, vee.id);
  assert.equal(s.name, 'Vee Example');
  assert.match(s.key, /^[0-9a-f]{64}$/);
  assert.equal(p.revisions[0].changes_hash, sha(canon(p.raw)));
  // Someone with no stamp key sends unsigned, as before.
  const w = await json(['set', lawId, 'name=EU AI Act', '-m', 'Its full name\n\nSource: https://example.com'], wesKey);
  assert.equal((await api(null, `proposal/${w.num}`)).out.revisions[0].stamp, null);
});

test('the admin account merges with its own stamp key: the commit is stamped by the author and the merger', async () => {
  await json(['stamp', 'key', 'add', '--name', 'arbitration box'], adminKey);
  const m = await json(['merge', String(veeNum)], adminKey);
  commitSeq = m.commit.seq;
  const c = (await api(null, `commit/${commitSeq}`)).out;
  assert.deepEqual(c.stamped_by.map((x: { kind: string; person: string; name: string }) => [x.kind, x.person, x.name]),
    [['revision', vee.id, 'Vee Example'], ['merge', admin.person, 'Arbitration']]);
  const log = (await api(null, 'log')).out;
  assert.equal(log.find((x: { seq: number }) => x.seq === commitSeq).stamped_by.length, 2);
  const v = (await api(null, 'verify')).out;
  assert.equal(v.ok, true, JSON.stringify(v.problems));
  assert.deepEqual(v.stamps.people, { checked: 2, problems: [] });
});

test('a stamp whose signature or statement does not match is refused, and nothing is written', async () => {
  const k = await testKey(adminKey, admin.person);
  const changes = [{ op: 'put', type: 'laws', fields: { name: 'Colorado AI Act' } }];
  const message = 'Add Colorado\n\nSource: https://example.com/co';
  const proposals = () => count('SELECT count(*) AS n FROM ds.proposals');
  const r0 = await count('SELECT count(*) AS n FROM ds.revisions');
  const n0 = await proposals(), s0 = await count('SELECT count(*) AS n FROM ds.person_stamps');
  // Signed over other text.
  const badSig = stampFor(k, revStatement(admin.person, message, changes, null), 'something else');
  let r = await api(adminKey, 'proposals', { message, changes, stamp: badSig });
  assert.equal(r.status, 400);
  assert.match(r.out.error, /this stamp doesn't match its signature/);
  // Signed rightly, over other changes.
  const other = stampFor(k, revStatement(admin.person, message, [{ op: 'put', type: 'laws', fields: { name: 'Something else' } }], null));
  r = await api(adminKey, 'proposals', { message, changes, stamp: other });
  assert.equal(r.status, 400);
  assert.match(r.out.error, /this stamp doesn't match these changes/);
  // Another message, another account, too old, and someone else's key.
  r = await api(adminKey, 'proposals', { message, changes, stamp: stampFor(k, revStatement(admin.person, 'Other words', changes, null)) });
  assert.match(r.out.error, /doesn't match this message/);
  r = await api(adminKey, 'proposals', { message, changes, stamp: stampFor(k, revStatement(vee.id, message, changes, null)) });
  assert.match(r.out.error, /doesn't match the account acting/);
  r = await api(adminKey, 'proposals', { message, changes, stamp: stampFor(k, { ...revStatement(admin.person, message, changes, null), at: '2020-01-01T00:00:00.000Z' }) });
  assert.match(r.out.error, /doesn't match the time/);
  const wesNum = (await api(null, `proposals?person=${wes.id}`)).out[0].num;
  r = await api(wesKey, `proposal/${wesNum}/revise`, { message, changes, stamp: stampFor(k, revStatement(wes.id, message, changes, wesNum)) });
  assert.match(r.out.error, /its key is not one of this account's/);
  assert.equal(await proposals(), n0);
  assert.equal(await count('SELECT count(*) AS n FROM ds.revisions'), r0);
  assert.equal(await count('SELECT count(*) AS n FROM ds.person_stamps'), s0);
  // The same, signed rightly, goes in.
  r = await api(adminKey, 'proposals', { message, changes, stamp: stampFor(k, revStatement(admin.person, message, changes, null)) });
  assert.equal(r.status, 200, JSON.stringify(r.out));
  // A merge stamp must name the newest revision.
  const num = r.out.num;
  const rev1 = (await api(null, `proposal/${num}`)).out.revisions[0];
  r = await api(adminKey, `proposal/${num}/merge`, { stamp: stampFor(k, { changes: rev1.changes_hash, person: admin.person, proposal: num, rev: 2, what: 'mosaic.merge' }) });
  assert.equal(r.status, 400);
  assert.match(r.out.error, /doesn't match the newest revision/);
  assert.equal((await api(null, `proposal/${num}`)).out.state, 'open');
});

test('a revoked key stamps nothing new, and what it stamped before still checks', async () => {
  const k = await testKey(wesKey, wes.id);
  const changes = [{ op: 'put', type: 'laws', fields: { name: 'Texas AI Act' } }];
  const message = 'Add Texas\n\nSource: https://example.com/tx';
  const own = (await api(null, `proposals?person=${wes.id}`)).out[0].num;
  let r = await api(wesKey, `proposal/${own}/revise`, { message, changes, stamp: stampFor(k, revStatement(wes.id, message, changes, own)) });
  assert.equal(r.status, 200, JSON.stringify(r.out));
  assert.equal((await api(null, `proposal/${own}`)).out.revisions[1].stamp.key, k.id);
  const rv = await api(wesKey, `stamps/keys/${k.id}/revoke`, {});
  assert.equal(rv.status, 200);
  assert.equal((await api(yulKey, `stamps/keys/${k.id}/revoke`, {})).status, 404);
  const m2 = 'Add Texas, again\n\nSource: https://example.com/tx';
  r = await api(wesKey, `proposal/${own}/revise`, { message: m2, changes, stamp: stampFor(k, revStatement(wes.id, m2, changes, own)) });
  assert.equal(r.status, 400);
  assert.match(r.out.error, /its key was revoked/);
  assert.equal((await api(null, `proposal/${own}`)).out.latest_rev, 2);
  const v = (await api(null, 'verify')).out;
  assert.equal(v.ok, true, JSON.stringify(v.problems));
  assert.equal(v.stamps.people.checked, 4);
  assert.ok((await api(null, `stamps/keys?person=${wes.id}`)).out[0].revoked_at);
});

test('an accepted suggestion keeps its author\'s stamp on the proposal\'s new revision', async () => {
  const p = await api(adminKey, 'proposals', { message: 'Add Utah\n\nSource: https://example.com/ut', changes: [{ op: 'put', type: 'laws', fields: { name: 'Utah AI Act' } }] });
  const parent = p.out.num;
  await json(['stamp', 'key', 'add'], yulKey);
  writeFileSync(join(home, 's.json'), JSON.stringify([{ op: 'put', type: 'laws', fields: { name: 'Utah AI Policy Act', summary: 'Disclosure rules.' } }]));
  const s = await json(['suggest', String(parent), '--file', join(home, 's.json'), '-m', 'Its real name\n\nSource: https://example.com/ut2'], yulKey);
  const sStamp = (await api(null, `proposal/${s.num}`)).out.revisions[0].stamp;
  assert.equal(sStamp.person, yul.id);
  const a = await json(['accept', String(s.num)], adminKey);
  const pr = (await api(null, `proposal/${parent}`)).out;
  const latest = pr.revisions.find((x: { rev: number }) => x.rev === a.rev);
  assert.deepEqual(latest.stamp, sStamp);
  assert.equal(pr.revisions[0].stamp, null);
  // Merged by the admin account, stamped: the commit shows both.
  const m = await json(['merge', String(parent)], adminKey);
  const c = (await api(null, `commit/${m.commit.seq}`)).out;
  assert.deepEqual(c.stamped_by.map((x: { kind: string; person: string }) => [x.kind, x.person]), [['revision', yul.id], ['merge', admin.person]]);
  assert.equal((await api(null, 'verify')).out.ok, true);
});

test('redacting a proposal leaves its stamps listed, and the record still verifies', async () => {
  const r = await api(adminKey, 'redactions', { thing: `#${veeNum}`, reason: 'A private person’s home address' });
  assert.equal(r.status, 200, JSON.stringify(r.out));
  const p = (await api(null, `proposal/${veeNum}`)).out;
  assert.ok(p.redacted);
  assert.equal(p.revisions[0].stamp.person, vee.id);
  assert.equal((await api(null, `commit/${commitSeq}`)).out.stamped_by.length, 2);
  const v = (await api(null, 'verify')).out;
  assert.equal(v.ok, true, JSON.stringify(v.problems));
  assert.deepEqual(v.stamps.people.problems, []);
});

test('the export holds every person key and stamp, and each stamp checks with the public key alone', async () => {
  const x = (await api(null, 'export')).out;
  assert.ok(x.person_keys.length >= 4);
  assert.equal(x.person_stamps.length, await count('SELECT count(*) AS n FROM ds.person_stamps'));
  const keys = new Map(x.person_keys.map((k: { id: string; public_key: string }) => [k.id, k.public_key]));
  for (const s of x.person_stamps) {
    const raw = Buffer.from(keys.get(s.key) as string, 'base64');
    const pub = createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), raw]), format: 'der', type: 'spki' });
    assert.ok(verify(null, Buffer.from(s.statement), pub, Buffer.from(s.sig, 'base64')), `stamp on #${s.proposal}`);
    assert.equal(JSON.parse(s.statement).person, s.person);
  }
  assert.ok(x.person_stamps.some((s: { kind: string }) => s.kind === 'merge'));
  // Revoking this computer's key from the command line forgets it here too.
  const mine = await json(['stamp'], veeKey);
  const rv = await json(['stamp', 'key', 'revoke', mine.key.id.slice(0, 12)], veeKey);
  assert.equal(rv.id, mine.key.id);
  assert.equal((await json(['stamp'], veeKey)).key, null);
  assert.throws(() => readFileSync(join(home, '.config', 'mosaic', `stamp-${vee.id}.pem`)));
});

test('the database keeps stamps for good, and a stamp key only ever gets revoked, once', async () => {
  await assert.rejects(t.db.query('DELETE FROM ds.person_stamps'));
  await assert.rejects(t.db.query("UPDATE ds.person_stamps SET name = 'Someone else'"));
  await assert.rejects(t.db.query("UPDATE acct.stamp_keys SET label = 'renamed'"));
  await assert.rejects(t.db.query('DELETE FROM acct.stamp_keys'));
  await assert.rejects(t.admin.query("UPDATE acct.stamp_keys SET public_key = public_key, label = 'renamed' WHERE revoked_at IS NULL"), /only ever revoked/);
  await assert.rejects(t.admin.query('UPDATE acct.stamp_keys SET revoked_at = now() WHERE revoked_at IS NOT NULL'), /only ever revoked/);
});
