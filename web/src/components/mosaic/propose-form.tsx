// The one form for proposing, suggesting and editing: a card per change, a message, then one POST once it all holds.
// Drafts survive leaving the page and a refresh; what someone changed is marked and counted.
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { canWrite, useApp } from '@/app/state';
import { Loaded, usePage } from '@/app/load';
import { api, get } from '@/lib/api';
import { clearDraft, readDraft, saveDraft } from '@/lib/drafts';
import { fileMeta, fileRefs, limitWords, loadFiles, specOf, specs, titleOf, titlesFor, type Column as Col, type Spec, type TableInfo, type Titles } from '@/lib/data';
import { OP_WORDS, SHA, plural } from '@/lib/words';
import { cn } from '@/lib/utils';
import { A, RichText } from './text';
import { Tag } from './badges';
import { Notice } from './notice';
import { PageHeader, H3 } from './page';
import { RowLink } from './value';
import { NeedSignIn } from './need-sign-in';
import {
  COL_PARTS, ColumnForm, Lab, NEW_TABLE, Part, Select, SelOpt, ValueInput, columnValues, empty, errorsByPart, fid,
  rawFor, readColumn, readInput, same, scrollToProblem, valueIssue, type Opt, type Problem, type Values,
} from './propose-fields';

export type Crumb = { href?: string; label: ReactNode };
type Op = Record<string, any>;

// ---- drafts ------------------------------------------------------------------------------------------------------

/** A form's state: its values by input name, which changes are left out, and the columns each new table has. */
export type FormState = { v: Values; out: Record<string, boolean>; cols: Record<string, number[]> };
const isState = (d: any): d is FormState => Boolean(d && typeof d === 'object' && d.v && typeof d.v === 'object');

/** Form state that starts from a saved draft, if any, and saves itself on every change someone makes. */
export function useFormDraft(name: string, start: () => FormState): [FormState, (fn: (s: FormState) => FormState) => void, () => void] {
  const [s, setS] = useState<FormState>(() => {
    const st = start();
    const d = readDraft<FormState>(name);
    return isState(d) ? { v: { ...st.v, ...d.v }, out: { ...st.out, ...d.out }, cols: { ...st.cols, ...(d.cols ?? {}) } } : st;
  });
  const update = (fn: (s: FormState) => FormState) => setS((p) => { const n = fn(p); saveDraft(name, n); return n; });
  return [s, update, () => clearDraft(name)];
}

/** Add a column to new table i's list: the next number after the highest, with empty values. */
export function addColumn(s: FormState, i: number | string, tables: string[], all: TableInfo[]): FormState {
  const have = s.cols[i] ?? [];
  const j = Math.max(-1, ...have) + 1;
  return { ...s, cols: { ...s.cols, [i]: [...have, j] }, v: { ...s.v, ...columnValues(`c${i}.k${j}`, tables, {}, all) } };
}
export function dropColumn(s: FormState, i: number | string, j: number): FormState {
  return { ...s, cols: { ...s.cols, [i]: (s.cols[i] ?? []).filter((x) => x !== j) } };
}

/** The line under a form that says what is wrong, or what went wrong sending it. */
export function FormError({ err }: { err: { text: string; rich?: boolean } | null }) {
  useEffect(() => { if (err?.rich) document.getElementById('propose-err')?.scrollIntoView({ behavior: 'smooth', block: 'center' }); }, [err]);
  if (!err) return null;
  return <p id="propose-err" role="alert" className="text-destructive text-sm">{err.rich ? <RichText text={err.text} /> : err.text}</p>;
}

// ---- the cards ---------------------------------------------------------------------------------------------------

