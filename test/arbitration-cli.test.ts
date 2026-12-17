// Arbitration from the command line (docs/arbitration.md), as its agent runs it: signing in as the admin account with
// no browser, the queue, reading a proposal whole, stacking edits and merging, flags and redactions, the live feed,
// and its own log, which anyone can read and only it can write. Every command with --json prints the API's answer.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startDb, type TestDb } from './db.ts';
import { call, startServer, type Client } from './server.ts';
import { admin, land } from './land.ts';
import { newKey, signup, vouch, type Account } from '../src/accounts.ts';
import { decideLogin } from '../src/cli-login.ts';
import { open } from '../src/proposals.ts';
import { PART_MAX } from '../src/agentlog.ts';

let t: TestDb;
let srv: { base: string; stop: () => Promise<void> };
let home = '';
let vee: Account, wes: Account;
let adminKey = '', veeKey = '', wesKey = '';
let lawId = '';
const adminAcct: Account = { id: admin.person, username: 'admin', name: 'Arbitration', admin: true };
const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n');
const pdfSha = createHash('sha256').update(PDF).digest('hex');
const SECRET = 'Grace Hopper, 401 Quiet Street';

before(async () => {
  t = await startDb();
  await t.admin.query("UPDATE acct.accounts SET name = 'Arbitration' WHERE id = $1", [admin.person]);
  srv = await startServer(t.url);
  home = mkdtempSync(join(tmpdir(), 'mosaic-arb-cli-'));
  const w = await land(t.db, admin, 'Start laws', [
    { op: 'type_add', name: 'laws', description: 'A law, regulation or order in force or proposed somewhere', fields: [
      { name: 'name', datatype: 'text', required: true, description: 'Its official name' },
      { name: 'summary', datatype: 'text', description: 'What it does' },
      { name: 'year', datatype: 'integer', description: 'The year it passed' },
      { name: 'text', datatype: 'file', description: 'Its official text' }] },
    { op: 'put', type: 'laws', key: 'ai', fields: { name: 'AI Act', summary: 'Rules for AI systems.', year: 2024 } },
  ]);
  lawId = w.records[0]!.id;
  vee = await signup(t.db, { username: 'vee', name: 'Vee Example', password: 'correct horse' });
  wes = await signup(t.db, { username: 'wes', name: 'Wes Example', password: 'correct horse' });
  await vouch(t.db, adminAcct, vee.id);
  await vouch(t.db, adminAcct, wes.id);
  adminKey = (await newKey(t.db, admin.person, 'test')).key;
  veeKey = (await newKey(t.db, vee.id, 'test')).key;
  wesKey = (await newKey(t.db, wes.id, 'test')).key;
  writeFileSync(join(home, 'law.pdf'), PDF);
});
after(async () => { await srv.stop(); await t.stop(); rmSync(home, { recursive: true, force: true }); });

type Run = { code: number; stdout: string; stderr: string };
function env(key?: string) {
  const e: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('MOSAIC_') && k !== 'XDG_CONFIG_HOME') e[k] = v;
  return Object.assign(e, { HOME: home, MOSAIC_URL: srv.base, MOSAIC_NO_UPDATE_CHECK: '1' }, key ? { MOSAIC_KEY: key } : {});
}
/** Run the command line with its own home folder, as an account's key says (none: as saved by mosaic login). */
function mosaic(args: string[], opts: { key?: string | null; input?: string; onOut?: (s: string) => void } = {}): Promise<Run> {
  return new Promise((ok) => {
    const p = spawn(process.execPath, ['cli/mosaic.mjs', ...args], { env: env(opts.key === null ? undefined : opts.key ?? adminKey) });
    let stdout = '', stderr = '';
    p.stdout.on('data', (c) => { stdout += c; opts.onOut?.(stdout); });
    p.stderr.on('data', (c) => { stderr += c; });
    p.stdin.end(opts.input ?? '');
    p.on('close', (code) => ok({ code: code ?? -1, stdout, stderr }));
  });
}
const json = async (args: string[], opts: { key?: string | null; input?: string } = {}) => {
  const r = await mosaic([...args, '--json'], opts);
  assert.equal(r.code, 0, `${args.join(' ')}: ${r.stderr}`);
  return JSON.parse(r.stdout);
};
const api = (key: string | null, path: string, body?: unknown) => call(srv.base, key ? { cookie: '', key } : null, path, body);
const fast = { noWait: true };

