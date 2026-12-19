// Signing in the command line: a code the person approves on the site, and a key the command line collects once.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startDb, type TestDb } from './db.ts';
import { call, startServer, type Client } from './server.ts';
import { request } from 'node:http';
import { keyAccount, listKeys, newKey, setPassword, signup } from '../src/accounts.ts';
import { CODE, decideLogin, loginRequest, normalCode, pollLogin, startLogin } from '../src/cli-login.ts';
import { MosaicError } from '../src/errors.ts';

let t: TestDb;
let srv: { base: string; stop: () => Promise<void> };
before(async () => {
  t = await startDb();
  await setPassword(t.db, 'admin', 'admin-test-pass');
  srv = await startServer(t.url);
});
after(async () => { await srv.stop(); await t.stop(); });

const plain = (username: string) => signup(t.db, { username, name: `${username} Example`, password: 'correct horse' });
async function refused(p: Promise<unknown>, status: number, words: RegExp) {
  await assert.rejects(p, (e: unknown) => {
    assert.ok(e instanceof MosaicError, `not a MosaicError: ${String(e)}`);
    assert.equal(e.status, status, e.message);
    assert.match(e.message, words);
    return true;
  });
}

test('approve, then the command line collects a key for that account once', async () => {
  const ada = await plain('ada');
  const s = await startLogin(t.db, 'ada-laptop');
  assert.match(s.code, CODE);
  assert.deepEqual([s.expires_in, s.interval], [600, 3]);
  assert.equal(normalCode(s.code.toLowerCase().replace('-', ' ')), s.code, 'a code can be typed loosely');
  assert.deepEqual(await pollLogin(t.db, s.poll_token), { state: 'pending' }, 'waiting before anyone approves');
  assert.equal((await loginRequest(t.db, s.code)).client, 'ada-laptop');
  assert.equal((await decideLogin(t.db, ada, s.code, true)).state, 'approved');
  const r = await pollLogin(t.db, s.poll_token);
  assert.ok(r.state === 'approved');
  assert.deepEqual(r.account, { id: ada.id, username: 'ada', name: 'ada Example' });
  const who = await keyAccount(t.db, r.key);
  assert.equal(who?.account.id, ada.id);
  assert.match(who!.key.label, /^mosaic CLI on ada-laptop, \d{4}-\d{2}-\d{2}$/);
  assert.equal((await listKeys(t.db, ada.id)).length, 1, 'it shows under Keys for agents');
  assert.deepEqual(await pollLogin(t.db, s.poll_token), { state: 'used' }, 'the key is given out only once');
  assert.equal((await loginRequest(t.db, s.code)).state, 'used');
  await refused(decideLogin(t.db, ada, s.code, false), 409, /already used/);
  // Nothing that could act as the account is stored with the request.
  const stored = JSON.stringify((await t.db.query('SELECT * FROM acct.cli_logins WHERE code = $1', [s.code])).rows);
  assert.equal(stored.includes(r.key), false);
  assert.equal(stored.includes(s.poll_token), false);
});

test('deny, expiry, wrong tokens and codes, and the key limit', async () => {
  const ben = await plain('ben');
  const d = await startLogin(t.db, 'ben-box');
  await decideLogin(t.db, ben, d.code, false);
  assert.deepEqual(await pollLogin(t.db, d.poll_token), { state: 'denied' });
  await refused(decideLogin(t.db, ben, d.code, true), 409, /already denied/);

  const e = await startLogin(t.db, 'ben-box');
  await t.admin.query("UPDATE acct.cli_logins SET expires_at = now() - interval '1 second' WHERE code = $1", [e.code]);
  assert.deepEqual(await pollLogin(t.db, e.poll_token), { state: 'expired' });
  await refused(decideLogin(t.db, ben, e.code, true), 410, /expired/);
  // Approved but never collected in time: no key is made.
  const late = await startLogin(t.db, 'ben-box');
  await decideLogin(t.db, ben, late.code, true);
  await t.admin.query("UPDATE acct.cli_logins SET expires_at = now() - interval '1 second' WHERE code = $1", [late.code]);
  assert.deepEqual(await pollLogin(t.db, late.poll_token), { state: 'expired' });
  assert.equal((await listKeys(t.db, ben.id)).length, 0);

  await refused(pollLogin(t.db, 'not a token'), 404, /no sign-in/);
  await refused(pollLogin(t.db, 'A'.repeat(43)), 404, /no sign-in/);
  await refused(pollLogin(t.db, undefined), 404, /no sign-in/);
  await refused(loginRequest(t.db, 'ABCD-EFGH'), 404, /no sign-in/);
  await refused(loginRequest(t.db, 'nonsense'), 404, /no sign-in/);

  for (let i = 0; i < 10; i++) await newKey(t.db, ben.id, `k${i}`);
  const full = await startLogin(t.db, 'ben-box');
  await refused(decideLogin(t.db, ben, full.code, true), 409, /at most 10 keys/);
  assert.equal((await loginRequest(t.db, full.code)).state, 'pending', 'still waiting, so it can be approved after revoking one');

  // A name the command line sends is cleaned up and kept short.
  const odd = await startLogin(t.db, `  my\u0007 \n agent ${'x'.repeat(80)}`);
  assert.match((await loginRequest(t.db, odd.code)).client, /^my agent x+$/);
  assert.ok((await loginRequest(t.db, odd.code)).client.length <= 40);
  assert.equal((await loginRequest(t.db, (await startLogin(t.db, '')).code)).client, 'a command line');
});