type NewRow = { table: string; key?: string; label: string };
type RowInfo = { id: string; title: string; table: string; version: number };
export type CardData =
  | { kind: 'put'; i: number; op: Op; spec: Spec; base: Record<string, any>; cur: Record<string, any>; isNew: boolean; row?: RowInfo; fields: { f: Col; opts: Opt[] }[] }
  | { kind: 'gone'; i: number; op: Op; title: string; why: string }
  | { kind: 'del'; i: number; op: Op; table?: string; name: string; links: { record: string; field: string; how: string }[]; lt: Titles }
  | { kind: 'type_add'; i: number; op: Op; tables: string[]; cols: Record<string, any>[] }
  | { kind: 'field_add'; i: number; op: Op; names: string[] }
  | { kind: 'edit'; i: number; op: Op; t: TableInfo; f: Col | null };

// Options for link columns: the rows of the table it points at, plus new rows made in the same proposal.
async function linkOptions(all: TableInfo[], f: Col, newRows: NewRow[]): Promise<Opt[]> {
  const target = all.find((x) => x.id === f.to);
  if (!target) return [];
  const r = await get(`rows?table=${encodeURIComponent(target.name)}&limit=1000`);
  const opts: Opt[] = r.rows.map((x: any) => ({ value: x.id, label: titleOf(target.spec, x.fields, x.id) }));
  for (const n of newRows.filter((n) => n.table === target.name && n.key)) opts.push({ value: `$${n.key}`, label: `${n.label} (new in this proposal)` });
  return opts.sort((a, b) => a.label.localeCompare(b.label));
}

// One editable card per change, with real form fields for every kind of change.
export async function editorCards(all: TableInfo[], ops: Op[]): Promise<CardData[]> {
  const newRows: NewRow[] = [];
  for (const op of ops) if (op.op === 'put' && op.record === undefined) {
    const sp = specOf(all, op.type);
    newRows.push({ table: sp?.name ?? op.type, key: op.key, label: sp ? titleOf(sp, { ...(op.fields ?? {}) }, 'a new row') : 'a new row' });
  }
  const names = all.map((t) => t.name);
  const cards: CardData[] = [];
  for (const [i, op] of ops.entries()) {
    if (op.op === 'put') {
      let spec: Spec | undefined, base: Record<string, any> = {}, row: RowInfo | undefined;
      if (op.record !== undefined && !String(op.record).startsWith('$')) {
        const r = await get(`row/${op.record}${op.base ? `?version=${op.base}` : ''}`);
        spec = specOf(all, r.table); base = r.fields;
        row = { id: op.record, title: spec ? titleOf(spec, r.fields, op.record) : op.record, table: r.table, version: r.version };
      } else { spec = specOf(all, op.type); row = undefined; }
      if (!spec) { cards.push({ kind: 'gone', i, op, title: 'A change to a table that no longer exists', why: 'It stays in as it is.' }); continue; }
      const cur: Record<string, any> = { ...base };
      for (const [k, v] of Object.entries(op.fields ?? {})) { const f = spec.fields.find((x) => x.name === k || (x.aliases || []).includes(k)); if (f) cur[f.name] = v; }
      const fields: { f: Col; opts: Opt[] }[] = [];
      for (const f of spec.fields) fields.push({ f, opts: f.datatype === 'link' || f.datatype === 'links' ? await linkOptions(all, f, newRows) : [] });
      cards.push({ kind: 'put', i, op, spec, base, cur, isNew: op.record === undefined || String(op.record).startsWith('$'), row, fields });
    } else if (op.op === 'delete' || op.op === 'restore') {
      const [r, links] = await Promise.all([get(`row/${op.record}`).catch(() => null), op.op === 'delete' ? get(`links/${op.record}`).catch(() => []) : Promise.resolve([])]);
      const spec = r && specOf(all, r.table);
      const name = r && spec ? titleOf(spec, r.fields, op.record) : 'a row';
      const lt = await titlesFor(links.map((l: any) => l.record));
      cards.push({ kind: 'del', i, op, table: r?.table, name, links, lt });
    } else if (op.op === 'type_add') {
      const cols: Record<string, any>[] = op.fields ?? [];
      cards.push({ kind: 'type_add', i, op, tables: [NEW_TABLE, ...names], cols: (cols.length ? cols : [{}]).map((c) => (c.to === op.name ? { ...c, to: NEW_TABLE } : c)) });
    } else if (op.op === 'field_add') {
      cards.push({ kind: 'field_add', i, op, names });
    } else if (op.op === 'type_edit' || op.op === 'field_edit') {
      const t = all.find((x) => x.name === op.type || x.id === op.type || (x.spec.aliases || []).includes(op.type));
      const f = op.op === 'field_edit' ? t?.spec.fields.find((x) => x.name === op.field || (x.aliases || []).includes(op.field)) ?? null : null;
      if (!t || (op.op === 'field_edit' && !f)) { cards.push({ kind: 'gone', i, op, title: 'A change to a table or column that no longer exists', why: 'It stays in as it is.' }); continue; }
      cards.push({ kind: 'edit', i, op, t, f });
    } else cards.push({ kind: 'gone', i, op, title: OP_WORDS[op.op] ?? 'A change', why: 'This kind of change can’t be edited here. It stays in as it is.' });
  }
  return cards;
}