test('the admin account signs in like anyone, through the site, or with a key made for a server, no browser needed', async () => {
  let approved = false;
  const r = await mosaic(['login', '--name', 'arbitration-box'], {
    key: null,
    onOut: (s) => { const m = /Code: ([A-Z]{4}-[A-Z]{4})/.exec(s); if (m && !approved) { approved = true; void decideLogin(t.db, adminAcct, m[1]!, true); } },
  });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /Signed in to .* as Arbitration \(@admin\)/);
  const who = await json(['whoami'], { key: null });
  assert.deepEqual([who.account.id, who.account.admin, who.vouched], [admin.person, true, true]);
  assert.equal((await mosaic(['logout'], { key: null })).code, 0);

  // On a server: a key made where the database is, written to a file only its owner reads, then mosaic login --with-key.
  const keyFile = join(home, 'arbitration.key');
  const made = await new Promise<{ code: number; stderr: string }>((ok) => {
    execFile(process.execPath, ['scripts/agent-key.ts', 'admin', 'Arbitration watcher', keyFile], { env: { ...process.env, DATABASE_URL: t.url } },
      (e, _o, stderr) => ok({ code: e ? Number(e.code ?? 1) : 0, stderr }));
  });
  assert.equal(made.code, 0, made.stderr);
  assert.match(made.stderr, /made key k_[0-9a-z]{10} \(Arbitration watcher\) for @admin/);
  assert.doesNotMatch(made.stderr, /mk_/, 'the key itself is never printed');
  assert.equal(statSync(keyFile).mode & 0o777, 0o600);
  const signed = await mosaic(['login', '--with-key'], { key: null, input: readFileSync(keyFile, 'utf8') });
  assert.equal(signed.code, 0, signed.stderr);
  assert.equal((await json(['whoami'], { key: null })).key, 'Arbitration watcher');
  const cfg = JSON.parse(readFileSync(join(home, '.config/mosaic/config.json'), 'utf8'));
  assert.equal(cfg.logins[srv.base].account.id, admin.person);
  assert.equal(statSync(join(home, '.config/mosaic/config.json')).mode & 0o777, 0o600);
});

