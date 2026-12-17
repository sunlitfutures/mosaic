// Tables, columns and values (README.md, "Every table means something").
//
// A table (a "type" in the code) and each of its columns has a stable id that never changes. Names are labels:
// a renamed one keeps its old name as an alias, so anyone using the old name still lands on it, and since
// values are stored by column id, a rename never touches a row.
//
// Every table and every column must say what it means. A link column points at another row and must name the
// table it points at, so a law points at a real place and never at loose text; a links column holds several.
// A picklist (enum) column takes only the values on its list. Text can mention a row as [[id|words]]. A file
// column holds a file's sha256 (src/files.ts), and a files column several, so a row can carry its sources.
import { bad } from './errors.ts';
import { shortId, ROW_ID } from './ids.ts';

export const DATATYPES = ['text', 'number', 'integer', 'boolean', 'date', 'datetime', 'url', 'enum', 'list', 'link', 'links', 'file', 'files'] as const;
export type Datatype = typeof DATATYPES[number];

export type FieldSpec = {
  id: string;
  name: string;
  aliases: string[];
  /** What this column means, in plain words. Required. */
  description: string;
  datatype: Datatype;
  required: boolean;
  /** A picklist's allowed values. */
  options?: string[];
  /** A link or links column: the table (its id) it points at. */
  to?: string;
  /** Optional limits, so silly values are refused: a number's or a date's smallest and largest, a text's or list's longest. */
  min?: number | string;
  max?: number | string;
  max_length?: number;
};

export type TypeSpec = {
  name: string;
  aliases: string[];
  /** What one row of this table is, in plain words. Required. */
  description: string;
  fields: FieldSpec[];
  /** Columns taken off the table. Their values stay in the rows' history; they no longer show or take values. */
  removed?: FieldSpec[];
  /** A removed table: its rows and versions stay in history, it takes no rows and is not listed. type_restore brings it back. */
  deleted?: boolean;
};

const NAME = /^[a-z][a-z0-9_]{0,62}$/;
export type Gen = (prefix: string) => string;
export const freshId: Gen = (prefix) => `${prefix}${shortId()}`;

export function checkName(v: unknown, what: string): string {
  if (typeof v !== 'string' || !NAME.test(v)) throw bad(`${what} must be lowercase letters, digits and underscores, starting with a letter (at most 63)`);
  return v;
}

/** The column a name, an old name or an id points at, in this table. */
export function findField(t: TypeSpec, key: string): FieldSpec | undefined {
  return t.fields.find((f) => f.id === key) ?? t.fields.find((f) => f.name === key) ?? t.fields.find((f) => f.aliases.includes(key));
}

/** Every name and old name in a table belongs to one column. */
export function checkUniqueNames(t: TypeSpec) {
  const seen = new Map<string, string>();
  for (const f of t.fields) {
    for (const n of [f.name, ...f.aliases]) {
      const had = seen.get(n);
      if (had && had !== f.id) throw bad(`table ${t.name}: the name "${n}" is already used by another column`);
      seen.set(n, f.id);
    }
  }
}

// ---- values ---------------------------------------------------------------------------------------------

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_TEXT = 200_000;
export const MAX_VALUE = 1_000_000;

