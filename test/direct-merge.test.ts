// MOSAIC_DIRECT_MERGE=1: a proposal whose checks pass goes into Mosaic at once, as its author's commit; one that
// fails is refused and nothing is kept; suggestions are refused.
process.env.MOSAIC_DIRECT_MERGE = '1';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startDb, type TestDb } from './db.ts';
import type { Actor } from '../src/proposals.ts';
import { MosaicError } from '../src/errors.ts';

const { get, open } = await import('../src/proposals.ts');
let t: TestDb;
const ada: Actor = { person: 'u_ada0000000', name: 'Ada Example' };
const fast = { noWait: true };
before(async () => { t = await startDb(); });
after(async () => { await t.stop(); });

test('a passing edit merges at once; a failing one is refused and nothing is kept; suggestions are refused', async () => {
  const a = await open(t.db, ada, { message: 'Start with places', changes: [
    { op: 'type_add', name: 'places', description: 'A country, state or other place', fields: [
      { name: 'name', datatype: 'text', required: true, description: 'Its common English name' },
      { name: 'part_of', datatype: 'link', to: 'places', description: 'The bigger place it belongs to' }] },
    { op: 'put', type: 'places', fields: { name: 'United States' } }] }, fast) as any;
  assert.equal(a.checks.ok, true);
  assert.ok(a.merged?.commit >= 1);
  assert.equal((await get(t.db, a.num)).state, 'merged');

  await assert.rejects(open(t.db, ada, { message: 'Brazil, part of nowhere', changes: [
    { op: 'put', type: 'places', fields: { name: 'Brazil', part_of: 'Somewhere' } }] }, fast),
    (e: unknown) => e instanceof MosaicError && e.status === 400 && /not saved/.test(e.message) && (e.detail as any)?.checks?.ok === false);
  const fixed = await open(t.db, ada, { message: 'Brazil', changes: [{ op: 'put', type: 'places', fields: { name: 'Brazil' } }] }, fast) as any;
  assert.equal(fixed.num, a.num + 1, "the refused edit kept no number");
  assert.ok(fixed.merged?.commit > a.merged.commit);
  assert.equal((await get(t.db, fixed.num)).state, 'merged');

  await assert.rejects(open(t.db, ada, { message: 'A suggestion', parent: a.num, changes: [{ op: 'put', type: 'places', fields: { name: 'Peru' } }] }, fast),
    (e: unknown) => e instanceof MosaicError && e.status === 409 && /suggestions are off/.test(e.message));
});
