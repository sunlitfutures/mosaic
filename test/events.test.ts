// The event log: everything is kept, reads never name an account, and nothing can be changed or removed.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startDb, type TestDb } from './db.ts';
import { logEvent, readerId } from '../src/events.ts';

let t: TestDb;
before(async () => { t = await startDb(); });
after(async () => { await t.stop(); });

test('events are kept, and a read carries only a reader id', async () => {
  await logEvent(t.db, { kind: 'read', reader: readerId('session-a'), client: 'web', path: '/api/row/abcdefghjk', target: 'abcdefghjk', ids: ['abcdefghjk'], status: 200, ms: 4 });
  await logEvent(t.db, { kind: 'merge', account: 'u_abcdefghjk', target: '12', status: 200 });
  const r = await t.db.query<{ kind: string; account: string | null; reader: string | null }>('SELECT kind, account, reader FROM ev.events ORDER BY id');
  assert.deepEqual(r.rows.map((x) => [x.kind, x.account === null, x.reader === null]), [['read', true, false], ['merge', false, true]]);
  // Even given both, an event keeps the account and drops the reader id.
  await logEvent(t.db, { kind: 'signin', account: 'u_abcdefghjk', reader: readerId('x') });
  assert.equal((await t.db.query<{ reader: string | null }>('SELECT reader FROM ev.events ORDER BY id DESC LIMIT 1')).rows[0]!.reader, null);
});

test('the same reader is the same id all day, and different readers differ', () => {
  assert.equal(readerId('session-a'), readerId('session-a'));
  assert.notEqual(readerId('session-a'), readerId('session-b'));
  assert.match(readerId('session-a'), /^[0-9a-f]{16}$/);
});

test('nothing in the log can be changed or removed, even by a superuser', async () => {
  await assert.rejects(t.admin.query("UPDATE ev.events SET kind = 'x'"), /append-only|refuse|not allowed|cannot/i);
  await assert.rejects(t.admin.query('DELETE FROM ev.events'), /append-only|refuse|not allowed|cannot/i);
  await assert.rejects(t.db.query('DELETE FROM ev.events'), /permission denied|append-only|refuse/i);
});