export function isDate(s: unknown): s is string {
  if (typeof s !== 'string' || !DATE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

function hasNul(v: unknown): boolean {
  if (typeof v === 'string') return v.includes('\u0000');
  if (Array.isArray(v)) return v.some(hasNul);
  return false;
}

export const isLinkType = (dt: Datatype) => dt === 'link' || dt === 'links';
export const isFileType = (dt: Datatype) => dt === 'file' || dt === 'files';
const SHA256 = /^[0-9a-f]{64}$/;

/** The files (their sha256) a value names, in a file or files column. */
export function filesIn(f: Pick<FieldSpec, 'datatype'>, v: unknown): string[] {
  if (f.datatype === 'file') return typeof v === 'string' ? [v] : [];
  if (f.datatype === 'files') return Array.isArray(v) ? (v as string[]) : [];
  return [];
}

/** A mention of a row in text: [[id]] or [[id|the words shown]]. */
export const MENTION = /\[\[([0-9a-hjkmnp-tv-z]{10})(?:\|([^\]\n]{1,200}))?\]\]/g;

/** The rows a value mentions in its text. */
export function mentions(v: unknown): string[] {
  const out = new Set<string>();
  const walk = (x: unknown) => {
    if (typeof x === 'string') for (const m of x.matchAll(MENTION)) out.add(m[1]!);
    else if (Array.isArray(x)) x.forEach(walk);
  };
  walk(v);
  return [...out];
}

/** The rows a value points at: its links, and the rows its text mentions. */
export function pointsAt(f: Pick<FieldSpec, 'datatype'>, v: unknown): string[] {
  if (f.datatype === 'link') return typeof v === 'string' ? [v] : [];
  if (f.datatype === 'links') return Array.isArray(v) ? (v as string[]) : [];
  if (f.datatype === 'text' || f.datatype === 'list') return mentions(v);
  return [];
}

/** Why a value does not fit a column, or null when it fits. Whether a linked row exists is checked elsewhere. */
export function valueProblem(f: Pick<FieldSpec, 'datatype' | 'options' | 'min' | 'max' | 'max_length'>, v: unknown): string | null {
  return kindProblem(f, v) ?? limitProblem(f, v);
}

/** Whether a value is outside a column's own limits (min, max, max_length), once it is the right kind. */
function limitProblem(f: Pick<FieldSpec, 'datatype' | 'min' | 'max' | 'max_length'>, v: unknown): string | null {
  const n = f.datatype === 'number' || f.datatype === 'integer';
  const d = f.datatype === 'date' || f.datatype === 'datetime';
  if ((n && typeof v === 'number') || (d && typeof v === 'string')) {
    const lo = f.min, hi = f.max;
    if (lo !== undefined && hi !== undefined && (v < lo || v > hi)) return `between ${lo} and ${hi}`;
    if (lo !== undefined && v < lo) return `${lo} or more`;
    if (hi !== undefined && v > hi) return `${hi} or less`;
  }
  if (f.max_length !== undefined) {
    if (typeof v === 'string' && [...v].length > f.max_length) return `at most ${f.max_length} characters (this is ${[...v].length})`;
    if (Array.isArray(v) && v.length > f.max_length) return `at most ${f.max_length} items (this has ${v.length})`;
  }
  return null;
}

function kindProblem(f: Pick<FieldSpec, 'datatype' | 'options'>, v: unknown): string | null {
  if (hasNul(v)) return 'text without NUL characters';
  switch (f.datatype) {
    case 'link': return typeof v === 'string' && ROW_ID.test(v) ? null : 'a link to one row (pick a row)';
    case 'links': return Array.isArray(v) && v.length >= 1 && v.length <= 1000 && v.every((x) => typeof x === 'string' && ROW_ID.test(x)) && new Set(v).size === v.length
      ? null : 'links to different rows, at least one (pick rows)';
    case 'file': return typeof v === 'string' && SHA256.test(v) ? null : 'a file: the sha256 an upload gave';
    case 'files': return Array.isArray(v) && v.length >= 1 && v.length <= 1000 && v.every((x) => typeof x === 'string' && SHA256.test(x)) && new Set(v).size === v.length
      ? null : 'different files, at least one: the sha256 each upload gave';
    case 'text': return typeof v === 'string' && v.length <= MAX_TEXT ? null : `text up to ${MAX_TEXT} characters`;
    case 'number': return typeof v === 'number' && Number.isFinite(v) ? null : 'a number';
    case 'integer': return Number.isSafeInteger(v) ? null : 'a whole number';
    case 'boolean': return typeof v === 'boolean' ? null : 'true or false';
    case 'date': return isDate(v) ? null : 'a date like 2026-12-07';
    case 'datetime': return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v) && !Number.isNaN(Date.parse(v)) ? null : 'a time like 2026-12-07T09:30:00Z';
    case 'url': {
      if (typeof v !== 'string' || v.length > 2000) return 'an http or https address';
      try { const u = new URL(v); return u.protocol === 'https:' || u.protocol === 'http:' ? null : 'an http or https address'; } catch { return 'an http or https address'; }
    }
    case 'enum': return typeof v === 'string' && (f.options ?? []).includes(v) ? null : `one of: ${(f.options ?? []).join(', ')}`;
    case 'list': return Array.isArray(v) && v.length <= 1000 && v.every((x) => typeof x === 'string' && x.length <= 10_000) ? null : 'a list of texts';
  }
}

