// Arbitration (docs/arbitration.md): flags, redactions and their undoing, the queue and the feed, through the real
// server, as the page and the command line use them. A redaction must hide what it hides on every read path, leave the
// chain verifying, and keep everything it hides in the record.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { startDb, type TestDb } from './db.ts';
import { call, startServer, type Client } from './server.ts';
import { admin, land } from './land.ts';
import { newKey, signup, vouch, type Account } from '../src/accounts.ts';
import { comment, open } from '../src/proposals.ts';
import { verifyChain } from '../src/verify.ts';

let t: TestDb;
let srv: { base: string; stop: () => Promise<void> };
let vee: Account, wes: Account, uno: Account;
let A: Client, V: Client, W: Client, U: Client;
let lawId = '', placeId = '', pdf = '';
const SECRET = 'Ada Lovelace lives at 12 Hidden Lane';
const NOTE = 'Redacted by Arbitration: A private person’s home address';
const adminAcct: Account = { id: admin.person, username: 'admin', name: 'Arbitration', admin: true };
const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n');
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const fast = { noWait: true };
const vActor = () => ({ person: vee.id, name: vee.name });

before(async () => {
  t = await startDb();
  // The admin account is Arbitration (sql/12-arbitration.sql renames it on a real database).
  await t.admin.query("UPDATE acct.accounts SET name = 'Arbitration' WHERE id = $1", [admin.person]);
  srv = await startServer(t.url);
  const w = await land(t.db, admin, 'Start places and laws', [
    { op: 'type_add', name: 'places', description: 'A country, state or other place that makes its own laws', fields: [
      { name: 'name', datatype: 'text', required: true, description: 'Its common English name' }] },
    { op: 'type_add', name: 'laws', description: 'A law, regulation or order in force or proposed somewhere', fields: [
      { name: 'name', datatype: 'text', required: true, description: 'Its official name' },
      { name: 'where', datatype: 'link', to: 'places', description: 'The place it applies in' },
      { name: 'summary', datatype: 'text', description: 'What it does' },
      { name: 'text', datatype: 'file', description: 'Its official text' }] },
    { op: 'put', type: 'places', key: 'eu', fields: { name: 'European Union' } },
    { op: 'put', type: 'laws', key: 'ai', fields: { name: 'AI Act', where: '$eu', summary: 'Rules for AI systems.' } },
  ]);
  placeId = w.records.find((r) => r.key === 'eu')!.id;
  lawId = w.records.find((r) => r.key === 'ai')!.id;
  vee = await signup(t.db, { username: 'vee', name: 'Vee Example', password: 'correct horse' });
  wes = await signup(t.db, { username: 'wes', name: 'Wes Example', password: 'correct horse' });
  uno = await signup(t.db, { username: 'uno', name: 'Uno Example', password: 'correct horse' });
  await vouch(t.db, adminAcct, vee.id);
  await vouch(t.db, adminAcct, wes.id);
  A = { cookie: '', key: (await newKey(t.db, admin.person, 'test')).key };
  V = { cookie: '', key: (await newKey(t.db, vee.id, 'test')).key };
  W = { cookie: '', key: (await newKey(t.db, wes.id, 'test')).key };
  U = { cookie: '', key: (await newKey(t.db, uno.id, 'test')).key };
  const r = await fetch(`${srv.base}/api/files?name=law.pdf`, { method: 'POST', headers: { authorization: `Bearer ${V.key}`, 'content-type': 'application/octet-stream' }, body: PDF });
  pdf = (await r.json()).sha256;
  assert.equal(pdf, sha(PDF));
});
after(async () => { await srv.stop(); await t.stop(); });

const api = (c: Client | null, path: string, body?: unknown) => call(srv.base, c, path, body);
/** Open a proposal as someone, skipping the one-a-minute wait, through the same code the API runs. */
const propose = async (who: { person: string; name: string }, message: string, changes: unknown, parent?: number) =>
  (await open(t.db, who, { message, changes, parent }, fast)).num;