test('queue, proposal, suggest on it with one-line edits, accept, merge: Arbitration’s review, all with --json', async () => {
  const num = (await open(t.db, { person: vee.id, name: vee.name }, { message: 'Say when it passed', changes: [{ op: 'put', record: lawId, base: 1, fields: { year: 2023 } }] }, fast)).num;
  const q = await json(['queue']);
  assert.deepEqual(Object.keys(q).sort(), ['at', 'flags', 'proposals']);
  const item = q.proposals.find((p: { num: number }) => p.num === num);
  assert.deepEqual([item.rev, item.title, item.checks.ok, item.by.name], [1, 'Say when it passed', true, 'Vee Example']);
  const human = await mosaic(['queue']);
  assert.match(human.stdout, new RegExp(`#${num} +rev 1 +checks pass +Say when it passed +Vee Example`));
  const p = await json(['proposal', String(num)]);
  assert.equal(p.waiting, true);
  assert.deepEqual(Object.keys(p).filter((k) => ['changes', 'checks', 'comments', 'family', 'files', 'revisions', 'raw', 'waiting', 'redacted'].includes(k)).sort(),
    ['changes', 'checks', 'comments', 'family', 'files', 'raw', 'redacted', 'revisions', 'waiting']);
  assert.match((await mosaic(['proposal', String(num)])).stdout, /Waiting for Arbitration/);

  // Arbitration stacks its own edit: the proposal's changes with this one on top, accepted at once, credited to it.
  const s = await json(['set', lawId, 'year=2024', 'summary=Rules for AI systems placed on the EU market.', '--on', String(num), '--accept', '-m', 'The year it passed is 2024; also say where it applies']);
  assert.deepEqual([s.checks.ok, s.accepted.into, s.accepted.rev], [true, num, 2]);
  const after = await json(['proposal', String(num)]);
  assert.deepEqual(after.raw, [{ op: 'put', record: lawId, base: 1, fields: { year: 2024, summary: 'Rules for AI systems placed on the EU market.' } }]);
  assert.deepEqual([after.revisions[1].by.name, after.revisions[1].admin, after.waiting], ['Arbitration', true, false]);
  assert.equal((await json(['queue'])).proposals.some((x: { num: number }) => x.num === num), false);
  const m = await json(['merge', String(num), '--message', 'Checked against the Official Journal']);
  assert.deepEqual(Object.keys(m).sort(), ['commit', 'message', 'num']);
  assert.equal(m.message, 'Checked against the Official Journal');
  assert.deepEqual((await json(['show', lawId])).fields.year, 2024);

  // A suggestion from a file, accept and decline as their own commands, and reject with a reason.
  const n2 = (await open(t.db, { person: wes.id, name: wes.name }, { message: 'Shorter', changes: [{ op: 'put', record: lawId, fields: { summary: 'AI rules.' } }] }, fast)).num;
  writeFileSync(join(home, 's.json'), JSON.stringify({ message: 'Keep it whole', changes: [{ op: 'put', record: lawId, fields: { summary: 'Rules for AI systems.' } }] }));
  const sug = await json(['suggest', String(n2), '--file', join(home, 's.json')]);
  const dec = await json(['decline', String(sug.num), '--reason', 'The shorter one is fine']);
  assert.deepEqual(dec, { num: sug.num });
  const rj = await json(['reject', String(n2), '--reason', 'It drops what the law covers']);
  assert.deepEqual(rj, { num: n2 });
  assert.equal((await json(['proposal', String(n2)])).outcome.reason, 'It drops what the law covers');
  assert.equal((await mosaic(['reject', String(n2)])).code, 2, 'a reason is required');
});

test('admin-only commands are refused for anyone else, in the server’s words', async () => {
  const num = (await open(t.db, { person: wes.id, name: wes.name }, { message: 'Another', changes: [{ op: 'put', record: lawId, fields: { year: 2025 } }] }, fast)).num;
  const cases: [string[], RegExp][] = [
    [['queue'], /the queue is the admin account’s/],
    [['merge', String(num)], /only the admin account merges/],
    [['reject', String(num), '--reason', 'Not mine'], /only the admin account rejects/],
    [['redact', `#${num}`, '--reason', 'Not mine'], /only the admin account redacts/],
    [['unredact', `#${num}`, '--reason', 'Not mine'], /only the admin account undoes a redaction/],
    [['flags'], /only the admin account sees every flag/],
    [['dismiss-flag', '1', '--reason', 'Not mine'], /only the admin account dismisses a flag/],
    [['agent-log', 'append'], /only the Arbitration account writes its log/],
  ];
  for (const [args, msg] of cases) {
    const r = await mosaic([...args, '--json'], { key: veeKey, input: args[0] === 'agent-log' ? '{"kind":"text","text":"hi"}' : '' });
    assert.equal(r.code, 1, args.join(' '));
    const e = JSON.parse(r.stderr);
    assert.equal(e.status, 403, args.join(' '));
    assert.match(e.error, msg);
  }
});

