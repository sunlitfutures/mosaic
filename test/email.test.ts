// Emailed codes: verifying an email after signing up or changing it, and signing in without a password. Codes go to a
// fake sender here (or, from the real server, to its console); no email is ever sent.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startDb, type TestDb } from './db.ts';
import { call, startServer, type Client, type Server } from './server.ts';
import { NEED_EMAIL, NEED_VOUCH, emailVerified, isVouched, mustBeVouched, person, profile, setPassword, signup, updateProfile, vouch, type Account } from '../src/accounts.ts';
import { addressWait, checkCode, codeMail, sendCode } from '../src/email-codes.ts';
import { MosaicError } from '../src/errors.ts';
import { DEFAULT_FROM, mailerFromEnv, resendMailer, type Mail, type Mailer } from '../src/mail.ts';

let t: TestDb;
let srv: Server;
before(async () => {
  t = await startDb();
  await setPassword(t.db, 'admin', 'admin-test-pass');
  srv = await startServer(t.url);
});
after(async () => { await srv.stop(); await t.stop(); });

const adminAcct: Account = { id: 'u_adm0000000', username: 'admin', name: 'Admin', admin: true };
const jpeg = `data:image/jpeg;base64,${Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(300, 1)]).toString('base64')}`;
const person1 = (username: string) => signup(t.db, { username, first_name: username, last_name: 'Example', password: 'correct horse', photo: jpeg, email: `${username}@example.com` }, { profile: true });

/** A fake sender that keeps what it was given. */
function inbox(): { mail: Mailer; sent: Mail[]; code: () => string } {
  const sent: Mail[] = [];
  return { sent, mail: async (m) => { sent.push(m); }, code: () => /\b(\d{6})\b/.exec(sent[sent.length - 1]!.subject)![1]! };
}
async function refused(p: Promise<unknown>, status: number, words: RegExp) {
  await assert.rejects(p, (e: unknown) => {
    assert.ok(e instanceof MosaicError, `not a MosaicError: ${String(e)}`);
    assert.equal(e.status, status, e.message);
    assert.match(e.message, words);
    return true;
  });
}
// The limit of one code a minute, stepped past by moving every code an account has a minute back.
const aMinuteLater = (account: string) => t.admin.query("UPDATE acct.email_codes SET created_at = created_at - interval '61 seconds' WHERE account = $1", [account]);
const wrong = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, '0');

test('a code is emailed, kept only as a hash, and verifies the email once', async () => {
  const ada = await person1('ada');
  assert.equal(await emailVerified(t.db, ada.id), false);
  const box = inbox();
  assert.deepEqual(await sendCode(t.db, box.mail, ada.id, 'verify'), { to: 'ada@example.com', expires_in: 900 });
  const m = box.sent[0]!;
  const code = box.code();
  assert.match(code, /^\d{6}$/);
  assert.equal(m.to, 'ada@example.com');
  assert.ok(m.text.includes(code) && m.html.includes(code));
  assert.match(m.text, /verify this email address/);
  assert.match(m.text, /15 minutes/);
  assert.match(m.text, /If this wasn’t you, ignore this email/);
  const stored = JSON.stringify((await t.db.query('SELECT * FROM acct.email_codes WHERE account = $1', [ada.id])).rows);
  assert.equal(stored.includes(`"${code}"`) || stored.includes(`:${code}`), false, 'the code itself is never stored');

  assert.deepEqual(await checkCode(t.db, ada.id, 'verify', ` ${code.slice(0, 3)} ${code.slice(3)} `), { email: 'ada@example.com' }, 'typed loosely');
  assert.equal(await emailVerified(t.db, ada.id), true);
  await refused(checkCode(t.db, ada.id, 'verify', code), 410, /no code is waiting/);
  await refused(sendCode(t.db, box.mail, ada.id, 'verify'), 409, /already verified/);
  await refused(checkCode(t.db, ada.id, 'verify', '12345'), 400, /6 digits/);
});

