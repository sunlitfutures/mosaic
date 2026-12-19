// An edit's pieces: the list of edits, and one change as a card (its head and each value it sets with what it was
// and who wrote it, or a table change in words).
import { Card } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableRow } from '@/components/ui/table';
import { limitWords, specOf, type Column, type TableInfo, type Titles } from '@/lib/data';
import { plural, when } from '@/lib/words';
import { A, Mono } from './text';
import { NotKept, Tag } from './badges';
import { Redacted } from './redacted';
import { DataTable } from './data-table';
import { Del, Diff, Ins } from './diff';
import { Value } from './value';

type Who = { person: string; name: string };
export type EditRow = { num: number; title: string; by: Who; at: string; parent: number | null; state: string; changes: number; redacted?: { note: string } | null };

// ---- the list ----------------------------------------------------------------------------------------------------

export function EditTable({ list, none = 'None.' }: { list: EditRow[]; none?: string }) {
  if (!list.length) return <p className="text-muted-foreground">{none}</p>;
  return <DataTable rows={list} href={(p) => `#/edits/${p.num}`} columns={[
    { head: '#', num: true, className: 'w-12', cell: (p) => <Mono>{p.num}</Mono> },
    { head: 'Edit', cell: (p) => <>
      <span className="inline-flex flex-wrap items-center gap-x-1.5 gap-y-1">
        <A href={`#/edits/${p.num}`}>{p.redacted ? <Redacted note={p.title} /> : p.title}</A>
        <NotKept state={p.state} />
      </span>
      <div className="text-muted-foreground mt-0.5 text-sm">{plural(p.changes, 'change')} · {when(p.at)}</div>
    </> },
    { head: 'By', hideNarrow: true, className: 'whitespace-nowrap', cell: (p) => p.by.name },
  ]} />;
}

// ---- table changes in words ------------------------------------------------------------------------------------

export const KIND_WORDS: Record<string, string> = { text: 'text', integer: 'whole number', number: 'number', boolean: 'yes or no', date: 'date', datetime: 'date and time', url: 'web address', enum: 'picklist', list: 'list of text', link: 'link', links: 'links', file: 'file', files: 'files' };
export const kindWords = (f: any, all: TableInfo[]) => `${KIND_WORDS[f.datatype] ?? f.datatype}${f.to ? ` to ${all.find((t) => t.id === f.to || t.name === f.to)?.name ?? f.to}` : ''}`;

function Columns({ fields, all }: { fields: any[]; all: TableInfo[] }) {
  return <DataTable className="rounded-none border-0" rows={fields} columns={[
    { head: 'Column', cell: (f) => <>{f.name ?? ''}{f.required ? <span className="text-muted-foreground text-sm"> required</span> : null}</> },
    { head: 'Kind', cell: (f) => <><Tag>{kindWords(f, all)}</Tag>{limitWords(f) ? <div className="text-muted-foreground text-sm">{limitWords(f)}</div> : null}</> },
    { head: 'What it means', cell: (f) => <span className="text-muted-foreground">{f.description ?? ''}{f.options ? <div className="text-sm">{f.options.join(' · ')}</div> : null}</span> },
  ]} />;
}

const LABELS: Record<string, string> = { name: 'name', description: 'what it means', datatype: 'kind', required: 'every row must have it', options: 'choices', to: 'points at', min: 'smallest', max: 'largest', max_length: 'longest' };
// A table change, in words: a new table and its columns, a new column, or what a rename or new description changes.
export function SchemaChange({ op, all, was: before }: { op: any; all: TableInfo[]; was?: any }) {
  if (op.op === 'type_add') return <>{op.description ? <div className="text-muted-foreground border-b px-3 py-2 text-sm">{op.description}</div> : null}<Columns fields={op.fields ?? []} all={all} /></>;
  if (op.op === 'field_add') return <Columns fields={[op]} all={all} />;
  // The table as the change read it, when known, so a change already made still shows what it changed.
  const t: any = before ?? specOf(all, op.type);
  if (op.op === 'type_remove' || op.op === 'type_restore') {
    const back = op.op === 'type_restore';
    return <div className="px-3 py-2 text-sm">{back ? <Ins>{t?.name ?? op.type}</Ins> : <Del>{t?.name ?? op.type}</Del>}{t?.description ? <span className="text-muted-foreground"> · {t.description}</span> : null}
      <div className="text-muted-foreground mt-1 text-[13px]">{back ? 'The table comes back with its columns. Its rows come back only if they are restored too.' : 'The table stops showing and taking rows. Every row version it had stays in history.'}</div></div>;
  }
  if (op.op === 'field_restore') {
    return <div className="px-3 py-2 text-sm"><Ins>{op.field}</Ins>
      <div className="text-muted-foreground mt-1 text-[13px]">The column comes back. Rows not edited since it was removed show their values in it again.</div></div>;
  }
  if (op.op === 'field_remove') {
    const f: any = t?.fields.find((f: any) => f.name === op.field || (f.aliases || []).includes(op.field));
    return <div className="px-3 py-2 text-sm"><Del>{op.field}</Del>{f?.description ? <span className="text-muted-foreground"> · {f.description}</span> : null}
      <div className="text-muted-foreground mt-1 text-[13px]">The column stops showing and taking values. Its values stay in every row's history.</div></div>;
  }
  const was: any = op.op === 'field_edit' ? t?.fields.find((f: any) => f.name === op.field || (f.aliases || []).includes(op.field)) : t;
  const word = (k: string, v: any) => v === undefined || v === null || v === '' ? '—' : k === 'datatype' ? KIND_WORDS[v] ?? v : k === 'to' ? all.find((x) => x.id === v || x.name === v)?.name ?? v
    : k === 'required' ? (v ? 'Yes' : 'No') : Array.isArray(v) ? v.join(', ') : String(v);
  const rows: [string, string, string][] = [];
  for (const k of Object.keys(LABELS)) if (op[k] !== undefined) rows.push([LABELS[k]!, word(k, k === 'name' ? was?.name ?? op.field ?? op.type : was?.[k]), word(k, op[k])]);
  return <Table><TableBody>{rows.map(([k, a, b]) => <TableRow key={k} className="hover:bg-transparent">
    <TableCell className="text-muted-foreground w-36 align-top text-[13px] whitespace-normal">{k}</TableCell>
    <TableCell className="whitespace-normal"><div><Del>{a}</Del></div><div><Ins>{b}</Ins></div></TableCell>
  </TableRow>)}</TableBody></Table>;
}

