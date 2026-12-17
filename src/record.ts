// The writer (README.md, "How the record works"). A list of changes becomes one commit on the chain, or is
// refused whole: nothing half-written. Rows are checked against their table as it stands at the end of the
// commit, so one commit may change a table and the rows that must follow it, together. Nothing already
// written is changed: every change adds a new version.
//
// The changes ("ops"):
//   {op:"type_add", name, description, fields:[{name, description, datatype, required?, options?, to?}]}
//   {op:"type_edit", type, name?, description?}
//   {op:"field_add", type, name, description, datatype, required?, options?, to?}
//   {op:"field_edit", type, field, name?, description?, datatype?, required?, options?, to?}
//   {op:"field_remove", type, field, base}                take a column off; its values stay in history
//   {op:"field_restore", type, field, base}               bring a removed column back, with the values rows still hold
//   {op:"type_remove", type, base}                        take a table off once it has no rows and nothing links to it
//   {op:"type_restore", type, base}                       bring a removed table back
//   {op:"put", type, fields:{column: value}, key?}       a new row; key names it for later ops as "$key"
//   {op:"put", record, base, fields:{column: value}}     a new version of a row; null clears a column
//   {op:"delete", record, base}
//   {op:"restore", record, base, version}                 bring an older version's values back
// base is the version you read. If the row moved on since, the change is refused with its version now, so two
// people editing the same row never overwrite each other.
import type pg from 'pg';
import { canon, sha } from './canon.ts';
import { bad, MosaicError } from './errors.ts';
import { shortId, ROW_ID } from './ids.ts';
import {
  checkUniqueNames, editField, editType, removeField, restoreField, filesIn, findField, isLinkType, lookAlikes, MAX_VALUE, newField, newType, pointsAt, valueProblem, type TypeSpec,
} from './schema.ts';

/** One lock for every write, so commits go on the chain one at a time. */
export const LOCK = 7316101;
export const MAX_OPS = 2000;

/** Who a commit is by: their account id and the name shown with their changes. */
export type Author = { person: string; name: string };