test('flagging: a vouched account names a row version, a proposal, a comment or a file, and says why', async () => {
  const num = await propose(vActor(), 'Say what the AI Act does', [{ op: 'put', record: lawId, base: 1, fields: { summary: 'Rules for AI models.' } }]);
  const c = await comment(t.db, vActor(), num, { body: 'Source: the Official Journal' });
  const flags = [
    await api(V, 'flags', { thing: `${lawId}@1`, reason: 'Checking flags on a row version' }),
    await api(V, 'flags', { thing: `#${num}`, reason: 'Checking flags on a proposal' }),
    await api(V, 'flags', { thing: `comment:${c.id}`, reason: 'Checking flags on a comment' }),
    await api(V, 'flags', { kind: 'file', target: pdf, reason: 'Checking flags on a file' }),
  ];
  for (const f of flags) assert.equal(f.status, 200, JSON.stringify(f.out));
  assert.deepEqual(flags.map((f) => f.out.thing), [`${lawId}@1`, `#${num}`, `comment:${c.id}`, pdf]);
  assert.deepEqual(Object.keys(flags[0]!.out).sort(), ['id', 'kind', 'reason', 'state', 'target', 'thing']);
  assert.equal(flags[0]!.out.state, 'open');
  // A row id alone means its newest version that holds values.
  assert.equal((await api(W, 'flags', { thing: lawId, reason: 'The newest version' })).out.thing, `${lawId}@1`);

  // Refused: twice by the same person, no reason, nothing there, a name that means nothing, and no vouch.
  assert.deepEqual([(await api(V, 'flags', { thing: `#${num}`, reason: 'Again' })).status], [409]);
  assert.equal((await api(V, 'flags', { thing: `#${num}` })).status, 400);
  assert.equal((await api(V, 'flags', { thing: '#9999', reason: 'Not there' })).status, 404);
  assert.equal((await api(V, 'flags', { thing: `${lawId}@7`, reason: 'Not there' })).status, 404);
  assert.match((await api(V, 'flags', { thing: 'banana', reason: 'What is this' })).out.error, /names nothing Mosaic knows/);
  const u = await api(U, 'flags', { thing: `#${num}`, reason: 'Not vouched' });
  assert.equal(u.status, 403);
  assert.equal((await api(null, 'flags', { thing: `#${num}`, reason: 'Signed out' })).status, 401);

  // Every flag is the admin account's to see; anyone else sees only their own.
  assert.equal((await api(V, 'flags')).status, 403);
  const mine = await api(V, 'flags?mine=1');
  assert.equal(mine.out.length, 4);
  assert.ok(mine.out.every((f: { by: { person: string } }) => f.by.person === vee.id));
  const all = await api(A, 'flags');
  assert.equal(all.out.length, 5);
  assert.deepEqual(all.out.map((f: { id: number }) => f.id), [...all.out.map((f: { id: number }) => f.id)].sort((a: number, b: number) => a - b), 'oldest open first');
  assert.equal((await api(null, 'flags')).status, 401);
});

test('dismissing a flag: the admin account only, with a reason, once', async () => {
  const f = (await api(A, 'flags')).out.find((x: { kind: string }) => x.kind === 'file');
  assert.equal((await api(V, `flags/${f.id}/dismiss`, { reason: 'Not mine to decide' })).status, 403);
  assert.equal((await api(A, `flags/${f.id}/dismiss`, {})).status, 400);
  const d = await api(A, `flags/${f.id}/dismiss`, { reason: 'It is the published text of a public law' });
  assert.equal(d.status, 200, JSON.stringify(d.out));
  assert.equal(d.out.state, 'dismissed');
  assert.deepEqual([d.out.decision.kind, d.out.decision.by, d.out.decision.reason], ['dismissed', 'Arbitration', 'It is the published text of a public law']);
  assert.equal((await api(A, `flags/${f.id}/dismiss`, { reason: 'Again' })).status, 409);
  assert.equal((await api(A, 'flags/9999/dismiss', { reason: 'Nothing' })).status, 404);
  // The flagger sees what was decided.
  assert.equal((await api(V, 'flags?mine=1&state=dismissed')).out[0].decision.reason, 'It is the published text of a public law');
  // The file is untouched.
  assert.equal((await fetch(`${srv.base}/api/files/${pdf}`)).status, 200);
  // The database keeps the rule too, and decisions are never changed.
  await assert.rejects(t.db.query("INSERT INTO arb.flag_decisions (flag, kind, reason, person, name) VALUES ($1, 'dismissed', 'by someone else', $2, 'Vee')", [f.id, vee.id]));
  await assert.rejects(t.admin.query('UPDATE arb.flag_decisions SET reason = $1', ['rewritten']), /append-only/);
});

