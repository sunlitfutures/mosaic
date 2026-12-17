// Tables, rows and the log: the home page, a table, a row with every version, the log and one commit.
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import {
  A, Actions, ChecksBadge, Counts, DataTable, Diff, EmptyState, FileLink, H2, H3, Linkified, MentionText, ModControls, Mono, Muted,
  Notice, PageHeader, QuietA, Redacted, RowLink, StateBadge, Tag, Value, WaitingBadge, Badge, ProposalTable, CommitStamp, ColumnHead, kindOf } from '@/components/mosaic';
import { Loaded, usePage } from '@/app/load';
import { get } from '@/lib/api';
import { fileMeta, fileRefs, isRedacted, loadFiles, pointers, specOf, specs, titleOf, titlesFor, type Column, type Spec, type TableInfo, type Titles } from '@/lib/data';
import { textDiff } from '@/lib/diff';
import { count as countText } from '@/lib/word-diff.js';
import { plural, when } from '@/lib/words';
import { cn } from '@/lib/utils';

const countChars = (s: string): number => countText(s);
const enc = encodeURIComponent;

// ---- home ---------------------------------------------------------------------------------------------------

export function Home() {
  const st = usePage(() => Promise.all([specs(true), get<any[]>('log?limit=6'), get<any[]>('proposals?state=open'),
    get<ArbLog>('arbitration/log?limit=200').catch(() => null)]), []);
  return <Loaded state={st}>{([all, commits, props, arb]) => {
    const rows = all.reduce((n, t) => n + (t.rows ?? 0), 0);
    const cols = all.reduce((n, t) => n + t.spec.fields.length, 0);
    return <>
      <p className="text-muted-foreground mb-5 max-w-3xl">Mosaic is an open set of facts, kept in tables. Anyone can propose a change, nothing changes until it is merged, and nothing is ever erased.</p>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Tables" value={all.length} sub={plural(cols, 'column')} href="#/" />
        <Stat label="Rows" value={rows} sub="across all tables" href={all[0] ? `#/t/${enc(all[0].name)}` : '#/'} />
        <Stat label="Commits" value={commits[0]?.seq ?? 0} sub={commits[0] ? `last ${when(commits[0].at)}` : 'none yet'} href="#/log" />
        <Stat label="Open proposals" value={props.length} sub={props.some((p) => p.waiting) ? 'some wait for Arbitration' : 'waiting for review'} href="#/proposals?state=open" />
      </div>

      <div className="mt-8 mb-3 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 className="text-lg font-semibold tracking-tight">Tables</h2>
        <QuietA href="#/propose" className="text-muted-foreground text-sm">Propose table changes</QuietA>
      </div>
      {all.length
        ? <div className="grid gap-4">{all.map((t) => <TableOverview key={t.id} t={t} all={all} />)}</div>
        : <EmptyState>No tables yet. <A href="#/propose">Propose the first one</A>.</EmptyState>}

      <div className="mt-8 grid items-start gap-4 lg:grid-cols-2 [&>*]:min-w-0">
        <Card className="gap-0 py-0">
          <CardHeader className="border-b px-4 py-3 [.border-b]:pb-3"><CardTitle>Latest commits</CardTitle><CardAction className="self-center"><QuietA href="#/log" className="text-muted-foreground text-sm">The whole log</QuietA></CardAction></CardHeader>
          <CardContent className="px-0">
            {commits.length ? <ul className="divide-y">{commits.map((c) => <li key={c.seq}><a href={`#/commit/${c.seq}`} className="hover:bg-muted/50 block px-4 py-2.5">
              <div className="flex gap-2"><Mono className="text-muted-foreground shrink-0 pt-px">#{c.seq}</Mono><span className="line-clamp-2 min-w-0 text-sm [overflow-wrap:anywhere]">{c.why.split('\n')[0]}</span></div>
              <div className="text-muted-foreground mt-1 flex flex-wrap items-center gap-x-1.5 pl-7 text-xs">
                <span>{(c.authors ?? [c.by]).map((a: any) => a.name).join(', ')}</span><span>·</span><span>{when(c.at)}</span><span>·</span>
                <span>{c.kind === 'schema' ? plural(c.tables || 1, 'table') + ' changed' : plural(c.rows ?? 0, 'row')}</span>
              </div>
            </a></li>)}</ul> : <Muted className="px-4 py-3">No commits yet. Each proposal that merges lands here as one commit.</Muted>}
          </CardContent>
        </Card>
        <div className="grid min-w-0 gap-4 [&>*]:min-w-0">
          <Card className="gap-0 py-0">
            <CardHeader className="border-b px-4 py-3 [.border-b]:pb-3"><CardTitle>Open proposals</CardTitle><CardAction className="self-center"><QuietA href="#/proposals" className="text-muted-foreground text-sm">All proposals</QuietA></CardAction></CardHeader>
            <CardContent className="px-0">
              {props.length ? <ul className="divide-y">{props.slice(0, 6).map((p) => <li key={p.num}><a href={`#/p/${p.num}`} className="hover:bg-muted/50 block px-4 py-2.5">
                <div className="flex gap-2"><Mono className="text-muted-foreground shrink-0 pt-px">#{p.num}</Mono><span className="line-clamp-2 min-w-0 text-sm [overflow-wrap:anywhere]">{p.redacted ? 'Redacted' : p.title}</span></div>
                <div className="text-muted-foreground mt-1 flex flex-wrap items-center gap-1.5 pl-7 text-xs">
                  <span>{p.by.name}</span><span>·</span><span>{when(p.at)}</span><span>·</span><span>{plural(p.changes, 'change')}</span>
                  <ChecksBadge c={p.checks} /><WaitingBadge p={p} />
                </div>
              </a></li>)}</ul> : <Muted className="px-4 py-3">None open right now. <A href="#/propose">Propose a change</A></Muted>}
            </CardContent>
          </Card>
          {arb ? <Rulings log={arb} /> : null}
        </div>
      </div>
    </>;
  }}</Loaded>;
}

