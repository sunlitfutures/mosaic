// Edit proposals: the only way into the canon (README.md, "Edit proposals").
//
// Anyone signed in proposes a set of changes with a message that says what, why and where it comes from. Every
// proposal is kept, even one whose checks fail. Checks run on the end result: table changes apply first, then
// rows, so the order changes are listed in never matters, and one change can make another valid. A change to a
// row names the version it was read at; if that row moved on since, the change carries forward when none of the
// columns it sets were changed, and is out of date otherwise.
//
// A suggested revision is a proposal stacked on another one: the whole set of changes as the suggester would have
// it. The proposal's author or the admin account accepts it, and it becomes that proposal's next revision. Only
// the admin account merges, only a proposal that is not stacked on another, only while its checks pass, and the
// whole proposal lands as one commit or nothing does. Every action is one transaction under the canon's lock.
import type pg from 'pg';
import { canon, sha } from './canon.ts';
import { MosaicError, bad } from './errors.ts';
import { applyOps, finish, MAX_OPS, tx, Work, write, type Author, type Problem, type Written } from './record.ts';
import { findField, typeParts, type TypeSpec } from './schema.ts';
import { info as fileInfo } from './files.ts';
import { hiddenAt, hiddenComments, hiddenProposals, hiddenValues, maskOps, note, redactedOut, redactionOf, scrubber, type Hidden } from './redact.ts';
import { stampCommit } from './stamps.ts';
import * as personStamps from './person-stamps.ts';

export type Actor = Author & { admin?: boolean };

/** MOSAIC_DIRECT_MERGE=1: every proposal merges as soon as its checks pass, as its author's own commit, with no review and no suggestions. */
const DIRECT_MERGE = process.env.MOSAIC_DIRECT_MERGE === '1';
const AUTO_NOTE = 'Merged automatically: its checks passed, and every proposal goes in at once for now.';

/** Who merges under direct merging: the admin account, as the database requires; the commit stays the author's. */
async function autoMerger(c: Q): Promise<Actor> {
  const r = (await c.query<{ id: string; name: string }>('SELECT id, name FROM acct.accounts WHERE admin ORDER BY id LIMIT 1')).rows[0];
  if (!r) throw new MosaicError(500, 'direct merging needs an admin account');
  return { person: r.id, name: r.name, admin: true };
}
export type { Problem };
export type State = 'open' | 'merged' | 'accepted' | 'rejected' | 'withdrawn' | 'declined' | 'closed';
type Op = Record<string, unknown>;
type Q = pg.Pool | pg.PoolClient;

const SCHEMA_OPS = new Set(['type_add', 'type_edit', 'field_add', 'field_edit', 'field_remove', 'field_restore', 'type_remove', 'type_restore']);
/** How long a new proposal waits after the account's last one, for now (the baseline level). */
export const PROPOSAL_GAP_MS = 60_000;

function checkActor(a: Actor) {
  if (!a || typeof a.person !== 'string' || !a.person || typeof a.name !== 'string' || !a.name.trim()) throw new MosaicError(401, 'sign in first');
}

function checkMessage(m: unknown): string {
  if (typeof m !== 'string' || !m.trim()) throw bad('say what this changes and why, and where it comes from (links)');
  if (m.length > 4000) throw bad('a message is at most 4000 characters');
  return m;
}

function parseChanges(raw: unknown): Op[] {
  if (!Array.isArray(raw) || !raw.length) throw bad('changes is a list of at least one change');
  if (raw.length > MAX_OPS) throw bad(`at most ${MAX_OPS} changes in one proposal; split it`);
  for (const [i, x] of raw.entries()) if (!x || typeof x !== 'object' || Array.isArray(x)) throw bad(`change ${i + 1}: a change is an object with "op"`);
  return raw as Op[];
}

async function head(c: Q): Promise<number> {
  return Number((await c.query<{ s: string | null }>('SELECT max(seq) AS s FROM ds.commits')).rows[0]!.s ?? 0);
}

async function specOf(c: Q, type: string): Promise<TypeSpec> {
  const r = await c.query<{ spec: string }>('SELECT spec FROM ds.type_versions WHERE type = $1 ORDER BY version DESC LIMIT 1', [type]);
  return JSON.parse(r.rows[0]!.spec) as TypeSpec;
}

/**
 * Bring changes to rows read at an older version up to date. A put whose columns were not changed since carries
 * forward; one whose columns were, or a delete or restore of a row that moved on, is out of date.
 */
async function rebase(c: Q, ops: Op[]): Promise<{ ops: Op[]; problems: Problem[] }> {
  const out: Op[] = [];
  const problems: Problem[] = [];
  let types: { type: string; version: number; spec: TypeSpec }[] | null = null;
  for (const [i, op] of ops.entries()) {
    if (SCHEMA_OPS.has(String(op.op)) && op.op !== 'type_add' && op.op !== 'field_add' && Number.isSafeInteger(op.base)) {
      types ??= (await c.query<{ type: string; version: number; spec: string }>('SELECT DISTINCT ON (type) type, version, spec FROM ds.type_versions ORDER BY type, version DESC')).rows
        .map((x) => ({ type: x.type, version: x.version, spec: JSON.parse(x.spec) as TypeSpec }));
      const key = String(op.type);
      const t = types.find((x) => x.type === key) ?? types.find((x) => x.spec.name === key) ?? types.find((x) => x.spec.aliases.includes(key));
      const base = op.base as number;
      if (!t || t.version <= base) { out.push(op); continue; }
      const was = (await c.query<{ spec: string }>('SELECT spec FROM ds.type_versions WHERE type = $1 AND version = $2', [t.type, base])).rows[0];
      if (!was) { out.push(op); continue; }
      const a = typeParts(JSON.parse(was.spec) as TypeSpec, op);
      const b = typeParts(t.spec, op);
      const clash = Object.keys(a).filter((k) => a[k] !== b[k]).map((k) => k.split('.').pop()!);
      if (clash.length) {
        const col = op.op === 'field_edit' ? ` column ${String(op.field)}` : '';
        problems.push({ status: 409, change: i, message: `change ${i + 1}: out of date: the ${[...new Set(clash)].join(', ')} of table ${t.spec.name}${col} changed since version ${base} (it is at version ${t.version} now). Edit the proposal to build on it.` });
      }
      out.push({ ...op, base: t.version });
      continue;
    }
    const id = op.record;
    if (typeof id !== 'string' || id.startsWith('$') || !Number.isSafeInteger(op.base)) { out.push(op); continue; }
    const base = op.base as number;
    const latest = (await c.query<{ version: number; type: string; op: string; fields_text: string }>(
      'SELECT version, type, op, fields_text FROM ds.versions WHERE record = $1 ORDER BY version DESC LIMIT 1', [id])).rows[0];
    if (!latest || latest.version <= base) { out.push(op); continue; }
    const was = (await c.query<{ fields_text: string }>('SELECT fields_text FROM ds.versions WHERE record = $1 AND version = $2', [id, base])).rows[0];
    if (!was) { out.push(op); continue; }
    const spec = await specOf(c, latest.type);
    const where = `change ${i + 1}`;
    if (op.op !== 'put' || latest.op !== 'put' || !op.fields || typeof op.fields !== 'object') {
      problems.push({ status: 409, change: i, message: `${where}: out of date: ${id} changed since version ${base} (it is at version ${latest.version} now). Edit the proposal to build on it.` });
      out.push({ ...op, base: latest.version });
      continue;
    }
    const a = JSON.parse(was.fields_text) as Record<string, string>;
    const b = JSON.parse(latest.fields_text) as Record<string, string>;
    const name = await rowTitle(c, spec, b, id);
    const clash: string[] = [];
    for (const name of Object.keys(op.fields as Op)) {
      const f = findField(spec, name);
      if (f && a[f.id] !== b[f.id]) clash.push(f.name);
    }
    if (clash.length) {
      problems.push({ status: 409, change: i, message: `${where}: out of date: ${clash.join(', ')} of ${name} changed since version ${base} (it is at version ${latest.version} now). Edit the proposal to build on it.` });
    }
    out.push({ ...op, base: latest.version });
  }
  return { ops: out, problems };
}