test('flag, flags, redact, unredact, dismiss-flag, redactions and file get, with --json', async () => {
  const up = await json(['upload', join(home, 'law.pdf')], { key: veeKey });
  assert.equal(up.sha256, pdfSha);
  const f1 = await json(['flag', `${lawId}@2`, '--reason', 'Checking a version flag'], { key: veeKey });
  assert.deepEqual(Object.keys(f1).sort(), ['id', 'kind', 'reason', 'state', 'target', 'thing']);
  const f2 = await json(['flag', pdfSha, '--reason', 'Not the law it says'], { key: wesKey });
  assert.equal((await mosaic(['flag', `${lawId}@2`], { key: veeKey })).code, 2, 'a reason is required');
  const mine = await json(['flags', '--mine'], { key: veeKey });
  assert.deepEqual(mine.map((x: { id: number }) => x.id), [f1.id]);
  const all = await json(['flags']);
  assert.deepEqual(all.map((x: { id: number }) => x.id), [f1.id, f2.id]);
  assert.equal((await json(['queue'])).flags.length, 2);
  const d = await json(['dismiss-flag', String(f1.id), '--reason', 'The version holds only public facts']);
  assert.deepEqual([d.id, d.state, d.decision.reason], [f1.id, 'dismissed', 'The version holds only public facts']);

  const r = await json(['redact', '--flag', String(f2.id), '--reason', 'Not the law it says']);
  assert.deepEqual(Object.keys(r).sort(), ['flags', 'id', 'kind', 'note', 'reason', 'target', 'thing', 'values']);
  assert.deepEqual([r.thing, r.flags, r.note], [pdfSha, [f2.id], 'Redacted by Arbitration: Not the law it says']);
  const get = await mosaic(['file', 'get', pdfSha, '-o', join(home, 'got.pdf'), '--json']);
  assert.equal(get.code, 1);
  assert.deepEqual(JSON.parse(get.stderr), { error: 'Redacted by Arbitration: Not the law it says', status: 451 });
  assert.equal((await json(['file', 'info', pdfSha])).redacted.note, 'Redacted by Arbitration: Not the law it says');
  assert.equal((await json(['redactions']))[0].thing, pdfSha);
  const u = await json(['unredact', pdfSha, '--reason', 'It is the law after all']);
  assert.deepEqual([u.undoes, u.thing], [r.id, pdfSha]);
  const saved = await json(['file', 'get', pdfSha, '-o', join(home, 'got.pdf')]);
  assert.equal(saved.saved, join(home, 'got.pdf'));
  assert.ok(readFileSync(join(home, 'got.pdf')).equals(PDF));

  // A redacted value reads as its note in the command line too.
  const base = (await json(['show', lawId])).version;
  const num = (await open(t.db, { person: vee.id, name: vee.name }, { message: 'Who wrote it', changes: [{ op: 'put', record: lawId, base, fields: { summary: SECRET } }] }, fast)).num;
  await json(['merge', String(num)]);
  const latest = (await json(['show', lawId])).version;
  await json(['redact', `${lawId}@${latest}`, '--columns', 'summary', '--reason', 'A private person’s home address']);
  const show = await mosaic(['show', lawId]);
  assert.match(show.stdout, /summary +\(Redacted by Arbitration: A private person’s home address\)/);
  for (const args of [['show', lawId], ['history', lawId], ['rows', 'laws'], ['search', 'Hopper'], ['proposal', String(num)], ['diff', String(num)], ['log']]) {
    const x = await mosaic([...args, '--json']);
    assert.equal(x.code, 0, `${args.join(' ')}: ${x.stderr}`);
    assert.doesNotMatch(x.stdout, /Quiet Street/, args.join(' '));
  }
});