/** What the form starts with, before any draft: every input as the cards fill it in. */
function startOf(cards: CardData[], all: TableInfo[]): FormState {
  const v: Values = {};
  const cols: Record<string, number[]> = {};
  for (const c of cards) {
    const i = c.i;
    if (c.kind === 'put') for (const { f, opts } of c.fields) v[`c${i}.${f.name}`] = rawFor(f, c.cur[f.name], opts);
    else if (c.kind === 'type_add') {
      v[`c${i}.tn`] = c.op.name ?? '';
      v[`c${i}.td`] = c.op.description ?? '';
      cols[i] = c.cols.map((_, j) => j);
      c.cols.forEach((col, j) => Object.assign(v, columnValues(`c${i}.k${j}`, c.tables, col, all)));
    } else if (c.kind === 'field_add') {
      const t = specOf(all, c.op.type)?.name;
      v[`c${i}.tt`] = t && c.names.includes(t) ? t : c.names[0] ?? '';
      Object.assign(v, columnValues(`c${i}.k0`, c.names, c.op, all));
    } else if (c.kind === 'edit') {
      const was: any = c.f ?? c.t.spec;
      v[`c${i}.rn`] = c.op.name ?? was.name ?? '';
      v[`c${i}.rd`] = c.op.description ?? was.description ?? '';
    }
  }
  return { v, out: {}, cols };
}

/** The parts of the form, by key: where each problem shows. */
function partsOf(cards: CardData[], s: FormState) {
  const out: string[] = [];
  for (const c of cards) {
    const i = c.i;
    if (c.kind === 'put') for (const { f } of c.fields) out.push(`c${i}.${f.name}`);
    else if (c.kind === 'type_add') { out.push(`c${i}.tn`, `c${i}.td`); for (const j of s.cols[i] ?? []) out.push(...COL_PARTS.map((p) => `c${i}.k${j}.${p}`)); }
    else if (c.kind === 'field_add') out.push(`c${i}.tt`, ...COL_PARTS.map((p) => `c${i}.k0.${p}`));
    else if (c.kind === 'edit') out.push(`c${i}.rn`, `c${i}.rd`);
  }
  return out;
}
const J = (x: unknown) => JSON.stringify(x ?? null);
const filled = (x: any) => (Array.isArray(x) ? x.length > 0 : x === true || (typeof x === 'string' && x !== '' && x !== 'false'));