/** A row's first text value, to name it in messages people read. */
async function rowTitle(c: Q, spec: TypeSpec, fields: Record<string, string>, id: string): Promise<string> {
  const f = spec.fields.find((x) => x.datatype === 'text' && fields[x.id]);
  if (!f) return id;
  const r = await c.query<{ text: string }>('SELECT text FROM ds.blobs WHERE hash = $1', [fields[f.id]]);
  const v = r.rows[0] ? JSON.parse(r.rows[0].text) : null;
  return typeof v === 'string' ? v.slice(0, 80) : id;
}

/** Table changes first, then rows, each keeping its place in the list for messages. */
function ordered(ops: Op[]): { ops: Op[]; numbers: number[] } {
  const idx = ops.map((_, i) => i).sort((x, y) => (SCHEMA_OPS.has(String(ops[x]!.op)) ? 0 : 1) - (SCHEMA_OPS.has(String(ops[y]!.op)) ? 0 : 1) || x - y);
  return { ops: idx.map((i) => ops[i]!), numbers: idx };
}

/** Apply changes to the canon as it stands, in a scratch state. Throws the first problem, or with collect, gathers them all. */
async function applyAll(c: pg.PoolClient, ops: Op[], collect = false): Promise<{ w: Work; problems: Problem[] }> {
  const o = ordered(ops);
  const w = new Work(c);
  if (collect) w.problems = [];
  await w.load();
  await applyOps(w, o.ops, o.numbers);
  await finish(w);
  const problems = w.problems ?? [];
  if (!problems.length && ![...w.recs.values()].some((r) => r.touched) && !w.touchedTypes.size) throw new MosaicError(409, 'these changes change nothing in Mosaic as it stands');
  return { w, problems };
}

/** Run a revision's checks against the canon now. Nothing is written. */
async function evaluate(c: pg.PoolClient, changes: string): Promise<{ ok: boolean; problems: Problem[]; ops: Op[] }> {
  let ops: Op[];
  try { ops = parseChanges(JSON.parse(changes)); } catch (e) { return { ok: false, problems: [{ status: 400, message: (e as Error).message }], ops: [] }; }
  const r = await rebase(c, ops);
  const problems = [...r.problems];
  await c.query('SAVEPOINT checks');
  try {
    for (const p of (await applyAll(c, r.ops, true)).problems) if (!problems.some((x) => x.message === p.message)) problems.push(p);
  } catch (e) {
    if (!(e instanceof MosaicError)) { await c.query('ROLLBACK TO SAVEPOINT checks'); throw e; }
    if (!problems.some((p) => p.message === e.message)) problems.push({ status: e.status, message: e.message });
  }
  await c.query('ROLLBACK TO SAVEPOINT checks');
  return { ok: problems.length === 0, problems, ops: r.ops };
}

async function recordChecks(c: pg.PoolClient, num: number, rev: number, changes: string) {
  const e = await evaluate(c, changes);
  await c.query('INSERT INTO ds.check_runs (proposal, rev, canon_seq, ok, problems) VALUES ($1, $2, $3, $4, $5)',
    [num, rev, await head(c), e.ok, JSON.stringify(e.problems)]);
  return e;
}

type PRow = { num: number; person: string; name: string; parent: number | null; parent_rev: number | null; state: State };
type RevRow = { rev: number; person: string; name: string; message: string; changes: string; credit: string; parent_rev: number | null };

async function proposalRow(c: Q, num: unknown): Promise<PRow> {
  if (!Number.isSafeInteger(num)) throw bad('a proposal is a number');
  const r = await c.query<PRow>(
    `SELECT p.num::int AS num, p.person, p.name, p.parent::int AS parent, p.parent_rev, COALESCE(o.kind, 'open') AS state
       FROM ds.proposals p LEFT JOIN ds.outcomes o ON o.proposal = p.num WHERE p.num = $1`, [num]);
  if (!r.rows[0]) throw new MosaicError(404, `no proposal #${String(num)}`);
  return r.rows[0];
}

async function latestRev(c: Q, num: number): Promise<RevRow> {
  return (await c.query<RevRow>('SELECT rev, person, name, message, changes, credit, parent_rev FROM ds.revisions WHERE proposal = $1 ORDER BY rev DESC LIMIT 1', [num])).rows[0]!;
}

/** The revision of its parent a suggestion's newest revision was built on (editing a suggestion moves it up). */
function builtOn(p: PRow, latest: RevRow): number | null {
  return latest.parent_rev ?? p.parent_rev;
}

/**
 * Close what is stacked on a proposal that just closed: its open suggestions, and theirs, can no longer go
 * anywhere. Each keeps the reason, and stays readable like everything else.
 */
async function closeStack(c: pg.PoolClient, num: number, a: Actor, why: string) {
  const kids = await c.query<{ num: number }>(
    'SELECT p.num::int AS num FROM ds.proposals p WHERE p.parent = $1 AND NOT EXISTS (SELECT 1 FROM ds.outcomes o WHERE o.proposal = p.num) ORDER BY p.num', [num]);
  for (const k of kids.rows) {
    const r = await latestRev(c, k.num);
    await c.query("INSERT INTO ds.outcomes (proposal, rev, kind, person, name, reason) VALUES ($1, $2, 'closed', $3, $4, $5)", [k.num, r.rev, a.person, a.name, why]);
    await closeStack(c, k.num, a, `#${k.num}, which this suggested changes to, was closed`);
  }
}

function mustBeOpen(p: PRow, what: string) {
  if (p.state !== 'open') throw new MosaicError(409, `#${p.num} is ${p.state}; it can't be ${what}`);
}