test('wrong codes count down to a dead code; codes expire; a newer code replaces an older one', async () => {
  const ben = await person1('ben');
  const box = inbox();
  await sendCode(t.db, box.mail, ben.id, 'verify');
  const code = box.code();
  await refused(checkCode(t.db, ben.id, 'verify', wrong(code)), 400, /wrong; 4 tries left/);
  await refused(checkCode(t.db, ben.id, 'verify', wrong(code)), 400, /3 tries left/);
  await refused(checkCode(t.db, ben.id, 'verify', wrong(code)), 400, /2 tries left/);
  await refused(checkCode(t.db, ben.id, 'verify', wrong(code)), 400, /1 try left/);
  await refused(checkCode(t.db, ben.id, 'verify', wrong(code)), 400, /last try/);
  await refused(checkCode(t.db, ben.id, 'verify', code), 410, /5 wrong tries and no longer works/);
  assert.equal(await emailVerified(t.db, ben.id), false);

  await aMinuteLater(ben.id);
  await sendCode(t.db, box.mail, ben.id, 'verify');
  const old = box.code();
  await aMinuteLater(ben.id);
  await sendCode(t.db, box.mail, ben.id, 'verify');
  const fresh = box.code();
  if (old !== fresh) await refused(checkCode(t.db, ben.id, 'verify', old), 400, /wrong/);
  await t.admin.query("UPDATE acct.email_codes SET expires_at = now() - interval '1 second' WHERE account = $1", [ben.id]);
  await refused(checkCode(t.db, ben.id, 'verify', fresh), 410, /expired/);
});

test('one code a minute and 10 an hour per account; a code that can’t be sent doesn’t count', async () => {
  const cy = await person1('cy');
  const box = inbox();
  await refused(sendCode(t.db, async () => { throw new Error('mail is down'); }, cy.id, 'verify'), 502, /couldn’t be sent/);
  assert.equal((await t.db.query('SELECT 1 FROM acct.email_codes WHERE account = $1', [cy.id])).rowCount, 0);
  await sendCode(t.db, box.mail, cy.id, 'verify');
  await refused(sendCode(t.db, box.mail, cy.id, 'verify'), 429, /less than a minute ago/);
  await refused(sendCode(t.db, box.mail, cy.id, 'signin'), 429, /less than a minute ago/);
  for (let i = 1; i < 10; i++) { await aMinuteLater(cy.id); await sendCode(t.db, box.mail, cy.id, 'verify'); }
  await aMinuteLater(cy.id);
  await refused(sendCode(t.db, box.mail, cy.id, 'verify'), 429, /10 codes in an hour/);
  assert.equal(box.sent.length, 10);
  // The server holds each address to the same limits.
  const now = Date.now();
  assert.equal(addressWait([], now), null);
  assert.match(addressWait([now - 30_000], now)!, /less than a minute ago/);
  assert.equal(addressWait([now - 61_000], now), null);
  assert.match(addressWait(Array.from({ length: 10 }, (_, i) => now - 61_000 - i * 300_000), now)!, /10 codes from here in an hour/);
  assert.equal(addressWait(Array.from({ length: 10 }, (_, i) => now - 3_601_000 - i), now), null, 'an hour later');
});

test('an unverified account can’t be vouched for; vouched accounts from before keep their vouch', async () => {
  const dee = await person1('dee');
  await refused(vouch(t.db, adminAcct, dee.id), 409, /dee Example hasn’t verified their email yet/);
  await assert.rejects(t.db.query('INSERT INTO acct.vouches (voucher, vouchee) VALUES ($1, $2)', [adminAcct.id, dee.id]), /verified email/, 'the database holds the same rule');
  await refused(mustBeVouched(t.db, dee.id), 403, new RegExp(NEED_EMAIL.slice(0, 40)));
  assert.equal((await person(t.db, dee.id)).email_verified, false);
  const box = inbox();
  await sendCode(t.db, box.mail, dee.id, 'verify');
  await checkCode(t.db, dee.id, 'verify', box.code());
  await refused(mustBeVouched(t.db, dee.id), 403, new RegExp(NEED_VOUCH.slice(0, 40)));
  assert.equal((await vouch(t.db, adminAcct, dee.id)).vouched, true);

  // An account vouched for before emails were verified keeps writing, and is still asked to verify.
  await t.admin.query('UPDATE acct.accounts SET email_verified_at = NULL WHERE id = $1', [dee.id]);
  assert.equal(await isVouched(t.db, dee.id), true);
  await mustBeVouched(t.db, dee.id);
  assert.equal((await profile(t.db, dee.id)).email_verified, false);
  // Accounts with no email (the admin account, accounts scripts make) have nothing to verify.
  assert.equal(await emailVerified(t.db, adminAcct.id), null);
});