// The changes the form now says, and anything that must be fixed first.
function readCards(cards: CardData[], s: FormState) {
  const out: Op[] = [];
  const problems: Problem[] = [];
  const v = s.v;
  for (const c of cards) {
    const i = c.i;
    if (c.kind === 'put') {
      const fields: Record<string, any> = {};
      for (const { f } of c.fields) {
        const name = `c${i}.${f.name}`;
        const val = readInput(f, v[name]);
        const issue = valueIssue(f, val);
        if (issue) problems.push({ key: name, msg: `${f.name} ${issue}.` });
        if (!c.isNew) { if (!same(val, c.base[f.name])) fields[f.name] = val; if (f.required && empty(val) && !empty(c.base[f.name])) problems.push({ key: name, msg: `${f.name} is required; it can’t be left empty.` }); }
        else { if (!empty(val)) fields[f.name] = val; else if (f.required) problems.push({ key: name, msg: `${f.name} is required.` }); }
      }
      const { fields: _old, ...rest } = c.op;
      if (c.isNew || Object.keys(fields).length) out.push({ ...rest, fields });
    } else if (c.kind === 'del') {
      if (!s.out[i]) out.push(c.op);
    } else if (c.kind === 'type_add') {
      const name = String(v[`c${i}.tn`] ?? '').trim();
      const description = String(v[`c${i}.td`] ?? '').trim();
      if (!name) problems.push({ key: `c${i}.tn`, msg: 'Give the table a name.' });
      if (!description) problems.push({ key: `c${i}.td`, msg: 'Say what one row of it is.' });
      const fields = (s.cols[i] ?? []).map((j) => readColumn(v, `c${i}.k${j}`, problems, name));
      if (!fields.length) problems.push({ key: `cols:${i}`, msg: 'A table needs at least one column.' });
      out.push({ op: 'type_add', name, description, fields });
    } else if (c.kind === 'field_add') {
      const col = readColumn(v, `c${i}.k0`, problems);
      out.push({ op: 'field_add', type: v[`c${i}.tt`], ...col });
    } else if (c.kind === 'edit') {
      const was: any = c.f ?? c.t.spec;
      const op: Op = { op: c.op.op, type: c.t.name, ...(c.f ? { field: c.f.name } : {}), base: c.op.base ?? c.t.version };
      const nm = String(v[`c${i}.rn`] ?? '').trim();
      const ds = String(v[`c${i}.rd`] ?? '').trim();
      if (!nm) problems.push({ key: `c${i}.rn`, msg: 'A name can’t be empty.' });
      if (!ds) problems.push({ key: `c${i}.rd`, msg: 'Say what it means.' });
      if (nm !== was.name) op.name = nm;
      if (ds !== was.description) op.description = ds;
      // Anything else the change set (like a column's kind) is kept as it was.
      for (const k of ['datatype', 'required', 'options', 'to', 'min', 'max', 'max_length']) if (c.op[k] !== undefined) op[k] = c.op[k];
      if (Object.keys(op).length > (c.f ? 4 : 3)) out.push(op);
    } else out.push(c.op);
  }
  return { changes: out, problems };
}

// ---- the form ----------------------------------------------------------------------------------------------------

export type ProposeProps = {
  heading: string; intro: ReactNode; ops: Op[]; message: string; parent?: number; revise?: number; crumbs: Crumb[];
  note?: ReactNode; placeholder?: string; button?: string; next?: ReactNode;
};

export function ProposeForm(props: ProposeProps) {
  const { me } = useApp();
  if (!canWrite(me)) return <><PageHeader title={props.heading} /><NeedSignIn /></>;
  return <ProposeLoad {...props} />;
}

function ProposeLoad(props: ProposeProps) {
  const state = usePage(async () => {
    const all = await specs(true);
    const cards = await editorCards(all, props.ops);
    await loadFiles(cards.flatMap((c) => (c.kind === 'put' ? fileRefs(c.spec, c.cur) : [])));
    return { all, cards };
  }, [J(props.ops)]);
  return <Loaded state={state} next={props.next}>{({ all, cards }) => <ProposeBody {...props} all={all} cards={cards} />}</Loaded>;
}