// ---- names that look alike ------------------------------------------------------------------------------

/** Names that look alike: one inside the other, a plural or -ion away, or a letter or two apart. */
export function nearName(a: string, b: string): boolean {
  if (a === b) return true;
  const stem = (x: string) => x.replace(/_/g, '').replace(/(ies|es|s|ion|ions|ing|ed)$/, '');
  const [sa, sb] = [stem(a), stem(b)];
  if (sa === sb || (sa.length >= 4 && sb.includes(sa)) || (sb.length >= 4 && sa.includes(sb))) return true;
  if (Math.abs(a.length - b.length) > 2) return false;
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0]![j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
  }
  return d[a.length]![b.length]! <= (Math.min(a.length, b.length) >= 6 ? 2 : 1);
}

/** Tables a new one may duplicate: a name alike, or most of its columns the same. Shown as a warning. */
/** What a table change sets, by the part of the table it touches, so two changes to the same part can be told apart. */
export function typeParts(spec: TypeSpec, op: In): Record<string, string> {
  const out: Record<string, string> = {};
  if (op.op === 'type_edit') {
    if (op.name !== undefined) out.name = JSON.stringify(spec.name);
    if (op.description !== undefined) out.description = JSON.stringify(spec.description);
  } else if (op.op === 'field_edit') {
    const f = findField(spec, typeof op.field === 'string' ? op.field : '');
    if (!f) return out;
    for (const k of ['name', 'datatype', 'to', 'options', 'required', 'description', 'min', 'max', 'max_length'] as const) {
      if (op[k] !== undefined) out[`${f.id}.${k}`] = JSON.stringify(f[k] ?? null);
    }
  }
  return out;
}

export function lookAlikes(t: TypeSpec, others: TypeSpec[]): string[] {
  const names = new Set(t.fields.map((f) => f.name));
  const out: string[] = [];
  for (const o of others) {
    const alike = [o.name, ...o.aliases].some((n) => nearName(t.name, n));
    const theirs = new Set(o.fields.flatMap((f) => [f.name, ...f.aliases]));
    const shared = [...names].filter((n) => theirs.has(n)).length;
    const overlap = names.size && o.fields.length ? shared / Math.min(names.size, o.fields.length) : 0;
    if (alike || (shared >= 3 && overlap >= 0.6)) out.push(o.name);
  }
  return out;
}

// ---- changes to tables ----------------------------------------------------------------------------------

type In = Record<string, unknown>;

function datatype(v: unknown, where: string): Datatype {
  if (typeof v !== 'string' || !(DATATYPES as readonly string[]).includes(v)) throw bad(`${where}: datatype must be one of ${DATATYPES.join(', ')}`);
  return v as Datatype;
}

function options(v: unknown, dt: Datatype, where: string): string[] | undefined {
  if (dt !== 'enum') { if (v !== undefined && v !== null) throw bad(`${where}: options are only for picklist (enum) columns`); return undefined; }
  if (!Array.isArray(v) || !v.length || v.length > 500 || !v.every((x) => typeof x === 'string' && x.trim().length >= 1 && x.length <= 200)) {
    throw bad(`${where}: a picklist (enum) column needs options, a list of up to 500 values`);
  }
  return [...new Set(v as string[])];
}

