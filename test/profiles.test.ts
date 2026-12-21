// Registering: first and last name, a profile photo and an email. Private fields stay private.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startDb, type TestDb } from './db.ts';
import { MosaicError } from '../src/errors.ts';
import { parsePhoto, photoOf, profile, signup, updateProfile } from '../src/accounts.ts';

let t: TestDb;
before(async () => { t = await startDb(); });
after(async () => { await t.stop(); });

// A tiny real JPEG header followed by filler: enough for the checks, which read the first bytes.
const jpeg = `data:image/jpeg;base64,${Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(300, 1)]).toString('base64')}`;
const base = { username: 'ada', first_name: 'Ada', last_name: 'Lovelace', password: 'correct horse', email: 'Ada@Example.com', photo: jpeg };

test('sign-up needs a first and last name, a photo and an email, and no phone number', async () => {
  await assert.rejects(signup(t.db, { ...base, first_name: '' }, { profile: true }), /first name is needed/);
  await assert.rejects(signup(t.db, { ...base, last_name: ' ' }, { profile: true }), /last name is needed/);
  await assert.rejects(signup(t.db, { ...base, photo: undefined }, { profile: true }), /profile photo/);
  await assert.rejects(signup(t.db, { ...base, email: '' }, { profile: true }), /email is needed/);
  await assert.rejects(signup(t.db, { ...base, email: 'not an email' }, { profile: true }), /email address/);
  await assert.rejects(signup(t.db, { ...base, photo: 'data:image/jpeg;base64,' + Buffer.alloc(300, 7).toString('base64') }, { profile: true }), /JPEG, PNG or WebP/);
  const a = await signup(t.db, base, { profile: true });
  assert.equal(a.name, 'Ada Lovelace');
  const pr = await profile(t.db, a.id);
  assert.deepEqual(pr, { first_name: 'Ada', last_name: 'Lovelace', email: 'ada@example.com', email_verified: false, email_new: null, photo: true });
  assert.equal((await photoOf(t.db, a.id))!.mime, 'image/jpeg');
  const cols = await t.db.query("SELECT 1 FROM information_schema.columns WHERE table_schema = 'acct' AND table_name = 'accounts' AND column_name LIKE 'phone%'");
  assert.equal(cols.rowCount, 0, 'phone numbers are gone');
});

test('an email belongs to one account, whatever its case, and can change but not go', async () => {
  // Only a proven email is taken (sql/17-verified-email-claims.sql).
  await t.admin.query("UPDATE acct.accounts SET email_verified_at = now() WHERE username = 'ada'");
  await assert.rejects(signup(t.db, { ...base, username: 'ada2', email: 'ADA@example.COM' }, { profile: true }), (e: unknown) => e instanceof MosaicError && e.status === 409 && /already used/.test(e.message));
  const b = await signup(t.db, { ...base, username: 'ben', first_name: 'Ben', email: 'ben@example.com' }, { profile: true });
  // A new email waits for its code (test/email.test.ts); the old one stays until then.
  let pr = await updateProfile(t.db, b.id, { email: 'Ben.F@Example.com', last_name: 'Franklin' });
  assert.deepEqual([pr.email, pr.email_new], ['ben@example.com', 'ben.f@example.com']);
  assert.equal((await t.db.query<{ name: string }>('SELECT name FROM acct.accounts WHERE id = $1', [b.id])).rows[0]!.name, 'Ben Franklin');
  await assert.rejects(updateProfile(t.db, b.id, { email: 'ada@example.com' }), (e: unknown) => e instanceof MosaicError && e.status === 409);
  await assert.rejects(updateProfile(t.db, b.id, { email: '' }), /email is needed/);
  await assert.rejects(updateProfile(t.db, b.id, { email: 'not an email' }), /email address/);
  pr = await profile(t.db, b.id);
  assert.deepEqual([pr.email, pr.email_new], ['ben@example.com', 'ben.f@example.com']);
});

test('photos are read carefully', () => {
  assert.throws(() => parsePhoto('data:text/html;base64,PGh0bWw+'), /JPEG, PNG or WebP/);
  assert.throws(() => parsePhoto(`data:image/png;base64,${Buffer.alloc(600000, 1).toString('base64')}`), /too big/);
});