/** A redacted proposal can still be rejected, withdrawn, declined or commented on, but nothing built from what it hides. */
async function mustNotBeRedacted(c: Q, num: number, what: string) {
  const i = await redactionOf(c, 'proposal', String(num));
  if (i) throw new MosaicError(409, `#${num} is redacted (${note(i)}), so it can't be ${what}; the admin account can undo the redaction first`);
}

/**
 * SQL: whether an admin account (Arbitration) has acted on proposal p's newest revision r: it wrote that revision
 * (an accepted suggestion of its own), commented while it was the newest, or stacked a suggestion on it.
 */
const ACTED = `(EXISTS (SELECT 1 FROM acct.accounts a WHERE a.id = r.person AND a.admin)
  OR EXISTS (SELECT 1 FROM ds.comments m JOIN acct.accounts a ON a.id = m.person AND a.admin WHERE m.proposal = p.num AND m.rev = r.rev)
  OR EXISTS (SELECT 1 FROM ds.proposals s JOIN acct.accounts a ON a.id = s.person AND a.admin
              WHERE s.parent = p.num AND COALESCE((SELECT sr.parent_rev FROM ds.revisions sr WHERE sr.proposal = s.num ORDER BY sr.rev DESC LIMIT 1), s.parent_rev) = r.rev))`;

/** Check problems with any words a redaction hides taken out (they can quote a row's values). */
async function scrubbed(c: Q, problems: Problem[]): Promise<Problem[]> {
  const clean = await scrubber(c);
  return problems.map((x) => ({ ...x, message: clean(x.message) }));
}

// ---- credit -------------------------------------------------------------------------------------------------

/** Which earlier change a change continues: the same row, the same new-row key, or the same table change. */
function identities(ops: Op[]): string[] {
  const nth = new Map<string, number>();
  return ops.map((op) => {
    if (typeof op.record === 'string') return `${String(op.op)}:${op.record}`;
    if (typeof op.key === 'string') return `${String(op.op)}:$${op.key}`;
    if (op.op === 'put') {
      // A new row with no key: the n-th new row of its table.
      const k = `put:new:${String(op.type)}`;
      const n = (nth.get(k) ?? 0) + 1;
      nth.set(k, n);
      return `${k}:${n}`;
    }
    return canon(op);
  });
}

/**
 * Who wrote each part of a set of changes, given the set it was built on: a change or a column value that stayed
 * the same keeps its earlier author; anything new or different is the new author's.
 */
export function creditFor(ops: Op[], person: string, before?: { ops: Op[]; credit: Record<string, string> }): Record<string, string> {
  const out: Record<string, string> = {};
  const prev = new Map<string, number>();
  if (before) identities(before.ops).forEach((k, j) => prev.set(k, j));
  const mine = identities(ops);
  for (const [i, op] of ops.entries()) {
    const j = prev.get(mine[i]!);
    const old = j === undefined ? undefined : before!.ops[j]!;
    const oldBy = j === undefined ? undefined : before!.credit[String(j)];
    // The change as a whole is the new author's if they changed anything in it; each value keeps its own author.
    out[String(i)] = old && oldBy && canon(old) === canon(op) ? oldBy : person;
    if (op.fields && typeof op.fields === 'object') {
      for (const [col, v] of Object.entries(op.fields as Op)) {
        const was = old?.fields && typeof old.fields === 'object' ? (old.fields as Op)[col] : undefined;
        const wasBy = j === undefined ? undefined : before!.credit[`${j}.${col}`] ?? oldBy;
        out[`${i}.${col}`] = was !== undefined && canon(was) === canon(v) && wasBy ? wasBy : person;
      }
    }
  }
  return out;
}

/** Credit against several earlier sets, first match wins: what is the same as in any of them keeps that author. */
function creditFromAll(ops: Op[], person: string, befores: { ops: Op[]; credit: Record<string, string> }[]): Record<string, string> {
  if (!befores.length) return creditFor(ops, person);
  const each = befores.map((b) => creditFor(ops, '\u0000', b));
  const out: Record<string, string> = {};
  for (const k of Object.keys(each[0]!)) out[k] = each.map((x) => x[k]).find((v) => v && v !== '\u0000') ?? person;
  return out;
}

// ---- actions ------------------------------------------------------------------------------------------------

/** Open a proposal, or a suggested revision of one (parent). Kept even when its checks fail, except under direct merging, which refuses it. */
export async function open(p: pg.Pool, a: Actor, input: { message?: unknown; changes?: unknown; parent?: unknown; stamp?: unknown }, opts: { noWait?: boolean } = {}) {
  checkActor(a);
  const message = checkMessage(input.message);
  const ops = parseChanges(input.changes);
  const stamp = personStamps.stampOf(input.stamp);
  return tx(p, async (c) => {
    if (!a.admin && !opts.noWait) {
      const last = (await c.query<{ at: Date }>('SELECT max(at) AS at FROM ds.proposals WHERE person = $1', [a.person])).rows[0]?.at;
      if (last && Date.now() - last.getTime() < PROPOSAL_GAP_MS) {
        const s = Math.ceil((PROPOSAL_GAP_MS - (Date.now() - last.getTime())) / 1000);
        throw new MosaicError(429, `one proposal a minute for now; try again in ${s} seconds`);
      }
    }
    let parent: PRow | null = null;
    let before: { ops: Op[]; credit: Record<string, string> } | undefined;
    let parentRev: number | null = null;
    if (input.parent !== undefined && input.parent !== null) {
      if (DIRECT_MERGE) throw new MosaicError(409, 'suggestions are off for now: every proposal goes into Mosaic as soon as its checks pass, so propose your change on its own');
      parent = await proposalRow(c, input.parent);
      mustBeOpen(parent, 'revised');
      await mustNotBeRedacted(c, parent.num, 'suggested on');
      const pr = await latestRev(c, parent.num);
      parentRev = pr.rev;
      before = { ops: JSON.parse(pr.changes) as Op[], credit: JSON.parse(pr.credit) as Record<string, string> };
    }
    const num = Number((await c.query<{ n: string | null }>('SELECT max(num) AS n FROM ds.proposals')).rows[0]!.n ?? 0) + 1;
    const changes = canon(ops);
    await c.query('INSERT INTO ds.proposals (num, person, name, parent, parent_rev) VALUES ($1, $2, $3, $4, $5)', [num, a.person, a.name, parent?.num ?? null, parentRev]);
    await c.query('INSERT INTO ds.revisions (proposal, rev, person, name, message, changes, base_seq, credit, parent_rev) VALUES ($1, 1, $2, $3, $4, $5, $6, $7, $8)',
      [num, a.person, a.name, message, changes, await head(c), JSON.stringify(creditFor(ops, a.person, before)), parentRev]);
    // The author's own stamp (src/person-stamps.ts), checked against what was just stored: a mismatch undoes it all.
    if (stamp) await personStamps.keep(c, a, stamp, num, 1, { kind: 'revision', on: parent?.num ?? null, changes, message });
    const e = await recordChecks(c, num, 1, changes);
    // Direct merging: a proposal whose checks pass goes into Mosaic at once, as its author's own commit.
    if (DIRECT_MERGE && e.ok && !parent) {
      const merged = await mergeIn(c, await autoMerger(c), await proposalRow(c, num), AUTO_NOTE);
      return { num, checks: { ok: true, problems: [] }, merged: { commit: merged.commit.seq } };
    }
    // Direct merging keeps nothing that fails: the edit is refused with its problems and the transaction undoes it.
    if (DIRECT_MERGE && !e.ok && !parent) {
      const problems = await scrubbed(c, e.problems);
      throw new MosaicError(400, `not saved: ${problems.map((x: any) => x.message).join('; ')}`, { checks: { ok: false, problems } });
    }
    return { num, checks: { ok: e.ok, problems: await scrubbed(c, e.problems) } };
  });
}

