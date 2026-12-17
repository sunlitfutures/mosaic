// Flags and redactions (sql/12-arbitration.sql, docs/arbitration.md).
//
// A vouched account flags a row version, a proposal, a comment or a file it thinks must not be shown, and says why.
// The admin account (Arbitration) decides each flag: it redacts the thing, or dismisses the flag, with a reason. It
// can also redact without a flag, and only it undoes a redaction. A redaction hides content where it is read, never
// where it is kept: in its place every read shows "Redacted by Arbitration: <reason>", while the rows, commits and
// hashes stay as they were, so the chain still verifies (src/verify.ts).
//
// What each kind hides:
//   version   the values of one row version (all of them, or the columns named), wherever that row holds them, in
//             any version, and in the proposals that wrote them
//   proposal  every revision's message and changes, its checks' words, the message of the commit it merged as, and
//             the values that merge wrote
//   comment   its words
//   file      its name and its bytes
//
// Things are named the same way everywhere (the API, the page and the command line):
//   k3j9p2m7qx@2   a row version (a row id alone means its newest version)
//   #12            a proposal (also p12, proposal:12)
//   comment:45     a comment (also c45)
//   <sha256>       a file (also file:<sha256>)
import type pg from 'pg';
import { canon, sha } from './canon.ts';
import { MosaicError, bad } from './errors.ts';
import { ROW_ID } from './ids.ts';
import { findField, type TypeSpec } from './schema.ts';

type Q = pg.Pool | pg.PoolClient;
export type Kind = 'version' | 'proposal' | 'comment' | 'file';
export const KINDS: Kind[] = ['version', 'proposal', 'comment', 'file'];
export type Who = { person: string; name: string; admin?: boolean };
/** Why something is hidden, and by whom. */
export type Info = { id: number; reason: string; name: string };
/** A value hidden in a row reads as this, never as the value. No Mosaic value is ever an object, so it can't be mistaken for one. */
export type Marker = { redacted: true; redaction: number; note: string; reason: string; by: string };

export const note = (i: Pick<Info, 'name' | 'reason'>) => `Redacted by ${i.name}: ${i.reason}`;
export const marker = (i: Info): Marker => ({ redacted: true, redaction: i.id, note: note(i), reason: i.reason, by: i.name });
/** What a redacted thing says about itself, in place of what it held. */
export const redactedOut = (i: Info) => ({ redaction: i.id, note: note(i), reason: i.reason, by: i.name });
export const MAX_FLAGS_AN_HOUR = 20;

// ---- naming things ---------------------------------------------------------------------------------------------

