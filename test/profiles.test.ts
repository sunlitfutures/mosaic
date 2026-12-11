// Registering: first and last name, a profile photo and a phone number; email later. Private fields stay private.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startDb, type TestDb } from './db.ts';
import { parsePhone, parsePhoto, photoOf, profile, signup, updateProfile } from '../src/accounts.ts';

let t: TestDb;
before(async () => { t = await startDb(); });
after(async () => { await t.stop(); });

// A tiny real JPEG header followed by filler: enough for the checks, which read the first bytes.
const jpeg = `data:image/jpeg;base64,${Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(300, 1)]).toString('base64')}`;
const base = { username: 'ada', first_name: 'Ada', last_name: 'Lovelace', password: 'correct horse', phone: '(555) 123-4567', photo: jpeg };

test('sign-up needs a first and last name, a photo and a phone number', async () => {
  await assert.rejects(signup(t.db, { ...base, first_name: '' }, { profile: true }), /first name is needed/);
  await assert.rejects(signup(t.db, { ...base, last_name: ' ' }, { profile: true }), /last name is needed/);
  await assert.rejects(signup(t.db, { ...base, photo: undefined }, { profile: true }), /profile photo/);
  await assert.rejects(signup(t.db, { ...base, phone: '' }, { profile: true }), /phone number is needed/);
  await assert.rejects(signup(t.db, { ...base, photo: 'data:image/jpeg;base64,' + Buffer.alloc(300, 7).toString('base64') }, { profile: true }), /JPEG, PNG or WebP/);
  const a = await signup(t.db, base, { profile: true });
  assert.equal(a.name, 'Ada Lovelace');
  const pr = await profile(t.db, a.id);
  assert.deepEqual(pr, { first_name: 'Ada', last_name: 'Lovelace', email: null, phone: '+15551234567', phone_verified: false, photo: true });
  assert.equal((await photoOf(t.db, a.id))!.mime, 'image/jpeg');
});

test('email comes later; a new phone number needs verifying again', async () => {
  const b = await signup(t.db, { ...base, username: 'ben', first_name: 'Ben' }, { profile: true });
  await t.admin.query('UPDATE acct.accounts SET phone_verified_at = now() WHERE id = $1', [b.id]);
  let pr = await updateProfile(t.db, b.id, { email: 'Ben@Example.com' });
  assert.equal(pr.email, 'ben@example.com');
  assert.equal(pr.phone_verified, true, 'an email alone leaves the phone verified');
  pr = await updateProfile(t.db, b.id, { phone: '+44 20 7946 0958', last_name: 'Franklin' });
  assert.equal(pr.phone, '+442079460958');
  assert.equal(pr.phone_verified, false);
  assert.equal((await t.db.query<{ name: string }>('SELECT name FROM acct.accounts WHERE id = $1', [b.id])).rows[0]!.name, 'Ben Franklin');
  await assert.rejects(updateProfile(t.db, b.id, { email: 'not an email' }), /email address/);
});

test('phone numbers and photos are read carefully', () => {
  assert.equal(parsePhone('555.123.4567'), '+15551234567');
  assert.equal(parsePhone('1 555 123 4567'), '+15551234567');
  assert.equal(parsePhone('+91 98765 43210'), '+919876543210');
  assert.throws(() => parsePhone('12345'), /phone number/);
  assert.throws(() => parsePhone('+0 555'), /phone number/);
  assert.equal(parsePhone(''), null);
  assert.throws(() => parsePhoto('data:text/html;base64,PGh0bWw+'), /JPEG, PNG or WebP/);
  assert.throws(() => parsePhoto(`data:image/png;base64,${Buffer.alloc(600000, 1).toString('base64')}`), /too big/);
});