function Stat({ label, value, sub, href }: { label: string; value: number; sub: ReactNode; href: string }) {
  return <a href={href} className="bg-card text-card-foreground hover:bg-muted/50 rounded-xl border px-4 py-3 shadow-sm">
    <div className="text-muted-foreground text-xs font-medium">{label}</div>
    <div className="mt-0.5 text-2xl font-semibold tabular-nums tracking-tight">{value.toLocaleString()}</div>
    <div className="text-muted-foreground truncate text-xs">{sub}</div>
  </a>;
}

// One table at a glance: what it holds, how many rows, and every column with its kind and meaning.
function TableOverview({ t, all }: { t: TableInfo; all: TableInfo[] }) {
  const href = `#/t/${enc(t.name)}`;
  const MAX = 8;
  const fields = t.spec.fields;
  return <Card className="gap-0 py-0">
    <CardHeader className="border-b px-4 py-3 [.border-b]:pb-3">
      <CardTitle className="text-base"><A href={href}>{t.name}</A></CardTitle>
      {t.description ? <CardDescription>{t.description}</CardDescription> : null}
      <CardAction className="text-muted-foreground text-right text-sm tabular-nums"><span className="text-foreground font-medium">{(t.rows ?? 0).toLocaleString()}</span> {t.rows === 1 ? 'row' : 'rows'}<div className="text-xs">version {t.version}</div></CardAction>
    </CardHeader>
    <CardContent className="px-0">
      <Table>
        <TableHeader><TableRow className="hover:bg-transparent">
          <TableHead className="text-muted-foreground h-8 pl-4 text-xs sm:w-48">Column</TableHead>
          <TableHead className="text-muted-foreground h-8 text-xs sm:w-40">Kind</TableHead>
          <TableHead className="text-muted-foreground hidden h-8 pr-4 text-xs sm:table-cell">What it means</TableHead>
        </TableRow></TableHeader>
        <TableBody>{fields.slice(0, MAX).map((f) => <TableRow key={f.name} className="hover:bg-transparent">
          <TableCell className="py-1.5 pl-4 align-top font-medium whitespace-normal">{f.name}{f.required ? <span className="text-muted-foreground" title="required"> *</span> : null}
            {f.description ? <div className="text-muted-foreground text-xs font-normal sm:hidden">{f.description}</div> : null}</TableCell>
          <TableCell className="text-muted-foreground py-1.5 align-top text-xs whitespace-normal">{kindOf(f, all)}{f.options?.length ? <div>{f.options.join(' · ')}</div> : null}</TableCell>
          <TableCell className="text-muted-foreground hidden py-1.5 pr-4 align-top whitespace-normal sm:table-cell">{f.description}</TableCell>
        </TableRow>)}</TableBody>
      </Table>
      {fields.length > MAX ? <div className="border-t px-4 py-2 text-sm"><A href={href}>{plural(fields.length - MAX, 'more column')}</A></div> : null}
    </CardContent>
  </Card>;
}

// Arbitration's latest rulings: its newest decisions from its log, each with the proposal it was on.
type ArbLog = { entries: { id: number; time: string; kind: string; text?: string | null; item?: string | null; redacted?: { note: string } }[]; items: Record<string, any> };
const RULING: Record<string, [string, 'default' | 'secondary' | 'destructive' | 'outline']> = {
  merge: ['Merged', 'default'], reject: ['Rejected', 'destructive'], comment: ['Commented', 'outline'], suggest: ['Suggested', 'outline'], redact: ['Redacted', 'secondary'], dismiss: ['Dismissed', 'secondary'],
};
function ruling(text: string) {
  const verb = /^([a-z_-]+):/.exec(text)?.[1] ?? '';
  const said = /(?:-m|--reason|comment \d+)\s+"((?:[^"\\]|\\.)*)"/.exec(text)?.[1]?.replace(/\\"/g, '"');
  return { verb, said: said ?? text.replace(/^[a-z_-]+:\s*/, '') };
}
function Rulings({ log }: { log: ArbLog }) {
  const list = log.entries.filter((e) => e.kind === 'decision').reverse().slice(0, 5);
  return <Card className="gap-0 py-0">
    <CardHeader className="border-b px-4 py-3 [.border-b]:pb-3"><CardTitle>Arbitration’s latest rulings</CardTitle><CardAction className="self-center"><QuietA href="#/arbitration" className="text-muted-foreground text-sm">Its log</QuietA></CardAction></CardHeader>
    <CardContent className="px-0">
      {list.length ? <ul className="divide-y">{list.map((e) => {
        const r = ruling(e.text ?? '');
        const [word, variant] = RULING[r.verb] ?? [r.verb || 'Decided', 'outline'];
        const it = e.item ? log.items[e.item] : null;
        return <li key={e.id} className="px-4 py-2.5">
          <div className="flex items-center gap-2"><Badge variant={variant}>{word}</Badge><span className="text-muted-foreground text-xs">{when(e.time)}</span></div>
          {it?.kind === 'proposal' ? <a href={`#/p/${it.num}`} className="mt-1 line-clamp-1 text-sm font-medium [overflow-wrap:anywhere] hover:underline"><Mono className="text-muted-foreground font-normal">#{it.num}</Mono> {it.redacted ? 'Redacted' : it.title}</a>
            : e.item ? <div className="mt-1 text-sm font-medium">{e.item}</div> : null}
          {e.redacted ? <div className="mt-1"><Redacted note={e.redacted.note} /></div> : <p className="text-muted-foreground mt-0.5 line-clamp-2 text-sm [overflow-wrap:anywhere]">{r.said}</p>}
        </li>;
      })}</ul> : <Muted className="px-4 py-3">No rulings yet.</Muted>}
    </CardContent>
  </Card>;
}

