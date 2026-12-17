// Reading the record (README.md, "How the record works"): the tables, a table's rows, one row at any version,
// its history, what changed between two versions, what links to it, and the log of commits. Values come back
// by column name, as the table names them now, so a renamed column still reads under its new name.
//
// Redacted content (src/redact.ts) never comes back from here: a hidden value reads as a marker,
// {redacted: true, note: "Redacted by Arbitration: <reason>", ...}, a redacted proposal's commit message reads as
// that note, and filters and searches never match a hidden value.
import type pg from 'pg';
import { bad, MosaicError } from './errors.ts';
import { ROW_ID } from './ids.ts';
import { pointingAt } from './record.ts';
import { hiddenAt, hiddenProposals, hiddenValues, marker, note, scrubber, type Hidden } from './redact.ts';
import { fieldName, findField, isDate, type FieldSpec, type TypeSpec } from './schema.ts';
import { stampsFor } from './stamps.ts';
import { stampedBy } from './person-stamps.ts';

type Q = pg.Pool | pg.PoolClient;

export type Table = { id: string; name: string; description: string; version: number; rows: number; spec: TypeSpec };

async function specs(q: Q): Promise<Map<string, { version: number; spec: TypeSpec }>> {
  const r = await q.query<{ type: string; version: number; spec: string }>('SELECT DISTINCT ON (type) type, version, spec FROM ds.type_versions ORDER BY type, version DESC');
  return new Map(r.rows.map((x) => [x.type, { version: x.version, spec: JSON.parse(x.spec) as TypeSpec }]));
}

async function tableOf(q: Q, key: string): Promise<{ id: string; spec: TypeSpec }> {
  for (const [id, t] of await specs(q)) if (!t.spec.deleted && (id === key || t.spec.name === key || t.spec.aliases.includes(key))) return { id, spec: t.spec };
  throw bad(`no table "${key}"`);
}

