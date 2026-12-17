// Vouching: anyone can make an account, but writing to proposals needs a vouch from someone already vouched, back
// to the admin account. Vouches are append-only; an admin account takes one back, and the chain below it goes too.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { startDb, type TestDb } from './db.ts';
import { NEED_EMAIL, NEED_VOUCH, isVouched, person, revokeVouches, setPassword, signup, vouch, type Account } from '../src/accounts.ts';
import { MosaicError } from '../src/errors.ts';

let t: TestDb;
let server: ChildProcess;
let base = '';
const adminAcct: Account = { id: 'u_adm0000000', username: 'admin', name: 'Admin', admin: true };

before(async () => {
  t = await startDb();
  await setPassword(t.db, 'admin', 'admin-test-pass');
  const port = 40000 + Math.floor(Math.random() * 20000);
  server = spawn(process.execPath, ['src/server.ts'], { env: { ...process.env, DATABASE_URL: t.url, PORT: String(port), INSECURE_COOKIES: '1' }, stdio: 'ignore' });
  base = `http://127.0.0.1:${port}`;
  for (let i = 0; ; i++) {
    try { if ((await fetch(`${base}/api/head`)).ok) break; } catch { /* not up yet */ }
    if (i > 100) throw new Error('the server did not start');
    await new Promise((r) => setTimeout(r, 100));
  }
});
after(async () => {
  server.kill('SIGINT');
  await new Promise((r) => server.once('exit', r));
  await t.stop();
});

async function refused(p: Promise<unknown>, status: number, words: RegExp) {
  await assert.rejects(p, (e: unknown) => {
    assert.ok(e instanceof MosaicError, `not a MosaicError: ${String(e)}`);
    assert.equal(e.status, status, e.message);
    assert.match(e.message, words);
    return true;
  });
}

const plain = (username: string) => signup(t.db, { username, name: `${username} Example`, password: 'correct horse' });

test('the admin account is vouched; nobody vouches for themselves; only the vouched vouch, once each', async () => {
  const ada = await plain('ada');
  const ben = await plain('ben');
  assert.equal(await isVouched(t.db, adminAcct.id), true);
  assert.equal(await isVouched(t.db, ada.id), false);
  await refused(vouch(t.db, ada, ada.id), 400, /can’t vouch for yourself/);
  await refused(vouch(t.db, ada, ben.id), 403, /only someone already vouched/);
  assert.equal((await vouch(t.db, adminAcct, ada.id)).vouched, true);
  await refused(vouch(t.db, adminAcct, ada.id), 409, /already vouched for ada Example/);
  assert.equal((await vouch(t.db, ada, ben.id)).vouched, true, 'a vouched account vouches for others');
  const p = await person(t.db, ben.id);
  assert.deepEqual(p.vouched_by, [{ id: ada.id, name: 'ada Example' }]);
  assert.equal(p.vouched, true);
  assert.equal('email' in p, false);
  await refused(vouch(t.db, ada, 'u_nobody0000'), 404, /no such account/);
  // The database holds the same rules, and keeps every vouch.
  await assert.rejects(t.db.query('INSERT INTO acct.vouches (voucher, vouchee) VALUES ($1, $1)', [ada.id]), /check/);
  const cy = await plain('cy');
  await assert.rejects(t.db.query('INSERT INTO acct.vouches (voucher, vouchee) VALUES ($1, $2)', [cy.id, ada.id]), /only a vouched account vouches/);
  await assert.rejects(t.admin.query('DELETE FROM acct.vouches'), /append-only|refuse|not allowed|kept/i);
});

test('an admin taking back a vouch unvouches the chain below it, except where another vouch holds', async () => {
  const [dee, eve, fay, gus] = [await plain('dee'), await plain('eve'), await plain('fay'), await plain('gus')];
  await vouch(t.db, adminAcct, dee.id);
  await vouch(t.db, dee, eve.id);
  await vouch(t.db, eve, fay.id);
  await vouch(t.db, adminAcct, gus.id);
  await vouch(t.db, gus, fay.id); // fay has a second path
  await refused(revokeVouches(t.db, dee, eve.id), 403, /only an admin account/);
  const r = await revokeVouches(t.db, adminAcct, dee.id);
  assert.deepEqual([r.revoked, r.vouched], [1, false]);
  assert.equal(await isVouched(t.db, dee.id), false);
  assert.equal(await isVouched(t.db, eve.id), false, 'vouched only through dee');
  assert.equal(await isVouched(t.db, fay.id), true, 'gus still vouches for fay');
  assert.deepEqual((await person(t.db, fay.id)).vouched_by.map((x) => x.id), [gus.id], 'eve no longer counts');
  await refused(vouch(t.db, eve, gus.id), 403, /only someone already vouched/);
  await refused(revokeVouches(t.db, adminAcct, dee.id), 404, /no vouch to take back/);
  await refused(vouch(t.db, adminAcct, dee.id), 409, /taken back/);
  await revokeVouches(t.db, adminAcct, gus.id);
  assert.equal(await isVouched(t.db, fay.id), false);
});

// ---- over the web API, as the page and agents use it ----------------------------------------------------------