/** Merge a proposal into the canon: the admin account only, never while its checks fail, all of it or nothing. */
export async function merge(p: pg.Pool, a: Actor, num: unknown, opts: { message?: unknown; stamp?: unknown } = {}): Promise<{ num: number; commit: Written; message: string | null }> {
  checkActor(a);
  const stamp = personStamps.stampOf(opts.stamp);
  if (!a.admin) throw new MosaicError(403, 'only the admin account merges');
  // The merger's own note, kept with the merge like a rejection's reason. The commit keeps the proposal's message.
  let why: string | null = null;
  if (opts.message !== undefined && opts.message !== null && opts.message !== '') {
    if (typeof opts.message !== 'string' || opts.message.trim().length < 3) throw bad('a merge message is at least 3 characters');
    if (opts.message.length > 4000) throw bad('a merge message is at most 4000 characters');
    why = opts.message.trim();
  }
  return tx(p, async (c) => {
    const pr = await proposalRow(c, num);
    return mergeIn(c, a, pr, why, stamp);
  });
}

/** The merge itself, inside a transaction: by the admin account, or straight from open() while direct merging is on. */
async function mergeIn(c: pg.PoolClient, a: Actor, pr: PRow, why: string | null, stamp?: ReturnType<typeof personStamps.stampOf>): Promise<{ num: number; commit: Written; message: string | null }> {
  {
    mustBeOpen(pr, 'merged');
    if (pr.parent !== null) throw new MosaicError(409, `#${pr.num} is a suggestion for #${pr.parent}; it goes into that proposal, not straight into Mosaic`);
    await mustNotBeRedacted(c, pr.num, 'merged');
    const rev = await latestRev(c, pr.num);
    // The merger's stamp names this revision and its changes; it is kept with the merge, or nothing happens.
    if (stamp) await personStamps.keep(c, a, stamp, pr.num, rev.rev, { kind: 'merge', proposal: pr.num, rev: rev.rev, changes: rev.changes });
    const e = await evaluate(c, rev.changes);
    if (!e.ok) {
      await c.query('INSERT INTO ds.check_runs (proposal, rev, canon_seq, ok, problems) VALUES ($1, $2, $3, false, $4)', [pr.num, rev.rev, await head(c), JSON.stringify(e.problems)]);
      throw new MosaicError(409, `checks are failing, so #${pr.num} can't merge: ${e.problems[0]!.message}`, { problems: e.problems });
    }
    // The passing check this merge rests on, against Mosaic just before it: the database requires it.
    await c.query("INSERT INTO ds.check_runs (proposal, rev, canon_seq, ok, problems) VALUES ($1, $2, $3, true, '[]')", [pr.num, rev.rev, await head(c)]);
    const { w } = await applyAll(c, e.ops);
    const credit = JSON.parse(rev.credit) as Record<string, string>;
    const people = [...new Set([pr.person, ...Object.values(credit)])];
    const named = new Map<string, string>([[pr.person, pr.name], [rev.person, rev.name]]);
    if (people.some((x) => !named.has(x))) {
      for (const x of (await c.query<{ person: string; name: string }>('SELECT DISTINCT ON (person) person, name FROM ds.revisions WHERE person = ANY($1) ORDER BY person, at DESC', [people])).rows) named.set(x.person, x.name);
    }
    const authors = people.map((x) => ({ person: x, name: named.get(x) ?? x }));
    const commit = await write(w, { person: pr.person, name: pr.name }, rev.message, { proposal: { num: pr.num, rev: rev.rev }, merged_by: a, authors });
    // Mosaic's stamp on it (src/stamps.ts), in this same transaction: the commit never exists without it.
    await stampCommit(c, commit.seq, commit.hash);
    await c.query("INSERT INTO ds.outcomes (proposal, rev, kind, person, name, commit_seq, reason) VALUES ($1, $2, 'merged', $3, $4, $5, $6)", [pr.num, rev.rev, a.person, a.name, commit.seq, why]);
    await closeStack(c, pr.num, a, `#${pr.num}, which this suggested changes to, was merged into Mosaic. If this still matters, propose it on its own.`);
    // The canon moved: every open proposal's checks run again, in this same transaction.
    const open = await c.query<{ num: number }>('SELECT p.num::int AS num FROM ds.proposals p WHERE NOT EXISTS (SELECT 1 FROM ds.outcomes o WHERE o.proposal = p.num) ORDER BY p.num');
    for (const o of open.rows) { const r = await latestRev(c, o.num); await recordChecks(c, o.num, r.rev, r.changes); }
    return { num: pr.num, commit, message: why };
  }
}

/** Accept a suggestion into the proposal it is stacked on: that proposal's author or the admin account. */
export async function accept(p: pg.Pool, a: Actor, num: unknown): Promise<{ num: number; into: number; rev: number }> {
  checkActor(a);
  return tx(p, async (c) => {
    const s = await proposalRow(c, num);
    if (s.parent === null) throw new MosaicError(409, `#${s.num} is not a suggestion for another proposal`);
    mustBeOpen(s, 'accepted');
    const parent = await proposalRow(c, s.parent);
    mustBeOpen(parent, 'changed');
    if (!a.admin && a.person !== parent.person) throw new MosaicError(403, `only #${parent.num}'s author or the admin account can accept suggestions into it`);
    await mustNotBeRedacted(c, s.num, 'accepted');
    await mustNotBeRedacted(c, parent.num, 'changed');
    const prev = await latestRev(c, parent.num);
    const sr = await latestRev(c, s.num);
    if (prev.rev !== builtOn(s, sr)) throw new MosaicError(409, `#${parent.num} has a newer revision than the one #${s.num} was built on; #${s.num}'s author can bring it up to date by editing it`);
    const rev = prev.rev + 1;
    await c.query('INSERT INTO ds.revisions (proposal, rev, person, name, message, changes, base_seq, credit, from_proposal) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)',
      [parent.num, rev, sr.person, sr.name, sr.message, sr.changes, await head(c), sr.credit, s.num]);
    // The suggester's stamp comes with their changes: it named the parent as what it is on, so it checks there too.
    await personStamps.carry(c, { proposal: s.num, rev: sr.rev }, { proposal: parent.num, rev });
    await c.query("INSERT INTO ds.outcomes (proposal, rev, kind, person, name, into_rev) VALUES ($1, $2, 'accepted', $3, $4, $5)", [s.num, sr.rev, a.person, a.name, rev]);
    await recordChecks(c, parent.num, rev, sr.changes);
    await closeStack(c, s.num, a, `#${s.num}, which this suggested changes to, was accepted into #${parent.num}. Suggest changes to #${parent.num} instead.`);
    return { num: s.num, into: parent.num, rev };
  });
}