export async function tx<T>(p: pg.Pool, fn: (c: pg.PoolClient) => Promise<T>, opts: { dry?: boolean } = {}): Promise<T> {
  const c = await p.connect();
  try {
    await c.query('BEGIN');
    await c.query('SELECT pg_advisory_xact_lock($1)', [LOCK]);
    const out = await fn(c);
    await c.query(opts.dry ? 'ROLLBACK' : 'COMMIT');
    return out;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

// ---- the working state of one commit ----------------------------------------------------------------------

type TypeState = { id: string; head: number; spec: TypeSpec; touched: boolean; was?: TypeSpec };
type Rec = {
  id: string;
  key?: string;
  head: number;
  headOp: 'put' | 'delete' | null;
  type: string;
  op: 'put' | 'delete';
  /** Column id -> value hash, as this commit leaves the row. */
  fields: Map<string, string>;
  /** The same, as the row stood before this commit. */
  orig: Map<string, string>;
  touched: boolean;
  changed: Set<string>;
  /** The change (its index in the list) that last touched this row, so a problem can point at it. */
  change?: number;
};

/** One thing wrong with a set of changes; change is the index of the change it is about, when there is one. */
export type Problem = { status: number; message: string; change?: number };

type Op = Record<string, unknown>;

export class Work {
  c: pg.PoolClient;
  at = new Date().toISOString();
  types = new Map<string, TypeState>();
  recs = new Map<string, Rec>();
  values = new Map<string, string>();
  newValues = new Map<string, string>();
  keys = new Map<string, string>();
  touchedTypes = new Set<string>();
  lookAlike: { name: string; like: string[] }[] = [];
  /** When set, problems are collected here instead of stopping at the first, so people see everything to fix. */
  problems: Problem[] | null = null;
  /** The change being applied now. */
  current: number | undefined;

  constructor(c: pg.PoolClient) { this.c = c; }

  /** A problem: stop here, or note it and go on when collecting. */
  fail(e: MosaicError, change?: number): void {
    if (!this.problems) throw e;
    if (!this.problems.some((p) => p.message === e.message)) this.problems.push(change === undefined ? { status: e.status, message: e.message } : { status: e.status, message: e.message, change });
  }

  /** A row as people know it: its table and its first text value, or its id when it has none. */
  async label(r: Rec): Promise<string> {
    const t = this.types.get(r.type);
    if (!t) return r.id;
    for (const f of t.spec.fields) {
      if (f.datatype !== 'text') continue;
      const h = r.fields.get(f.id);
      if (!h) continue;
      const v = await this.value(h);
      if (typeof v === 'string' && v.trim()) return `${t.spec.name} "${v.trim().slice(0, 60)}${v.trim().length > 60 ? '...' : ''}"`;
    }
    return r.head === 0 ? `a new row in ${t.spec.name}${r.key ? ` ($${r.key})` : ''}` : `${t.spec.name} row ${r.id}`;
  }

  async load() {
    const r = await this.c.query<{ type: string; version: number; spec: string }>(
      'SELECT DISTINCT ON (type) type, version, spec FROM ds.type_versions ORDER BY type, version DESC');
    for (const row of r.rows) this.types.set(row.type, { id: row.type, head: row.version, spec: JSON.parse(row.spec), touched: false });
  }

  /** A table by its id, name or an old name. A removed table is found only when asked for (deleted). */
  type(key: unknown, where: string, deleted = false): TypeState {
    if (typeof key !== 'string' || !key) throw bad(`${where}: which table?`);
    const find = (pool: TypeState[]) => pool.find((x) => x.id === key) ?? pool.find((x) => x.spec.name === key) ?? pool.find((x) => x.spec.aliases.includes(key));
    const live = [...this.types.values()].filter((x) => !x.spec.deleted);
    const gone = [...this.types.values()].filter((x) => x.spec.deleted);
    const t = find(deleted ? gone : live);
    if (t) return t;
    if (!deleted && find(gone)) throw bad(`${where}: table "${key}" was removed; restore it first (type_restore)`);
    if (deleted && find(live)) throw bad(`${where}: table "${key}" is not removed`);
    throw bad(`${where}: no ${deleted ? 'removed ' : ''}table "${key}" (tables: ${(deleted ? gone : live).map((x) => x.spec.name).join(', ') || 'none'})`);
  }

  touchType(t: TypeState, spec: TypeSpec) {
    if (!t.touched) { t.was = t.spec; t.touched = true; }
    t.spec = spec;
    this.touchedTypes.add(t.id);
  }

  checkTypeNames() {
    const seen = new Map<string, string>();
    for (const t of this.types.values()) {
      if (t.spec.deleted) continue;
      for (const n of [t.spec.name, ...t.spec.aliases]) {
        const had = seen.get(n);
        if (had && had !== t.id) throw bad(`the table name "${n}" is used twice`);
        seen.set(n, t.id);
      }
    }
  }

  /** A row id, or "$key" for a row made earlier in this change. */
  resolve(ref: unknown, where: string): string {
    if (typeof ref !== 'string') throw bad(`${where}: a row id or $key`);
    if (ref.startsWith('$')) {
      const id = this.keys.get(ref.slice(1));
      if (!id) throw bad(`${where}: ${ref} is not a key made earlier in this change`);
      return id;
    }
    if (!ROW_ID.test(ref)) throw bad(`${where}: "${ref}" is not a row id`);
    return ref;
  }

  async rec(id: string, where: string, mustExist = true): Promise<Rec> {
    const had = this.recs.get(id);
    if (had) return had;
    const r = await this.c.query<{ version: number; type: string; op: 'put' | 'delete'; fields_text: string }>(
      'SELECT version, type, op, fields_text FROM ds.versions WHERE record = $1 ORDER BY version DESC LIMIT 1', [id]);
    const row = r.rows[0];
    if (!row) {
      if (mustExist) throw bad(`${where}: no row ${id}`);
      const rec: Rec = { id, head: 0, headOp: null, type: '', op: 'put', fields: new Map(), orig: new Map(), touched: false, changed: new Set() };
      this.recs.set(id, rec);
      return rec;
    }
    const fields = new Map(Object.entries(JSON.parse(row.fields_text) as Record<string, string>));
    const rec: Rec = { id, head: row.version, headOp: row.op, type: row.type, op: row.op, fields, orig: new Map(fields), touched: false, changed: new Set() };
    this.recs.set(id, rec);
    return rec;
  }

  live(r: Rec): boolean { return r.touched ? r.op === 'put' : r.headOp === 'put'; }

  /** Store a value: its canonical text, kept by hash. */
  put(v: unknown, where: string): string {
    const text = canon(v);
    if (text.length > MAX_VALUE) throw bad(`${where}: a value is at most ${MAX_VALUE} characters`);
    const h = sha(text);
    if (!this.values.has(h)) this.newValues.set(h, text);
    this.values.set(h, text);
    return h;
  }

  /** Whether a file was uploaded (sql/11-files.sql). Files are never removed, so an answer holds. */
  fileSeen = new Map<string, boolean>();
  async fileExists(sha256: string): Promise<boolean> {
    if (!this.fileSeen.has(sha256)) this.fileSeen.set(sha256, Boolean((await this.c.query('SELECT 1 FROM ds.files WHERE sha256 = $1', [sha256])).rowCount));
    return this.fileSeen.get(sha256)!;
  }

  async value(h: string): Promise<unknown> {
    if (!this.values.has(h)) {
      const r = await this.c.query<{ text: string }>('SELECT text FROM ds.blobs WHERE hash = $1', [h]);
      if (!r.rows[0]) throw new MosaicError(500, `missing value ${h}`);
      this.values.set(h, r.rows[0].text);
    }
    return JSON.parse(this.values.get(h)!);
  }
}

// ---- the changes ------------------------------------------------------------------------------------------

function newKey(op: Op, w: Work, where: string): string | undefined {
  if (op.key === undefined) return undefined;
  if (typeof op.key !== 'string' || !/^[A-Za-z0-9_-]{1,40}$/.test(op.key)) throw bad(`${where}: key is a short name (letters, digits, _ and -)`);
  if (w.keys.has(op.key)) throw bad(`${where}: the key "${op.key}" is used twice`);
  return op.key;
}

function checkBase(op: Op, r: { head: number; id: string; touched: boolean }, where: string) {
  if (r.head === 0 || r.touched) return;
  if (op.base === undefined) {
    throw new MosaicError(409, `${where}: say which version of ${r.id} this change is based on (base); it is at version ${r.head} now`, { code: 'base_needed', record: r.id, version: r.head });
  }
  if (!Number.isSafeInteger(op.base)) throw bad(`${where}: base is the version you read`);
  if (op.base !== r.head) {
    throw new MosaicError(409, `${where}: ${r.id} changed since you read it: it is at version ${r.head} now, not ${String(op.base)}. Read it again and redo the change.`, { code: 'row_changed', record: r.id, version: r.head, base: op.base });
  }
}

async function put(w: Work, op: Op, where: string) {
  for (const k of Object.keys(op)) if (!['op', 'type', 'record', 'base', 'fields', 'key'].includes(k)) throw bad(`${where}: unknown "${k}"`);
  const k = newKey(op, w, where);
  let r: Rec;
  if (op.record === undefined) {
    if (op.type === undefined) throw bad(`${where}: a new row needs its table (type)`);
    r = await w.rec(shortId(), where, false);
    r.type = w.type(op.type, where).id;
  } else {
    r = await w.rec(w.resolve(op.record, where), where);
    if (op.type !== undefined && w.type(op.type, where).id !== r.type) throw bad(`${where}: ${r.id} is a row of ${w.types.get(r.type)!.spec.name}; a row stays in its table`);
  }
  if (k) { w.keys.set(k, r.id); r.key = k; }
  r.change = w.current;
  checkBase(op, r, where);
  const spec = w.types.get(r.type)!.spec;
  if (op.fields !== undefined) {
    if (!op.fields || typeof op.fields !== 'object' || Array.isArray(op.fields)) throw bad(`${where}: fields is {column: value}`);
    for (let [name, v] of Object.entries(op.fields as Record<string, unknown>)) {
      const f = findField(spec, name);
      if (!f) { w.fail(bad(`${where}: ${spec.name} has no column "${name}" (columns: ${spec.fields.map((x) => x.name).join(', ')})`), w.current); continue; }
      if (v === null) { r.fields.delete(f.id); r.changed.add(f.id); continue; }
      // A link may name a row made earlier in this change by its key.
      if (f.datatype === 'link' && typeof v === 'string' && v.startsWith('$')) v = w.resolve(v, where);
      if (f.datatype === 'links' && Array.isArray(v)) v = v.map((x) => (typeof x === 'string' && x.startsWith('$') ? w.resolve(x, where) : x));
      const p = valueProblem(f, v);
      if (p) { w.fail(bad(`${where}: ${f.name} must be ${p}`), w.current); continue; }
      r.fields.set(f.id, w.put(v, where));
      r.changed.add(f.id);
    }
  }
  r.op = 'put';
  r.touched = true;
}

async function restore(w: Work, op: Op, where: string) {
  const r = await w.rec(w.resolve(op.record, where), where);
  r.change = w.current;
  checkBase(op, r, where);
  if (!Number.isSafeInteger(op.version)) throw bad(`${where}: version is the one to bring back`);
  const v = await w.c.query<{ type: string; op: string; fields_text: string }>('SELECT type, op, fields_text FROM ds.versions WHERE record = $1 AND version = $2', [r.id, op.version]);
  const row = v.rows[0];
  if (!row) throw bad(`${where}: ${r.id} has no version ${String(op.version)}`);
  if (row.op !== 'put') throw bad(`${where}: version ${String(op.version)} of ${r.id} is a delete; restore the one before it`);
  r.fields = new Map(Object.entries(JSON.parse(row.fields_text) as Record<string, string>));
  for (const f of new Set([...r.fields.keys(), ...r.orig.keys()])) r.changed.add(f);
  r.op = 'put';
  r.touched = true;
}

async function del(w: Work, op: Op, where: string) {
  const r = await w.rec(w.resolve(op.record, where), where);
  r.change = w.current;
  checkBase(op, r, where);
  if (!w.live(r)) throw bad(`${where}: ${r.id} is already deleted`);
  if (r.head === 0) { w.recs.delete(r.id); return; }
  r.op = 'delete';
  r.touched = true;
}

export async function applyOps(w: Work, ops: unknown, numbers?: number[]) {
  if (!Array.isArray(ops) || !ops.length) throw bad('changes is a list of at least one change');
  if (ops.length > MAX_OPS) throw bad(`at most ${MAX_OPS} changes in one commit; split it`);
  for (const [i, raw] of ops.entries()) {
    const n = numbers?.[i] ?? i;
    w.current = n;
    try { await applyOne(w, raw, `change ${n + 1}`); } catch (e) {
      if (!(e instanceof MosaicError) || !w.problems) throw e;
      w.fail(e, n);
    }
  }
  w.current = undefined;
  try { w.checkTypeNames(); } catch (e) { if (e instanceof MosaicError) w.fail(e); else throw e; }
  // A link column names the table it points at by its id, so renaming that table never breaks it.
  for (const id of w.touchedTypes) {
    const t = w.types.get(id)!;
    t.spec = { ...t.spec, fields: t.spec.fields.map((f) => {
      if (!isLinkType(f.datatype) || !f.to || w.types.has(f.to)) return f;
      try { return { ...f, to: w.type(f.to, `table ${t.spec.name}, column ${f.name}: "to"`).id }; } catch (e) {
        if (e instanceof MosaicError && w.problems) { w.fail(e); return f; }
        throw e;
      }
    }) };
  }
}

/** A table change names the version of the table it was read at, like a row edit, so two people never undo each other's table changes. */
function checkTypeBase(op: Op, t: TypeState, where: string) {
  if (t.head === 0 || t.touched) return;
  if (op.base === undefined) {
    throw new MosaicError(409, `${where}: say which version of table ${t.spec.name} this change is based on (base); it is at version ${t.head} now`, { code: 'base_needed', type: t.id, version: t.head });
  }
  if (!Number.isSafeInteger(op.base)) throw bad(`${where}: base is the version of the table you read`);
  if (op.base !== t.head) {
    throw new MosaicError(409, `${where}: table ${t.spec.name} changed since you read it: it is at version ${t.head} now, not ${String(op.base)}. Read it again and redo the change.`, { code: 'table_changed', type: t.id, version: t.head, base: op.base });
  }
}

async function applyOne(w: Work, raw: unknown, where: string) {
    if (!raw || typeof raw !== 'object') throw bad(`${where}: a change is an object with "op"`);
    const op = raw as Op;
    switch (op.op) {
      case 'put': await put(w, op, where); break;
      case 'delete': await del(w, op, where); break;
      case 'restore': await restore(w, op, where); break;
      case 'type_add': {
        const spec = newType(op, where);
        const like = lookAlikes(spec, [...w.types.values()].map((t) => t.spec));
        if (like.length) w.lookAlike.push({ name: spec.name, like });
        const t: TypeState = { id: `t_${shortId()}`, head: 0, spec, touched: false };
        w.types.set(t.id, t);
        w.touchType(t, spec);
        t.was = undefined;
        break;
      }
      case 'type_edit': { const t = w.type(op.type, where); checkTypeBase(op, t, where); w.touchType(t, editType(t.spec, op, where)); break; }
      case 'field_add': {
        const t = w.type(op.type, where);
        const f = newField(op, where);
        const spec = { ...t.spec, fields: [...t.spec.fields, f] };
        checkUniqueNames(spec);
        w.touchType(t, spec);
        break;
      }
      case 'field_edit': { const t = w.type(op.type, where); checkTypeBase(op, t, where); w.touchType(t, editField(t.spec, op, where)); break; }
      case 'field_remove': { const t = w.type(op.type, where); checkTypeBase(op, t, where); w.touchType(t, removeField(t.spec, op, where)); break; }
      case 'field_restore': { const t = w.type(op.type, where); checkTypeBase(op, t, where); w.touchType(t, restoreField(t.spec, op, where)); break; }
      case 'type_remove': case 'type_restore': {
        const back = op.op === 'type_restore';
        const t = w.type(op.type, where, back);
        checkTypeBase(op, t, where);
        for (const k of Object.keys(op)) if (!['op', 'type', 'base'].includes(k)) throw bad(`${where}: unknown "${k}"`);
        const spec: TypeSpec = { ...t.spec };
        if (back) delete spec.deleted; else spec.deleted = true;
        w.touchType(t, spec);
        break;
      }
      default: throw bad(`${where}: unknown op "${String(op.op)}" (put, delete, restore, type_add, type_edit, type_remove, type_restore, field_add, field_edit, field_remove, field_restore)`);
    }
}

// ---- checks at the end of a commit ------------------------------------------------------------------------

/** A row as it will stand: required columns there, every value fits, every link and mention points at a real row, every file was uploaded. */
async function checkRecord(w: Work, r: Rec, deep: boolean, fail: (e: MosaicError) => void = (e) => w.fail(e, r.change)) {
  const t = w.types.get(r.type)!;
  const where = await w.label(r);
  // Values of a column the table no longer has are not carried into a new version (they stay in its history).
  for (const fid of [...r.fields.keys()]) if (!t.spec.fields.some((f) => f.id === fid)) r.fields.delete(fid);
  for (const f of t.spec.fields) {
    const h = r.fields.get(f.id);
    if (!h) {
      if (f.required) fail(bad(`${where}: ${f.name} is required`));
      continue;
    }
    if (!deep && !r.changed.has(f.id)) continue;
    const v = await w.value(h);
    const p = valueProblem(f, v);
    if (p) { fail(bad(`${where}: ${f.name} must be ${p} (it holds ${JSON.stringify(v).slice(0, 80)})`)); continue; }
    for (const sha of filesIn(f, v)) {
      if (!(await w.fileExists(sha))) fail(bad(`${where}: ${f.name} names file ${sha}, which was never uploaded; upload it first`));
    }
    for (const id of pointsAt(f, v)) {
      const target = await w.rec(id, `${where}: ${f.name}`, false);
      const what = isLinkType(f.datatype) ? 'points at' : 'mentions';
      if (!w.live(target) || (target.head === 0 && !target.touched)) { fail(bad(`${where}: ${f.name} ${what} ${id}, which is not a row (or is deleted)`)); continue; }
      if (isLinkType(f.datatype) && target.type !== f.to) {
        fail(bad(`${where}: ${f.name} must point at a row of ${w.types.get(f.to!)?.spec.name}, not ${w.types.get(target.type)?.spec.name}`));
      }
    }
  }
}

/** Live rows of a table that this commit did not touch. */
async function untouchedOfType(w: Work, type: string): Promise<string[]> {
  const r = await w.c.query<{ record: string }>(
    `SELECT h.record FROM (SELECT DISTINCT ON (record) record, type, op FROM ds.versions WHERE type = $1
       ORDER BY record, version DESC) h WHERE h.op = 'put'`, [type]);
  return r.rows.map((x) => x.record).filter((id) => !w.recs.get(id)?.touched);
}

/**
 * Live rows that link to or mention a row: what its "what links here" lists. A first pass finds values whose
 * text holds the id; the second keeps only real links and mentions, in columns the row's table has now.
 */
export async function pointingAt(q: pg.PoolClient | pg.Pool, id: string, opts: { skipHidden?: boolean } = {}): Promise<{ record: string; type: string; field: string; how: 'link' | 'mention' }[]> {
  // skipHidden (what people read): a value a redaction hides (src/redact.ts) never shows as a link or mention. The
  // checks that keep links whole still count it, since it is still in the record.
  const r = await q.query<{ record: string; type: string; fields_text: string }>(
    `SELECT h.record, h.type, h.fields_text FROM (SELECT DISTINCT ON (record) record, type, op, fields_text FROM ds.versions ORDER BY record, version DESC) h
      WHERE h.op = 'put' AND h.record <> $1 AND EXISTS (
        SELECT 1 FROM jsonb_each_text(h.fields_text::jsonb) f JOIN ds.blobs b ON b.hash = f.value WHERE strpos(b.text, $1) > 0
          AND (NOT $2 OR NOT EXISTS (SELECT 1 FROM arb.hidden_values x WHERE x.record = h.record AND x.field = f.key AND x.hash = f.value)))`, [id, Boolean(opts.skipHidden)]);
  if (!r.rows.length) return [];
  const specs = new Map<string, TypeSpec>();
  for (const row of (await q.query<{ type: string; spec: string }>('SELECT DISTINCT ON (type) type, spec FROM ds.type_versions ORDER BY type, version DESC')).rows) specs.set(row.type, JSON.parse(row.spec));
  const out: { record: string; type: string; field: string; how: 'link' | 'mention' }[] = [];
  for (const row of r.rows) {
    const spec = specs.get(row.type)!;
    const fields = JSON.parse(row.fields_text) as Record<string, string>;
    for (const f of spec.fields) {
      const h = fields[f.id];
      if (!h) continue;
      if (opts.skipHidden && (await q.query('SELECT 1 FROM arb.hidden_values WHERE record = $1 AND field = $2 AND hash = $3', [row.record, f.id, h])).rowCount) continue;
      const text = (await q.query<{ text: string }>('SELECT text FROM ds.blobs WHERE hash = $1', [h])).rows[0]?.text;
      if (!text || !text.includes(id)) continue;
      if (pointsAt(f, JSON.parse(text)).includes(id)) out.push({ record: row.record, type: spec.name, field: f.name, how: isLinkType(f.datatype) ? 'link' : 'mention' });
    }
  }
  return out;
}

export async function finish(w: Work): Promise<void> {
  const recs = [...w.recs.values()].filter((r) => r.touched);
  // A removed table holds no live rows, and no live table's link column points at it.
  for (const r of recs) if (r.op === 'put' && w.types.get(r.type)?.spec.deleted) w.fail(bad(`${await w.label(r)}: its table ${w.types.get(r.type)!.spec.name} is removed`), r.change);
  for (const id of w.touchedTypes) {
    const t = w.types.get(id)!;
    if (t.spec.deleted) {
      const left = (await untouchedOfType(w, id)).length;
      if (left) w.fail(bad(`table ${t.spec.name} can't be removed while it has rows: ${left} left. Delete them first, in the same proposal or before.`));
      for (const o of w.types.values()) {
        if (o.spec.deleted || o.id === id) continue;
        for (const f of o.spec.fields) if (isLinkType(f.datatype) && f.to === id) w.fail(bad(`table ${t.spec.name} can't be removed: ${o.spec.name}.${f.name} points at it. Change or remove that column first.`));
      }
    } else {
      if (!t.spec.fields.length) w.fail(bad(`table ${t.spec.name} has no columns left; a table keeps at least one`));
      for (const f of t.spec.fields) if (isLinkType(f.datatype) && f.to && w.types.get(f.to)?.spec.deleted) w.fail(bad(`table ${t.spec.name}: ${f.name} points at ${w.types.get(f.to)!.spec.name}, which is removed`));
    }
  }
  for (const r of recs) if (r.op === 'put') await checkRecord(w, r, w.touchedTypes.has(r.type));
  // Every other live row of a changed table must still fit it, or the change is refused.
  for (const id of w.touchedTypes) {
    const t = w.types.get(id)!;
    if (t.head === 0) continue;
    const broken: string[] = [];
    for (const rid of await untouchedOfType(w, id)) {
      const r = await w.rec(rid, 'check');
      await checkRecord(w, r, true, (e) => { broken.push(e.message); });
      if (broken.length >= 6) break;
    }
    if (broken.length) {
      w.fail(bad(`this change to table ${t.spec.name} would break rows already there: ${broken.slice(0, 5).join('; ')}${broken.length > 5 ? '; and more' : ''}. Change those rows in the same proposal, or change the table another way.`));
    }
  }
  // Nothing may point at a deleted row: a row others link to or mention stays until they change.
  for (const r of recs) {
    if (r.op !== 'delete') continue;
    for (const p of await pointingAt(w.c, r.id)) {
      const other = w.recs.get(p.record);
      if (other?.touched) {
        // Changed in this same commit: it counts as it will stand.
        if (!w.live(other)) continue;
        const t = w.types.get(other.type)!;
        let still = false;
        for (const f of t.spec.fields) { const h = other.fields.get(f.id); if (h && pointsAt(f, await w.value(h)).includes(r.id)) still = true; }
        if (!still) continue;
      }
      const by = await w.label(await w.rec(p.record, 'check'));
      w.fail(bad(`${await w.label(r)} can't be deleted: ${by} ${p.how === 'link' ? 'links to' : 'mentions'} it in ${p.field}. Change that first, in the same proposal or before.`), r.change);
    }
  }
}

// ---- writing the commit -----------------------------------------------------------------------------------

export type Written = {
  seq: number; hash: string; at: string;
  records: { id: string; key?: string; version: number; table: string; op: string }[];
  tables: { id: string; name: string; version: number }[];
  look_alike_tables: { name: string; like: string[] }[];
};

function kindOf(w: Work): 'schema' | 'change' {
  return w.touchedTypes.size ? 'schema' : 'change';
}

/** What a merge adds to a commit's header: the proposal and revision it merges, who merged it, and everyone credited. */
export type MergeOf = { proposal: { num: number; rev: number }; merged_by: Author; authors: Author[] };

/** Write the commit. Only a merge calls this (src/proposals.ts); the database refuses a commit that is not one. */
export async function write(w: Work, a: Author, message: unknown, merge: MergeOf): Promise<Written> {
  if (typeof message !== 'string' || !message.trim() || message.length > 4000) throw bad('message says what changed and why (up to 4000 characters)');
  if (typeof a.person !== 'string' || !a.person || typeof a.name !== 'string' || !a.name.trim()) throw bad('a commit needs its author (person and name)');
  const c = w.c;
  const head = (await c.query<{ seq: string; hash: string }>('SELECT seq, hash FROM ds.commits ORDER BY seq DESC LIMIT 1')).rows[0];
  const seq = head ? Number(head.seq) + 1 : 1;
  const types = [...w.touchedTypes].map((id) => {
    const t = w.types.get(id)!;
    const spec = canon(t.spec);
    return { type: id, version: t.head + 1, spec, specHash: sha(spec), name: t.spec.name };
  });
  const typeVersion = (id: string) => types.find((t) => t.type === id)?.version ?? w.types.get(id)!.head;
  const versions = [...w.recs.values()].filter((r) => r.touched).map((r) => {
    const map: Record<string, string> = {};
    if (r.op === 'put') for (const [k, h] of r.fields) map[k] = h;
    const fieldsText = canon(map);
    return { rec: r, record: r.id, version: r.head + 1, type: r.type, typeVersion: typeVersion(r.type), op: r.op, fieldsText, dataHash: sha(fieldsText) };
  });
  const kind = kindOf(w);
  const header = canon({
    v: 2, seq, parent: head?.hash ?? null, at: w.at, kind, message,
    author: { person: a.person, name: a.name },
    proposal: merge.proposal, merged_by: { person: merge.merged_by.person, name: merge.merged_by.name },
    authors: merge.authors.map((x) => ({ person: x.person, name: x.name })),
    versions: versions.map((v) => ({ record: v.record, version: v.version, type: v.type, type_version: v.typeVersion, op: v.op, data: v.dataHash })),
    types: types.map((t) => ({ type: t.type, version: t.version, spec: t.specHash })),
  });
  const hash = sha(header);
  for (const [h, text] of w.newValues) {
    await c.query('INSERT INTO ds.blobs (hash, text, bytes) VALUES ($1, $2, 0) ON CONFLICT (hash) DO NOTHING', [h, text]);
  }
  await c.query('INSERT INTO ds.commits (seq, hash, parent, header, at, person, name, kind, message) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)',
    [seq, hash, head?.hash ?? null, header, w.at, a.person, a.name, kind, message]);
  for (const t of types) {
    await c.query('INSERT INTO ds.type_versions (type, version, commit_seq, spec, spec_hash) VALUES ($1, $2, $3, $4, $5)', [t.type, t.version, seq, t.spec, t.specHash]);
  }
  for (const v of versions) {
    await c.query('INSERT INTO ds.versions (record, version, commit_seq, type, type_version, op, fields_text, data_hash) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
      [v.record, v.version, seq, v.type, v.typeVersion, v.op, v.fieldsText, v.dataHash]);
  }
  return {
    seq, hash, at: w.at,
    records: versions.map((v) => ({ id: v.record, key: v.rec.key, version: v.version, table: w.types.get(v.type)!.spec.name, op: v.op })),
    tables: types.map((t) => ({ id: t.type, name: t.name, version: t.version })),
    look_alike_tables: w.lookAlike,
  };
}