test('the queue: open proposals Arbitration has not acted on, until a new revision, and open flags', async () => {
  const q0 = await api(A, 'queue');
  assert.equal(q0.status, 200);
  assert.deepEqual(Object.keys(q0.out).sort(), ['at', 'flags', 'proposals']);
  assert.equal((await api(V, 'queue')).status, 403);
  assert.equal((await api(null, 'queue')).status, 401);
  const num = await propose({ person: wes.id, name: wes.name }, 'Name the place', [{ op: 'put', record: placeId, base: 1, fields: { name: 'The European Union' } }]);
  const inQueue = async () => (await api(A, 'queue')).out.proposals.find((p: { num: number }) => p.num === num);
  const item = await inQueue();
  assert.deepEqual(Object.keys(item).sort(), ['at', 'by', 'changes', 'checks', 'comments', 'num', 'parent', 'rev', 'rev_at', 'rev_by', 'title']);
  assert.deepEqual([item.rev, item.title, item.checks.ok, item.parent], [1, 'Name the place', true, null]);
  assert.equal((await api(null, `proposal/${num}`)).out.waiting, true);
  assert.equal((await api(null, 'proposals?state=open')).out.find((p: { num: number }) => p.num === num).waiting, true);
  // Arbitration comments: no longer waiting. Someone else's comment changes nothing.
  await api(V, `proposal/${num}/comment`, { body: 'Is that its official name?' });
  assert.ok(await inQueue());
  assert.equal((await api(A, `proposal/${num}/comment`, { body: 'Its official name is the European Union; please keep it.' })).status, 200);
  assert.equal(await inQueue(), undefined);
  assert.equal((await api(null, `proposal/${num}`)).out.waiting, false);
  // A new revision puts it back.
  assert.equal((await api(W, `proposal/${num}/revise`, { message: 'Name the place, officially', changes: [{ op: 'put', record: placeId, base: 1, fields: { name: 'European Union (EU)' } }] })).status, 200);
  assert.equal((await inQueue()).rev, 2);
  // Arbitration stacks a suggestion on it: acted on.
  const s = await api(A, 'proposals', { message: 'Keep its name as it is', changes: [{ op: 'put', record: placeId, base: 1, fields: { name: 'European Union' } }], parent: num });
  assert.equal(s.status, 200, JSON.stringify(s.out));
  assert.equal(await inQueue(), undefined);
  // Arbitration's own suggestion is never waiting; it accepts it, and the revision it makes is Arbitration's.
  assert.equal((await api(A, 'queue')).out.proposals.some((p: { num: number }) => p.num === s.out.num), false);
  const acc = await api(A, `proposal/${s.out.num}/accept`, {});
  assert.equal(acc.status, 200);
  const p = (await api(null, `proposal/${num}`)).out;
  assert.deepEqual([p.latest_rev, p.revisions.at(-1).by.name, p.revisions.at(-1).admin, p.waiting], [3, 'Arbitration', true, false]);
  // Merge with a note: kept as the merge's reason, shown with it. The commit keeps the proposal's own message.
  const m = await api(A, `proposal/${num}/merge`, { message: 'Checked against the EU’s own site' });
  assert.equal(m.status, 200, JSON.stringify(m.out));
  assert.equal(m.out.message, 'Checked against the EU’s own site');
  const after = (await api(null, `proposal/${num}`)).out;
  assert.deepEqual([after.outcome.kind, after.outcome.by.name, after.outcome.admin, after.outcome.reason], ['merged', 'Arbitration', true, 'Checked against the EU’s own site']);
  assert.equal((await api(null, `commit/${m.out.commit.seq}`)).out.message, 'Keep its name as it is');
  // Open flags are in the queue, oldest first, until decided.
  const flagsNow = (await api(A, 'queue')).out.flags;
  assert.ok(flagsNow.length >= 3);
  assert.ok(flagsNow.every((f: { state: string }) => f.state === 'open'));
  // Reject needs a reason, and only the admin account rejects or merges.
  const other = await propose({ person: wes.id, name: wes.name }, 'Rename it again', [{ op: 'put', record: placeId, fields: { name: 'EU' } }]);
  assert.equal((await api(V, `proposal/${other}/merge`, {})).status, 403);
  assert.equal((await api(V, `proposal/${other}/reject`, { reason: 'No' })).status, 403);
  assert.equal((await api(A, `proposal/${other}/reject`, {})).status, 400);
  assert.equal((await api(A, `proposal/${other}/merge`, { message: 'x' })).status, 400);
  const rj = await api(A, `proposal/${other}/reject`, { reason: 'Its official name is the European Union' });
  assert.equal(rj.status, 200);
  assert.equal((await api(null, `proposal/${other}`)).out.outcome.reason, 'Its official name is the European Union');
  assert.equal((await api(A, 'queue')).out.proposals.some((p: { num: number }) => p.num === other), false);
});