/** A thing as people write it: k3j9p2m7qx@2, #12, comment:45, a sha256. */
export function parseThing(raw: unknown): { kind: Kind; target: string } {
  const s = String(raw ?? '').trim();
  let m: RegExpExecArray | null;
  // The short forms p12 and c45 stop at 8 digits, so a ten-character row id like c123456789 is never read as one.
  if ((m = /^(?:#|proposal:)(\d{1,12})$|^p(\d{1,8})$/i.exec(s))) return { kind: 'proposal', target: String(Number(m[1] ?? m[2])) };
  if ((m = /^comment:(\d{1,15})$|^c(\d{1,8})$/i.exec(s))) return { kind: 'comment', target: String(Number(m[1] ?? m[2])) };
  if ((m = /^(?:file:)?([0-9a-fA-F]{64})$/.exec(s))) return { kind: 'file', target: m[1]!.toLowerCase() };
  if ((m = /^(?:version:)?([0-9a-hjkmnp-tv-z]{10}(?:@\d{1,9})?)$/.exec(s))) return { kind: 'version', target: m[1]! };
  throw bad(`"${s}" names nothing Mosaic knows: a row version is <row id>@<version> (like k3j9p2m7qx@2), a proposal #12, a comment comment:45, a file its sha256`);
}

/** How a thing is written back: the same form parseThing reads. */
export function thingOf(kind: Kind, target: string): string {
  return kind === 'proposal' ? `#${target}` : kind === 'comment' ? `comment:${target}` : target;
}

/** A thing from a request: {thing} or {kind, target}. */
function thingIn(input: { thing?: unknown; kind?: unknown; target?: unknown }): { kind: Kind; target: string } {
  if (input.thing !== undefined && input.thing !== null && input.thing !== '') return parseThing(input.thing);
  if (typeof input.kind !== 'string' || !KINDS.includes(input.kind as Kind)) throw bad(`say what: "thing" like k3j9p2m7qx@2, #12, comment:45 or a sha256, or "kind" (${KINDS.join(', ')}) and "target"`);
  const t = String(input.target ?? '').trim();
  return parseThing(input.kind === 'proposal' ? `#${t.replace(/^#/, '')}` : input.kind === 'comment' ? `comment:${t}` : input.kind === 'file' ? `file:${t}` : `version:${t}`);
}

/** A thing as it is stored, checked to exist: a row id alone becomes its newest version that holds values. */
export async function resolve(q: Q, t: { kind: Kind; target: string }): Promise<{ kind: Kind; target: string; thing: string }> {
  const out = (target: string) => ({ kind: t.kind, target, thing: thingOf(t.kind, target) });
  switch (t.kind) {
    case 'version': {
      const [record, v] = t.target.split('@') as [string, string | undefined];
      const x = (await q.query<{ version: number; op: string }>(
        'SELECT version, op FROM ds.versions WHERE record = $1 AND ($2::int IS NULL OR version = $2) ORDER BY version DESC LIMIT 1', [record, v ? Number(v) : null])).rows[0];
      if (!x) throw new MosaicError(404, v ? `row ${record} has no version ${v}` : `no row ${record}`);
      if (x.op === 'delete') throw bad(`version ${x.version} of ${record} is a delete; it holds no values. Name the version that does, like ${record}@${Math.max(1, x.version - 1)}.`);
      return out(`${record}@${x.version}`);
    }
    case 'proposal':
      if (!(await q.query('SELECT 1 FROM ds.proposals WHERE num = $1', [Number(t.target)])).rowCount) throw new MosaicError(404, `no proposal #${t.target}`);
      return out(String(Number(t.target)));
    case 'comment':
      if (!(await q.query('SELECT 1 FROM ds.comments WHERE id = $1', [Number(t.target)])).rowCount) throw new MosaicError(404, `no comment ${t.target}`);
      return out(String(Number(t.target)));
    case 'file':
      if (!(await q.query('SELECT 1 FROM ds.files WHERE sha256 = $1', [t.target])).rowCount) throw new MosaicError(404, `no file ${t.target}`);
      return out(t.target);
  }
}

function checkReason(reason: unknown, what: string): string {
  if (typeof reason !== 'string' || reason.trim().length < 3) throw bad(`say why ${what} (at least 3 characters)`);
  if (reason.trim().length > 1000) throw bad('a reason is at most 1000 characters');
  return reason.trim();
}

// ---- what is hidden ------------------------------------------------------------------------------------------

/** For each row: column id -> value hash -> why it is hidden. */
export type Hidden = Map<string, Map<string, Map<string, Info>>>;

/** The hidden values of these rows (or of every row). */
export async function hiddenValues(q: Q, records?: string[]): Promise<Hidden> {
  const out: Hidden = new Map();
  const ids = records ? [...new Set(records.filter((r) => ROW_ID.test(r)))] : undefined;
  if (ids && !ids.length) return out;
  const r = await q.query<{ record: string; field: string; hash: string; redaction: string; reason: string; name: string }>(
    'SELECT record, field, hash, redaction, reason, name FROM arb.hidden_values WHERE ($1::text[] IS NULL OR record = ANY($1)) ORDER BY redaction', [ids ?? null]);
  for (const x of r.rows) {
    let f = out.get(x.record);
    if (!f) out.set(x.record, f = new Map());
    let h = f.get(x.field);
    if (!h) f.set(x.field, h = new Map());
    if (!h.has(x.hash)) h.set(x.hash, { id: Number(x.redaction), reason: x.reason, name: x.name });
  }
  return out;
}

export const hiddenAt = (h: Hidden, record: string, field: string, hash: string | undefined): Info | undefined =>
  hash === undefined ? undefined : h.get(record)?.get(field)?.get(hash);

async function hiddenOf(q: Q, kind: Kind, targets?: string[]): Promise<Map<string, Info>> {
  const out = new Map<string, Info>();
  if (targets && !targets.length) return out;
  const r = await q.query<{ id: string; target: string; reason: string; name: string }>(
    'SELECT id, target, reason, name FROM arb.active WHERE kind = $1 AND ($2::text[] IS NULL OR target = ANY($2)) ORDER BY id', [kind, targets ?? null]);
  for (const x of r.rows) if (!out.has(x.target)) out.set(x.target, { id: Number(x.id), reason: x.reason, name: x.name });
  return out;
}

/** Redacted proposals, by number. */
export async function hiddenProposals(q: Q, nums: (number | null | undefined)[]): Promise<Map<number, Info>> {
  const m = await hiddenOf(q, 'proposal', [...new Set(nums.filter((n): n is number => Number.isSafeInteger(n)).map(String))]);
  return new Map([...m].map(([k, v]) => [Number(k), v]));
}
export async function hiddenComments(q: Q, ids: number[]): Promise<Map<number, Info>> {
  const m = await hiddenOf(q, 'comment', [...new Set(ids.map(String))]);
  return new Map([...m].map(([k, v]) => [Number(k), v]));
}
export const hiddenFiles = (q: Q, shas: string[]) => hiddenOf(q, 'file', [...new Set(shas)]);

/** Whether this exact thing is redacted now. */
export async function redactionOf(q: Q, kind: Kind, target: string): Promise<Info | undefined> {
  return (await hiddenOf(q, kind, [target])).get(target);
}

/** Every string the hidden values of these rows hold, longest first, to scrub from text that may quote them. */
export async function hiddenTexts(q: Q, h: Hidden): Promise<string[]> {
  const hashes = [...h.values()].flatMap((f) => [...f.values()].flatMap((m) => [...m.keys()]));
  if (!hashes.length) return [];
  const r = await q.query<{ text: string }>('SELECT text FROM ds.blobs WHERE hash = ANY($1)', [hashes]);
  const out: string[] = [];
  const walk = (v: unknown) => { if (typeof v === 'string' && v.trim().length >= 3) out.push(v.trim()); else if (Array.isArray(v)) v.forEach(walk); };
  for (const x of r.rows) walk(JSON.parse(x.text));
  return [...new Set(out)].filter((s) => s.length >= 3).sort((a, b) => b.length - a.length);
}

/**
 * Words people write can quote a hidden value: a proposal's message, a commit's, a comment, a check's problem. This
 * answers a function that takes every hidden text of 6 characters or more out of such words, as [redacted]. Hiding
 * what only paraphrases a value takes a redaction of the proposal or comment itself.
 */
export async function scrubber(q: Q): Promise<(text: string) => string> {
  const texts = new Set((await hiddenTexts(q, await hiddenValues(q))).filter((x) => x.length >= 6));
  // What a redacted comment, proposal or file held, wherever else it is quoted whole: a comment's words and their
  // long lines, a proposal's long message lines and long values, a file's name.
  const r = await q.query<{ kind: string; t: string }>(
    `SELECT 'comment' AS kind, c.body AS t FROM ds.comments c JOIN arb.active a ON a.kind = 'comment' AND a.target = c.id::text
     UNION ALL SELECT 'message', v.message FROM ds.revisions v JOIN arb.active a ON a.kind = 'proposal' AND a.target = v.proposal::text
     UNION ALL SELECT 'changes', v.changes FROM ds.revisions v JOIN arb.active a ON a.kind = 'proposal' AND a.target = v.proposal::text
     UNION ALL SELECT 'file', f.name FROM ds.files f JOIN arb.active a ON a.kind = 'file' AND a.target = f.sha256`);
  const add = (t: unknown, min: number) => { if (typeof t === 'string' && t.trim().length >= min) texts.add(t.trim()); };
  const strings = (v: unknown): void => { if (typeof v === 'string') add(v, 20); else if (Array.isArray(v)) v.forEach(strings); else if (v && typeof v === 'object') Object.values(v).forEach(strings); };
  for (const x of r.rows) {
    if (x.kind === 'comment') add(x.t, 6);
    if (x.kind === 'file') add(x.t, 6);
    if (x.kind === 'comment' || x.kind === 'message') for (const l of x.t.split('\n')) add(l, 20);
    if (x.kind === 'changes') { try { strings(JSON.parse(x.t)); } catch { /* not JSON: nothing to take */ } }
  }
  const list = [...texts].sort((a, b) => b.length - a.length);
  return list.length ? (text: string) => scrub(text, list) : (text: string) => text;
}

export function scrub(text: string, hidden: string[]): string {
  let t = text;
  for (const s of hidden) if (t.includes(s)) t = t.split(s).join('[redacted]');
  return t;
}

/**
 * Hide redacted values in a list of changes: a value is hidden where the change is to a row that holds it hidden,
 * or is a new row its merge made (made). Answers the changes with markers in place of hidden values.
 */
export function maskOps(ops: Record<string, unknown>[], h: Hidden, made: string[]): Record<string, unknown>[] {
  if (!h.size) return ops;
  const byRecord = (rec: string) => {
    const m = new Map<string, Info>();
    for (const f of h.get(rec)?.values() ?? []) for (const [hash, i] of f) if (!m.has(hash)) m.set(hash, i);
    return m;
  };
  const madeHashes = new Map<string, Info>();
  for (const rec of made) for (const [k, v] of byRecord(rec)) if (!madeHashes.has(k)) madeHashes.set(k, v);
  return ops.map((op) => {
    if (!op || !op.fields || typeof op.fields !== 'object' || Array.isArray(op.fields)) return op;
    const hashes = typeof op.record === 'string' && ROW_ID.test(op.record) ? byRecord(op.record) : op.op === 'put' && (op.record === undefined || String(op.record).startsWith('$')) ? madeHashes : new Map<string, Info>();
    if (!hashes.size) return op;
    let changed = false;
    const fields: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(op.fields as Record<string, unknown>)) {
      let i: Info | undefined;
      try { i = v === null || v === undefined ? undefined : hashes.get(sha(canon(v))); } catch { i = undefined; }
      fields[k] = i ? marker(i) : v;
      if (i) changed = true;
    }
    return changed ? { ...op, fields } : op;
  });
}

// ---- flags ---------------------------------------------------------------------------------------------------

/** Flag something for Arbitration to decide. A vouched account (the caller checks that); a few an hour. */
export async function flag(p: pg.Pool, who: Who, input: { thing?: unknown; kind?: unknown; target?: unknown; reason?: unknown }) {
  const reason = checkReason(input.reason, 'you flag it');
  const c = await p.connect();
  try {
    await c.query('BEGIN');
    const t = await resolve(c, thingIn(input));
    const done = await redactionOf(c, t.kind, t.target);
    if (done) throw new MosaicError(409, `that is already redacted: ${note(done)}`);
    const mine = await c.query(
      'SELECT 1 FROM arb.flags f WHERE person = $1 AND kind = $2 AND target = $3 AND NOT EXISTS (SELECT 1 FROM arb.flag_decisions d WHERE d.flag = f.id)', [who.person, t.kind, t.target]);
    if (mine.rowCount) throw new MosaicError(409, 'you already flagged this, and Arbitration hasn’t decided yet');
    if (!who.admin) {
      const n = Number((await c.query<{ n: string }>("SELECT count(*) AS n FROM arb.flags WHERE person = $1 AND at > now() - interval '1 hour'", [who.person])).rows[0]!.n);
      if (n >= MAX_FLAGS_AN_HOUR) throw new MosaicError(429, `${MAX_FLAGS_AN_HOUR} flags an hour is the most for now; try again later`);
    }
    const id = Number((await c.query<{ id: string }>('INSERT INTO arb.flags (person, name, kind, target, reason) VALUES ($1, $2, $3, $4, $5) RETURNING id',
      [who.person, who.name, t.kind, t.target, reason])).rows[0]!.id);
    await c.query('COMMIT');
    return { id, thing: t.thing, kind: t.kind, target: t.target, reason, state: 'open' as const };
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally { c.release(); }
}

export type FlagState = 'open' | 'redacted' | 'dismissed';
type FlagRow = { id: string; at: Date; person: string; name: string; kind: Kind; target: string; reason: string; d_kind: 'redacted' | 'dismissed' | null; d_at: Date | null; d_reason: string | null; d_name: string | null; d_redaction: string | null };

const flagOut = (x: FlagRow) => ({
  id: Number(x.id), at: x.at.toISOString(), thing: thingOf(x.kind, x.target), kind: x.kind, target: x.target, reason: x.reason,
  by: { person: x.person, name: x.name }, state: (x.d_kind ?? 'open') as FlagState,
  decision: x.d_kind ? { kind: x.d_kind, at: x.d_at!.toISOString(), reason: x.d_reason!, by: x.d_name!, redaction: x.d_redaction === null ? null : Number(x.d_redaction) } : null,
});

/** Flags, oldest open first then newest decided: the admin account sees everyone's, anyone else only their own (mine). */
export async function flags(q: Q, who: Who | null, opts: { state?: string; mine?: boolean; limit?: number } = {}) {
  if (!who) throw new MosaicError(401, 'sign in first');
  if (!who.admin && !opts.mine) throw new MosaicError(403, 'only the admin account sees every flag; ask for your own with mine=1 (mosaic flags --mine)');
  const state = opts.state || 'open';
  if (!['open', 'redacted', 'dismissed', 'decided', 'all'].includes(state)) throw bad('state is open, redacted, dismissed, decided or all');
  const r = await q.query<FlagRow>(
    `SELECT f.id, f.at, f.person, f.name, f.kind, f.target, f.reason, d.kind AS d_kind, d.at AS d_at, d.reason AS d_reason, d.name AS d_name, d.redaction AS d_redaction
       FROM arb.flags f LEFT JOIN arb.flag_decisions d ON d.flag = f.id
      WHERE ($1::text IS NULL OR f.person = $1)
        AND CASE $2 WHEN 'open' THEN d.flag IS NULL WHEN 'decided' THEN d.flag IS NOT NULL WHEN 'all' THEN true ELSE d.kind = $2 END
      ORDER BY CASE WHEN d.flag IS NULL THEN 0 ELSE 1 END, CASE WHEN d.flag IS NULL THEN f.id ELSE -f.id END LIMIT $3`,
    [opts.mine ? who.person : null, state, Math.min(Math.max(opts.limit ?? 200, 1), 1000)]);
  return r.rows.map(flagOut);
}

async function flagRow(q: Q, id: unknown): Promise<FlagRow> {
  const n = Number(String(id ?? '').replace(/^flag:/, ''));
  if (!Number.isSafeInteger(n) || n < 1) throw bad('a flag is its number');
  const x = (await q.query<FlagRow>(
    `SELECT f.id, f.at, f.person, f.name, f.kind, f.target, f.reason, d.kind AS d_kind, d.at AS d_at, d.reason AS d_reason, d.name AS d_name, d.redaction AS d_redaction
       FROM arb.flags f LEFT JOIN arb.flag_decisions d ON d.flag = f.id WHERE f.id = $1`, [n])).rows[0];
  if (!x) throw new MosaicError(404, `no flag ${n}`);
  return x;
}

/** Dismiss a flag, saying why: the admin account only. The thing stays as it is. */
export async function dismiss(p: pg.Pool, who: Who, id: unknown, reason: unknown) {
  if (!who.admin) throw new MosaicError(403, 'only the admin account dismisses a flag');
  const why = checkReason(reason, 'the flag is dismissed');
  const f = await flagRow(p, id);
  if (f.d_kind) throw new MosaicError(409, `flag ${f.id} was already ${f.d_kind}`);
  try {
    await p.query("INSERT INTO arb.flag_decisions (flag, kind, reason, person, name) VALUES ($1, 'dismissed', $2, $3, $4)", [Number(f.id), why, who.person, who.name]);
  } catch (e) {
    if ((e as { code?: string }).code === '23505') throw new MosaicError(409, `flag ${f.id} was just decided`);
    throw e;
  }
  return flagOut(await flagRow(p, f.id));
}

// ---- redacting -----------------------------------------------------------------------------------------------

async function specOf(q: Q, type: string): Promise<TypeSpec> {
  const r = await q.query<{ spec: string }>('SELECT spec FROM ds.type_versions WHERE type = $1 ORDER BY version DESC LIMIT 1', [type]);
  return JSON.parse(r.rows[0]!.spec) as TypeSpec;
}

type Hide = { record: string; field: string; hash: string };

/** The values a redaction hides in rows: those of one version (or some of its columns), or those a proposal's merge wrote. */
async function hidesFor(q: Q, kind: Kind, target: string, columns?: unknown): Promise<Hide[]> {
  if (kind === 'version') {
    const [record, v] = target.split('@') as [string, string];
    const x = (await q.query<{ type: string; fields_text: string }>('SELECT type, fields_text FROM ds.versions WHERE record = $1 AND version = $2', [record, Number(v)])).rows[0]!;
    const fields = JSON.parse(x.fields_text) as Record<string, string>;
    let ids = Object.keys(fields);
    const cols = typeof columns === 'string' ? columns.split(',').map((s) => s.trim()).filter(Boolean) : columns;
    if (Array.isArray(cols) && cols.length) {
      const spec = await specOf(q, x.type);
      ids = [];
      for (const c of cols) {
        const f = typeof c === 'string' ? findField(spec, c) : undefined;
        if (!f) throw bad(`${spec.name} has no column "${String(c)}"; its columns are ${spec.fields.map((f) => f.name).join(', ')}`);
        if (!fields[f.id]) throw bad(`version ${v} of ${record} holds nothing in ${f.name}`);
        ids.push(f.id);
      }
    } else if (cols !== undefined && cols !== null && !Array.isArray(cols)) throw bad('columns is a list of column names');
    if (!ids.length) throw bad(`version ${v} of ${record} holds no values`);
    return [...new Set(ids)].map((field) => ({ record, field, hash: fields[field]! }));
  }
  if (kind === 'proposal') {
    // A merged proposal: the values its commit wrote that the version before did not hold.
    const seq = (await q.query<{ commit_seq: string | null }>("SELECT commit_seq FROM ds.outcomes WHERE proposal = $1 AND kind = 'merged'", [Number(target)])).rows[0]?.commit_seq;
    if (!seq) return [];
    const out: Hide[] = [];
    const vs = (await q.query<{ record: string; fields_text: string; prev: string | null }>(
      `SELECT v.record, v.fields_text, p.fields_text AS prev FROM ds.versions v
         LEFT JOIN ds.versions p ON p.record = v.record AND p.version = v.version - 1
        WHERE v.commit_seq = $1 AND v.op = 'put'`, [seq])).rows;
    for (const x of vs) {
      const now = JSON.parse(x.fields_text) as Record<string, string>;
      const was = x.prev ? JSON.parse(x.prev) as Record<string, string> : {};
      for (const [field, hash] of Object.entries(now)) if (was[field] !== hash) out.push({ record: x.record, field, hash });
    }
    return out;
  }
  return [];
}

/**
 * Redact something: the admin account only. Every open flag on the same thing (and the flag named, if any) is decided
 * as redacted, with the same reason.
 */
export async function redact(p: pg.Pool, who: Who, input: { thing?: unknown; kind?: unknown; target?: unknown; reason?: unknown; columns?: unknown; flag?: unknown }) {
  if (!who.admin) throw new MosaicError(403, 'only the admin account redacts');
  const reason = checkReason(input.reason, 'it is redacted');
  const c = await p.connect();
  try {
    await c.query('BEGIN');
    // One redaction at a time, so two can't both land on the same thing.
    await c.query('SELECT pg_advisory_xact_lock(7316102)');
    const named = input.flag === undefined || input.flag === null || input.flag === '' ? null : await flagRow(c, input.flag);
    if (named?.d_kind) throw new MosaicError(409, `flag ${named.id} was already ${named.d_kind}`);
    const given = input.thing !== undefined || input.kind !== undefined;
    if (!given && !named) throw bad('say what to redact: "thing" like k3j9p2m7qx@2, #12, comment:45 or a sha256, or "flag" to redact what a flag names');
    const t = await resolve(c, given ? thingIn(input) : { kind: named!.kind, target: named!.target });
    const done = await redactionOf(c, t.kind, t.target);
    if (done) throw new MosaicError(409, `that is already redacted: ${note(done)}`);
    if (input.columns !== undefined && input.columns !== null && t.kind !== 'version') throw bad('columns go with a row version only');
    const hides = await hidesFor(c, t.kind, t.target, input.columns);
    const id = Number((await c.query<{ id: string }>(
      'INSERT INTO arb.redactions (kind, target, reason, person, name, hides) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id',
      [t.kind, t.target, reason, who.person, who.name, JSON.stringify(hides)])).rows[0]!.id);
    const decided = await c.query<{ id: string }>(
      `INSERT INTO arb.flag_decisions (flag, kind, redaction, reason, person, name)
       SELECT f.id, 'redacted', $1, $2, $3, $4 FROM arb.flags f
        WHERE (f.id = $5 OR (f.kind = $6 AND f.target = $7)) AND NOT EXISTS (SELECT 1 FROM arb.flag_decisions d WHERE d.flag = f.id)
       RETURNING flag AS id`, [id, reason, who.person, who.name, named ? Number(named.id) : null, t.kind, t.target]);
    await c.query('COMMIT');
    return { id, thing: t.thing, kind: t.kind, target: t.target, reason, note: note({ name: who.name, reason }), values: hides.length, flags: decided.rows.map((x) => Number(x.id)).sort((a, b) => a - b) };
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally { c.release(); }
}

/** Undo a redaction: the admin account only, as a new row that names it. By its number, or by the thing it hides. */
export async function unredact(p: pg.Pool, who: Who, input: { id?: unknown; thing?: unknown; kind?: unknown; target?: unknown; reason?: unknown }) {
  if (!who.admin) throw new MosaicError(403, 'only the admin account undoes a redaction');
  const why = checkReason(input.reason, 'it is undone');
  let n: number;
  if (input.id !== undefined && input.id !== null && input.id !== '') {
    n = Number(input.id);
    if (!Number.isSafeInteger(n) || n < 1) throw bad('a redaction is its number');
  } else {
    const t = thingIn(input);
    const target = t.kind === 'version' && !t.target.includes('@') ? null : t.target;
    const r = target === null
      ? (await p.query<{ id: string }>("SELECT id FROM arb.active WHERE kind = 'version' AND target LIKE $1 ORDER BY id DESC", [`${t.target}@%`])).rows
      : (await p.query<{ id: string }>('SELECT id FROM arb.active WHERE kind = $1 AND target = $2', [t.kind, target])).rows;
    if (!r.length) throw new MosaicError(404, `${thingOf(t.kind, t.target)} is not redacted`);
    if (r.length > 1) throw bad(`more than one version of ${t.target} is redacted; name one, like ${t.target}@2, or the redaction's number`);
    n = Number(r[0]!.id);
  }
  const r = (await p.query<{ kind: Kind; target: string; undoes: string | null }>('SELECT kind, target, undoes FROM arb.redactions WHERE id = $1', [n])).rows[0];
  if (!r || r.undoes !== null) throw new MosaicError(404, `no redaction ${n}`);
  try {
    const u = await p.query<{ id: string }>('INSERT INTO arb.redactions (kind, target, reason, person, name, undoes) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id',
      [r.kind, r.target, why, who.person, who.name, n]);
    return { id: Number(u.rows[0]!.id), undoes: n, thing: thingOf(r.kind, r.target), kind: r.kind, target: r.target, reason: why };
  } catch (e) {
    if ((e as { code?: string }).code === '23505') throw new MosaicError(409, `redaction ${n} was already undone`);
    throw e;
  }
}

/** Every redaction and undo, newest first: what, why, by whom. Never the content. Anyone may read it. */
export async function redactions(q: Q, opts: { limit?: number; thing?: string } = {}) {
  const t = opts.thing ? parseThing(opts.thing) : null;
  const r = await q.query<{ id: string; at: Date; kind: Kind; target: string; reason: string; name: string; undoes: string | null; undone_by: string | null; values: number }>(
    `SELECT r.id, r.at, r.kind, r.target, r.reason, r.name, r.undoes, jsonb_array_length(r.hides) AS values,
            (SELECT u.id FROM arb.redactions u WHERE u.undoes = r.id) AS undone_by
       FROM arb.redactions r WHERE ($2::text IS NULL OR (r.kind = $2 AND r.target = $3)) ORDER BY r.id DESC LIMIT $1`,
    [Math.min(Math.max(opts.limit ?? 200, 1), 1000), t?.kind ?? null, t?.target ?? null]);
  return r.rows.map((x) => ({
    id: Number(x.id), at: x.at.toISOString(), thing: thingOf(x.kind, x.target), kind: x.kind, target: x.target, reason: x.reason, by: x.name,
    undoes: x.undoes === null ? null : Number(x.undoes), undone_by: x.undone_by === null ? null : Number(x.undone_by),
    active: x.undoes === null && x.undone_by === null, values: Number(x.values), note: x.undoes === null ? note({ name: x.name, reason: x.reason }) : null,
  }));
}
