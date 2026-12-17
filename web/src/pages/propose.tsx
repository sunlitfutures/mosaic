// Proposing: a new row, an edit or a delete, a suggestion on someone's proposal, editing your own, bringing a stale
// suggestion up to date, and table changes (a new table, a new column, a rename).
import { useEffect, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { canWrite, useApp } from '@/app/state';
import { Loaded, usePage } from '@/app/load';
import { api, get } from '@/lib/api';
import { specOf, specs, titleOf, type TableInfo } from '@/lib/data';
import { STATES, plural } from '@/lib/words';
import { A, Actions, Muted, NeedSignIn, Notice, PageHeader } from '@/components/mosaic';
import { Columns, FormError, ProposeForm, addColumn, useFormDraft, type FormState } from '@/components/mosaic/propose-form';
import {
  ColumnForm, Lab, NEW_TABLE, Part, Select, SelOpt, columnValues, errorsByPart, fid, readColumn, scrollToProblem, type Problem,
} from '@/components/mosaic/propose-fields';
import { Input } from '@/components/ui/input';

type Proposal = { num: number; title: string; state: string; by: { person: string; name: string }; raw: any[]; message: string; latest_rev: number; parent: number | null; parent_rev: number | null; stale?: boolean; [k: string]: any };
const allProposals = <A href="#/proposals">See all proposals</A>;
const stateWord = (s: string) => STATES[s]?.toLowerCase() ?? s;

export function NewRowPage({ table }: { table: string }) {
  const state = usePage(async () => {
    const all = await specs(true);
    if (!specOf(all, table)) throw new Error(`No table named “${table}”.`);
    return true;
  }, [table]);
  return <Loaded state={state}>{() => <ProposeForm heading={`Propose a new row in ${table}`} intro="Fill in what you know. Required columns must be filled in."
    ops={[{ op: 'put', type: table, fields: {} }]} message="" crumbs={[{ href: `#/t/${encodeURIComponent(table)}`, label: table }]} />}</Loaded>;
}

export function EditRowPage({ id, del }: { id: string; del: boolean }) {
  const state = usePage(async () => {
    const r = await get(`row/${id}`);
    const all = await specs(true);
    const spec = specOf(all, r.table);
    return { r, title: spec ? titleOf(spec, r.fields, id) : id };
  }, [id]);
  return <Loaded state={state}>{({ r, title }) => {
    const crumbs = [{ href: `#/t/${encodeURIComponent(r.table)}`, label: r.table }, { href: `#/r/${id}`, label: title }];
    if (del) return <ProposeForm heading={`Propose deleting ${title}`} intro="A delete is a new version marked deleted; the row’s history stays, and it can be restored."
      ops={[{ op: 'delete', record: id, base: r.version }]} message="" crumbs={crumbs} button="Propose deleting it" />;
    return <ProposeForm heading={`Propose an edit to ${title}`} intro="Change any column. Only the columns you change go in the proposal, and they turn blue as you change them."
      ops={[{ op: 'put', record: id, base: r.version, fields: {} }]} message="" crumbs={crumbs} />;
  }}</Loaded>;
}

// A form that can't be used on this proposal: say why, and link back to it.
function Cant({ heading, why, links }: { heading: string; why: string; links: ReactNode }) {
  return <>
    <PageHeader title={heading} />
    <Muted className="text-base">{why}</Muted>
    <Actions>{links}</Actions>
  </>;
}
const BackTo = ({ p }: { p: Proposal }) => <A href={`#/p/${p.num}`}>Back to #{p.num} {p.title}</A>;
const crumbTo = (p: Proposal) => [{ href: `#/p/${p.num}`, label: `#${p.num} ${p.title}` }];

export function SuggestPage({ num }: { num: number }) {
  const state = usePage(() => get<Proposal>(`proposal/${num}`), [num]);
  return <Loaded state={state} next={allProposals}>{(p) => {
    if (p.state !== 'open') return <Cant heading={`Suggest a revision of #${num}`} why={`#${num} is ${stateWord(p.state)}, so it takes no more suggestions.`} links={<BackTo p={p} />} />;
    return <ProposeForm heading={`Suggest a revision of #${num}`} next={allProposals}
      intro={`Change anything in ${p.by.name}’s proposal. What you change turns blue. Your suggestion stacks on it; ${p.by.name} or the admin account can accept it, and then it becomes #${num}’s next revision with your changes credited to you.`}
      ops={p.raw} message="" placeholder="Say what you changed and why" parent={num} crumbs={crumbTo(p)} />;
  }}</Loaded>;
}

// The author edits their own open proposal or suggestion: the same form, filled in with its newest revision.
export function EditProposalPage({ num }: { num: number }) {
  const { me } = useApp();
  const state = usePage(() => get<Proposal>(`proposal/${num}`), [num]);
  return <Loaded state={state} next={allProposals}>{(p) => {
    if (p.state !== 'open') return <Cant heading={`Edit #${num}`} why={`#${num} is ${stateWord(p.state)}, so it can’t be edited.`} links={<BackTo p={p} />} />;
    if (me.current && me.current.id !== p.by.person) return <Cant heading={`Edit #${num}`} why={`Only ${p.by.name} can edit #${num}. You can suggest a revision instead.`}
      links={<><Button asChild variant="outline"><a href={`#/p/${num}/suggest`}>Suggest a revision</a></Button> <BackTo p={p} /></>} />;
    return <ProposeForm heading={`Edit #${num}`} intro={`Change anything, then save. It becomes revision ${p.latest_rev + 1}; the earlier ones stay readable.`} next={allProposals}
      ops={p.raw} message={p.message} revise={num} crumbs={crumbTo(p)} button={`Save as revision ${p.latest_rev + 1}`} />;
  }}</Loaded>;
}

// A change's identity across revisions, so the same change can be found in each.
type Op = Record<string, any>;
const opKey = (op: Op, i: number) => op.op === 'put' ? (op.record !== undefined ? `put:${op.record}` : `new:${op.key ?? `#${i}`}`)
  : op.op === 'delete' || op.op === 'restore' ? `${op.op}:${op.record}`
  : op.op === 'type_add' ? `type_add:${op.name}` : op.op === 'field_add' ? `field_add:${op.type}.${op.name}`
  : op.op === 'type_edit' ? `type_edit:${op.type}` : op.op === 'field_edit' ? `field_edit:${op.type}.${op.field}` : `other:${i}`;
const J = (x: unknown) => JSON.stringify(x ?? null);

/**
 * A stale suggestion rebuilt on the newest revision of what it stacks on: start from that newest revision, then
 * carry over every difference the suggestion made from the revision it was built on, except where the newest
 * revision changed the same thing too. Those clashes keep the newest revision's version and are listed.
 */
export function rebuild(was: Op[], now: Op[], mine: Op[]) {
  const index = (ops: Op[]) => new Map(ops.map((op, i) => [opKey(op, i), op]));
  const W = index(was), N = index(now), S = index(mine);
  const out: Op[] = now.map((op) => JSON.parse(J(op)));
  const at = (k: string) => out.findIndex((op, i) => opKey(op, i) === k);
  const clashes: string[] = [];
  for (const [k, s] of S) {
    const w = W.get(k), n = N.get(k);
    if (!w) { if (!n) out.push(s); else if (J(n) !== J(s)) clashes.push(k); continue; }
    if (J(w) === J(s)) continue;
    if (!n) { clashes.push(k); continue; }
    if (s.op === 'put' && w.op === 'put' && n.op === 'put') {
      const o = out[at(k)]!;
      const cols = new Set([...Object.keys(w.fields ?? {}), ...Object.keys(s.fields ?? {})]);
      for (const col of cols) {
        const sv = s.fields?.[col], wv = w.fields?.[col], nv = n.fields?.[col];
        if (J(sv) === J(wv)) continue;
        if (J(nv) === J(wv) || J(nv) === J(sv)) { o.fields ??= {}; if (sv === undefined) delete o.fields[col]; else o.fields[col] = sv; }
        else clashes.push(`${k}.${col}`);
      }
    } else if (J(n) === J(w)) out[at(k)] = JSON.parse(J(s));
    else if (J(n) !== J(s)) clashes.push(k);
  }
  for (const [k, w] of W) if (!S.has(k) && N.has(k) && J(N.get(k)) === J(w)) out.splice(at(k), 1);
  return { ops: out, clashes };
}

export function UpdateSuggestionPage({ num }: { num: number }) {
  const { me } = useApp();
  const state = usePage(async () => {
    const s = await get<Proposal>(`proposal/${num}`);
    if (s.state !== 'open' || s.parent === null || !s.stale) return { s } as { s: Proposal; now?: Proposal; ops?: Op[]; clashes?: string[] };
    const [now, was] = await Promise.all([get<Proposal>(`proposal/${s.parent}`), get<Proposal>(`proposal/${s.parent}?rev=${s.parent_rev}`)]);
    return { s, now, ...rebuild(was.raw, now.raw, s.raw) };
  }, [num]);
  const fresh = state.data && state.data.s.state === 'open' && state.data.s.parent !== null && !state.data.s.stale;
  useEffect(() => { if (fresh) location.replace(`#/p/${num}/edit`); }, [fresh]);
  return <Loaded state={state} next={allProposals}>{({ s, now, ops, clashes }) => {
    const heading = `Bring #${num} up to date`;
    if (s.state !== 'open') return <Cant heading={heading} why={`#${num} is ${stateWord(s.state)}, so there is nothing to bring up to date.`} links={<BackTo p={s} />} />;
    if (s.parent === null) return <Cant heading={heading} why={`#${num} isn’t a suggestion on another proposal, so there is nothing to bring up to date.`} links={<BackTo p={s} />} />;
    if (!s.stale || !now || !ops || !clashes) return null;
    if (me.current && me.current.id !== s.by.person) return <Cant heading={heading} why={`Only ${s.by.name} can bring #${num} up to date.`} links={<BackTo p={s} />} />;
    const n = clashes.length;
    const note = <Notice>This starts from #{s.parent}’s newest revision ({now.latest_rev}) with your changes from #{num} carried over.{n
      ? <> <b>{plural(n, 'part')} changed in both</b>; #{s.parent}’s newest version of {n === 1 ? 'it is' : 'them is'} kept, so check {n === 1 ? 'it' : 'them'} and put your change back if it still matters.</>
      : ' Nothing clashed.'}</Notice>;
    return <ProposeForm heading={heading} next={allProposals}
      intro={`#${s.parent} changed since you suggested this. Check it over, then save; it becomes revision ${s.latest_rev + 1} of #${num}, built on #${s.parent}’s revision ${now.latest_rev}.`}
      ops={ops} message={s.message} revise={num} note={note} crumbs={crumbTo(s)} button={`Save as revision ${s.latest_rev + 1}`} />;
  }}</Loaded>;
}

// ---- table changes: a new table, a new column, a rename or a new description ---------------------------------------

type Mode = 'table' | 'column' | 'rename';
const MODES: [Mode, string][] = [['table', 'New table'], ['column', 'New column'], ['rename', 'Rename or redescribe']];

export function ProposeTablesPage({ mode }: { mode: string | null }) {
  const { me } = useApp();
  const m: Mode = mode === 'table' || mode === 'column' || mode === 'rename' ? mode : 'table';
  const state = usePage(() => (canWrite(me) ? specs(true) : Promise.resolve([] as TableInfo[])), [canWrite(me)]);
  if (!canWrite(me)) return <><PageHeader title="Propose table changes" /><NeedSignIn /></>;
  return <Loaded state={state}>{(all) => <TablesForm key={m} all={all} mode={m} />}</Loaded>;
}

function ModeTabs({ mode }: { mode: Mode }) {
  return <Tabs value={mode} className="mb-4">
    <TabsList className="h-auto max-w-full flex-wrap">
      {MODES.map(([k, label]) => <TabsTrigger key={k} value={k} asChild><a href={`#/propose?mode=${k}`}>{label}</a></TabsTrigger>)}
    </TabsList>
  </Tabs>;
}

const crumbs = [{ href: '#/proposals', label: 'Proposals' }];

function TablesForm({ all, mode }: { all: TableInfo[]; mode: Mode }) {
  const { me } = useApp();
  const names = all.map((t) => t.name);
  if (mode !== 'table' && !names.length) return <>
    <PageHeader crumbs={crumbs} title="Propose table changes" />
    <ModeTabs mode={mode} />
    <Muted className="text-base">Mosaic has no tables yet, so there is nothing to {mode === 'column' ? 'add a column to' : 'rename'}. <A href="#/propose?mode=table">Propose the first table</A>.</Muted>
  </>;
  return <TablesFormBody all={all} names={names} mode={mode} who={me.current?.name ?? ''} />;
}

// Fill the name and words of the table or column picked, as they are now.
const fill = (all: TableInfo[], v: Record<string, any>) => {
  const t: any = all.find((x) => x.name === v.rt) ?? all[0];
  const f = t?.spec.fields.find((x: any) => x.name === v.rc);
  return { ...v, rt: t?.name ?? '', rc: f ? f.name : '', rn: f ? f.name : t?.name ?? '', rd: (f ? f.description : t?.description) ?? '' };
};

function TablesFormBody({ all, names, mode, who }: { all: TableInfo[]; names: string[]; mode: Mode; who: string }) {
  const newTables = [NEW_TABLE, ...names];
  const [s, update, clear] = useFormDraft(mode, (): FormState => {
    if (mode === 'table') return { v: { 'c0.tn': '', 'c0.td': '', ...columnValues('c0.k0', newTables, {}, all), message: '' }, out: {}, cols: { 0: [0] } };
    if (mode === 'column') return { v: { 'c0.tt': names[0] ?? '', ...columnValues('c0.k0', names, {}, all), message: '' }, out: {}, cols: {} };
    return { v: fill(all, { rt: names[0], rc: '', message: '' }), out: {}, cols: {} };
  });
  const [problems, setProblems] = useState<Problem[]>([]);
  const [err, setErr] = useState<{ text: string; rich?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const errs = errorsByPart(problems);
  const set = (k: string, x: any) => update((p) => ({ ...p, v: { ...p.v, [k]: x } }));
  const v = s.v;
  const text = (k: string, placeholder?: string) => <Input id={fid(k)} placeholder={placeholder} value={v[k] ?? ''} onChange={(e) => set(k, e.target.value)} aria-invalid={Boolean(errs[k]) || undefined} />;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const ps: Problem[] = [];
    let changes: Record<string, any>[] = [];
    if (mode === 'table') {
      const name = String(v['c0.tn'] ?? '').trim();
      const description = String(v['c0.td'] ?? '').trim();
      if (!name) ps.push({ key: 'c0.tn', msg: 'Give the table a name.' });
      else if (specOf(all, name)) ps.push({ key: 'c0.tn', msg: `There is already a table named ${name}.` });
      if (!description) ps.push({ key: 'c0.td', msg: 'Say what one row of it is.' });
      const fields = (s.cols[0] ?? []).map((j) => readColumn(v, `c0.k${j}`, ps, name));
      if (!fields.length) ps.push({ key: 'cols:0', msg: 'A table needs at least one column.' });
      changes = [{ op: 'type_add', name, description, fields }];
    } else if (mode === 'column') {
      const col = readColumn(v, 'c0.k0', ps);
      const t = specOf(all, v['c0.tt']);
      if (col.name && t?.fields.some((f) => f.name === col.name)) ps.push({ key: 'c0.k0.cn', msg: `${t.name} already has a column named ${col.name}.` });
      changes = [{ op: 'field_add', type: v['c0.tt'], ...col }];
    } else {
      const t: any = all.find((x) => x.name === v.rt);
      const col = v.rc;
      const was = col ? t.spec.fields.find((f: any) => f.name === col) : t;
      // base: the table's version this builds on, so a change made since is caught.
      const op: Record<string, any> = col ? { op: 'field_edit', type: t.name, field: col, base: t.version } : { op: 'type_edit', type: t.name, base: t.version };
      const nm = String(v.rn ?? '').trim(), ds = String(v.rd ?? '').trim();
      if (!nm) ps.push({ key: 'rn', msg: 'A name can’t be empty.' });
      if (!ds) ps.push({ key: 'rd', msg: 'Say what it means.' });
      if (nm && nm !== was.name) op.name = nm;
      if (ds && ds !== was.description) op.description = ds;
      if (nm && ds && op.name === undefined && op.description === undefined) ps.push({ key: 'rn', msg: 'Nothing is changed yet: change the name or what it means.' });
      changes = [op];
    }
    if (!String(v.message ?? '').trim()) ps.push({ key: 'message', msg: 'Write a message: why this should change.' });
    setProblems(ps);
    if (ps.length) {
      setErr({ text: ps.length === 1 ? ps[0]!.msg : `Fix the ${ps.length} marked parts first.` });
      scrollToProblem(ps);
      return;
    }
    setErr(null);
    setBusy(true);
    try { const r = await api('proposals', { message: v.message, changes }); clear(); location.hash = `#/p/${r.num}`; }
    catch (x: any) { setBusy(false); setErr({ text: x.message, rich: true }); }
  };

  const t: any = all.find((x) => x.name === v.rt);
  return <>
    <PageHeader crumbs={crumbs} title="Propose table changes"
      lede="Tables say what kinds of things Mosaic holds. Every table and column must say what it means, and an old name keeps working after a rename." />
    <ModeTabs mode={mode} />
    <form className="grid gap-5" noValidate onSubmit={submit}>
      {mode === 'table' ? <>
        <Part k="c0.tn" error={errs['c0.tn']} label={<Lab b="Table name" rest="what one row is, plural, like courts" />}>{text('c0.tn')}</Part>
        <Part k="c0.td" error={errs['c0.td']} label={<Lab b="What it holds" rest="one row is one of these" />}>{text('c0.td', 'like A court that hears cases')}</Part>
        <div className="grid gap-4 rounded-xl border p-4">
          <Columns i={0} n0={1} tables={newTables} s={s} update={update} set={set} errs={errs} all={all} />
          {errs['cols:0'] ? <p className="text-destructive text-sm">{errs['cols:0']}</p> : null}
          <div><Button type="button" variant="outline" onClick={() => update((p) => addColumn(p, 0, newTables, all))}>Add another column</Button></div>
        </div>
      </> : mode === 'column' ? <>
        <Part k="c0.tt" label={<Lab b="Add a column to" />}>
          <Select id={fid('c0.tt')} value={v['c0.tt'] ?? ''} onChange={(x) => set('c0.tt', x)}>{names.map((n) => <SelOpt key={n} value={n}>{n}</SelOpt>)}</Select>
        </Part>
        <div className="rounded-xl border p-4"><ColumnForm prefix="c0.k0" tables={names} v={v} set={set} errs={errs} /></div>
      </> : <>
        <Part k="rt" label={<Lab b="Table" />}>
          <Select id={fid('rt')} value={v.rt ?? ''} onChange={(x) => update((p) => ({ ...p, v: fill(all, { ...p.v, rt: x, rc: '' }) }))}>{names.map((n) => <SelOpt key={n} value={n}>{n}</SelOpt>)}</Select>
        </Part>
        <Part k="rc" label={<Lab b="What to change" />}>
          <Select id={fid('rc')} value={v.rc ?? ''} onChange={(x) => update((p) => ({ ...p, v: fill(all, { ...p.v, rc: x }) }))}>
            <SelOpt value="">The table itself</SelOpt>
            {(t?.spec.fields ?? []).map((f: any) => <SelOpt key={f.name} value={f.name}>Column {f.name}</SelOpt>)}
          </Select>
        </Part>
        <Part k="rn" error={errs.rn} label={<Lab b="Name" />}>{text('rn')}</Part>
        <Part k="rd" error={errs.rd} label={<Lab b="What it means" />}>{text('rd')}</Part>
      </>}
      <Part k="message" error={errs.message} label={<Lab b="Message" rest="why this table or column should exist, with links if you have them. The first line is its title." />}>
        <Textarea id={fid('message')} rows={3} value={v.message ?? ''} onChange={(e) => set('message', e.target.value)} aria-invalid={Boolean(errs.message) || undefined} />
      </Part>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={busy}>Open the proposal</Button>
        <span className="text-muted-foreground text-sm">as {who}</span>
      </div>
      <FormError err={err} />
    </form>
  </>;
}