/** Every read path a person or agent has, as JSON text, to look for what a redaction must hide. */
async function everything(num: number, commitSeq: number, c: Client | null = null): Promise<string> {
  const paths = [
    `row/${lawId}`, `row/${lawId}?version=2`, `row/${lawId}?version=3`, `history/${lawId}`, `diff/${lawId}?to=2`, `diff/${lawId}?from=1&to=3`,
    'rows?table=laws', `rows?table=laws&q=${encodeURIComponent('Hidden Lane')}`, `rows?table=laws&where=${encodeURIComponent('summary~Hidden')}`,
    `rows?table=laws&sort=summary`, `search?q=Hidden`, `search?q=Lovel&table=laws`, `titles?ids=${lawId}`, `links/${placeId}`,
    `proposal/${num}`, `proposal/${num}?rev=1`, 'proposals', `proposals?touches=${lawId}`, 'log', `commit/${commitSeq}`, 'feed', 'redactions', `person/${vee.id}`,
  ];
  if (c?.key === A.key) paths.push('queue', 'flags?state=all');
  const out: string[] = [];
  for (const p of paths) {
    const r = await api(c, p);
    assert.equal(r.status, 200, `${p}: ${JSON.stringify(r.out)}`);
    out.push(`${p} ${JSON.stringify(r.out)}`);
  }
  return out.join('\n');
}