export async function reject(p: pg.Pool, a: Actor, num: unknown, reason: unknown) {
  checkActor(a);
  if (!a.admin) throw new MosaicError(403, 'only the admin account rejects');
  if (typeof reason !== 'string' || reason.trim().length < 3) throw bad('say why it is rejected');
  return tx(p, async (c) => {
    const pr = await proposalRow(c, num);
    mustBeOpen(pr, 'rejected');
    const rev = await latestRev(c, pr.num);
    await c.query("INSERT INTO ds.outcomes (proposal, rev, kind, person, name, reason) VALUES ($1, $2, 'rejected', $3, $4, $5)", [pr.num, rev.rev, a.person, a.name, reason.trim()]);
    await closeStack(c, pr.num, a, `#${pr.num}, which this suggested changes to, was rejected.`);
    return { num: pr.num };
  });
}

export async function withdraw(p: pg.Pool, a: Actor, num: unknown) {
  checkActor(a);
  return tx(p, async (c) => {
    const pr = await proposalRow(c, num);
    mustBeOpen(pr, 'withdrawn');
    if (a.person !== pr.person) throw new MosaicError(403, `only #${pr.num}'s author can withdraw it`);
    const rev = await latestRev(c, pr.num);
    await c.query("INSERT INTO ds.outcomes (proposal, rev, kind, person, name) VALUES ($1, $2, 'withdrawn', $3, $4)", [pr.num, rev.rev, a.person, a.name]);
    await closeStack(c, pr.num, a, `#${pr.num}, which this suggested changes to, was withdrawn.`);
    return { num: pr.num };
  });
}

/**
 * Edit your own open proposal or suggestion: a new revision, by its author only. A suggestion is rebuilt on the
 * newest revision of the proposal it stacks on, which is how one that fell out of date is brought back.
 */
export async function revise(p: pg.Pool, a: Actor, num: unknown, input: { message?: unknown; changes?: unknown; stamp?: unknown }) {
  checkActor(a);
  const message = checkMessage(input.message);
  const ops = parseChanges(input.changes);
  const stamp = personStamps.stampOf(input.stamp);
  return tx(p, async (c) => {
    const pr = await proposalRow(c, num);
    mustBeOpen(pr, 'edited');
    if (a.person !== pr.person) throw new MosaicError(403, `only #${pr.num}'s author can edit it; suggest a revision instead`);
    await mustNotBeRedacted(c, pr.num, 'edited');
    const prev = await latestRev(c, pr.num);
    const befores = [{ ops: JSON.parse(prev.changes) as Op[], credit: JSON.parse(prev.credit) as Record<string, string> }];
    let parentRev: number | null = null;
    if (pr.parent !== null) {
      const parent = await proposalRow(c, pr.parent);
      mustBeOpen(parent, 'changed');
      const pp = await latestRev(c, parent.num);
      parentRev = pp.rev;
      befores.unshift({ ops: JSON.parse(pp.changes) as Op[], credit: JSON.parse(pp.credit) as Record<string, string> });
    }
    const changes = canon(ops);
    if (changes === prev.changes && message === prev.message && parentRev === builtOn(pr, prev)) throw new MosaicError(409, 'nothing changed: this is the same as the newest revision');
    const rev = prev.rev + 1;
    await c.query('INSERT INTO ds.revisions (proposal, rev, person, name, message, changes, base_seq, credit, parent_rev) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)',
      [pr.num, rev, a.person, a.name, message, changes, await head(c), JSON.stringify(creditFromAll(ops, a.person, befores)), parentRev]);
    if (stamp) await personStamps.keep(c, a, stamp, pr.num, rev, { kind: 'revision', on: pr.num, changes, message });
    const e = await recordChecks(c, pr.num, rev, changes);
    // Direct merging: a fixed proposal goes in as soon as its checks pass.
    if (DIRECT_MERGE && e.ok && pr.parent === null) {
      const merged = await mergeIn(c, await autoMerger(c), pr, AUTO_NOTE);
      return { num: pr.num, rev, checks: { ok: true, problems: [] }, merged: { commit: merged.commit.seq } };
    }
    return { num: pr.num, rev, checks: { ok: e.ok, problems: await scrubbed(c, e.problems) } };
  });
}

/** Turn down a suggestion: the author of the proposal it stacks on, or the admin account, with a reason. */
export async function decline(p: pg.Pool, a: Actor, num: unknown, reason: unknown) {
  checkActor(a);
  if (typeof reason !== 'string' || reason.trim().length < 3) throw bad('say why it is declined');
  if (reason.length > 4000) throw bad('a reason is at most 4000 characters');
  return tx(p, async (c) => {
    const s = await proposalRow(c, num);
    if (s.parent === null) throw new MosaicError(409, `#${s.num} is not a suggestion; its author can withdraw it, or the admin account can reject it`);
    mustBeOpen(s, 'declined');
    const parent = await proposalRow(c, s.parent);
    if (!a.admin && a.person !== parent.person) throw new MosaicError(403, `only #${parent.num}'s author or the admin account can decline suggestions for it`);
    const rev = await latestRev(c, s.num);
    await c.query("INSERT INTO ds.outcomes (proposal, rev, kind, person, name, reason) VALUES ($1, $2, 'declined', $3, $4, $5)", [s.num, rev.rev, a.person, a.name, reason.trim()]);
    await closeStack(c, s.num, a, `#${s.num}, which this suggested changes to, was declined.`);
    return { num: s.num };
  });
}

export async function comment(p: pg.Pool, a: Actor, num: unknown, input: { body?: unknown; change?: unknown; column?: unknown }) {
  checkActor(a);
  const body = typeof input.body === 'string' ? input.body.trim() : '';
  if (!body || body.length > 4000) throw bad('a comment is 1 to 4000 characters');
  const change = input.change === undefined || input.change === null ? null : Number(input.change);
  if (change !== null && !(Number.isSafeInteger(change) && change >= 0)) throw bad('change is the index of one change');
  const col = typeof input.column === 'string' && input.column ? input.column : null;
  return tx(p, async (c) => {
    const pr = await proposalRow(c, num);
    const recent = Number((await c.query<{ n: string }>("SELECT count(*) AS n FROM ds.comments WHERE person = $1 AND at > now() - interval '1 minute'", [a.person])).rows[0]!.n);
    if (!a.admin && recent >= 10) throw new MosaicError(429, 'ten comments a minute at most; wait a moment');
    const rev = await latestRev(c, pr.num);
    const r = await c.query<{ id: string }>('INSERT INTO ds.comments (proposal, rev, change, col, person, name, body) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id',
      [pr.num, rev.rev, change, col, a.person, a.name, body]);
    return { id: Number(r.rows[0]!.id), num: pr.num, rev: rev.rev };
  });
}

