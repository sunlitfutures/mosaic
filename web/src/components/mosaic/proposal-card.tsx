// A proposal's pieces: the list table, the stack of suggestions, one change as a card (its head, problems, each value
// with its diff and comments, or a table change in words), a comment and the comment form.
import { useState } from 'react';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Table, TableBody, TableCell, TableRow } from '@/components/ui/table';
import { api } from '@/lib/api';
import { limitWords, specOf, type Column, type TableInfo, type Titles } from '@/lib/data';
import { clearDraft, readDraft, useDraft } from '@/lib/drafts';
import { plural, when } from '@/lib/words';
import { cn } from '@/lib/utils';
import { useApp } from '@/app/state';
import { A, Linkified, Mono, RichText } from './text';
import { ChecksBadge, StateBadge, Tag, WaitingBadge } from './badges';
import { Redacted } from './redacted';
import { DataTable } from './data-table';
import { Del, Diff, Ins } from './diff';
import { Value } from './value';
import { ErrorLine } from './notice';
import { ModControls } from './moderation';

type Who = { person: string; name: string };
export type ProposalRow = { num: number; title: string; by: Who; at: string; parent: number | null; state: string; revisions: number; changes: number; suggestions: number; checks?: { ok: boolean; problems: number } | null; waiting?: boolean; redacted?: { note: string } | null };

// ---- the list ----------------------------------------------------------------------------------------------------