// What one change does, in a line.
export function ChangeHead({ c, label }: { c: any; label?: string }) {
  const row = (id: string, title: string) => <A href={`#/r/${encodeURIComponent(id)}`}>{title}</A>;
  if (c.op === 'put' && c.new) return <span><b>New row</b>{label ? ` ${label}` : ''} in <Tag>{c.table ?? '?'}</Tag></span>;
  if (c.op === 'put') return <span><b>Edit</b> {row(c.record, c.title)} <Tag>{c.table}</Tag> <span className="text-muted-foreground text-sm">from version {c.base ?? '?'}</span></span>;
  if (c.op === 'delete') return <span><b>Delete</b> {row(c.record, c.title ?? c.record)} <Tag>{c.table ?? ''}</Tag></span>;
  if (c.op === 'restore') return <span><b>Restore</b> {row(c.record, c.title ?? c.record)} to version {c.version}</span>;
  const what = ({ type_add: 'New table', field_add: 'New column in', type_edit: 'Change table', field_edit: `Change column ${c.raw?.field ?? ''} in`, field_remove: `Remove column ${c.raw?.field ?? ''} from`, field_restore: `Restore column ${c.raw?.field ?? ''} in`, type_remove: 'Remove table', type_restore: 'Restore table' } as Record<string, string>)[c.op] ?? 'Change';
  return <span><b>{what}</b> <Tag>{c.table ?? ''}</Tag></span>;
}

// ---- one change ------------------------------------------------------------------------------------------------

export type CardContext = { p: any; all: TableInfo[]; t: Titles; names: Record<string, string>; newLabel: (op: any) => string };

/** One change in an edit: what it does, and each value it sets with what it was and who wrote it. */
export function ChangeCard({ c, ctx }: { c: any; ctx: CardContext }) {
  const { p, all, t, names } = ctx;
  const sp = specOf(all, c.table);
  const at = (n: string) => { const i = sp ? sp.fields.findIndex((f) => f.name === n || (f.aliases || []).includes(n)) : -1; return i < 0 ? 999 : i; };
  const fieldOf = (col: string): Column => sp?.fields.find((f) => f.name === col) ?? { name: col, datatype: 'text' };
  // A name shows on a value only when someone other than the change's author wrote it.
  const headBy: string = p.credit[String(c.index)] ?? p.by.person;
  const valueBy = (col: string) => { const w = p.credit[`${c.index}.${col}`]; return w && w !== headBy ? <div className="text-muted-foreground text-xs">by {names[w] ?? w}</div> : null; };
  const fields: any[] = c.fields ?? [];
  return <Card id={`change-${c.index}`} className="my-3 gap-0 overflow-hidden py-0">
    <div className="bg-muted/40 border-b px-3 py-2 text-sm leading-relaxed">
      <span className="text-muted-foreground">{c.index + 1}.</span>{' '}
      <ChangeHead c={c} label={c.new ? (p.raw[c.index] ? ctx.newLabel(p.raw[c.index]) : '') : ''} />{' '}
      <span className="text-muted-foreground ml-1 text-xs whitespace-nowrap">by {names[headBy] ?? p.by.name}</span>
    </div>
    {fields.length ? <Table><TableBody>{[...fields].sort((a, b) => at(a.column) - at(b.column)).map((fv) => {
      const f = fieldOf(fv.column);
      return <TableRow key={fv.column} className="hover:bg-transparent">
        <TableCell className="text-muted-foreground w-28 align-top text-[13px] whitespace-normal sm:w-36">{fv.column}</TableCell>
        <TableCell className="align-top whitespace-normal [overflow-wrap:anywhere]">
          {c.new ? <div><Ins><Value f={f} v={fv.after} t={t} /></Ins></div> : <Diff f={f} before={fv.before} after={fv.after} t={t} />}
          {valueBy(fv.column)}
        </TableCell>
      </TableRow>;
    })}</TableBody></Table> : null}
    {c.raw && !c.fields ? <SchemaChange op={c.raw} all={all} was={c.was} /> : null}
  </Card>;
}