// ---- reading ------------------------------------------------------------------------------------------------

/** A proposal's title: its first sentence, or its first line cut at a word, at most 140 characters. */
const title = (m: string) => {
  const line = (m.split('\n').find((l) => l.trim()) ?? '').trim();
  if (line.length <= 140) return line;
  const sentence = /^.{20,140}?[.!?](?=\s)/.exec(line)?.[0];
  if (sentence) return sentence;
  const cut = line.slice(0, 139);
  return `${cut.slice(0, cut.lastIndexOf(' ') > 80 ? cut.lastIndexOf(' ') : 139).replace(/[\s,;:]+$/, '')}…`;
};

/**
 * Proposals, newest first, with their state, whether their checks pass and how many comments they have. Filters:
 * state, person (an account id) or by (a username), touches (a row id), and table (a table's id, name or old name:
 * proposals whose newest revision adds to it, edits it, or edits, deletes or restores one of its rows). An open one
 * says whether it is waiting for Arbitration (the admin account has not acted on its newest revision yet). A
 * redacted one shows the redaction's note in place of its title.
 */
export async function list(q: Q, opts: { state?: string; person?: string; by?: string; touches?: string; table?: string; limit?: number } = {}) {
  let person = opts.person || null;
  if (opts.by) {
    const u = (await q.query<{ id: string }>('SELECT id FROM acct.accounts WHERE lower(username) = lower($1)', [opts.by.replace(/^@/, '')])).rows[0];
    if (!u) throw new MosaicError(404, `no account @${opts.by.replace(/^@/, '')}`);
    if (person && person !== u.id) return [];
    person = u.id;
  }
  let names: string[] | null = null, type: string | null = null;
  if (opts.table) {
    const specs = (await q.query<{ type: string; spec: string }>('SELECT DISTINCT ON (type) type, spec FROM ds.type_versions ORDER BY type, version DESC')).rows;
    const t = specs.map((x) => ({ id: x.type, spec: JSON.parse(x.spec) as TypeSpec })).find((x) => x.id === opts.table || x.spec.name === opts.table || x.spec.aliases.includes(opts.table!));
    if (!t) throw bad(`no table "${opts.table}"`);
    type = t.id;
    names = [t.id, t.spec.name, ...t.spec.aliases];
  }
  const r = await q.query<{ num: number; person: string; name: string; at: Date; parent: number | null; state: State; message: string; revs: number; ok: boolean | null; problems: string | null; kids: number; comments: number; changes: string; acted: boolean }>(
    `SELECT p.num::int AS num, p.person, p.name, p.at, p.parent::int AS parent, COALESCE(o.kind, 'open') AS state, r.message, r.rev AS revs, r.changes,
            cr.ok, cr.problems, (SELECT count(*)::int FROM ds.proposals k WHERE k.parent = p.num) AS kids,
            (SELECT count(*)::int FROM ds.comments m WHERE m.proposal = p.num) AS comments, ${ACTED} AS acted
       FROM ds.proposals p
       LEFT JOIN ds.outcomes o ON o.proposal = p.num
       JOIN LATERAL (SELECT rev, message, changes, person FROM ds.revisions WHERE proposal = p.num ORDER BY rev DESC LIMIT 1) r ON true
       LEFT JOIN LATERAL (SELECT ok, problems FROM ds.check_runs WHERE proposal = p.num ORDER BY id DESC LIMIT 1) cr ON true
      WHERE ($1::text IS NULL OR COALESCE(o.kind, 'open') = $1) AND ($2::text IS NULL OR p.person = $2)
        AND ($4::text IS NULL OR strpos(r.changes, '"record":"' || $4 || '"') > 0)
        AND ($5::text[] IS NULL OR EXISTS (SELECT 1 FROM jsonb_array_elements(r.changes::jsonb) e
              WHERE e->>'type' = ANY($5) OR (e->>'op' = 'type_add' AND e->>'name' = ANY($5))
                 OR EXISTS (SELECT 1 FROM ds.versions v WHERE v.record = e->>'record' AND v.type = $6)))
      ORDER BY p.num DESC LIMIT $3`, [opts.state || null, person, Math.min(Math.max(Number.isSafeInteger(opts.limit) ? opts.limit! : 200, 1), 500), opts.touches && /^[0-9a-hjkmnp-tv-z]{10}$/.test(opts.touches) ? opts.touches : null, names, type]);
  const hidden = await hiddenProposals(q, r.rows.map((x) => x.num));
  const clean = await scrubber(q);
  return r.rows.map((x) => {
    const h = hidden.get(x.num);
    return {
      num: x.num, title: h ? note(h) : clean(title(x.message)), by: { person: x.person, name: x.name }, at: x.at.toISOString(), parent: x.parent, state: x.state,
      revisions: x.revs, changes: (JSON.parse(x.changes) as unknown[]).length, suggestions: x.kids, comments: x.comments,
      checks: x.ok === null ? null : { ok: x.ok, problems: (JSON.parse(x.problems!) as Problem[]).length },
      waiting: x.state === 'open' && !x.acted, ...(h ? { redacted: redactedOut(h) } : {}),
    };
  });
}

/**
 * Arbitration's work: open proposals and suggestions whose newest revision the admin account has not acted on yet,
 * oldest revision first. The admin account acts by commenting, stacking a suggestion, accepting a suggestion of its
 * own, merging, rejecting, accepting or declining; a new revision puts a proposal back in the queue.
 */
export async function queue(q: Q) {
  const r = await q.query<{ num: number; person: string; name: string; parent: number | null; rev: number; message: string; changes: string; rev_at: Date; rev_person: string; rev_name: string; ok: boolean | null; problems: string | null; comments: number; at: Date }>(
    `SELECT p.num::int AS num, p.person, p.name, p.parent::int AS parent, p.at, r.rev, r.message, r.changes, r.at AS rev_at, r.person AS rev_person, r.name AS rev_name,
            cr.ok, cr.problems, (SELECT count(*)::int FROM ds.comments m WHERE m.proposal = p.num) AS comments
       FROM ds.proposals p
       JOIN LATERAL (SELECT rev, message, changes, person, name, at FROM ds.revisions WHERE proposal = p.num ORDER BY rev DESC LIMIT 1) r ON true
       LEFT JOIN LATERAL (SELECT ok, problems FROM ds.check_runs WHERE proposal = p.num ORDER BY id DESC LIMIT 1) cr ON true
      WHERE NOT EXISTS (SELECT 1 FROM ds.outcomes o WHERE o.proposal = p.num) AND NOT ${ACTED}
      ORDER BY r.at, p.num LIMIT 500`);
  const hidden = await hiddenProposals(q, r.rows.map((x) => x.num));
  const clean = await scrubber(q);
  return r.rows.map((x) => {
    const h = hidden.get(x.num);
    return {
      num: x.num, rev: x.rev, title: h ? note(h) : clean(title(x.message)), by: { person: x.person, name: x.name }, at: x.at.toISOString(),
      rev_by: { person: x.rev_person, name: x.rev_name }, rev_at: x.rev_at.toISOString(), parent: x.parent,
      changes: (JSON.parse(x.changes) as unknown[]).length, comments: x.comments,
      checks: x.ok === null ? null : { ok: x.ok, problems: (JSON.parse(x.problems!) as Problem[]).length },
      ...(h ? { redacted: redactedOut(h) } : {}),
    };
  });
}