export function ProposalTable({ list, none = 'None.' }: { list: ProposalRow[]; none?: string }) {
  if (!list.length) return <p className="text-muted-foreground">{none}</p>;
  return <DataTable rows={list} href={(p) => `#/p/${p.num}`} columns={[
    { head: '#', num: true, className: 'w-12', cell: (p) => <Mono>{p.num}</Mono> },
    { head: 'Proposal', cell: (p) => <>
      <span className="inline-flex flex-wrap items-center gap-x-1.5 gap-y-1">
        <A href={`#/p/${p.num}`}>{p.redacted ? <Redacted note={p.title} /> : p.title}</A>
        {p.parent ? <Tag>on #{p.parent}</Tag> : null}
        {p.suggestions ? <span className="text-muted-foreground text-sm">{plural(p.suggestions, 'suggestion')}</span> : null}
      </span>
      <div className="text-muted-foreground mt-0.5 text-sm">{plural(p.changes, 'change')}{p.revisions > 1 ? ` · revision ${p.revisions}` : ''} · {when(p.at)}</div>
    </> },
    { head: 'By', hideNarrow: true, className: 'whitespace-nowrap', cell: (p) => p.by.name },
    { head: 'State', className: 'w-40 sm:w-auto', cell: (p) => <span className="inline-flex flex-wrap gap-1"><StateBadge state={p.state} />{p.state === 'open' ? <ChecksBadge c={p.checks} /> : null}<WaitingBadge p={p} /></span> },
  ]} />;
}

// ---- the stack: a proposal and the suggestions built on it ---------------------------------------------------

type Member = { num: number; parent: number | null; title: string; state: string; ok?: boolean | null; by: Who; redacted?: { note: string } | null };
export function ProposalTree({ family, here }: { family: Member[]; here: number }) {
  const kids = (n: number) => family.filter((x) => x.parent === n);
  const Node = ({ x }: { x: Member }) => <li className="py-1">
    <span className="inline-flex flex-wrap items-center gap-x-1.5 gap-y-1">
      <span className={cn(x.num === here && 'font-semibold')}><A href={`#/p/${x.num}`}>#{x.num}</A> {x.redacted ? <Redacted note={x.title} /> : x.title}</span>
      <StateBadge state={x.state} />
      {x.state === 'open' && x.ok != null ? <ChecksBadge c={{ ok: x.ok, problems: 1 }} /> : null}
      <span className="text-muted-foreground text-sm">{x.by.name}</span>
    </span>
    {kids(x.num).length ? <ul className="mt-1 ml-1 border-l pl-5">{kids(x.num).map((k) => <Node key={k.num} x={k} />)}</ul> : null}
  </li>;
  const root = family.find((x) => x.parent === null) ?? family[0];
  return root ? <ul className="m-0 list-none p-0"><Node x={root} /></ul> : null;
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
  // The table as the change read it, when known, so a merged change still shows what it changed.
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

// ---- comments --------------------------------------------------------------------------------------------------

export type Comment = { id: number; rev: number; change: number | null; column: string | null; at: string; by: Who; admin?: boolean; body: string; redacted?: { note: string } | null };

// Arbitration's comments stand out; a redacted comment shows its note; each can be flagged on its own.
export function CommentItem({ c, latestRev }: { c: Comment; latestRev: number }) {
  return <div id={`comment-${c.id}`} className={cn('my-2 border-l-2 py-1 pl-3 [overflow-wrap:anywhere]', c.admin ? 'border-primary bg-muted/50 rounded-r-md pr-3' : 'border-border')}>
    <div className="text-muted-foreground flex flex-wrap items-center gap-x-1.5 text-[13px]">
      <span className={cn(c.admin && 'text-foreground font-medium')}>{c.by.name}</span>
      {c.admin && c.by.name !== 'Arbitration' ? <Tag>Arbitration</Tag> : null}
      <span>· {when(c.at)}{c.rev !== latestRev ? ` · on revision ${c.rev}` : ''}</span>
      <ModControls thing={`comment:${c.id}`} redacted={Boolean(c.redacted)} />
    </div>
    <div className="text-sm whitespace-pre-wrap">{c.redacted ? <Redacted note={c.body} /> : <Linkified text={c.body} />}</div>
  </div>;
}

/** A comment box on the whole proposal (change and column empty) or on one value. Its words are kept as a draft. */
export function CommentForm({ num, change, column, placeholder, button, className, onDone }: { num: number; change?: number; column?: string; placeholder?: string; button: string; className?: string; onDone?: () => void }) {
  const { refresh } = useApp();
  const name = `comment.${change ?? ''}.${column ?? ''}`;
  const [d, setD] = useDraft<{ body: string }>(name, { body: '' });
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const body = (d.body ?? '').trim();
    if (!body) return setErr('Write a comment first.');
    if (body.length > 4000) return setErr(`A comment is at most 4,000 characters; this is ${body.length.toLocaleString()}.`);
    setBusy(true);
    try {
      await api(`proposal/${num}/comment`, { body, change, column: column || undefined });
      setD({ body: '' }); clearDraft(name); setErr(null); onDone?.(); refresh();
    } catch (x: any) { setErr(x.message); }
    setBusy(false);
  };
  return <form onSubmit={submit} className={cn('mt-2 grid gap-2', className)}>
    <Textarea name="body" rows={3} placeholder={placeholder} value={d.body ?? ''} onChange={(e) => setD({ body: e.target.value })} />
    <div><Button type="submit" variant="outline" size="sm" disabled={busy}>{button}</Button></div>
    <ErrorLine message={err} />
  </form>;
}

function CommentOnValue({ num, change, column }: { num: number; change: number; column: string }) {
  // A comment someone was writing comes back open.
  const [open, setOpen] = useState(() => Boolean(readDraft<{ body?: string }>(`comment.${change}.${column}`)?.body?.trim()));
  return <Collapsible open={open} onOpenChange={setOpen} className="mt-1">
    <CollapsibleTrigger asChild><Button variant="link" size="sm" className="text-muted-foreground h-auto p-0 text-xs">Comment on this</Button></CollapsibleTrigger>
    <CollapsibleContent><CommentForm num={num} change={change} column={column} button="Comment" onDone={() => setOpen(false)} /></CollapsibleContent>
  </Collapsible>;
}

// ---- one change ------------------------------------------------------------------------------------------------

export type Problem = { message: string; change?: number; text: string };
export type CardContext = {
  p: any; all: TableInfo[]; t: Titles; names: Record<string, string>;
  /** Comments can be written: signed in and vouched, reading the newest revision. */
  canComment: boolean;
  newLabel: (op: any) => string;
};

/** One change in a proposal: what it does, its problems, and each value it sets with what it was, who wrote it and the talk about it. */
export function ProposalCard({ c, ctx, problems }: { c: any; ctx: CardContext; problems: Problem[] }) {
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
    {problems.map((x, i) => <div key={i} className="text-destructive border-b px-3 py-2 text-sm"><RichText text={x.text} /></div>)}
    {fields.length ? <Table><TableBody>{[...fields].sort((a, b) => at(a.column) - at(b.column)).map((fv) => {
      const f = fieldOf(fv.column);
      const cs: Comment[] = p.comments.filter((x: Comment) => x.change === c.index && x.column === fv.column);
      return <TableRow key={fv.column} className="hover:bg-transparent">
        <TableCell className="text-muted-foreground w-28 align-top text-[13px] whitespace-normal sm:w-36">{fv.column}</TableCell>
        <TableCell className="align-top whitespace-normal [overflow-wrap:anywhere]">
          {c.new ? <div><Ins><Value f={f} v={fv.after} t={t} /></Ins></div> : <Diff f={f} before={fv.before} after={fv.after} t={t} />}
          {valueBy(fv.column)}
          {cs.map((x) => <CommentItem key={x.id} c={x} latestRev={p.latest_rev} />)}
          {ctx.canComment ? <CommentOnValue num={p.num} change={c.index} column={fv.column} /> : null}
        </TableCell>
      </TableRow>;
    })}</TableBody></Table> : null}
    {c.raw && !c.fields ? <SchemaChange op={c.raw} all={all} was={c.was} /> : null}
  </Card>;
}
