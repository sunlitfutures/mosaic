// Keys for agents: a key acts as its account, shows once, is kept only as a hash, and stops at once when revoked.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startDb, type TestDb } from './db.ts';
import { keyAccount, listKeys, newKey, revokeKey, signup } from '../src/accounts.ts';
import { MosaicError } from '../src/errors.ts';

let t: TestDb;
before(async () => { t = await startDb(); });
after(async () => { await t.stop(); });

test('a key acts as its account until it is revoked, and only its hash is kept', async () => {
  const a = await signup(t.db, { username: 'ada', name: 'Ada Example', password: 'correct horse' });
  const k = await newKey(t.db, a.id, 'research agent');
  assert.match(k.key, /^mk_[A-Za-z0-9_-]{40,}$/);
  const who = await keyAccount(t.db, k.key);
  assert.equal(who?.account.id, a.id);
  assert.equal(who?.key.label, 'research agent');
  const stored = (await t.db.query<{ token_hash: string }>('SELECT token_hash FROM acct.keys WHERE id = $1', [k.id])).rows[0]!.token_hash;
  assert.notEqual(stored, k.key);
  assert.ok(!stored.includes(k.key.slice(3, 20)));
  assert.equal((await listKeys(t.db, a.id))[0]!.used_at !== null, true, 'using it marks when');
  await revokeKey(t.db, a.id, k.id);
  assert.equal(await keyAccount(t.db, k.key), null);
  assert.equal(await keyAccount(t.db, 'mk_nonsense'), null);
  await assert.rejects(revokeKey(t.db, a.id, k.id), (e: unknown) => e instanceof MosaicError && e.status === 404);
});

test('another account can\'t revoke your key; a key needs a name; at most ten live keys', async () => {
  const b = await signup(t.db, { username: 'ben', name: 'Ben Example', password: 'correct horse' });
  const c = await signup(t.db, { username: 'cy', name: 'Cy Example', password: 'correct horse' });
  const k = await newKey(t.db, b.id, 'one');
  await assert.rejects(revokeKey(t.db, c.id, k.id), (e: unknown) => e instanceof MosaicError && e.status === 404);
  await assert.rejects(newKey(t.db, b.id, '  '), /name the key/);
  for (let i = 0; i < 9; i++) await newKey(t.db, b.id, `k${i}`);
  await assert.rejects(newKey(t.db, b.id, 'eleventh'), /at most 10 keys/);
});