test('redacting a row version hides its values on every read path, keeps the chain whole, and decides its flags', async () => {
  // A proposal writes a private address into the row: version 2. Version 3 changes only the name, so it still holds it.
  const num = await propose(vActor(), `Add what the law does\n\nFrom a note: ${SECRET}`, [{ op: 'put', record: lawId, base: 1, fields: { summary: SECRET } }]);
  const m = await api(A, `proposal/${num}/merge`, {});
  assert.equal(m.status, 200, JSON.stringify(m.out));
  await land(t.db, admin, 'Its full name', [{ op: 'put', record: lawId, base: 2, fields: { name: 'Artificial Intelligence Act' } }]);
  const flagged = await api(W, 'flags', { thing: `${lawId}@2`, reason: 'A private address' });
  assert.match(await everything(num, m.out.commit.seq), /Hidden Lane/, 'it shows before');
  const before = await verifyChain(t.db);
  assert.equal(before.ok, true, before.problems.join('; '));

  // Only the admin account redacts, and the database holds the same rule.
  assert.equal((await api(V, 'redactions', { thing: `${lawId}@2`, reason: 'Not mine' })).status, 403);
  assert.equal((await api(null, 'redactions', { thing: `${lawId}@2`, reason: 'Signed out' })).status, 401);
  await assert.rejects(t.db.query("INSERT INTO arb.redactions (kind, target, reason, person, name) VALUES ('version', $1, 'a try', $2, 'Vee')", [`${lawId}@2`, vee.id]), /only an admin account/);
  assert.equal((await api(A, 'redactions', { thing: `${lawId}@2`, reason: 'x' })).status, 400);
  assert.match((await api(A, 'redactions', { thing: `${lawId}@2`, columns: ['nope'], reason: 'A private person’s home address' })).out.error, /no column "nope"/);
  const r = await api(A, 'redactions', { thing: `${lawId}@2`, columns: ['summary'], reason: 'A private person’s home address' });
  assert.equal(r.status, 200, JSON.stringify(r.out));
  assert.deepEqual(r.out, { id: r.out.id, thing: `${lawId}@2`, kind: 'version', target: `${lawId}@2`, reason: 'A private person’s home address', note: NOTE, values: 1, flags: [flagged.out.id] });
  assert.equal((await api(A, 'redactions', { thing: `${lawId}@2`, reason: 'Twice' })).status, 409);
  assert.equal((await api(V, 'flags', { thing: `${lawId}@2`, reason: 'Again' })).status, 409);

  // Gone from every read path, for anyone, the admin account included; the note shows in its place.
  for (const who of [null, V, A]) {
    const all = await everything(num, m.out.commit.seq, who);
    for (const line of all.split('\n')) assert.doesNotMatch(line, /Hidden Lane|Lovelace/, line.slice(0, 200));
    assert.match(all, new RegExp(NOTE));
  }
  const row = (await api(null, `row/${lawId}`)).out;
  assert.deepEqual(row.fields.summary, { redacted: true, redaction: r.out.id, note: NOTE, reason: 'A private person’s home address', by: 'Arbitration' });
  assert.equal(row.fields.name, 'Artificial Intelligence Act', 'what it did not hide still shows');
  assert.deepEqual(row.redactions.map((x: { thing: string; note: string }) => [x.thing, x.note]), [[`${lawId}@2`, NOTE]]);
  assert.equal((await api(null, `rows?table=laws&q=${encodeURIComponent('Hidden Lane')}`)).out.total, 0);
  assert.equal((await api(null, `search?q=Lovelace`)).out.rows.length, 0);
  assert.equal((await api(null, `search?q=${encodeURIComponent('Hidden Lane')}`)).out.rows.length, 0);
  const d = (await api(null, `diff/${lawId}?to=3`)).out;
  assert.deepEqual(d.changes.map((x: { column: string }) => x.column), ['name'], 'a hidden value that did not change is not a change');
  const p = (await api(null, `proposal/${num}`)).out;
  assert.deepEqual(p.changes[0].fields[0].after, row.fields.summary);
  assert.deepEqual(p.raw[0].fields.summary, row.fields.summary);
  // The flag is decided.
  const f = (await api(W, 'flags?mine=1&state=redacted')).out[0];
  assert.deepEqual([f.thing, f.decision.kind, f.decision.redaction], [`${lawId}@2`, 'redacted', r.out.id]);

  // Nothing was deleted: every value is still in the record, and the chain verifies the same.
  const after = await verifyChain(t.db);
  assert.deepEqual(after, before);
  const { stamps: _stamps, ...chain } = (await api(null, 'verify')).out;
  assert.deepEqual(chain, after);
  assert.equal((await t.admin.query('SELECT count(*)::int AS n FROM ds.blobs WHERE text = $1', [JSON.stringify(SECRET)])).rows[0].n, 1);
  // Redactions are kept like the canon.
  await assert.rejects(t.admin.query('DELETE FROM arb.redactions'), /append-only/);
  await assert.rejects(t.admin.query("UPDATE arb.redactions SET reason = 'changed'"), /append-only/);
});

test('undoing a redaction: the admin account only, as a new row, once', async () => {
  assert.equal((await api(V, 'redactions/undo', { thing: `${lawId}@2`, reason: 'Not mine' })).status, 403);
  assert.equal((await api(A, 'redactions/undo', { thing: `${placeId}@1`, reason: 'Never redacted' })).status, 404);
  assert.equal((await api(A, 'redactions/undo', { thing: `${lawId}@2` })).status, 400);
  const u = await api(A, 'redactions/undo', { thing: lawId, reason: 'She asked for it to stay; it is her office' });
  assert.equal(u.status, 200, JSON.stringify(u.out));
  assert.equal(u.out.thing, `${lawId}@2`);
  assert.equal((await api(null, `row/${lawId}`)).out.fields.summary, SECRET);
  assert.equal((await api(A, `redactions/${u.out.undoes}/undo`, { reason: 'Again' })).status, 409);
  const list = (await api(null, 'redactions')).out;
  assert.deepEqual(list.slice(0, 2).map((x: { id: number; undoes: number | null; active: boolean }) => [x.id, x.undoes, x.active]), [[u.out.id, u.out.undoes, false], [u.out.undoes, null, false]]);
  // It can be redacted again, and undone by its number.
  const again = await api(A, 'redactions', { thing: `${lawId}@2`, reason: 'A private person’s home address' });
  assert.equal(again.status, 200);
  assert.doesNotMatch(JSON.stringify((await api(null, `row/${lawId}`)).out), /Hidden Lane/);
  assert.equal((await api(A, `redactions/${again.out.id}/undo`, { reason: 'Shown again for the next test' })).status, 200);
  assert.match(JSON.stringify((await api(null, `row/${lawId}`)).out), /Hidden Lane/);
});