function ProposeBody({ heading, intro, message, parent, revise, crumbs, note, placeholder, button, all, cards }: ProposeProps & { all: TableInfo[]; cards: CardData[] }) {
  const { me } = useApp();
  const start = useMemo(() => startOf(cards, all), [cards, all]);
  const [s, update, clear] = useFormDraft('main', () => ({ ...start, v: { ...start.v, message: message ?? '' } }));
  const [problems, setProblems] = useState<Problem[]>([]);
  const [fileErrs, setFileErrs] = useState<Record<string, string | null>>({});
  const [err, setErr] = useState<{ text: string; rich?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [, setFilesLoaded] = useState(0);
  const errs = errorsByPart(problems);
  const set = (k: string, x: any) => update((p) => ({ ...p, v: { ...p.v, [k]: x } }));
  const showCount = Boolean(parent || revise);

  // Files a draft brought back: fetch what each is, so it shows by its name.
  const fileShas = cards.flatMap((c) => (c.kind === 'put' ? c.fields.filter(({ f }) => f.datatype === 'file' || f.datatype === 'files').flatMap(({ f }) => {
    try { const x = JSON.parse(s.v[`c${c.i}.${f.name}`] || 'null'); return Array.isArray(x) ? x : x ? [x] : []; } catch { return []; }
  }) : [])).filter((x) => SHA.test(x) && !fileMeta[x]);
  useEffect(() => { if (fileShas.length) loadFiles(fileShas).then(() => setFilesLoaded((n) => n + 1)); }, [fileShas.join(',')]);

  // Which parts someone changed from what the form started with: marked, and counted by the button.
  const changed = (k: string) => (k in start.v ? J(start.v[k]) !== J(s.v[k]) : filled(s.v[k]));
  const nChanged = partsOf(cards, s).filter(changed).length + cards.filter((c) => c.kind === 'del' && s.out[c.i]).length;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setFileErrs({});
    const { changes, problems: ps } = readCards(cards, s);
    const msg = String(s.v.message ?? '');
    if (!msg.trim()) ps.push({ key: 'message', msg: parent ? 'Say what you changed and why.' : 'Write a message: what this changes and why.' });
    setProblems(ps);
    if (ps.length) {
      setErr({ text: ps.length === 1 ? ps[0]!.msg : `Fix the ${ps.length} marked parts first.` });
      scrollToProblem(ps);
      return;
    }
    if (!changes.length) return setErr({ text: 'Nothing is changed yet.', rich: true });
    setErr(null);
    setBusy(true);
    try {
      const r = revise ? await api(`proposal/${revise}/revise`, { message: msg, changes }) : await api('proposals', { message: msg, changes, parent: parent ?? undefined });
      clear();
      location.hash = `#/p/${r.num}`;
    } catch (x: any) { setBusy(false); setErr({ text: x.message, rich: true }); }
  };

  const n = (i: number) => (cards.length > 1 ? <span className="text-muted-foreground font-normal">{i + 1}. </span> : null);
  return <>
    <PageHeader crumbs={crumbs} title={heading} lede={intro} />
    {note}
    <form className="grid gap-5" noValidate onSubmit={submit}>
      {cards.map((c) => <EditCard key={c.i} c={c} n={n(c.i)} many={cards.length > 1} s={s} update={update} set={set} errs={errs} changed={changed} all={all}
        fileErr={(k) => fileErrs[k] ?? undefined} setFileErr={(k, m) => setFileErrs((p) => ({ ...p, [k]: m }))} />)}
      <Part k="message" error={errs.message} label={<Lab b="Message" rest={<>{parent ? 'say what you changed and why' : 'what this changes and why, and where it comes from: paste links to your sources'}. The first line is its title.</>} />}>
        <Textarea id={fid('message')} rows={4} placeholder={placeholder ?? ''} value={s.v.message ?? ''} onChange={(e) => set('message', e.target.value)} aria-invalid={Boolean(errs.message) || undefined} />
      </Part>
      {showCount ? <p className="text-muted-foreground text-sm">{nChanged ? `You changed ${plural(nChanged, 'part')}, marked in blue.` : 'Nothing changed yet.'}</p> : null}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={busy}>{button ?? (parent ? `Suggest this revision of #${parent}` : 'Open the proposal')}</Button>
        <span className="text-muted-foreground text-sm">as {me.current?.name}</span>
      </div>
      <FormError err={err} />
    </form>
  </>;
}