// ---- the log and one commit ------------------------------------------------------------------------------------

function CommitTable({ commits, byDay = false }: { commits: any[]; byDay?: boolean }) {
  if (!commits.length) return <Muted>No commits yet. Each proposal that merges lands here as one commit.</Muted>;
  return <DataTable rows={commits} href={(c) => `#/commit/${c.seq}`} columns={[
    { head: '#', num: true, className: 'w-12', cell: (c) => <Mono><A href={`#/commit/${c.seq}`}>{c.seq}</A></Mono> },
    { head: 'Why', cell: (c) => <><QuietA href={`#/commit/${c.seq}`}>{c.why.split('\n')[0]}</QuietA>
      <div className="text-muted-foreground mt-0.5 text-[13px]">{[c.tables ? plural(c.tables, 'table') : '', c.rows ? plural(c.rows, 'row') : ''].filter(Boolean).join(' · ')}
        <span className="sm:hidden">{c.tables || c.rows ? ' · ' : ''}{(c.authors ?? [c.by]).map((a: any) => a.name).join(', ')} · {byDay ? clock(c.at) : when(c.at)}</span></div></> },
    { head: 'Who', hideNarrow: true, cell: (c) => (c.authors ?? [c.by]).map((a: any) => a.name).join(', ') },
    { head: 'When', hideNarrow: true, className: 'text-muted-foreground whitespace-nowrap', cell: (c) => byDay ? clock(c.at) : when(c.at) },
  ]} />;
}