type Client = { cookie: string; key?: string };
async function call(c: Client | null, path: string, body?: unknown): Promise<{ status: number; out: any }> {
  const headers: Record<string, string> = {};
  if (c?.cookie) headers.cookie = c.cookie;
  if (c?.key) headers.authorization = `Bearer ${c.key}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const r = await fetch(`${base}/api/${path}`, body === undefined ? { headers } : { method: 'POST', headers, body: JSON.stringify(body) });
  if (c && !c.key) {
    const jar = new Map(c.cookie.split('; ').filter(Boolean).map((x) => [x.slice(0, x.indexOf('=')), x]));
    for (const sc of r.headers.getSetCookie()) { const kv = sc.split(';')[0]!; jar.set(kv.slice(0, kv.indexOf('=')), kv); }
    c.cookie = [...jar.values()].join('; ');
  }
  return { status: r.status, out: await r.json() };
}

const jpeg = `data:image/jpeg;base64,${Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(300, 1)]).toString('base64')}`;
const change = (name: string) => ({ message: `Start ${name}`, changes: [{ op: 'type_add', name, description: 'Something people name, for this test', fields: [
  { name: 'name', datatype: 'text', required: true, description: 'Its name' }] }] });

test('anyone can make an account, but proposing needs a vouch, signed in or with a key', async () => {
  const ivy: Client = { cookie: '' };
  const noEmail = await call(ivy, 'signup', { username: 'ivy', first_name: 'Ivy', last_name: 'Example', password: 'correct horse', photo: jpeg });
  assert.equal(noEmail.status, 400);
  assert.match(noEmail.out.error, /email is needed/);
  const made = await call(ivy, 'signup', { username: 'ivy', first_name: 'Ivy', last_name: 'Example', password: 'correct horse', photo: jpeg, email: 'ivy@example.com' });
  assert.equal(made.status, 200, made.out.error);
  assert.equal(made.out.vouched, false);
  const id = made.out.current.id as string;
  assert.deepEqual([(await call(ivy, 'me')).out.vouched, made.out.email_verified], [false, false]);

  // Until the email is verified, the account can't be vouched for (test/email.test.ts has the code itself).
  const p = await call(ivy, 'proposals', change('things'));
  assert.equal(p.status, 403);
  assert.equal(p.out.error, NEED_EMAIL);
  const key = await call(ivy, 'keys', { label: 'test agent' });
  const viaKey = await call({ cookie: '', key: key.out.key }, 'proposals', change('things'));
  assert.deepEqual([viaKey.status, viaKey.out.error], [403, NEED_EMAIL]);
  assert.equal((await call({ cookie: '', key: key.out.key }, `vouch/${id}`, {})).status, 403, 'a key can’t vouch');
  assert.equal((await call(ivy, `vouch/${id}`, {})).status, 400, 'nor can anyone for themselves');

  const page = await call(null, `person/${id}`);
  assert.deepEqual([page.out.name, page.out.vouched, page.out.vouched_by, page.out.email_verified], ['Ivy Example', false, [], false]);
  assert.equal(JSON.stringify(page.out).includes('ivy@example.com'), false, 'the email is never shown');

  const adm: Client = { cookie: '' };
  assert.equal((await call(adm, 'signin', { username: 'admin', password: 'admin-test-pass' })).out.vouched, true);
  const early = await call(adm, `vouch/${id}`, {});
  assert.equal(early.status, 409);
  assert.match(early.out.error, /Ivy Example hasn’t verified their email yet/);
  assert.equal((await call(null, `person/${id}`)).out.email_verified, false);
  await t.db.query('UPDATE acct.accounts SET email_verified_at = now() WHERE id = $1', [id]);
  assert.equal((await call(ivy, 'proposals', change('things'))).out.error, NEED_VOUCH, 'verified, it needs only the vouch');
  const v = await call(adm, `vouch/${id}`, {});
  assert.equal(v.status, 200, v.out.error);
  assert.equal((await call(adm, `vouch/${id}`, {})).status, 409);
  assert.equal((await call(ivy, 'me')).out.vouched, true);
  assert.deepEqual((await call(null, `person/${id}`)).out.vouched_by, [{ id: adminAcct.id, name: 'Admin' }]);
  const ok = await call({ cookie: '', key: key.out.key }, 'proposals', change('things'));
  assert.equal(ok.status, 200, ok.out.error);

  assert.equal((await call(ivy, `vouch/${id}/revoke`, {})).status, 403, 'only an admin takes a vouch back');
  const back = await call(adm, `vouch/${id}/revoke`, {});
  assert.deepEqual([back.status, back.out.vouched], [200, false]);
  const c = await call(ivy, `proposal/${ok.out.num}/comment`, { body: 'one more thing' });
  assert.deepEqual([c.status, c.out.error], [403, NEED_VOUCH]);

  // Vouching shows in the event log like other writes.
  let kinds: string[] = [];
  for (let i = 0; i < 50 && kinds.length < 2; i++) {
    kinds = (await t.db.query<{ kind: string }>("SELECT kind FROM ev.events WHERE target = $1 AND kind LIKE 'vouch%' AND status = 200 ORDER BY id", [id])).rows.map((x) => x.kind);
    if (kinds.length < 2) await new Promise((r) => setTimeout(r, 50));
  }
  assert.deepEqual(kinds, ['vouch', 'vouch_revoke']);
});