test('mosaic watch --json prints one line per event as it happens, and the agent’s log is public, read only, and hides what is redacted', async () => {
  // The feed: start after now, then act, and the events come.
  const start = (await api(null, 'feed?limit=1')).out.last;
  const lines: string[] = [];
  const w = spawn(process.execPath, ['cli/mosaic.mjs', 'watch', '--json', '--after', String(start)], { env: env(adminKey) });
  let buf = '';
  w.stdout.on('data', (c) => { buf += c; const parts = buf.split('\n'); buf = parts.pop()!; lines.push(...parts.filter(Boolean)); });
  try {
    // Someone with no proposal in the last minute, so the API takes this one at once.
    const zed = await signup(t.db, { username: 'zed', name: 'Zed Example', password: 'correct horse' });
    await vouch(t.db, adminAcct, zed.id);
    const p = await api((await newKey(t.db, zed.id, 'test')).key, 'proposals', { message: 'Watch me', changes: [{ op: 'put', record: lawId, fields: { year: 2026 } }] });
    assert.equal(p.status, 200, JSON.stringify(p.out));
    await api(adminKey, `proposal/${p.out.num}/comment`, { body: 'Looking' });
    await api(veeKey, 'flags', { thing: `#${p.out.num}`, reason: 'Watch the flag' });
    for (let i = 0; i < 100 && lines.length < 3; i++) await new Promise((r) => setTimeout(r, 100));
    const events = lines.map((l) => JSON.parse(l));
    assert.deepEqual(events.map((e) => e.kind), ['proposal', 'comment', 'flag']);
    assert.deepEqual([events[0].proposal, events[1].proposal, events[1].by.name, events[2].thing], [p.out.num, p.out.num, 'Arbitration', `#${p.out.num}`]);
    assert.ok(events.every((e) => Number.isSafeInteger(e.id) && e.id > start));
  } finally { w.kill('SIGINT'); }

  // The log: only the admin account writes it.
  const entries = [
    { time: new Date().toISOString(), kind: 'system', text: 'Run started', run: 'r1', cost_usd: 0 },
    { kind: 'tool_call', tool: 'Bash', input: { command: 'mosaic proposal 1 --json' }, item: '#1', run: 'r1' },
    { kind: 'tool_result', tool: 'Bash', output: 'x'.repeat(PART_MAX + 500), item: '#1', run: 'r1' },
    { kind: 'thinking', text: `The summary names ${SECRET}.`, item: '#1', run: 'r1' },
    { kind: 'decision', text: 'Merge: it matches the Official Journal.', item: 1, run: 'r1', cost: 0.42 },
  ];
  assert.equal((await api(veeKey, 'arbitration/log', { entries })).status, 403);
  assert.equal((await api(null, 'arbitration/log', { entries })).status, 401);
  assert.match((await api(adminKey, 'arbitration/log', { entries: [{ kind: 'chat', text: 'x' }] })).out.error, /entry 1: kind is one of/);
  assert.match((await api(adminKey, 'arbitration/log', { entries: [{ kind: 'tool_call', input: 'x' }] })).out.error, /names its tool/);
  assert.match((await api(adminKey, 'arbitration/log', { entries: [{ kind: 'text', text: 'x', item: 'banana' }] })).out.error, /item is a proposal/);
  const added = await json(['agent-log', 'append'], { input: entries.map((e) => JSON.stringify(e)).join('\n') });
  assert.equal(added.ids.length, 5);
  assert.equal(added.truncated, 1);
  // The database holds the rule too, and nothing changes an entry.
  await assert.rejects(t.db.query("INSERT INTO arb.log (time, person, kind, text) VALUES (now(), $1, 'text', 'not mine')", [vee.id]), /only an admin account/);
  await assert.rejects(t.admin.query("UPDATE arb.log SET text = 'changed'"), /append-only/);

  // Anyone reads it, signed in or not; the item it is about comes with it.
  const log = (await api(null, 'arbitration/log')).out;
  assert.deepEqual(log.entries.map((e: { kind: string }) => e.kind), ['system', 'tool_call', 'tool_result', 'thinking', 'decision']);
  assert.deepEqual(Object.keys(log).sort(), ['entries', 'first', 'items', 'last', 'more']);
  assert.deepEqual(Object.keys(log.entries[1]).sort(), ['at', 'cost_usd', 'id', 'input', 'item', 'kind', 'output', 'run', 'text', 'time', 'tool', 'truncated']);
  assert.equal(JSON.parse(log.entries[1].input).command, 'mosaic proposal 1 --json');
  assert.match(log.entries[2].output, /\n… \[cut: 500 more characters\]$/);
  assert.equal(log.entries[2].truncated, true);
  assert.deepEqual([log.entries[4].item, log.entries[4].cost_usd], ['#1', 0.42]);
  assert.deepEqual([log.items['#1'].kind, log.items['#1'].title, log.items['#1'].state], ['proposal', 'Start laws', 'merged']);
  // The value it quotes was redacted in the test before, so it reads as [redacted] here too.
  assert.equal(log.entries[3].text, 'The summary names [redacted].');
  // Paging: one item, after an id, before an id.
  assert.equal((await api(null, 'arbitration/log?item=%231')).out.entries.length, 4);
  assert.deepEqual((await api(null, `arbitration/log?after=${log.entries[3].id}`)).out.entries.map((e: { kind: string }) => e.kind), ['decision']);
  const back = (await api(null, `arbitration/log?before=${log.entries[2].id}&limit=1`)).out;
  assert.deepEqual([back.entries.map((e: { kind: string }) => e.kind), back.more], [['tool_call'], true]);
  assert.deepEqual((await json(['agent-log', '--item', '#1'], { key: null })).entries.length, 4);
  assert.deepEqual((await api(null, 'arbitration/items')).out.map((x: { item: string; entries: number }) => [x.item, x.entries]), [['#1', 4]]);

  // A redaction hides what the log quotes, and an entry about a redacted proposal shows only the note.
  const num = (await api(null, 'proposals')).out.find((x: { title: string }) => x.title === 'Who wrote it').num;
  await json(['agent-log', 'append'], { input: JSON.stringify({ kind: 'text', text: `Read #${num}: it says ${SECRET}`, item: `#${num}` }) });
  let now = JSON.stringify((await api(null, 'arbitration/log')).out);
  assert.doesNotMatch(now, /Quiet Street/, 'the hidden value is taken out wherever it is quoted');
  assert.match(now, /The summary names \[redacted\]\./);
  await json(['redact', `#${num}`, '--reason', 'It names a private person']);
  const mine = (await api(null, `arbitration/log?item=%23${num}`)).out;
  assert.deepEqual([mine.entries[0].text, mine.entries[0].redacted.note, mine.items[`#${num}`].title], ['Redacted by Arbitration: It names a private person', 'Redacted by Arbitration: It names a private person', 'Redacted by Arbitration: It names a private person']);
  now = JSON.stringify((await api(null, 'arbitration/log')).out);
  assert.doesNotMatch(now, /Quiet Street|Who wrote it/);

  // The days it has entries on, for the page's calendar, counted in the reader's time zone, and one day's entries.
  // 03:30 UTC two days ago is still the day before in New York.
  const old = new Date(Date.now() - 2 * 86400_000);
  old.setUTCHours(3, 30, 0, 0);
  const oldUtc = old.toISOString().slice(0, 10);
  const oldNy = new Date(old.getTime() - 5 * 3600_000).toISOString().slice(0, 10);
  assert.equal((await api(adminKey, 'arbitration/log', { entries: [{ time: old.toISOString(), kind: 'text', text: 'An old step', run: 'r0', cost_usd: 0.25 }] })).status, 200);
  const utc = (await api(null, 'arbitration/days?tz=UTC')).out as { day: string; entries: number }[];
  const ny = (await api(null, 'arbitration/days?tz=America/New_York')).out as { day: string; entries: number }[];
  assert.deepEqual([utc.at(-1)!.day, utc.at(-1)!.entries], [oldUtc, 1]);
  assert.deepEqual([ny.at(-1)!.day, ny.at(-1)!.entries], [oldNy, 1]);
  assert.deepEqual(utc.map((d) => d.day), [...utc.map((d) => d.day)].sort().reverse(), 'newest day first');
  assert.deepEqual((await api(null, `arbitration/log?day=${oldNy}&tz=America/New_York`)).out.entries.map((e: { text: string }) => e.text), ['An old step']);
  assert.equal((await api(null, `arbitration/log?day=${oldNy}`)).out.entries.length, 0, 'UTC when no time zone is given');
  assert.equal((await api(null, `arbitration/log?day=${utc[0]!.day}&tz=UTC`)).out.entries.length, utc[0]!.entries);
  assert.match((await api(null, 'arbitration/log?day=2026-02-30')).out.error, /day is a date like/);
  assert.match((await api(null, 'arbitration/days?tz=Nowhere/City')).out.error, /tz is a time zone/);
  assert.match((await api(null, 'arbitration/days?tz=%2B05:00')).out.error, /tz is a time zone/, 'offsets are refused: Postgres reads them backwards');

  // Each day's summary: what Arbitration did, and what it cost. A turn that reports usage gives tokens in four parts
  // and its own cost; a day with none says tokens weren't recorded (null) and takes its cost from the running totals.
  const day0 = utc.find((d) => d.day === oldUtc) as unknown as { tokens: unknown; cost_usd: number };
  assert.deepEqual([day0.tokens, day0.cost_usd], [null, 0.25]);
  const usage = { input: 1200, cache_write: 3000, cache_read: 45000, output: 800, cost_usd: 0.0731 };
  const turn = await api(adminKey, 'arbitration/log', { entries: [
    { kind: 'system', text: 'Turn done', run: 'r2', usage },
    { kind: 'system', text: 'Turn done', run: 'r2', usage: { input: 10, output: 5, cost_usd: 0.002 } },
  ] });
  assert.equal(turn.status, 200, JSON.stringify(turn.out));
  const now2 = (await api(null, 'arbitration/log?limit=2')).out.entries;
  assert.deepEqual(now2[0].usage, usage, 'usage is kept as sent');
  const today = ((await api(null, 'arbitration/days?tz=UTC')).out as { day: string; tokens: Record<string, number>; cost_usd: number; did: { reviewed: number; commented: number } }[])[0]!;
  assert.deepEqual(today.tokens, { input: 1210, cache_write: 3000, cache_read: 45000, output: 805, total: 50015 });
  assert.equal(today.cost_usd, Math.round((0.0751 + 0.42) * 1e6) / 1e6, 'usage costs, plus the running total of a run that never reported usage');
  assert.deepEqual(Object.keys(today.did).sort(), ['commented', 'fixed', 'flags', 'merged', 'rejected', 'reviewed']);
  assert.ok(today.did.reviewed >= 1 && today.did.commented >= 1, JSON.stringify(today.did));
  assert.match((await api(adminKey, 'arbitration/log', { entries: [{ kind: 'system', text: 'x', usage: { input: -1 } }] })).out.error, /entry 1: usage\.input is a count of tokens/);
  assert.match((await api(adminKey, 'arbitration/log', { entries: [{ kind: 'system', text: 'x', usage: 'lots' }] })).out.error, /entry 1: usage is/);

  // The page is served from its build, or says plainly that it isn't built; nothing on the server takes words for the agent.
  const page = await fetch(`${srv.base}/`);
  if (page.status === 200) assert.match(await page.text(), /<div id="root"><\/div>/);
  else assert.deepEqual([page.status, await page.text()], [503, 'The page is not built: run npm run web']);
  for (const path of ['arbitration/message', 'arbitration/steer', 'arbitration/log/1']) assert.equal((await api(adminKey, path, { text: 'hello' })).status, 404, path);
});