test('over the web API: start, approve on the site, poll, use the key, log out; logged without the key', async () => {
  const cy: Client = { cookie: '' };
  const made = await call(srv.base, cy, 'signup', { username: 'cy', first_name: 'Cy', last_name: 'Example', password: 'correct horse', email: 'cy@example.com',
    photo: `data:image/jpeg;base64,${Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(300, 1)]).toString('base64')}` });
  assert.equal(made.status, 200, made.out.error);
  const cyId = made.out.current.id as string;

  const s = await call(srv.base, null, 'cli/start', { client: 'cy-agent' });
  assert.equal(s.status, 200, s.out.error);
  assert.equal(s.out.link, `${srv.base}/#/cli/${s.out.code}`);
  assert.equal((await call(srv.base, null, `cli/${s.out.code}`)).status, 401, 'only someone signed in sees a request');
  const seen = await call(srv.base, cy, `cli/${s.out.code.toLowerCase()}`);
  assert.deepEqual([seen.out.client, seen.out.state], ['cy-agent', 'pending']);
  assert.deepEqual((await call(srv.base, null, 'cli/poll', { poll_token: s.out.poll_token })).out, { state: 'pending' });
  assert.equal((await call(srv.base, null, `cli/${s.out.code}/approve`, {})).status, 401);

  // A key can't approve a sign-in, even for its own account.
  const k = await newKey(t.db, cyId, 'by hand');
  const byKey = await call(srv.base, { cookie: '', key: k.key }, `cli/${s.out.code}/approve`, {});
  assert.deepEqual([byKey.status, /a key can’t approve/.test(byKey.out.error)], [403, true]);

  const ok = await call(srv.base, cy, `cli/${s.out.code}/approve`, {});
  assert.equal(ok.status, 200, ok.out.error);
  const got = await call(srv.base, null, 'cli/poll', { poll_token: s.out.poll_token });
  assert.equal(got.out.state, 'approved');
  assert.equal(got.out.account.id, cyId);
  assert.equal((await call(srv.base, null, 'cli/poll', { poll_token: s.out.poll_token })).out.state, 'used');
  assert.equal((await call(srv.base, null, 'cli/poll', { poll_token: 'wrong-token-wrong-token-wrong' })).status, 404);

  const me = await call(srv.base, { cookie: '', key: got.out.key }, 'me');
  assert.deepEqual([me.out.current.id, me.out.vouched], [cyId, false]);
  const p = await call(srv.base, { cookie: '', key: got.out.key }, 'proposals', { message: 'Try', changes: [{ op: 'type_add', name: 'things', description: 'Things, for this test', fields: [{ name: 'name', datatype: 'text', description: 'Its name' }] }] });
  assert.equal(p.status, 403, 'an unvouched account still can’t make an edit');
  assert.match(p.out.error, /verify your email .* then get a vouch/);

  const out = await call(srv.base, { cookie: '', key: got.out.key }, 'cli/logout', {});
  assert.equal(out.status, 200, out.out.error);
  assert.equal((await call(srv.base, { cookie: '', key: got.out.key }, 'me')).status, 401, 'the key stops working');
  assert.equal((await call(srv.base, cy, 'cli/logout', {})).status, 400, 'logging out needs the key');

  // The log has the start, the approval and the key handed out, never a waiting poll and never the key.
  let rows: { kind: string; account: string | null; detail: unknown }[] = [];
  for (let i = 0; i < 50; i++) {
    rows = (await t.db.query<{ kind: string; account: string | null; detail: unknown }>("SELECT kind, account, detail FROM ev.events WHERE kind LIKE 'cli%' AND status = 200 ORDER BY id")).rows;
    if (rows.some((x) => x.kind === 'cli_logout')) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.deepEqual(rows.map((x) => x.kind), ['cli_start', 'cli_approve', 'cli_poll', 'cli_poll', 'cli_logout']);
  assert.deepEqual(rows.map((x) => x.account), [null, cyId, cyId, null, cyId]);
  const all = JSON.stringify((await t.db.query('SELECT * FROM ev.events')).rows);
  assert.equal(all.includes(got.out.key), false);
  assert.equal(all.includes(s.out.poll_token), false);
});

test('the install script and the command line are served; search finds rows in any table', async () => {
  const sh = await fetch(`${srv.base}/install`);
  const text = await sh.text();
  assert.match(text, /^#!\/bin\/sh/);
  assert.ok(text.includes(`from='${srv.base}'`));
  assert.equal(text.includes('__ORIGIN__'), false);
  const evil = await new Promise<string>((ok, no) => {
    const r = request(`${srv.base}/install`, { headers: { host: "x'; rm -rf ~; '" } }, (res) => { let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => ok(b)); });
    r.on('error', no);
    r.end();
  });
  assert.ok(evil.includes("from='https://mosaic.sunlitfutures.com'"));
  assert.equal(evil.includes('rm -rf'), false, 'a strange Host never reaches the script');
  const js = await fetch(`${srv.base}/cli/mosaic.mjs`);
  assert.equal(js.status, 200);
  assert.match(await js.text(), /^#!\/usr\/bin\/env node/);
  assert.equal((await call(srv.base, null, 'search?q=x')).status, 400);
  assert.deepEqual((await call(srv.base, null, 'search?q=nothing+here')).out.rows, []);
});

test('starting sign-ins is limited per address', async () => {
  let status = 200;
  for (let i = 0; i < 40 && status === 200; i++) status = (await call(srv.base, null, 'cli/start', { client: 'flood' })).status;
  assert.equal(status, 429);
});