type CardProps = {
  c: CardData; n: ReactNode; many: boolean; s: FormState; update: (fn: (s: FormState) => FormState) => void; set: (k: string, x: any) => void;
  errs: Record<string, string>; changed: (k: string) => boolean; all: TableInfo[]; fileErr: (k: string) => string | undefined; setFileErr: (k: string, m: string | null) => void;
};
const Box = ({ children, className, ...p }: React.ComponentProps<'div'>) => <Card className={cn('gap-4 p-4 shadow-none', className)} {...p}>{children}</Card>;

function EditCard({ c, n, many, s, update, set, errs, changed, all, fileErr, setFileErr }: CardProps) {
  const i = c.i;
  const text = (k: string, placeholder?: string) => <Input id={fid(k)} placeholder={placeholder} value={s.v[k] ?? ''} onChange={(e) => set(k, e.target.value)} aria-invalid={Boolean(errs[k]) || undefined} />;
  if (c.kind === 'gone') return <Box><H3>{n}{c.title}</H3><p className="text-muted-foreground text-sm">{c.why}</p></Box>;
  if (c.kind === 'put') {
    return <Box>
      <H3>{n}{c.row ? <>Edit <A href={`#/r/${c.row.id}`}>{c.row.title}</A> <Tag>{c.row.table}</Tag> <span className="text-muted-foreground text-sm font-normal">from version {c.row.version}</span></>
        : <>New row in <Tag>{c.spec.name ?? c.op.type}</Tag></>}</H3>
      <div className="grid gap-4">
        {c.fields.map(({ f, opts }) => {
          const k = `c${i}.${f.name}`;
          const lim = limitWords(f);
          return <Part key={f.name} k={k} error={errs[k] ?? fileErr(k)} changed={changed(k)} htmlFor={f.datatype === 'links' ? undefined : fid(k)}
            label={<Lab b={f.name} rest={<>{f.required ? 'required · ' : ''}{f.description}{lim ? <span className="text-muted-foreground"> ({lim})</span> : null}</>} />}>
            <ValueInput f={f} name={k} value={s.v[k]} opts={opts} onChange={(x) => set(k, x)} invalid={Boolean(errs[k])} onFileError={(m) => setFileErr(k, m)} />
          </Part>;
        })}
      </div>
    </Box>;
  }
  if (c.kind === 'del') {
    const out = Boolean(s.out[i]);
    const nl = c.links.length;
    const link = <A href={`#/r/${c.op.record}`}>{c.name}</A>;
    return <Box className={cn(out && 'bg-muted/50')}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <H3 className={cn(out && 'text-muted-foreground line-through')}>{n}{c.op.op === 'delete' ? <>Delete {link}{c.table ? <> <Tag>{c.table}</Tag></> : null}</>
          : <>Restore {link}{c.table ? <> <Tag>{c.table}</Tag></> : null} to version {c.op.version}</>}</H3>
        {many ? <Button type="button" variant="outline" size="sm" onClick={() => update((p) => ({ ...p, out: { ...p.out, [i]: !p.out[i] } }))}>{out ? 'Put it back' : 'Leave this out'}</Button> : null}
      </div>
      {out ? <p className="text-muted-foreground text-sm">Left out of this proposal.</p> : null}
      {!out && nl ? <Notice className="my-0">
        <b>{plural(nl, 'row')} {nl === 1 ? 'links to' : 'link to'} or {nl === 1 ? 'mentions' : 'mention'} {c.name}.</b> This delete can’t merge until {nl === 1 ? 'it no longer does' : 'none of them do'}:
        <ul className="mt-2 grid gap-1">{c.links.map((l, j) => <li key={j}><RowLink id={l.record} t={c.lt} /> <span className="text-muted-foreground text-sm">{l.how === 'mention' ? `mentions it in ${l.field}` : `in ${l.field}`}</span></li>)}</ul>
      </Notice> : null}
    </Box>;
  }
  if (c.kind === 'type_add') {
    return <Box>
      <H3>{n}New table</H3>
      <div className="grid gap-4">
        <Part k={`c${i}.tn`} error={errs[`c${i}.tn`]} changed={changed(`c${i}.tn`)} label={<Lab b="Table name" rest="what one row is, plural, like courts" />}>{text(`c${i}.tn`)}</Part>
        <Part k={`c${i}.td`} error={errs[`c${i}.td`]} changed={changed(`c${i}.td`)} label={<Lab b="What it holds" rest="one row is one of these" />}>{text(`c${i}.td`, 'like A court that hears cases')}</Part>
        <Columns i={i} n0={c.cols.length} tables={c.tables} s={s} update={update} set={set} errs={errs} changed={changed} all={all} />
        {errs[`cols:${i}`] ? <p className="text-destructive text-sm">{errs[`cols:${i}`]}</p> : null}
        <div><Button type="button" variant="outline" onClick={() => update((p) => addColumn(p, i, c.tables, all))}>Add another column</Button></div>
      </div>
    </Box>;
  }
  if (c.kind === 'field_add') {
    const k = `c${i}.tt`;
    return <Box>
      <H3>{n}New column</H3>
      <div className="grid gap-4">
        <Part k={k} changed={changed(k)} label={<Lab b="Add a column to" />}>
          <Select id={fid(k)} value={s.v[k] ?? ''} onChange={(x) => set(k, x)}>{c.names.map((t) => <SelOpt key={t} value={t}>{t}</SelOpt>)}</Select>
        </Part>
        <ColumnForm prefix={`c${i}.k0`} tables={c.names} v={s.v} set={set} errs={errs} changed={changed} />
      </div>
    </Box>;
  }
  // A rename or a new description of a table or a column.
  return <Box>
    <H3>{n}{c.f ? <>Change column {c.f.name} in</> : 'Change table'} <Tag>{c.t.name}</Tag></H3>
    <div className="grid gap-4">
      <Part k={`c${i}.rn`} error={errs[`c${i}.rn`]} changed={changed(`c${i}.rn`)} label={<Lab b="Name" />}>{text(`c${i}.rn`)}</Part>
      <Part k={`c${i}.rd`} error={errs[`c${i}.rd`]} changed={changed(`c${i}.rd`)} label={<Lab b="What it means" />}>{text(`c${i}.rd`)}</Part>
    </div>
  </Box>;
}

/** A new table's columns: each a column form, numbered in order; ones added here can be removed. */
export function Columns({ i, n0, tables, s, update, set, errs, changed, all }: {
  i: number | string; n0: number; tables: string[]; s: FormState; update: (fn: (s: FormState) => FormState) => void; set: (k: string, x: any) => void;
  errs: Record<string, string>; changed?: (k: string) => boolean; all: TableInfo[];
}) {
  const cols = s.cols[i] ?? [];
  return <div className="grid gap-4" data-part-key={`cols:${i}`}>
    {cols.map((j, pos) => <div key={j} className={cn('grid gap-3', pos > 0 && 'border-t border-dashed pt-4')}>
      <div className="flex items-baseline gap-2 text-sm">
        <span className="font-semibold">Column {pos + 1}</span>
        {j >= n0 ? <Button type="button" variant="link" size="sm" className="h-auto p-0" onClick={() => update((p) => dropColumn(p, i, j))}>Remove</Button> : null}
      </div>
      <ColumnForm prefix={`c${i}.k${j}`} tables={tables} v={s.v} set={set} errs={errs} changed={changed} />
    </div>)}
  </div>;
}