test('redacting a proposal hides its messages, changes, checks and merge, and blocks building on it', async () => {
  const num = await propose(vActor(), `Where it applies\n\n${SECRET}`, [{ op: 'put', record: lawId, fields: { summary: `In force. ${SECRET}` } }]);
  const kid = await propose({ person: wes.id, name: wes.name }, 'A smaller change', [{ op: 'put', record: lawId, fields: { summary: 'In force.' } }], num);
  const r = await api(A, 'redactions', { thing: `#${num}`, reason: 'A private person’s home address' });
  assert.equal(r.status, 200, JSON.stringify(r.out));
  const p = (await api(null, `proposal/${num}`)).out;
  assert.doesNotMatch(JSON.stringify(p), /Hidden Lane|In force/);
  assert.deepEqual([p.title, p.message, p.raw, p.changes, p.redacted.note], [NOTE, NOTE, [], [], NOTE]);
  assert.ok(p.revisions.every((x: { message: string }) => x.message === NOTE));
  assert.equal((await api(null, `proposal/${kid}`)).out.family.find((x: { num: number }) => x.num === num).title, NOTE);
  for (const path of ['proposals', `proposals?state=open`, `person/${vee.id}`]) assert.doesNotMatch(JSON.stringify((await api(null, path)).out), /Hidden Lane/);
  assert.equal((await api(A, 'queue')).out.proposals.find((x: { num: number }) => x.num === num)?.title, NOTE);
  // It can't be merged, edited or built on until the redaction is undone; it can still be rejected.
  assert.match((await api(A, `proposal/${num}/merge`, {})).out.error, /is redacted/);
  assert.match((await api(V, `proposal/${num}/revise`, { message: 'x', changes: [{ op: 'put', record: lawId, fields: { summary: 'y' } }] })).out.error, /is redacted/);
  assert.match((await api(A, `proposal/${kid}/accept`, {})).out.error, /is redacted/);
  assert.match((await api(A, 'proposals', { message: 'Another', changes: [{ op: 'put', record: lawId, fields: { summary: 'z' } }], parent: num })).out.error, /is redacted/);
  assert.equal((await api(A, `proposal/${num}/reject`, { reason: 'It names a private person’s address' })).status, 200);

  // A merged proposal's redaction also hides its commit's message and the values its merge wrote.
  const merged = await propose(vActor(), `Name the place\n\n${SECRET}`, [{ op: 'put', type: 'places', key: 'x', fields: { name: SECRET } }]);
  const m = await api(A, `proposal/${merged}/merge`, {});
  const placeNew = m.out.commit.records[0].id;
  assert.equal((await api(A, 'redactions', { thing: `p${merged}`, reason: 'A private person’s home address' })).status, 200);
  for (const path of [`commit/${m.out.commit.seq}`, 'log', `row/${placeNew}`, `history/${placeNew}`, `titles?ids=${placeNew}`, 'rows?table=places', `search?q=Hidden&table=places`, `proposal/${merged}`]) {
    const out = JSON.stringify((await api(null, path)).out);
    assert.doesNotMatch(out, /Hidden Lane/, path);
  }
  assert.equal((await api(null, `commit/${m.out.commit.seq}`)).out.message, NOTE);
  assert.equal((await api(null, `row/${placeNew}`)).out.fields.name.note, NOTE);
  assert.equal((await api(null, `titles?ids=${placeNew}`)).out[placeNew].title, placeNew, 'a hidden title falls back to the row id');
  assert.equal((await verifyChain(t.db)).ok, true);
});