function description(v: unknown, where: string): string {
  if (typeof v !== 'string' || v.trim().length < 3) throw bad(`${where}: say what it means (description), in plain words`);
  if (v.length > 2000) throw bad(`${where}: a description is at most 2000 characters`);
  return v.trim();
}

/** A column's limits: numbers for number and integer columns, dates for date and time columns, a length for text and lists. */
function limits(f: In, dt: Datatype, where: string, into: FieldSpec) {
  const n = dt === 'number' || dt === 'integer';
  const d = dt === 'date' || dt === 'datetime';
  for (const k of ['min', 'max'] as const) {
    const v = f[k];
    if (v === undefined) continue;
    if (v === null) { delete into[k]; continue; }
    if (n && typeof v === 'number' && Number.isFinite(v)) into[k] = v;
    else if (d && isDate(v)) into[k] = v;
    else throw bad(`${where}: ${k} is ${n ? 'a number' : d ? 'a date like 2026-12-07' : 'only for number and date columns'}`);
  }
  if (into.min !== undefined && into.max !== undefined && into.min > into.max) throw bad(`${where}: min is bigger than max`);
  if (f.max_length !== undefined) {
    if (f.max_length === null) delete into.max_length;
    else if ((dt === 'text' || dt === 'list' || dt === 'links' || dt === 'files') && Number.isSafeInteger(f.max_length) && (f.max_length as number) >= 1) into.max_length = f.max_length as number;
    else throw bad(`${where}: max_length is a whole number of characters, for text and list columns`);
  }
  if (!n && !d) { delete into.min; delete into.max; }
  if (dt !== 'text' && dt !== 'list' && dt !== 'links' && dt !== 'files') delete into.max_length;
}

/** A link column must name the table it points at; until a change is done that may be a name, then its id. */
function target(v: unknown, dt: Datatype, where: string): string | undefined {
  if (!isLinkType(dt)) { if (v !== undefined && v !== null) throw bad(`${where}: "to" is only for link and links columns`); return undefined; }
  if (typeof v !== 'string' || !v) throw bad(`${where}: a ${dt} column must say which table it points at ("to")`);
  return v;
}

export function newField(f: In, where: string, gen: Gen = freshId): FieldSpec {
  const dt = datatype(f.datatype, where);
  const spec: FieldSpec = {
    id: gen('f_'), name: checkName(f.name, `${where}: a column's name`), aliases: [],
    description: description(f.description, `${where} (${String(f.name)})`),
    datatype: dt, required: f.required === true,
  };
  const opts = options(f.options, dt, where);
  if (opts) spec.options = opts;
  const to = target(f.to, dt, where);
  if (to) spec.to = to;
  limits(f, dt, where, spec);
  for (const k of Object.keys(f)) if (!['name', 'description', 'datatype', 'required', 'options', 'to', 'min', 'max', 'max_length', 'op', 'type'].includes(k)) throw bad(`${where}: unknown "${k}"`);
  return spec;
}

export function newType(op: In, where: string, gen: Gen = freshId): TypeSpec {
  if (!Array.isArray(op.fields) || !op.fields.length) throw bad(`${where}: a table needs its columns (fields), at least one`);
  if (op.fields.length > 200) throw bad(`${where}: at most 200 columns`);
  const t: TypeSpec = {
    name: checkName(op.name, `${where}: the table's name`), aliases: [],
    description: description(op.description, `${where} (table ${String(op.name)})`),
    fields: (op.fields as In[]).map((f, i) => newField(f ?? {}, `${where} column ${i + 1}`, gen)),
  };
  checkUniqueNames(t);
  return t;
}