/** The ids of the rows a merged proposal made (new rows), for hiding what a redaction hides in them. */
async function madeBy(q: Q, num: number): Promise<string[]> {
  const r = await q.query<{ record: string }>(
    "SELECT v.record FROM ds.outcomes o JOIN ds.versions v ON v.commit_seq = o.commit_seq WHERE o.proposal = $1 AND o.kind = 'merged' AND v.version = 1", [num]);
  return r.rows.map((x) => x.record);
}

async function describe(q: Q, ops: Op[], hidden: Hidden) {
  let types: { id: string; spec: TypeSpec }[] | null = null;
  const out = [];
  for (const [i, op] of ops.entries()) {
    const base = { index: i, op: String(op.op) };
    if (op.op === 'put' || op.op === 'delete' || op.op === 'restore') {
      if (typeof op.record === 'string' && !op.record.startsWith('$')) {
        const v = (await q.query<{ type: string; fields_text: string; op: string }>(
          'SELECT type, fields_text, op FROM ds.versions WHERE record = $1 AND ($2::int IS NULL OR version = $2) ORDER BY version DESC LIMIT 1',
          [op.record, Number.isSafeInteger(op.base) ? op.base : null])).rows[0];
        if (!v) { out.push({ ...base, record: op.record, missing: true, raw: op }); continue; }
        const spec = await specOf(q, v.type);
        const had = JSON.parse(v.fields_text) as Record<string, string>;
        // What the row held, with what a redaction hides there in its place.
        const shown = new Map<string, unknown>();
        const hs: string[] = [];
        for (const [fid, h] of Object.entries(had)) {
          const i = hiddenAt(hidden, op.record, fid, h);
          if (i) shown.set(fid, { redacted: true, redaction: i.id, note: note(i), reason: i.reason, by: i.name });
          else hs.push(h);
        }
        const blobs = new Map<string, unknown>();
        if (hs.length) for (const b of (await q.query<{ hash: string; text: string }>('SELECT hash, text FROM ds.blobs WHERE hash = ANY($1)', [hs])).rows) blobs.set(b.hash, JSON.parse(b.text));
        const valueOf = (fid: string) => (shown.has(fid) ? shown.get(fid) : had[fid] ? blobs.get(had[fid]!) ?? null : null);
        const before = (name: string) => { const f = findField(spec, name); return f ? valueOf(f.id) ?? null : null; };
        const textCol = spec.fields.find((f) => f.datatype === 'text' && typeof valueOf(f.id) === 'string');
        const rowTitle = textCol ? String(valueOf(textCol.id)) : op.record;
        const fields = op.fields && typeof op.fields === 'object'
          ? Object.entries(op.fields as Op).map(([col, after]) => ({ column: findField(spec, col)?.name ?? col, before: before(col), after }))
          : [];
        out.push({ ...base, record: op.record, base: op.base ?? null, table: spec.name, title: rowTitle, fields, version: op.version ?? null });
      } else {
        const fields = op.fields && typeof op.fields === 'object' ? Object.entries(op.fields as Op).map(([col, after]) => ({ column: col, before: null, after })) : [];
        out.push({ ...base, new: true, key: op.key ?? op.record ?? null, table: op.type ?? null, fields });
      }
    } else {
      // A table change shows against the table as it was read (base), so a merged one still reads as a change.
      let was: TypeSpec | null = null;
      if (typeof op.type === 'string' && Number.isSafeInteger(op.base)) {
        const key = op.type;
        types ??= (await q.query<{ type: string; spec: string }>('SELECT DISTINCT ON (type) type, spec FROM ds.type_versions ORDER BY type, version DESC')).rows
          .map((x) => ({ id: x.type, spec: JSON.parse(x.spec) as TypeSpec }));
        const t = types.find((x) => x.id === key) ?? types.find((x) => x.spec.name === key) ?? types.find((x) => x.spec.aliases.includes(key));
        const at = t && (await q.query<{ spec: string }>('SELECT spec FROM ds.type_versions WHERE type = $1 AND version = $2', [t.id, op.base])).rows[0];
        if (at) was = JSON.parse(at.spec) as TypeSpec;
      }
      out.push({ ...base, table: op.type ?? op.name ?? null, raw: op, ...(was ? { was } : {}) });
    }
  }
  return out;
}

/** Every sha256 named in these values. */
function shasIn(v: unknown, out = new Set<string>()): Set<string> {
  if (typeof v === 'string' && /^[0-9a-f]{64}$/.test(v)) out.add(v);
  else if (Array.isArray(v)) for (const x of v) shasIn(x, out);
  else if (v && typeof v === 'object' && !(v as { redacted?: unknown }).redacted) for (const x of Object.values(v)) shasIn(x, out);
  return out;
}

/**
 * One proposal whole: every revision, its checks, what happened to it, comments, its family of suggestions, the
 * files its changes name, and whether it is waiting for Arbitration. Whatever a redaction hides is left out, with the
 * redaction's note in its place.
 */