test('redacting a comment and a file', async () => {
  const num = await propose({ person: wes.id, name: wes.name }, 'Add its text', [{ op: 'put', record: placeId, fields: { name: 'European Union' } }]);
  const c = await api(V, `proposal/${num}/comment`, { body: `Call her: ${SECRET}` });
  const keep = await api(V, `proposal/${num}/comment`, { body: 'This one stays' });
  assert.equal((await api(A, 'redactions', { thing: `c${c.out.id}`, reason: 'A private person’s home address' })).status, 200);
  const p = (await api(null, `proposal/${num}`)).out;
  assert.doesNotMatch(JSON.stringify(p), /Hidden Lane/);
  const [hid, kept] = p.comments;
  assert.deepEqual([hid.id, hid.body, hid.redacted.note, kept.id, kept.body, kept.redacted], [c.out.id, NOTE, NOTE, keep.out.id, 'This one stays', null]);

  // A file: its name reads as the note and its bytes are refused, with the note.
  const r = await api(A, 'redactions', { thing: pdf, reason: 'Not the law it claims to be' });
  assert.equal(r.status, 200, JSON.stringify(r.out));
  const got = await fetch(`${srv.base}/api/files/${pdf}`);
  assert.equal(got.status, 451);
  assert.deepEqual((await got.json()).error, 'Redacted by Arbitration: Not the law it claims to be');
  const info = (await api(null, `files?ids=${pdf}`)).out[pdf];
  assert.equal(info.name, 'Redacted by Arbitration: Not the law it claims to be');
  assert.equal(info.redacted.reason, 'Not the law it claims to be');
  assert.equal((await api(A, 'redactions/undo', { thing: `file:${pdf}`, reason: 'It is the law after all' })).status, 200);
  assert.equal((await fetch(`${srv.base}/api/files/${pdf}`)).status, 200);
});

test('the feed: what happened, in order, resumable by id, never with content; flags only for the admin account', async () => {
  // Someone with no proposal in the last minute, so the API takes this one at once.
  const fay = await signup(t.db, { username: 'fay', name: 'Fay Example', password: 'correct horse' });
  await vouch(t.db, adminAcct, fay.id);
  const F: Client = { cookie: '', key: (await newKey(t.db, fay.id, 'test')).key };
  await new Promise((r) => setTimeout(r, 700));
  const start = (await api(null, 'feed?limit=1')).out.last;
  const num = await (async () => { const r = await api(F, 'proposals', { message: `Feed test ${SECRET}`, changes: [{ op: 'put', record: placeId, fields: { name: 'EU' } }] }); return r.out.num; })();
  await api(V, `proposal/${num}/comment`, { body: `About ${SECRET}` });
  await api(V, 'flags', { thing: `#${num}`, reason: `It says ${SECRET}` });
  await api(A, 'redactions', { thing: `#${num}`, reason: 'A private person’s home address' });
  await new Promise((r) => setTimeout(r, 700));
  const pub = (await api(null, `feed?after=${start}`)).out;
  const adm = (await api(A, `feed?after=${start}`)).out;
  assert.deepEqual(pub.events.map((e: { kind: string }) => e.kind), ['proposal', 'comment', 'redacted']);
  assert.deepEqual(adm.events.map((e: { kind: string }) => e.kind), ['proposal', 'comment', 'flag', 'redacted']);
  const [p, c, f, r] = adm.events;
  assert.deepEqual(Object.keys(p).sort(), ['at', 'by', 'id', 'kind', 'parent', 'proposal', 'rev']);
  assert.deepEqual([p.proposal, p.rev, p.parent, p.by.name], [num, 1, null, 'Fay Example']);
  assert.deepEqual([c.proposal, c.rev, typeof c.comment], [num, 1, 'number']);
  assert.deepEqual([f.thing, typeof f.flag], [`#${num}`, 'number']);
  assert.deepEqual([r.thing, typeof r.redaction, r.by.name], [`#${num}`, 'number', 'Arbitration']);
  assert.doesNotMatch(JSON.stringify(adm), /Hidden Lane|private person/);
  assert.ok(adm.last >= r.id);
  // Resuming after an event gives only what came after it.
  assert.deepEqual((await api(A, `feed?after=${c.id}`)).out.events.map((e: { kind: string }) => e.kind), ['flag', 'redacted']);
  assert.equal((await api(null, 'feed?after=nope')).status, 400);
});