/** A column's edit: rename (the old name stays an alias), retype, require, change options, describe. */
export function editField(t: TypeSpec, op: In, where: string): TypeSpec {
  const key = typeof op.field === 'string' ? op.field : '';
  const f = findField(t, key);
  if (!f) throw bad(`${where}: table ${t.name} has no column "${key}"`);
  const g: FieldSpec = { ...f, aliases: [...f.aliases] };
  if (op.name !== undefined && op.name !== f.name) {
    const n = checkName(op.name, `${where}: the new name`);
    if (!g.aliases.includes(g.name)) g.aliases.push(g.name);
    g.aliases = g.aliases.filter((a) => a !== n);
    g.name = n;
  }
  if (op.datatype !== undefined) g.datatype = datatype(op.datatype, where);
  if (isLinkType(g.datatype)) g.to = target(op.to ?? f.to, g.datatype, where);
  else { if (op.to !== undefined) throw bad(`${where}: "to" is only for link and links columns`); delete g.to; }
  if (op.options !== undefined || op.datatype !== undefined) {
    const o = options(op.options ?? (g.datatype === 'enum' ? f.options : undefined), g.datatype, where);
    if (o) g.options = o; else delete g.options;
  }
  if (op.required !== undefined) { if (typeof op.required !== 'boolean') throw bad(`${where}: required is true or false`); g.required = op.required; }
  if (op.description !== undefined) g.description = description(op.description, where);
  limits(op, g.datatype, where, g);
  for (const k of Object.keys(op)) if (!['op', 'type', 'field', 'name', 'datatype', 'to', 'options', 'required', 'description', 'min', 'max', 'max_length', 'base'].includes(k)) throw bad(`${where}: unknown "${k}"`);
  const next = { ...t, fields: t.fields.map((x) => (x.id === f.id ? g : x)) };
  checkUniqueNames(next);
  return next;
}

/** Take a column off a table. Its values stay in every row version already written; new versions leave it out. */
export function removeField(t: TypeSpec, op: In, where: string): TypeSpec {
  const key = typeof op.field === 'string' ? op.field : '';
  const f = findField(t, key);
  if (!f) throw bad(`${where}: table ${t.name} has no column "${key}"`);
  for (const k of Object.keys(op)) if (!['op', 'type', 'field', 'base'].includes(k)) throw bad(`${where}: unknown "${k}"`);
  return { ...t, fields: t.fields.filter((x) => x.id !== f.id), removed: [...(t.removed ?? []), f] };
}

/** Bring a removed column back, with its id, so the values rows still hold in it show again. */
export function restoreField(t: TypeSpec, op: In, where: string): TypeSpec {
  const key = typeof op.field === 'string' ? op.field : '';
  const gone = t.removed ?? [];
  const f = [...gone].reverse().find((x) => x.id === key || x.name === key || x.aliases.includes(key));
  if (!f) throw bad(`${where}: table ${t.name} has no removed column "${key}"${gone.length ? ` (removed: ${gone.map((x) => x.name).join(', ')})` : ''}`);
  for (const k of Object.keys(op)) if (!['op', 'type', 'field', 'base'].includes(k)) throw bad(`${where}: unknown "${k}"`);
  const rest = gone.filter((x) => x.id !== f.id);
  const next: TypeSpec = { ...t, fields: [...t.fields, f] };
  if (rest.length) next.removed = rest; else delete next.removed;
  checkUniqueNames(next);
  return next;
}

/** A column's name by its id, including a removed one, for reading history. */
export function fieldName(t: TypeSpec, id: string): string {
  return (t.fields.find((f) => f.id === id) ?? t.removed?.find((f) => f.id === id))?.name ?? id;
}

export function editType(t: TypeSpec, op: In, where: string): TypeSpec {
  const next: TypeSpec = { ...t, aliases: [...t.aliases] };
  if (op.name !== undefined && op.name !== t.name) {
    const n = checkName(op.name, `${where}: the new name`);
    if (!next.aliases.includes(t.name)) next.aliases.push(t.name);
    next.aliases = next.aliases.filter((a) => a !== n);
    next.name = n;
  }
  if (op.description !== undefined) next.description = description(op.description, where);
  for (const k of Object.keys(op)) if (!['op', 'type', 'name', 'description', 'base'].includes(k)) throw bad(`${where}: unknown "${k}"`);
  return next;
}