export async function get(q: Q, num: unknown, opts: { rev?: number } = {}) {
  const pr = await proposalRow(q, num);
  const revs = (await q.query<RevRow & { at: Date; base_seq: string; from_proposal: string | null }>(
    'SELECT rev, person, name, message, changes, credit, parent_rev, at, base_seq, from_proposal FROM ds.revisions WHERE proposal = $1 ORDER BY rev', [pr.num])).rows;
  const latest = revs[revs.length - 1]!;
  const view = opts.rev === undefined ? latest : revs.find((r) => r.rev === opts.rev);
  if (!view) throw new MosaicError(404, `#${pr.num} has no revision ${String(opts.rev)}`);
  const outcome = (await q.query<{ kind: State; rev: number; at: Date; person: string; name: string; reason: string | null; commit_seq: string | null; into_rev: number | null }>(
    'SELECT kind, rev, at, person, name, reason, commit_seq, into_rev FROM ds.outcomes WHERE proposal = $1', [pr.num])).rows[0];
  const runs = (await q.query<{ rev: number; canon_seq: string; at: Date; ok: boolean; problems: string }>(
    'SELECT rev, canon_seq, at, ok, problems FROM ds.check_runs WHERE proposal = $1 ORDER BY id DESC LIMIT 20', [pr.num])).rows;
  const comments = (await q.query<{ id: string; rev: number; change: number | null; col: string | null; at: Date; person: string; name: string; body: string }>(
    'SELECT id, rev, change, col, at, person, name, body FROM ds.comments WHERE proposal = $1 ORDER BY id', [pr.num])).rows;
  // The whole family: up to the first proposal, then everything stacked under it.
  let root = pr.num;
  for (let up: number | null = pr.parent; up !== null;) { root = up; up = (await q.query<{ parent: number | null }>('SELECT parent::int AS parent FROM ds.proposals WHERE num = $1', [up])).rows[0]!.parent; }
  const fam = (await q.query<{ num: number; parent: number | null; parent_rev: number | null; person: string; name: string; state: State; message: string; rev: number; ok: boolean | null }>(
    `WITH RECURSIVE f AS (SELECT num FROM ds.proposals WHERE num = $1 UNION ALL SELECT p.num FROM ds.proposals p JOIN f ON p.parent = f.num)
     SELECT p.num::int AS num, p.parent::int AS parent, p.parent_rev, p.person, p.name, COALESCE(o.kind, 'open') AS state, r.message, r.rev, cr.ok
       FROM f JOIN ds.proposals p ON p.num = f.num LEFT JOIN ds.outcomes o ON o.proposal = p.num
       JOIN LATERAL (SELECT rev, message FROM ds.revisions WHERE proposal = p.num ORDER BY rev DESC LIMIT 1) r ON true
       LEFT JOIN LATERAL (SELECT ok FROM ds.check_runs WHERE proposal = p.num ORDER BY id DESC LIMIT 1) cr ON true
      ORDER BY p.num`, [root])).rows;
  const parentRow = pr.parent === null ? null : fam.find((x) => x.num === pr.parent) ?? null;
  const now = await head(q);
  const acted = pr.state === 'open' && (await q.query<{ acted: boolean }>(
    `SELECT ${ACTED} AS acted FROM ds.proposals p JOIN LATERAL (SELECT rev, person FROM ds.revisions WHERE proposal = p.num ORDER BY rev DESC LIMIT 1) r ON true WHERE p.num = $1`, [pr.num])).rows[0]!.acted;
  // Which of the people here are admin accounts: what they say and decide shows as Arbitration's.
  const people = [...new Set([pr.person, ...revs.map((r) => r.person), ...comments.map((c) => c.person), ...(outcome ? [outcome.person] : [])])];
  const admins = new Set((await q.query<{ id: string }>('SELECT id FROM acct.accounts WHERE admin AND id = ANY($1)', [people])).rows.map((x) => x.id));

  // What redactions hide here.
  const hiddenP = await hiddenProposals(q, fam.map((x) => x.num));
  const redacted = hiddenP.get(pr.num);
  const hiddenC = await hiddenComments(q, comments.map((c) => Number(c.id)));
  let ops = JSON.parse(view.changes) as Op[];
  let problems = runs[0] ? JSON.parse(runs[0].problems) as Problem[] : [];
  let hidden: Hidden = new Map();
  if (redacted) {
    ops = [];
    problems = problems.map((x) => ({ ...x, message: note(redacted) }));
  } else {
    const made = await madeBy(q, pr.num);
    hidden = await hiddenValues(q, [...ops.map((o) => o.record).filter((x): x is string => typeof x === 'string'), ...made]);
    ops = maskOps(ops, hidden, made);
  }
  const clean = await scrubber(q);
  if (!redacted) problems = problems.map((x) => ({ ...x, message: clean(x.message) }));
  // Person stamps hold only hashes, so a redaction never hides them.
  const signed = await personStamps.revisionStamps(q, pr.num);
  const changes = await describe(q, ops, hidden);
  const shas = shasIn(changes.map((c) => ('fields' in c ? c.fields : [])));
  const files = await fileInfo(q, [...shas]);
  const msg = (m: string) => (redacted ? note(redacted) : clean(m));
  return {
    num: pr.num, title: redacted ? note(redacted) : clean(title(latest.message)), by: { person: pr.person, name: pr.name }, state: pr.state,
    parent: pr.parent, parent_rev: builtOn(pr, latest),
    parent_state: parentRow?.state ?? null,
    stale: pr.state === 'open' && parentRow ? parentRow.rev !== builtOn(pr, latest) : false,
    waiting: pr.state === 'open' && !acted,
    redacted: redacted ? redactedOut(redacted) : null,
    message: msg(view.message), rev: view.rev, latest_rev: latest.rev, viewing_rev: view.rev,
    changes, raw: ops, credit: redacted ? {} : JSON.parse(view.credit) as Record<string, string>, files,
    revisions: revs.map((r) => ({ rev: r.rev, by: { person: r.person, name: r.name }, admin: admins.has(r.person), at: r.at.toISOString(), message: msg(r.message), base_seq: Number(r.base_seq), from: r.from_proposal === null ? null : Number(r.from_proposal), parent_rev: r.parent_rev ?? pr.parent_rev, changes: (JSON.parse(r.changes) as unknown[]).length,
      changes_hash: sha(r.changes), stamp: signed.get(r.rev) ?? null })),
    checks: runs[0] ? { ok: runs[0].ok, problems, canon_seq: Number(runs[0].canon_seq), current: Number(runs[0].canon_seq) === now, at: runs[0].at.toISOString(), rev: runs[0].rev } : null,
    check_history: runs.map((r) => ({ rev: r.rev, canon_seq: Number(r.canon_seq), at: r.at.toISOString(), ok: r.ok, problems: (JSON.parse(r.problems) as Problem[]).length })),
    outcome: outcome ? { kind: outcome.kind, rev: outcome.rev, at: outcome.at.toISOString(), by: { person: outcome.person, name: outcome.name }, admin: admins.has(outcome.person), reason: outcome.reason, commit: outcome.commit_seq === null ? null : Number(outcome.commit_seq), into_rev: outcome.into_rev } : null,
    comments: comments.map((x) => {
      const h = hiddenC.get(Number(x.id));
      return { id: Number(x.id), rev: x.rev, change: x.change, column: x.col, at: x.at.toISOString(), by: { person: x.person, name: x.name }, admin: admins.has(x.person),
        body: h ? note(h) : clean(x.body), redacted: h ? redactedOut(h) : null };
    }),
    family: fam.map((x) => { const h = hiddenP.get(x.num); return { num: x.num, parent: x.parent, parent_rev: x.parent_rev, by: { person: x.person, name: x.name }, state: x.state, title: h ? note(h) : clean(title(x.message)), rev: x.rev, ok: x.ok, redacted: Boolean(h) }; }),
  };
}