test('a new email waits for its code, and the old one stays until then', async () => {
  const eve = await person1('eve');
  const box = inbox();
  await sendCode(t.db, box.mail, eve.id, 'verify');
  await checkCode(t.db, eve.id, 'verify', box.code());
  const fay = await person1('fay');
  await t.admin.query('UPDATE acct.accounts SET email_verified_at = now() WHERE id = $1', [fay.id]);
  await refused(updateProfile(t.db, eve.id, { email: 'FAY@example.com' }), 409, /already used/);

  let pr = await updateProfile(t.db, eve.id, { email: 'Eve.New@Example.com' });
  assert.deepEqual([pr.email, pr.email_verified, pr.email_new], ['eve@example.com', true, 'eve.new@example.com']);
  await t.admin.query("UPDATE acct.email_codes SET created_at = created_at - interval '61 seconds' WHERE account = $1", [eve.id]);
  assert.equal((await sendCode(t.db, box.mail, eve.id, 'verify')).to, 'eve.new@example.com');
  const code = box.code();
  // Changing to yet another address makes that code useless; going back to it makes it work again.
  await updateProfile(t.db, eve.id, { email: 'eve.other@example.com' });
  await refused(checkCode(t.db, eve.id, 'verify', code), 410, /no code is waiting/);
  await updateProfile(t.db, eve.id, { email: 'eve.new@example.com' });
  assert.deepEqual(await checkCode(t.db, eve.id, 'verify', code), { email: 'eve.new@example.com' });
  pr = await profile(t.db, eve.id);
  assert.deepEqual([pr.email, pr.email_verified, pr.email_new], ['eve.new@example.com', true, null]);
  // Giving the email it already has drops a change that is waiting.
  await updateProfile(t.db, eve.id, { email: 'eve.third@example.com' });
  pr = await updateProfile(t.db, eve.id, { email: 'eve.new@example.com' });
  assert.equal(pr.email_new, null);
});

test('a sign-in code signs in, proves the email, and is no use for anything else', async () => {
  const gus = await person1('gus');
  const box = inbox();
  await sendCode(t.db, box.mail, gus.id, 'signin');
  assert.match(box.sent[0]!.text, /to sign in/);
  await refused(checkCode(t.db, gus.id, 'verify', box.code()), 410, /no code is waiting/);
  assert.deepEqual(await checkCode(t.db, gus.id, 'signin', box.code()), { email: 'gus@example.com' });
  assert.equal(await emailVerified(t.db, gus.id), true, 'the code reached the address');
  const noEmail = await signup(t.db, { username: 'hal', name: 'Hal Example', password: 'correct horse' });
  await refused(sendCode(t.db, box.mail, noEmail.id, 'signin'), 409, /no email/);
});

test('mail goes through Resend when a key is set, to the console in dev, and nowhere in production without one', async () => {
  const real = globalThis.fetch;
  const seen: { url: string; init: RequestInit }[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => { seen.push({ url, init }); return new Response('{"id":"x"}', { status: 200 }); }) as typeof fetch;
  try {
    await resendMailer('re_test_key')(codeMail('ada@example.com', '123456', 'signin'));
    globalThis.fetch = (async () => new Response('bad', { status: 422 })) as typeof fetch;
    await assert.rejects(resendMailer('re_test_key')(codeMail('ada@example.com', '123456', 'signin')), /Resend answered 422/);
  } finally { globalThis.fetch = real; }
  assert.equal(seen[0]!.url, 'https://api.resend.com/emails');
  assert.equal((seen[0]!.init.headers as Record<string, string>).authorization, 'Bearer re_test_key');
  const sent = JSON.parse(String(seen[0]!.init.body));
  assert.deepEqual([sent.from, sent.to, sent.subject], [DEFAULT_FROM, ['ada@example.com'], '123456 is your Mosaic code']);
  assert.ok(sent.text && sent.html);
  assert.match(mailerFromEnv({ RESEND_API_KEY: 'k', MOSAIC_MAIL_FROM: 'Other <a@b.co>' }).note, /through Resend from Other/);
  assert.match(mailerFromEnv({}).note, /printed here instead of sent/);
  const prod = mailerFromEnv({ NODE_ENV: 'production' });
  assert.match(prod.note, /no codes can be sent/);
  await refused(prod.mail(codeMail('ada@example.com', '123456', 'signin')), 503, /can’t send email/);
});