function Folded({ label, children }: { label: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return <Collapsible open={open} onOpenChange={setOpen} className="mt-6">
    <CollapsibleTrigger asChild>
      <Button variant="ghost" size="sm" className="-ml-2 gap-1"><ChevronRight className={cn('transition-transform', open && 'rotate-90')} />{label}</Button>
    </CollapsibleTrigger>
    <CollapsibleContent className="mt-2">{children}</CollapsibleContent>
  </Collapsible>;
}

const clock = (at: string) => new Date(at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
/** Commits by the day they were made, newest day first, each day labeled like "Today" or "Thursday, Dec 17". */
function days(commits: any[]): [string, any[]][] {
  const key = (d: Date) => d.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
  const today = key(new Date()), yesterday = key(new Date(Date.now() - 864e5));
  const out = new Map<string, any[]>();
  for (const c of commits) { const k = key(new Date(c.at)); (out.get(k) ?? out.set(k, []).get(k)!).push(c); }
  return [...out].map(([k, cs]) => [k === today ? `Today · ${k}` : k === yesterday ? `Yesterday · ${k}` : k, cs]);
}

export function LogPage() {
  const st = usePage(() => get<any[]>('log?limit=200'), []);
  return <Loaded state={st}>{(commits) => <>
    <PageHeader title="Log" lede={<span className="text-sm">Every commit, newest first. Each is the merge of one edit proposal, and records the fingerprint of the commit before it, so the history can't be quietly changed. Open one to see every row it changed.</span>} />
    {commits.length ? days(commits).map(([day, cs]) => <section key={day} className="mt-6 first:mt-0">
      <H3 className="mb-2 flex items-baseline gap-2 text-base">{day} <span className="text-muted-foreground text-sm font-normal">{plural(cs.length, 'commit')}</span></H3>
      <CommitTable commits={cs} byDay />
    </section>) : <CommitTable commits={commits} />}
    {commits.length
      ? <Folded label="Fingerprints"><ul className="space-y-1 font-mono text-xs break-all">{commits.map((c) => <li key={c.seq}>#{c.seq} {c.hash}</li>)}</ul></Folded>
      : <p className="mt-3 text-sm"><A href="#/proposals?state=open">See open proposals</A></p>}
  </>}</Loaded>;
}

const OPS: Record<string, string> = { put: 'changed', delete: 'deleted', restore: 'restored' };

export function CommitPage({ seq }: { seq: number }) {
  const st = usePage(() => get<any>(`commit/${seq}`), [seq]);
  return <Loaded state={st} next={<A href="#/log">See the log</A>}>{(c) => {
    const byTable: Record<string, any[]> = {};
    for (const r of c.records) (byTable[r.table] ??= []).push(r);
    const [title, ...rest] = c.message.split('\n');
    const body = rest.join('\n').trim();
    return <>
      <PageHeader crumbs={[{ href: '#/log', label: 'Log' }]} title={<>{title} <span className="text-muted-foreground font-normal">commit #{c.seq}</span></>}
        lede={<span className="text-sm">{when(c.at)}{c.merged_by ? ` · merged by ${c.merged_by.name}` : ''}{c.proposal ? <> · from <A href={`#/p/${c.proposal.num}?rev=${c.proposal.rev}`}>proposal #{c.proposal.num}</A>, revision {c.proposal.rev}</> : null}{c.stamp || c.stamped_by?.length ? <> <CommitStamp stamp={c.stamp} people={c.stamped_by} /></> : null}</span>} />
      {body ? <Card className="py-4"><CardContent className="px-4 whitespace-pre-wrap [overflow-wrap:anywhere]"><Linkified text={body} /></CardContent></Card> : null}
      <H2>Written by</H2>
      <p>{c.authors.map((a: any) => a.name).join(', ')}</p>
      {c.records.length ? <>
        <H2>{plural(c.records.length, 'row')} it changed</H2>
        {Object.entries(byTable).map(([t, rs]) => <Fragment key={t}>
          <H3 className="text-muted-foreground mt-4 mb-1 text-sm font-medium">{t}</H3>
          <ul className="space-y-1">{rs.map((r) => <li key={`${r.id}@${r.version}`}>
            <A href={`#/r/${r.id}?v=${r.version}`}>{r.title}</A>{' '}
            <span className="text-muted-foreground text-sm">version {r.version}{r.op !== 'put' ? `, ${OPS[r.op] ?? r.op}` : r.version === 1 ? ', new' : ''}</span>
          </li>)}</ul>
        </Fragment>)}
      </> : null}
      {c.tables.length ? <>
        <H2>{plural(c.tables.length, 'table')} it changed</H2>
        <ul className="space-y-1">{c.tables.map((t: any) => <li key={t.name}>
          <A href={`#/t/${enc(t.name)}`}>{t.name}</A> <span className="text-muted-foreground text-sm">version {t.version}{t.version === 1 ? ', new' : ''}</span>
        </li>)}</ul>
      </> : null}
      <Folded label="Fingerprint">
        <div className="font-mono text-xs break-all">{c.hash}</div>
        {c.parent ? <div className="text-muted-foreground font-mono text-xs break-all">after {c.parent}</div> : null}
      </Folded>
    </>;
  }}</Loaded>;
}

// ---- one table -----------------------------------------------------------------------------------------------

async function loadTable(name: string, q: string) {
  let all = await specs();
  let spec = specOf(all, name);
  if (!spec) { all = await specs(true); spec = specOf(all, name); }
  if (!spec) throw new Error(`No table named “${name}”.`);
  const data = await get<any>(`rows?table=${enc(name)}&limit=500${q ? `&q=${enc(q)}` : ''}`);
  const [t] = await Promise.all([titlesFor(data.rows.flatMap((r: any) => pointers(spec!, r.fields))), loadFiles(data.rows.flatMap((r: any) => fileRefs(spec!, r.fields)))]);
  return { all, spec, rows: data.rows as any[], t, q, count: all.find((x) => x.spec.name === spec!.name)?.rows as number | undefined,
    version: all.find((x) => x.spec.name === spec!.name)?.version as number | undefined };
}

export function TablePage({ name, q }: { name: string; q: string | null }) {
  const [box, setBox] = useState(q ?? '');
  const [query, setQuery] = useState(q ?? '');
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const st = usePage(() => loadTable(name, query), [name, query]);
  // While a new search loads, the page keeps showing the last answer, and the box keeps its focus.
  const last = useRef<Awaited<ReturnType<typeof loadTable>> | null>(null);
  if (st.data) last.current = st.data;
  const view = st.error ? undefined : st.data ?? last.current;
  useEffect(() => () => clearTimeout(timer.current), []);
  if (!view) return <Loaded state={st}>{() => null}</Loaded>;
  const { all, spec, rows, t, count, version } = view;
  const onInput = (v: string) => {
    setBox(v);
    clearTimeout(timer.current);
    // Searching replaces this page's place in history, so Back leaves the table instead of stepping through each pause.
    timer.current = setTimeout(() => { history.replaceState(history.state, '', `#/t/${enc(name)}${v ? `?q=${enc(v)}` : ''}`); setQuery(v); }, 250);
  };
  const shownWords = view.q ? `${plural(rows.length, 'row')} match` : rows.length < (count ?? 0) ? `Showing the first ${rows.length.toLocaleString()} of ${(count ?? 0).toLocaleString()} rows` : plural(rows.length, 'row');
  return <>
    <PageHeader crumbs={[{ href: '#/', label: 'Tables' }]} title={spec.name}
      lede={<>{spec.description ? <p>{spec.description}</p> : null}<p className="mt-1 text-sm tabular-nums">{plural(count ?? rows.length, 'row')} · {plural(spec.fields.length, 'column')}{version ? ` · version ${version}` : ''}</p></>} />
    <div className="my-4 flex flex-col gap-2 sm:flex-row sm:items-center">
      <Input type="search" className="sm:max-w-sm" placeholder={`Search ${spec.name}`} value={box} onChange={(e) => onInput(e.target.value)}
        autoFocus={Boolean(q)} onFocus={(e) => { const n = e.target.value.length; e.target.setSelectionRange(n, n); }} />
      <Button asChild variant="outline" className="sm:ml-auto"><a href={`#/t/${enc(spec.name)}/new`}>Propose a new row</a></Button>
    </div>
    <RowsTable spec={spec} all={all} rows={rows} t={t} none={view.q ? 'Nothing matches.' : 'No rows yet.'} />
    <p className="text-muted-foreground mt-2 text-xs">{shownWords}. Tap a column’s name to see what it means; tap a row to see every version of it.</p>
    <Folded label={`About the ${plural(spec.fields.length, 'column')}`}><ColumnsTable spec={spec} all={all} /></Folded>
  </>;
}

const isNum = (f: Column) => f.datatype === 'number' || f.datatype === 'integer';

// Rows as a data table: every column, its header naming the column and its kind (tap for what it means), the first
// column kept in view while the rest scroll sideways on a narrow screen.
function RowsTable({ spec, all, rows, t, none }: { spec: Spec; all: TableInfo[]; rows: any[]; t: Titles; none: string }) {
  const pin = spec.fields.length > 2;
  const first = cn(pin && 'sticky left-0 z-[1] bg-background border-r');
  return <div className="overflow-hidden rounded-md border">
    <Table>
      <TableHeader className="bg-muted/40"><TableRow className="hover:bg-transparent">
        {spec.fields.map((f, i) => <TableHead key={f.name} className={cn('h-auto py-1.5 align-top', i === 0 && first, i === 0 && pin && 'bg-muted')}><ColumnHead f={f} all={all} className={cn(isNum(f) && 'ml-auto items-end text-right')} /></TableHead>)}
        <TableHead className="text-muted-foreground h-auto py-1.5 text-right align-top text-xs font-normal"><div className="py-1">Version</div></TableHead>
      </TableRow></TableHeader>
      <TableBody>
        {rows.length === 0
          ? <TableRow className="hover:bg-transparent"><TableCell colSpan={spec.fields.length + 1} className="text-muted-foreground">{none}</TableCell></TableRow>
          : rows.map((r) => <TableRow key={r.id} className="cursor-pointer"
            onClick={(e) => { if (!(e.target as Element).closest('a, button, input, textarea, select, summary')) location.hash = `#/r/${r.id}`; }}>
            {spec.fields.map((f, i) => <TableCell key={f.name} className={cn('max-w-[22rem] min-w-[6rem] align-top whitespace-normal [overflow-wrap:anywhere]', isNum(f) && 'text-right', f.datatype === 'url' && 'max-w-[16rem] truncate whitespace-nowrap', i === 0 && first)}>
              {i === 0 && f.datatype !== 'file' && f.datatype !== 'files'
                ? <a className="font-medium text-primary underline underline-offset-4" href={`#/r/${r.id}`}><Value f={f} v={r.fields[f.name]} t={t} /></a>
                : <Value f={f} v={r.fields[f.name]} t={t} />}
            </TableCell>)}
            <TableCell className="text-muted-foreground w-16 text-right align-top"><Mono>v{r.version}</Mono></TableCell>
          </TableRow>)}
      </TableBody>
    </Table>
  </div>;
}

function ColumnsTable({ spec, all }: { spec: Spec; all: TableInfo[] }) {
  return <div className="overflow-hidden rounded-md border">
    <Table>
      <TableHeader><TableRow className="hover:bg-transparent"><TableHead>Column</TableHead><TableHead>Kind</TableHead><TableHead>What it means</TableHead></TableRow></TableHeader>
      <TableBody>{spec.fields.map((f) => <TableRow key={f.name} className="hover:bg-transparent">
        <TableCell className="align-top whitespace-normal">{f.name}{f.required ? <> <span className="text-muted-foreground text-xs">required</span></> : null}</TableCell>
        <TableCell className="align-top whitespace-normal"><Tag>{kindOf(f, all)}</Tag></TableCell>
        <TableCell className="text-muted-foreground align-top whitespace-normal">{f.description}{f.options ? <div className="text-xs">{f.options.join(' · ')}</div> : null}</TableCell>
      </TableRow>)}</TableBody>
    </Table>
  </div>;
}

// ---- one row -------------------------------------------------------------------------------------------------

type Who = { person: string; name: string };
type Blame = {
  seg: Record<string, [string, string][]>; val: Record<string, string>; byVersion: Record<number, Who[]>;
  list: (Who & { chars: number; values: number; versions: { version: number; proposal?: number; column: string; text: boolean; added: number; removed: number }[] })[];
};

// Who wrote what of this row: each column's text, letter by letter, and each other value, by the person whose change put it there.
async function rowAuthors(id: string, spec: Spec, all: TableInfo[], hist: any[], perVersion: any[], upto: number): Promise<Blame> {
  const props: Record<number, any> = {};
  await Promise.all([...new Set(hist.map((h) => h.proposal).filter(Boolean))].map(async (n) => { props[n] = await get(`proposal/${n}`).catch(() => null); }));
  const names: Record<string, string> = {};
  for (const h of hist) for (const a of h.authors ?? [h.by]) names[a.person] = a.name;
  for (const p of Object.values(props)) if (p) for (const x of [p.by, ...p.revisions.map((r: any) => r.by), ...p.family.map((f: any) => f.by)]) names[x.person] ??= x.name;
  // Which change in the proposal made this row, then who wrote this column of it.
  const colAuthor = (h: any, col: string, values: Record<string, any>): string => {
    const p = h.proposal && props[h.proposal];
    if (p) {
      let i = p.raw.findIndex((op: any) => op.record === id);
      if (i < 0) {
        let best = -1, score = -1;
        p.raw.forEach((op: any, j: number) => {
          if (op.op !== 'put' || op.record !== undefined || specOf(all, op.type)?.name !== spec.name) return;
          let sc = 0;
          for (const [k, x] of Object.entries(op.fields ?? {})) if (JSON.stringify(values[k]) === JSON.stringify(x) || (typeof x === 'string' && x.startsWith('$'))) sc++;
          if (sc > score) { score = sc; best = j; }
        });
        i = best;
      }
      const w = i >= 0 ? p.credit[`${i}.${col}`] ?? p.credit[String(i)] : null;
      if (w) return w;
    }
    return h.by.person;
  };
  const seg: Blame['seg'] = {}, val: Blame['val'] = {}, people: Record<string, Blame['list'][number]> = {}, byVersion: Blame['byVersion'] = {};
  const person = (w: string) => (people[w] ??= { person: w, name: names[w] ?? w, chars: 0, values: 0, versions: [] });
  for (const h of [...hist].reverse()) {
    const dd = perVersion[hist.indexOf(h)];
    if (!dd) continue;
    const values = Object.fromEntries(dd.changes.map((c: any) => [c.column, c.to]));
    // Who wrote this version's values: credited per version on the versions list, whatever version is shown.
    const wrote: Who[] = byVersion[h.version] = [];
    for (const c of dd.changes) { const w = colAuthor(h, c.column, values); if (!wrote.some((x) => x.person === w)) wrote.push({ person: w, name: names[w] ?? w }); }
    if (h.version > upto) continue;
    for (const c of dd.changes) {
      const f = spec.fields.find((x) => x.name === c.column);
      if (!f) continue;
      const who = colAuthor(h, c.column, values);
      const d = isRedacted(c.from) || isRedacted(c.to) ? { added: 0, removed: 0 } : textDiff(c.from, c.to);
      person(who).versions.push({ version: h.version, proposal: h.proposal, column: c.column, text: f.datatype === 'text', added: d.added, removed: d.removed });
      if (f.datatype === 'text' && (typeof c.to === 'string' || c.to == null)) {
        const old = seg[f.name] ?? [];
        const out: [string, string][] = [];
        let si = 0, off = 0;
        const take = (len: number, keep: boolean) => {
          while (len > 0 && si < old.length) {
            const [t, w] = old[si]!;
            const n = Math.min(t.length - off, len);
            if (keep) out.push([t.slice(off, off + n), w]);
            off += n; len -= n;
            if (off >= t.length) { si++; off = 0; }
          }
        };
        const td = textDiff(typeof c.from === 'string' ? c.from : '', c.to ?? '');
        for (const [op, t] of td.pieces) { if (op === '=') take(t.length, true); else if (op === '-') take(t.length, false); else out.push([t, who]); }
        const merged: [string, string][] = [];
        for (const [t, w] of out) { const last = merged[merged.length - 1]; if (last && last[1] === w) last[0] += t; else merged.push([t, w]); }
        seg[f.name] = merged;
      } else if (c.to == null) delete val[f.name]; else val[f.name] = who;
    }
  }
  for (const segs of Object.values(seg)) for (const [t, w] of segs) person(w).chars += countChars(t);
  for (const w of Object.values(val)) person(w).values += 1;
  const list = Object.values(people).filter((x) => x.chars || x.values).sort((a, b) => b.chars - a.chars || b.values - a.values);
  return { seg, val, list, byVersion };
}

async function loadRow(id: string, v?: number) {
  const [r, hist, links, all0, pending] = await Promise.all([get<any>(`row/${id}${v ? `?version=${v}` : ''}`), get<any[]>(`history/${id}`), get<any[]>(`links/${id}`), specs(), get<any[]>(`proposals?state=open&touches=${id}`)]);
  const perVersion = await Promise.all(hist.slice(0, 30).map((h) => h.op === 'put' ? get<any>(`diff/${id}?to=${h.version}`).catch(() => null) : null));
  let all = all0;
  let spec = specOf(all, r.table);
  if (!spec) { all = await specs(true); spec = specOf(all, r.table)!; }
  const sp = spec;
  const d = r.version > 1 ? await get<any>(`diff/${id}?to=${r.version}`) : null;
  const changed = new Set<string>(d ? d.changes.map((c: any) => c.column) : []);
  const changedIds = (dd: any) => (dd ? dd.changes.flatMap((c: any) => pointers(sp, { [c.column]: c.from }).concat(pointers(sp, { [c.column]: c.to }))) : []);
  const changedFiles = (dd: any) => (dd ? dd.changes.flatMap((c: any) => fileRefs(sp, { [c.column]: c.from }).concat(fileRefs(sp, { [c.column]: c.to }))) : []);
  const [t] = await Promise.all([titlesFor([...pointers(sp, r.fields), ...links.map((l) => l.record), ...changedIds(d), ...perVersion.flatMap(changedIds)]),
    loadFiles([...fileRefs(sp, r.fields), ...changedFiles(d), ...perVersion.flatMap(changedFiles)])]);
  const blame = await rowAuthors(id, sp, all, hist, perVersion, r.version);
  return { r, hist, links, pending, perVersion, spec: sp, changed, t, blame };
}

// One thing with its Flag / Redact… button; the button's panel opens under it, full width.
const ModHost = ({ className, children }: { className?: string; children: ReactNode }) => <div className={cn('flex flex-wrap items-baseline gap-x-1', className)}>{children}</div>;

// The row's columns; with an author chosen, what they wrote is highlighted.
function Fields({ spec, fields, changed, t, who, blame }: { spec: Spec; fields: Record<string, any>; changed: Set<string>; t: Titles; who: string | null; blame: Blame }) {
  return <dl className="divide-y overflow-hidden rounded-md border">{spec.fields.map((f) => {
    let body: ReactNode = <Value f={f} v={fields[f.name]} t={t} />;
    // Each file can be flagged (or, by the admin account, redacted) on its own.
    const files = !who && !isRedacted(fields[f.name]) ? fileRefs({ ...spec, fields: [f] }, fields) : [];
    if (files.length) body = files.map((x) => <ModHost key={x}><FileLink sha={x} /> <ModControls thing={x} redacted={Boolean(fileMeta[x]?.redacted)} /></ModHost>);
    let mine = false;
    if (who && f.datatype === 'text' && blame.seg[f.name]) {
      body = blame.seg[f.name]!.map(([x, w], i) => w === who ? <mark key={i} className="rounded-sm bg-primary/15 px-px text-foreground"><MentionText text={x} t={t} /></mark> : <MentionText key={i} text={x} t={t} />);
    } else if (who && blame.val[f.name] === who) mine = true;
    return <div key={f.name} className={cn('grid gap-1 px-4 py-3 sm:grid-cols-[10rem_minmax(0,1fr)] sm:gap-4', changed.has(f.name) && !who && 'bg-emerald-500/10', mine && 'bg-primary/10')}>
      <dt className="text-muted-foreground text-sm">{f.name}</dt>
      <dd className="min-w-0 [overflow-wrap:anywhere]">{body}</dd>
    </div>;
  })}</dl>;
}

export function RowPage({ id, v }: { id: string; v?: number }) {
  const st = usePage(() => loadRow(id, v), [id, v]);
  const noVersion = /has no version/.test(st.error?.message ?? '');
  return <Loaded state={st} next={noVersion ? <A href={`#/r/${id}`}>See the row as it is now</A> : undefined}
    notFoundWords={(m) => (/has no version/.test(m) ? `that row has no version ${v}` : m)}>
    {(data) => <Row id={id} {...data} />}
  </Loaded>;
}

function Row({ id, r, hist, links, pending, perVersion, spec, changed, t, blame }: Awaited<ReturnType<typeof loadRow>> & { id: string }) {
  const [who, setWho] = useState<string | null>(null);
  const fieldsRef = useRef<HTMLDivElement>(null);
  const old = r.version !== r.latest;
  const redactedV = new Set<number>((r.redactions ?? []).map((x: any) => x.version));
  const author = blame.list.find((x) => x.person === who);
  // Tapping a name highlights what they wrote above and lists their changes; tapping it again clears it.
  const pick = (p: string) => {
    const next = who === p ? null : p;
    setWho(next);
    const el = fieldsRef.current;
    const hdr = document.querySelector('header')?.getBoundingClientRect().height ?? 0;
    if (next && el && el.getBoundingClientRect().top < hdr) window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY - hdr - 12, behavior: 'smooth' });
  };
  const fieldIndex = (c: string) => spec.fields.findIndex((f) => f.name === c);
  return <>
    <PageHeader className="mb-2" crumbs={[{ href: '#/', label: 'Tables' }, { href: `#/t/${enc(r.table)}`, label: r.table }]} title={titleOf(spec, r.fields, id)} />
    <ModHost className="text-muted-foreground text-sm">
      <span><Mono>{id}</Mono> · version {r.version} of {r.latest}{r.deleted ? <> · <Tag tone="bad">deleted</Tag></> : null}</span>
      {r.deleted || redactedV.has(r.version) ? null : <ModControls thing={`${id}@${r.version}`} />}
    </ModHost>
    {r.redactions?.length ? <Notice tone="bad">
      {r.redactions.map((x: any) => <ModHost key={x.thing} className="text-foreground">
        <span>{x.version === r.version ? 'This version' : <A href={`#/r/${id}?v=${x.version}`}>Version {x.version}</A>}:</span> <Redacted note={x.note} /> <ModControls thing={x.thing} redacted />
      </ModHost>)}
      <p className="text-muted-foreground mt-2 text-sm">What a redacted version held shows as its note wherever the row still holds it. Nothing was deleted.</p>
    </Notice> : null}
    {r.latest > 1 ? <div className="my-3 flex items-center justify-between gap-2">
      {r.version > 1 ? <Button asChild variant="outline" size="sm"><a href={`#/r/${id}?v=${r.version - 1}`}>‹ Version {r.version - 1}</a></Button> : <span />}
      <span className="text-muted-foreground text-center text-sm">{old ? `As it was ${when(hist.find((h) => h.version === r.version)?.at ?? r.at)}` : 'As it is now'}</span>
      {old ? <Button asChild variant="outline" size="sm"><a href={`#/r/${id}${r.version + 1 === r.latest ? '' : `?v=${r.version + 1}`}`}>Version {r.version + 1} ›</a></Button> : <span />}
    </div> : null}
    {old ? <Notice>You're reading an older version. <A href={`#/r/${id}`}>See it as it is now</A>.</Notice> : null}
    {!old && !r.deleted ? <Actions>
      <Button asChild variant="outline"><a href={`#/r/${id}/edit`}>Propose an edit</a></Button>
      <Button asChild variant="destructive"><a href={`#/r/${id}/delete`}>Propose deleting it</a></Button>
    </Actions> : null}
    {pending.length ? <Card className="my-4 gap-3 py-4">
      <CardHeader className="px-4"><CardTitle className="text-base">{pending.length === 1 ? 'An open proposal would change this row' : `${pending.length} open proposals would change this row`}</CardTitle></CardHeader>
      <CardContent className="px-4"><ul className="space-y-1">{pending.map((x) => <li key={x.num} className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <A href={`#/p/${x.num}`}>#{x.num} {x.title}</A> <ChecksBadge c={x.checks} /> <span className="text-muted-foreground text-sm">{x.by.name}</span>
      </li>)}</ul></CardContent>
    </Card> : null}
    <div ref={fieldsRef} className="mt-4 scroll-mt-20"><Fields spec={spec} fields={r.fields} changed={changed} t={t} who={who} blame={blame} /></div>

    <H2>Every version</H2>
    <div className="space-y-3">{hist.map((h, i) => {
      const dd = perVersion[i];
      const by = (blame.byVersion[h.version]?.length ? blame.byVersion[h.version]! : [h.by]).map((a: Who) => a.name).join(', ');
      return <Card key={h.version} className={cn('gap-0 overflow-hidden py-0', h.version === r.version && 'border-primary ring-1 ring-primary')}>
        <div className="px-4 pt-3 pb-3">
          <ModHost className="gap-x-2 gap-y-1">
            <a className="font-semibold text-foreground underline-offset-4 hover:underline" href={`#/r/${id}${h.version === r.latest ? '' : `?v=${h.version}`}`}>Version {h.version}</a>
            {h.version === r.latest ? <Tag>now</Tag> : null}
            {h.version === 1 ? <span className="text-muted-foreground text-sm">created</span> : null}
            <span className="text-muted-foreground text-sm">{when(h.at)} · {by}</span>
            {redactedV.has(h.version) ? <Badge variant="destructive">Redacted</Badge> : null}
            {h.op === 'put' ? <ModControls thing={`${id}@${h.version}`} redacted={redactedV.has(h.version)} /> : null}
          </ModHost>
          <div className="mt-1 text-sm">{h.proposal ? <><A href={`#/p/${h.proposal}`}>#{h.proposal}</A> </> : null}{h.why.split('\n')[0]}</div>
          {h.op === 'delete' ? <div className="text-destructive mt-1 text-sm font-medium">Deleted</div> : null}
        </div>
        {h.op !== 'delete' && dd && dd.changes.length ? <div className="border-t">
          <Table className="table-fixed"><TableBody>
            {[...dd.changes].sort((a: any, b: any) => fieldIndex(a.column) - fieldIndex(b.column)).map((c: any) => {
              const f = spec.fields.find((x) => x.name === c.column) ?? ({ name: c.column, datatype: 'text' } as Column);
              return <TableRow key={c.column} className="hover:bg-transparent">
                <TableCell className="text-muted-foreground w-28 pl-4 align-top whitespace-normal sm:w-40">{c.column}</TableCell>
                <TableCell className="align-top whitespace-normal [overflow-wrap:anywhere]"><Diff f={f} before={c.from} after={c.to} t={t} /></TableCell>
              </TableRow>;
            })}
          </TableBody></Table>
        </div> : null}
      </Card>;
    })}</div>

    <H2>What links here</H2>
    {links.length ? <ul className="space-y-1">{links.map((l, i) => <li key={i}>
      <RowLink id={l.record} t={t} /> <span className="text-muted-foreground text-sm">{l.how === 'mention' ? `mentions it in ${l.field}` : `${l.field}`}</span>
    </li>)}</ul> : <Muted className="text-base">Nothing links here yet.</Muted>}

    <H2>Who wrote this row</H2>
    <Muted>Most first, by what of theirs is still here{old ? ' in this version' : ''}. Tap a name to see it.</Muted>
    <div className="my-3 flex flex-wrap gap-2">
      {blame.list.length ? blame.list.map((a) => <Button key={a.person} variant={who === a.person ? 'secondary' : 'outline'} aria-pressed={who === a.person}
        className={cn('h-auto rounded-full py-1.5 text-left whitespace-normal', who === a.person && 'ring-2 ring-primary')} onClick={() => pick(a.person)}>
        <b>{a.name}</b> <span className="text-muted-foreground text-xs font-normal">{[a.chars && plural(a.chars, 'character'), a.values && plural(a.values, 'value')].filter(Boolean).join(' · ')}</span>
      </Button>) : <span className="text-muted-foreground">Nobody yet.</span>}
    </div>
    {author ? <Card className="gap-2 py-4">
      <CardHeader className="px-4"><CardTitle className="text-base">What {author.name} wrote</CardTitle></CardHeader>
      <CardContent className="px-4">
        <Muted>Highlighted above. Their changes to this row:</Muted>
        <ul className="mt-2 space-y-1">{author.versions.map((x, i) => <li key={i}>
          <A href={`#/r/${id}?v=${x.version}`}>Version {x.version}</A>{x.proposal ? <> · <A href={`#/p/${x.proposal}`}>#{x.proposal}</A></> : null} · {x.column} {x.text ? <Counts added={x.added} removed={x.removed} /> : null}
        </li>)}</ul>
      </CardContent>
    </Card> : null}
  </>;
}