/** Every table with what it means and how many live rows it has; with removed, the removed ones too. */
export async function tables(q: Q, opts: { removed?: boolean } = {}): Promise<Table[]> {
  const all = await specs(q);
  const counts = await q.query<{ type: string; n: string }>(
    `SELECT type, count(*) AS n FROM (SELECT DISTINCT ON (record) record, type, op FROM ds.versions ORDER BY record, version DESC) h WHERE op = 'put' GROUP BY type`);
  const n = new Map(counts.rows.map((x) => [x.type, Number(x.n)]));
  return [...all].filter(([, t]) => opts.removed || !t.spec.deleted).map(([id, t]) => ({ id, name: t.spec.name, description: t.spec.description, version: t.version, rows: n.get(id) ?? 0, spec: t.spec }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** A row version's values by column name. With mask, a value hidden in that row reads as a marker, and is never read. */
async function values(q: Q, fieldsText: string, spec: TypeSpec, mask?: { record: string; hidden: Hidden }): Promise<Record<string, unknown>> {
  const ids = JSON.parse(fieldsText) as Record<string, string>;
  const hide = (fid: string, h: string) => (mask ? hiddenAt(mask.hidden, mask.record, fid, h) : undefined);
  const hashes = Object.entries(ids).filter(([fid, h]) => !hide(fid, h)).map(([, h]) => h);
  const texts = new Map<string, string>();
  if (hashes.length) {
    for (const b of (await q.query<{ hash: string; text: string }>('SELECT hash, text FROM ds.blobs WHERE hash = ANY($1)', [hashes])).rows) texts.set(b.hash, b.text);
  }
  const out: Record<string, unknown> = {};
  for (const [fid, h] of Object.entries(ids)) {
    // A removed column's value stays in the row's history but is no longer read.
    const name = spec.fields.find((f) => f.id === fid)?.name;
    if (!name) continue;
    const i = hide(fid, h);
    out[name] = i ? marker(i) : JSON.parse(texts.get(h)!);
  }
  return out;
}

/** SQL: true when this row's value in this column is not hidden by a redaction. */
const notHidden = (record: string, field: string, hash: string) =>
  `NOT EXISTS (SELECT 1 FROM arb.hidden_values x WHERE x.record = ${record} AND x.field = ${field} AND x.hash = ${hash})`;

/**
 * A commit's message, or the note in its place when the proposal it merged is redacted, with any hidden value it
 * quotes taken out.
 */
async function messages<T extends { message: string; proposal: number | null }>(q: Q, list: T[]): Promise<T[]> {
  const hidden = await hiddenProposals(q, list.map((x) => x.proposal));
  const clean = await scrubber(q);
  return list.map((x) => { const i = x.proposal === null ? undefined : hidden.get(x.proposal); return i ? { ...x, message: note(i), redacted: true } : { ...x, message: clean(x.message) }; });
}

/** Live rows of a table, newest change first. q finds words in any value. */
// ---- filtering rows (README.md, "Filtering rows") -------------------------------------------------------------

export const MAX_PAGE = 1000;
const OPS = ['=', '!=', '<', '<=', '>', '>=', '~', ':empty', ':not-empty'] as const;
type Op = typeof OPS[number];
/** Which operators each kind of column takes. */
const OPS_FOR: Record<string, Op[]> = {
  number: ['=', '!=', '<', '<=', '>', '>=', ':empty', ':not-empty'], integer: ['=', '!=', '<', '<=', '>', '>=', ':empty', ':not-empty'],
  date: ['=', '!=', '<', '<=', '>', '>=', ':empty', ':not-empty'], datetime: ['=', '!=', '<', '<=', '>', '>=', ':empty', ':not-empty'],
  text: ['=', '!=', '~', ':empty', ':not-empty'], url: ['=', '!=', '~', ':empty', ':not-empty'], enum: ['=', '!=', ':empty', ':not-empty'],
  boolean: ['=', '!=', ':empty', ':not-empty'], link: ['=', '!=', ':empty', ':not-empty'], file: ['=', '!=', ':empty', ':not-empty'],
  list: ['=', '!=', '~', ':empty', ':not-empty'], links: ['=', '!=', ':empty', ':not-empty'], files: ['=', '!=', ':empty', ':not-empty'],
};
const ARRAYS = new Set(['list', 'links', 'files']);
export type Filter = { field: FieldSpec; op: Op; value: string | number | boolean | null };

const columnsOf = (spec: TypeSpec) => spec.fields.map((f) => f.name).join(', ');
const an = (w: string) => `${/^[aeiou]/.test(w) ? 'an' : 'a'} ${w}`;

/**
 * One filter, written like year>=2020, name~privacy, where=k3j9p2m7qx, summary:empty. "field=" with nothing after
 * means empty, and "field!=" not empty. The value is read as the column's kind says, and refused when it can't be.
 */
export function parseFilter(spec: TypeSpec, raw: string): Filter {
  const m = /^\s*([^\s=!<>~:]+)\s*(:empty|:not-empty|!=|<=|>=|=|<|>|~)([\s\S]*)$/.exec(raw);
  if (!m) throw bad(`"${raw}" is not a filter; write it like name=value, with one of ${OPS.join(' ')}`);
  const field = findField(spec, m[1]!);
  if (!field || field.id === m[1]) throw bad(`${spec.name} has no column "${m[1]}"; its columns are ${columnsOf(spec)}`);
  let op = m[2] as Op;
  const text = m[3]!.trim();
  if (op.startsWith(':') && text) throw bad(`"${raw}": ${op} takes no value`);
  if (!text && op === '=') op = ':empty';
  else if (!text && op === '!=') op = ':not-empty';
  const ok = OPS_FOR[field.datatype] ?? [];
  if (!ok.includes(op)) throw bad(`"${raw}": ${field.name} is ${an(field.datatype)} column; it takes ${ok.join(' ')}`);
  if (op.startsWith(':')) return { field, op, value: null };
  if (!text) throw bad(`"${raw}": say what to compare ${field.name} with`);
  const no = (what: string) => bad(`"${raw}": ${field.name} is ${an(field.datatype)} column; "${text}" is not ${what}`);
  let value: string | number | boolean = text;
  switch (field.datatype) {
    case 'number': case 'integer': {
      const n = Number(text);
      if (!Number.isFinite(n) || !/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(text)) throw no('a number');
      value = n;
      break;
    }
    case 'boolean': {
      const t = text.toLowerCase();
      if (['true', 'yes', '1'].includes(t)) value = true;
      else if (['false', 'no', '0'].includes(t)) value = false;
      else throw no('true or false');
      break;
    }
    case 'date': if (!isDate(text)) throw no('a date like 2026-12-07'); break;
    case 'datetime': if (!/^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/.test(text) || Number.isNaN(Date.parse(text))) throw no('a time like 2026-12-07T09:30:00Z'); break;
    case 'link': case 'links': if (!ROW_ID.test(text)) throw no('a row id, ten characters like k3j9p2m7qx'); break;
    case 'file': case 'files': if (!/^[0-9a-f]{64}$/.test(text)) throw no('a sha256, 64 characters 0-9 and a-f'); break;
    case 'enum': if (!(field.options ?? []).includes(text)) throw no(`one of: ${(field.options ?? []).join(', ')}`); break;
  }
  return { field, op, value };
}

const likeOf = (s: string) => `%${s.replace(/[\\%_]/g, '\\$&')}%`;

/** SQL for the filters and the sort, over a row's current values (h.fields_text). Every value is a parameter. */
function filterSql(spec: TypeSpec, filters: Filter[], sort: string | undefined, params: unknown[]) {
  const p = (v: unknown) => { params.push(v); return `$${params.length}`; };
  // A column's value as jsonb, or NULL when the row has none.
  // A hidden value counts as empty: no filter or sort ever finds a row by what a redaction hides.
  const val = (f: FieldSpec) => { const id = p(f.id); return `(SELECT b.text::jsonb FROM ds.blobs b WHERE b.hash = h.fields_text::jsonb ->> ${id} AND ${notHidden('h.record', id, 'b.hash')})`; };
  const typed = (f: FieldSpec, v: string) => {
    switch (f.datatype) {
      case 'number': case 'integer': return `(${v} #>> '{}')::numeric`;
      case 'datetime': return `(${v} #>> '{}')::timestamptz`;
      case 'boolean': return `(${v} #>> '{}')::boolean`;
      default: return `((${v} #>> '{}') COLLATE "C")`;
    }
  };
  const cast = (f: FieldSpec) => (f.datatype === 'number' || f.datatype === 'integer' ? '::numeric' : f.datatype === 'datetime' ? '::timestamptz' : f.datatype === 'boolean' ? '::boolean' : '::text');
  const where: string[] = [];
  for (const x of filters) {
    const v = val(x.field);
    if (x.op === ':empty') { where.push(`${v} IS NULL`); continue; }
    if (x.op === ':not-empty') { where.push(`${v} IS NOT NULL`); continue; }
    if (ARRAYS.has(x.field.datatype)) {
      if (x.op === '~') where.push(`EXISTS (SELECT 1 FROM jsonb_array_elements_text(${v}) e WHERE e ILIKE ${p(likeOf(String(x.value)))})`);
      else where.push(`${x.op === '!=' ? 'NOT ' : ''}COALESCE(${v} ? ${p(String(x.value))}, false)`);
      continue;
    }
    if (x.op === '~') { where.push(`(${v} #>> '{}') ILIKE ${p(likeOf(String(x.value)))}`); continue; }
    const cmp = `${typed(x.field, v)} ${x.op === '!=' ? '=' : x.op} ${p(x.value)}${cast(x.field)}`;
    where.push(x.op === '!=' ? `(${cmp}) IS NOT TRUE` : cmp);
  }
  const nWhere = params.length;
  let order = 'c.seq DESC, h.record';
  if (sort) {
    const desc = sort.startsWith('-');
    const name = sort.replace(/^[-+]/, '');
    const f = findField(spec, name);
    if (!f || f.id === name) throw bad(`can't sort by "${name}": ${spec.name} has no such column; its columns are ${columnsOf(spec)}`);
    if (ARRAYS.has(f.datatype)) throw bad(`can't sort by ${f.name}: it holds a list`);
    order = `${typed(f, val(f))} ${desc ? 'DESC' : 'ASC'} NULLS LAST, h.record`;
  }
  return { where: where.length ? `AND ${where.join(' AND ')}` : '', order, nWhere };
}

/**
 * A table's live rows, newest change first, or sorted by a column (sort=year, or -year for the largest first),
 * only those that match every filter (parseFilter) and, with q, have those words in any value. A page holds at
 * most MAX_PAGE rows; offset pages on, and next says where the next page starts (null on the last).
 */
export async function rows(q: Q, table: string, opts: { q?: string; limit?: number; offset?: number; where?: string[]; sort?: string } = {}) {
  const t = await tableOf(q, table);
  const limit = Math.min(Math.max(opts.limit ?? 100, 1), MAX_PAGE);
  const offset = Math.max(opts.offset ?? 0, 0);
  if (!Number.isSafeInteger(limit) || !Number.isSafeInteger(offset)) throw bad('limit and offset are whole numbers');
  if ((opts.where?.length ?? 0) > 20) throw bad('at most 20 filters');
  const filters = (opts.where ?? []).map((w) => parseFilter(t.spec, w));
  const params: unknown[] = [t.id, opts.q?.trim() ? likeOf(opts.q.trim()) : null];
  const f = filterSql(t.spec, filters, opts.sort || undefined, params);
  const from = `FROM (SELECT DISTINCT ON (record) record, version, type, op, fields_text, commit_seq FROM ds.versions
        WHERE type = $1 ORDER BY record, version DESC) h JOIN ds.commits c ON c.seq = h.commit_seq
      WHERE h.op = 'put' AND ($2::text IS NULL OR EXISTS (SELECT 1 FROM jsonb_each_text(h.fields_text::jsonb) f JOIN ds.blobs b ON b.hash = f.value
        WHERE b.text ILIKE $2 AND ${notHidden('h.record', 'f.key', 'f.value')})) ${f.where}`;
  const total = Number((await q.query<{ n: string }>(`SELECT count(*) AS n ${from}`, params.slice(0, f.nWhere))).rows[0]!.n);
  const r = await q.query<{ record: string; version: number; fields_text: string; at: Date }>(
    `SELECT h.record, h.version, h.fields_text, c.at ${from} ORDER BY ${f.order} LIMIT ${limit} OFFSET ${offset}`, params);
  const hidden = await hiddenValues(q, r.rows.map((x) => x.record));
  const out = [];
  for (const x of r.rows) out.push({ id: x.record, version: x.version, changed_at: x.at.toISOString(), fields: await values(q, x.fields_text, t.spec, { record: x.record, hidden }) });
  return { table: t.spec.name, total, offset, rows: out, next: offset + out.length < total ? offset + out.length : null };
}

/** Live rows in every table (or one) with these words in any value, newest change first, each with its title. */
export async function search(q: Q, words: string, opts: { limit?: number; table?: string } = {}) {
  const w = words.trim();
  if (w.length < 2) throw bad('search for at least 2 characters');
  if (w.length > 200) throw bad('search for at most 200 characters');
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const type = opts.table ? (await tableOf(q, opts.table)).id : null;
  const r = await q.query<{ record: string; version: number; type: string; fields_text: string; at: Date }>(
    `SELECT h.record, h.version, h.type, h.fields_text, c.at FROM (SELECT DISTINCT ON (record) record, version, type, op, fields_text, commit_seq FROM ds.versions
        WHERE ($3::text IS NULL OR type = $3) ORDER BY record, version DESC) h JOIN ds.commits c ON c.seq = h.commit_seq
      WHERE h.op = 'put' AND EXISTS (SELECT 1 FROM jsonb_each_text(h.fields_text::jsonb) f JOIN ds.blobs b ON b.hash = f.value
        WHERE b.text ILIKE $1 AND ${notHidden('h.record', 'f.key', 'f.value')})
      ORDER BY c.seq DESC, h.record LIMIT $2`, [likeOf(w), limit, type]);
  const all = await specs(q);
  const hidden = await hiddenValues(q, r.rows.map((x) => x.record));
  const out = [];
  for (const x of r.rows) {
    const spec = all.get(x.type)!.spec;
    const fields = await values(q, x.fields_text, spec, { record: x.record, hidden });
    const f = spec.fields.find((f) => f.datatype === 'text' && typeof fields[f.name] === 'string');
    out.push({ id: x.record, table: spec.name, version: x.version, changed_at: x.at.toISOString(), title: f ? String(fields[f.name]).slice(0, 120) : x.record, fields });
  }
  return { q: w, rows: out };
}

function rowId(id: unknown): string {
  if (typeof id !== 'string' || !ROW_ID.test(id)) throw bad('a row id is ten characters');
  return id;
}

/** One row as it stands, or at an older version, with who made that version, when and why. */
export async function row(q: Q, id: unknown, version?: number) {
  const rid = rowId(id);
  const r = await q.query<{ version: number; type: string; op: string; fields_text: string; seq: string; at: Date; person: string; name: string; message: string; proposal: number | null }>(
    `SELECT v.version, v.type, v.op, v.fields_text, c.seq, c.at, c.person, c.name, c.message, (c.header_j->'proposal'->>'num')::int AS proposal
       FROM ds.versions v JOIN ds.commits c ON c.seq = v.commit_seq
      WHERE v.record = $1 AND ($2::int IS NULL OR v.version = $2) ORDER BY v.version DESC LIMIT 1`, [rid, version ?? null]);
  const x = r.rows[0];
  if (!x) throw bad(version ? `row ${rid} has no version ${version}` : `no row ${rid}`);
  const latest = (await q.query<{ v: number }>('SELECT max(version) AS v FROM ds.versions WHERE record = $1', [rid])).rows[0]!.v;
  const t = (await specs(q)).get(x.type)!;
  const hidden = await hiddenValues(q, [rid]);
  const [m] = await messages(q, [{ message: x.message, proposal: x.proposal }]);
  // Which of the row's versions are redacted now, and why: a value they hid reads as a marker wherever it still is.
  const red = (await q.query<{ id: string; target: string; reason: string; name: string }>(
    "SELECT id, target, reason, name FROM arb.active WHERE kind = 'version' AND target LIKE $1 ORDER BY id", [`${rid}@%`])).rows;
  return {
    id: rid, table: t.spec.name, version: x.version, latest, deleted: x.op === 'delete',
    fields: x.op === 'put' ? await values(q, x.fields_text, t.spec, { record: rid, hidden }) : {},
    by: { person: x.person, name: x.name }, at: x.at.toISOString(), why: m!.message, commit: Number(x.seq),
    redactions: red.map((r) => ({ thing: r.target, version: Number(r.target.split('@')[1]), redaction: Number(r.id), note: note({ name: r.name, reason: r.reason }), reason: r.reason, by: r.name })),
  };
}

/** Every version of a row, newest first: who, when, why, and which columns each changed. */
export async function history(q: Q, id: unknown) {
  const rid = rowId(id);
  const r = await q.query<{ version: number; type: string; op: string; fields_text: string; seq: string; at: Date; person: string; name: string; message: string; authors: { person: string; name: string }[] | null; proposal: number | null }>(
    `SELECT v.version, v.type, v.op, v.fields_text, c.seq, c.at, c.person, c.name, c.message, c.header_j->'authors' AS authors,
            (c.header_j->'proposal'->>'num')::int AS proposal
       FROM ds.versions v JOIN ds.commits c ON c.seq = v.commit_seq
      WHERE v.record = $1 ORDER BY v.version`, [rid]);
  if (!r.rows.length) throw bad(`no row ${rid}`);
  const all = await specs(q);
  const why = new Map((await messages(q, r.rows.map((x) => ({ message: x.message, proposal: x.proposal, seq: x.seq })))).map((x) => [x.seq, x.message]));
  let prev: Record<string, string> = {};
  const out = [];
  for (const x of r.rows) {
    const spec = all.get(x.type)!.spec;
    const now = x.op === 'put' ? (JSON.parse(x.fields_text) as Record<string, string>) : {};
    const changed = [...new Set([...Object.keys(prev), ...Object.keys(now)])].filter((k) => prev[k] !== now[k])
      .map((fid) => fieldName(spec, fid));
    // Everyone credited in the merge that made this version (a proposal's author and anyone whose suggestion went in).
    const authors = x.authors?.length ? x.authors : [{ person: x.person, name: x.name }];
    out.push({ version: x.version, op: x.op, changed, by: { person: x.person, name: x.name }, authors, proposal: x.proposal, at: x.at.toISOString(), why: why.get(x.seq) ?? x.message, commit: Number(x.seq) });
    prev = now;
  }
  return out.reverse();
}

/** What changed in a row between two versions (default: the newest against the one before), column by column. */
export async function diff(q: Q, id: unknown, from?: number, to?: number) {
  const rid = rowId(id);
  const b = await row(q, rid, to);
  const fromV = from ?? b.version - 1;
  const a = fromV >= 1 ? await row(q, rid, fromV) : null;
  const before = a?.fields ?? {};
  const after = b.fields;
  const changes: { column: string; from: unknown; to: unknown }[] = [];
  for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const x = before[k] ?? null, y = after[k] ?? null;
    if (JSON.stringify(x) !== JSON.stringify(y)) changes.push({ column: k, from: x, to: y });
  }
  return { id: rid, table: b.table, from: a?.version ?? 0, to: b.version, changes };
}

/** The rows that link to this one or mention it in their text, like a wiki's "what links here". */
export async function linksHere(q: Q, id: unknown) {
  return pointingAt(q, rowId(id), { skipHidden: true });
}

/** The commits, newest first: who, when, why, and how much each wrote. */
export async function log(q: Q, opts: { limit?: number; before?: number } = {}) {
  const r = await q.query<{ seq: string; hash: string; at: Date; person: string; name: string; kind: string; message: string; rows: string; tables: string; authors: Person[] | null; proposal: number | null; rev: number | null }>(
    `SELECT seq, hash, at, person, name, kind, message, jsonb_array_length(COALESCE(header_j->'versions', '[]')) AS rows,
            jsonb_array_length(COALESCE(header_j->'types', '[]')) AS tables, header_j->'authors' AS authors, (header_j->'proposal'->>'num')::int AS proposal,
            (header_j->'proposal'->>'rev')::int AS rev
       FROM ds.commits WHERE ($1::bigint IS NULL OR seq < $1) ORDER BY seq DESC LIMIT $2`,
    [opts.before ?? null, Math.min(Math.max(opts.limit ?? 50, 1), 500)]);
  const why = await messages(q, r.rows.map((x) => ({ message: x.message, proposal: x.proposal })));
  const st = await stampsFor(q, r.rows.map((x) => Number(x.seq)));
  const people = await stampedBy(q, r.rows.filter((x) => x.proposal !== null && x.rev !== null).map((x) => ({ num: x.proposal!, rev: x.rev! })));
  return r.rows.map((x, i) => ({
    seq: Number(x.seq), hash: x.hash, at: x.at.toISOString(), by: { person: x.person, name: x.name }, authors: x.authors?.length ? x.authors : [{ person: x.person, name: x.name }],
    proposal: x.proposal, kind: x.kind, why: why[i]!.message, rows: Number(x.rows), tables: Number(x.tables),
    stamp: st.get(Number(x.seq)) ?? null,
    stamped_by: x.proposal !== null ? people.get(`${x.proposal}:${x.rev}`) ?? [] : [],
  }));
}

type Person = { person: string; name: string };

/** One commit whole: what it says, the proposal it merged, who merged it, everyone credited, and every row it changed. */
export async function commit(q: Q, seq: unknown) {
  if (!Number.isSafeInteger(seq) || (seq as number) < 1) throw bad('a commit is a number');
  const c = (await q.query<{ seq: string; hash: string; parent: string | null; at: Date; person: string; name: string; kind: string; message: string; header_j: Record<string, unknown> }>(
    'SELECT seq, hash, parent, at, person, name, kind, message, header_j FROM ds.commits WHERE seq = $1', [seq])).rows[0];
  if (!c) throw new MosaicError(404, `no commit #${String(seq)}`);
  const vs = (await q.query<{ record: string; version: number; op: string; type: string }>(
    'SELECT record, version, op, type FROM ds.versions WHERE commit_seq = $1 ORDER BY type, record', [seq])).rows;
  const tv = (await q.query<{ type: string; version: number }>('SELECT type, version FROM ds.type_versions WHERE commit_seq = $1 ORDER BY type', [seq])).rows;
  const all = await specs(q);
  const names = await titles(q, vs.map((v) => v.record));
  const h = c.header_j;
  const by = { person: c.person, name: c.name };
  const [m] = await messages(q, [{ message: c.message, proposal: (h.proposal as { num: number } | undefined)?.num ?? null }]);
  return {
    seq: Number(c.seq), hash: c.hash, parent: c.parent, at: c.at.toISOString(), kind: c.kind, message: m!.message, ...(m!.message !== c.message ? { redacted: true } : {}), by,
    merged_by: (h.merged_by as Person | undefined) ?? null, proposal: (h.proposal as { num: number; rev: number } | undefined) ?? null,
    authors: (h.authors as Person[] | undefined)?.length ? h.authors as Person[] : [by],
    records: vs.map((v) => ({ id: v.record, table: all.get(v.type)?.spec.name ?? v.type, title: names[v.record]?.title ?? v.record, version: v.version, op: v.op })),
    tables: tv.map((t) => ({ id: t.type, name: all.get(t.type)?.spec.name ?? t.type, version: t.version })),
    // Mosaic's signature over this commit's hash (src/stamps.ts), or null before it is stamped.
    stamp: (await stampsFor(q, [Number(c.seq)])).get(Number(c.seq)) ?? null,
    // People's own stamps (src/person-stamps.ts): the merged revision's author's, then the merger's.
    stamped_by: await (async () => {
      const pr = h.proposal as { num: number; rev: number } | undefined;
      return pr ? (await stampedBy(q, [pr])).get(`${pr.num}:${pr.rev}`) ?? [] : [];
    })(),
  };
}

/** A short title for each row id: its first text column, for showing links by name. */
export async function titles(q: Q, ids: string[]) {
  const out: Record<string, { table: string; title: string; deleted: boolean }> = {};
  if (!ids.length) return out;
  const all = await specs(q);
  const r = await q.query<{ record: string; type: string; op: string; fields_text: string }>(
    `SELECT DISTINCT ON (record) record, type, op, fields_text FROM ds.versions WHERE record = ANY($1) ORDER BY record, version DESC`, [ids]);
  const hidden = await hiddenValues(q, r.rows.map((x) => x.record));
  for (const x of r.rows) {
    const spec = all.get(x.type)!.spec;
    let title = x.record;
    if (x.op === 'put') {
      // A hidden value is a marker, never a string, so a title skips it for the next text column or the row id.
      const v = await values(q, x.fields_text, spec, { record: x.record, hidden });
      const f = spec.fields.find((f) => f.datatype === 'text' && typeof v[f.name] === 'string');
      if (f) title = String(v[f.name]).slice(0, 120);
    }
    out[x.record] = { table: spec.name, title, deleted: x.op === 'delete' };
  }
  return out;
}