// ---- over the web API, as the page and agents use it ----------------------------------------------------------

test('over the API: sign up, get the code, verify, then a vouch; refused before', async () => {
  const ivy: Client = { cookie: '', ip: '203.0.113.1' };
  const made = await call(srv.base, ivy, 'signup', { username: 'ivy', first_name: 'Ivy', last_name: 'Example', password: 'correct horse', email: 'ivy@example.com', photo: jpeg });
  assert.equal(made.status, 200, made.out.error);
  assert.deepEqual([made.out.code_sent, made.out.email_verified, made.out.vouched], [true, false, false]);
  const id = made.out.current.id as string;
  const code = await srv.mailed('ivy@example.com');

  const p = await call(srv.base, ivy, 'proposals', { message: 'Try', changes: [] });
  assert.deepEqual([p.status, p.out.error], [403, NEED_EMAIL]);
  const adm: Client = { cookie: '' };
  await call(srv.base, adm, 'signin', { username: 'admin', password: 'admin-test-pass' });
  const early = await call(srv.base, adm, `vouch/${id}`, {});
  assert.equal(early.status, 409);
  assert.match(early.out.error, /hasn’t verified their email yet/);

  assert.equal((await call(srv.base, ivy, 'email/send', {})).status, 429, 'one code a minute');
  const key = await call(srv.base, ivy, 'keys', { label: 'agent' });
  assert.equal((await call(srv.base, { cookie: '', key: key.out.key }, 'email/verify', { code })).status, 403, 'a key can’t verify an email');
  const bad = await call(srv.base, ivy, 'email/verify', { code: wrong(code) });
  assert.deepEqual([bad.status, bad.out.error], [400, 'that code is wrong; 4 tries left']);
  const ok = await call(srv.base, ivy, 'email/verify', { code });
  assert.equal(ok.status, 200, ok.out.error);
  assert.deepEqual([ok.out.email, ok.out.email_verified], ['ivy@example.com', true]);
  assert.equal((await call(srv.base, ivy, 'me')).out.email_verified, true);
  assert.equal((await call(srv.base, adm, `vouch/${id}`, {})).status, 200);

  // Changing the email: the old one stays until the new one's code comes back.
  await t.admin.query("UPDATE acct.email_codes SET created_at = created_at - interval '61 seconds' WHERE account = $1", [id]);
  const ch = await call(srv.base, { ...ivy, ip: '203.0.113.2' }, 'account', { email: 'ivy.new@example.com' });
  assert.equal(ch.status, 200, ch.out.error);
  assert.deepEqual([ch.out.email, ch.out.email_new, ch.out.code_sent], ['ivy@example.com', 'ivy.new@example.com', true]);
  const v2 = await call(srv.base, ivy, 'email/verify', { code: await srv.mailed('ivy.new@example.com') });
  assert.deepEqual([v2.out.email, v2.out.email_new, v2.out.email_verified], ['ivy.new@example.com', null, true]);

  // Logged like other writes: each code sent, each try. Never a code, never an email.
  let rows: { kind: string; status: number; detail: any }[] = [];
  for (let i = 0; i < 50; i++) {
    rows = (await t.db.query<{ kind: string; status: number; detail: any }>("SELECT kind, status, detail FROM ev.events WHERE account = $1 AND kind IN ('signup', 'code_send', 'email_verify', 'account_update') ORDER BY id", [id])).rows;
    if (rows.length === 7) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.deepEqual(rows.map((r) => `${r.kind} ${r.status}`), ['signup 200', 'code_send 429', 'email_verify 403', 'email_verify 400', 'email_verify 200', 'account_update 200', 'email_verify 200']);
  assert.equal(rows[0]!.detail.code_sent, true);
  const all = JSON.stringify((await t.db.query('SELECT * FROM ev.events')).rows);
  assert.equal(all.includes(code), false);
  assert.equal(all.includes('ivy@example.com') || all.includes('ivy.new@example.com'), false);
});

test('over the API: sign in with an emailed code; an unknown email answers the same; limits per address', async () => {
  const jo = await person1('jo');
  await t.admin.query('UPDATE acct.accounts SET email_verified_at = now() WHERE id = $1', [jo.id]);
  const b: Client = { cookie: '', ip: '203.0.113.10' };
  const asked = await call(srv.base, b, 'signin/code', { email: 'JO@example.com' });
  assert.deepEqual([asked.status, asked.out], [200, { to: 'jo@example.com', expires_in: 900 }]);
  const unknown = await call(srv.base, { cookie: '', ip: '203.0.113.11' }, 'signin/code', { email: 'nobody@example.com' });
  assert.deepEqual([unknown.status, unknown.out], [200, { to: 'nobody@example.com', expires_in: 900 }]);
  const again = await call(srv.base, { cookie: '', ip: '203.0.113.11' }, 'signin/code', { email: 'other@example.com' });
  assert.deepEqual([again.status, /less than a minute ago/.test(again.out.error)], [429, true], 'one a minute from one address');
  assert.equal((await call(srv.base, b, 'signin/code', { email: 'not an email' })).status, 400);

  const code = await srv.mailed('jo@example.com');
  const no = await call(srv.base, b, 'signin', { email: 'jo@example.com', code: wrong(code) });
  assert.deepEqual([no.status, no.out.error], [400, 'that code is wrong; 4 tries left']);
  assert.equal((await call(srv.base, b, 'signin', { email: 'nobody@example.com', code })).status, 410);
  const yes = await call(srv.base, b, 'signin', { email: 'jo@example.com', code });
  assert.equal(yes.status, 200, yes.out.error);
  assert.deepEqual([yes.out.current.id, yes.out.email_verified], [jo.id, true]);
  assert.equal((await call(srv.base, b, 'me')).out.current.id, jo.id, 'signed in');
  assert.equal((await call(srv.base, { cookie: '' }, 'signin', { email: 'jo@example.com', code })).status, 410, 'once');
  assert.equal((await call(srv.base, { cookie: '' }, 'signin', { username: 'jo', password: 'correct horse' })).status, 200, 'passwords still work');

  let rows: { kind: string; account: string | null; detail: any }[] = [];
  for (let i = 0; i < 50; i++) {
    rows = (await t.db.query<{ kind: string; account: string | null; detail: any }>("SELECT kind, account, detail FROM ev.events WHERE kind = 'signin' AND status = 200 AND account = $1 ORDER BY id", [jo.id])).rows;
    if (rows.length === 2) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.deepEqual(rows.map((r) => r.detail.by), ['code', 'password']);
  const sends = (await t.db.query<{ account: string | null; detail: any }>("SELECT account, detail FROM ev.events WHERE kind = 'code_send' AND path = '/api/signin/code' AND status = 200")).rows;
  assert.deepEqual(sends.map((r) => [r.account, r.detail.purpose]), [[null, 'signin'], [null, 'signin']], 'asking names no account');
});

test('an email nobody has proven claims nothing: it signs in to nothing, and the first to prove it keeps it', async () => {
  // Someone signs up with another person's address and never proves it.
  const mallory = await signup(t.db, { username: 'mal', first_name: 'Mal', last_name: 'Example', password: 'correct horse', photo: jpeg, email: 'kim@example.com' }, { profile: true });
  const b: Client = { cookie: '', ip: '203.0.113.30' };
  const asked = await call(srv.base, b, 'signin/code', { email: 'kim@example.com' });
  assert.deepEqual([asked.status, asked.out], [200, { to: 'kim@example.com', expires_in: 900 }], 'answers the same as an unknown email');
  // The real owner can still sign up with it, and proving it takes it from the other account.
  const kim = await person1('kim');
  const box = inbox();
  await sendCode(t.db, box.mail, kim.id, 'verify');
  await checkCode(t.db, kim.id, 'verify', box.code());
  assert.deepEqual([(await profile(t.db, kim.id)).email_verified, (await profile(t.db, mallory.id)).email], [true, null]);
  await refused(signup(t.db, { username: 'mal2', first_name: 'Mal', last_name: 'Example', password: 'correct horse', photo: jpeg, email: 'KIM@example.com' }, { profile: true }), 409, /already used/);
});
