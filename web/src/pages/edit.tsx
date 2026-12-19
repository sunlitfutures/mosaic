// Editing: a new row, an edit or a delete of a row, and table changes (a new table, a new column, a rename). Each
// goes into Mosaic as soon as its checks pass.
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { canWrite, useApp } from '@/app/state';
import { Loaded, usePage } from '@/app/load';
import { api, get } from '@/lib/api';
import { specOf, specs, titleOf, type TableInfo } from '@/lib/data';
import { A, Muted, NeedSignIn, PageHeader } from '@/components/mosaic';
import { Columns, EditForm, FormError, addColumn, saveError, savedHash, useFormDraft, type FormErr, type FormState, type Saved } from '@/components/mosaic/edit-form';
import {
  ColumnForm, Lab, NEW_TABLE, Part, Select, SelOpt, columnValues, errorsByPart, fid, readColumn, scrollToProblem, type Problem,
} from '@/components/mosaic/edit-fields';
import { Input } from '@/components/ui/input';

export function NewRowPage({ table }: { table: string }) {
  const state = usePage(async () => {
    const all = await specs(true);
    if (!specOf(all, table)) throw new Error(`No table named “${table}”.`);
    return true;
  }, [table]);
  return <Loaded state={state}>{() => <EditForm heading={`New row in ${table}`} intro="Fill in what you know. Required columns must be filled in. It goes into Mosaic as soon as its checks pass."
    ops={[{ op: 'put', type: table, fields: {} }]} crumbs={[{ href: `#/t/${encodeURIComponent(table)}`, label: table }]} button="Save the new row" />}</Loaded>;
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
    // Saved, it goes back to the row, which says so.
    const after = (x: Saved) => (x.merged ? `#/r/${id}?saved=${x.num}` : savedHash(x));
    if (del) return <EditForm heading={`Delete ${title}`} intro="A delete is a new version marked deleted; the row’s history stays, and it can be restored."
      ops={[{ op: 'delete', record: id, base: r.version }]} crumbs={crumbs} button="Delete it" after={after} />;
    return <EditForm heading={`Edit ${title}`} intro="Change any column. Only the columns you change go in the edit, and they turn blue as you change them. It goes into Mosaic as soon as its checks pass."
      ops={[{ op: 'put', record: id, base: r.version, fields: {} }]} crumbs={crumbs} after={after} />;
  }}</Loaded>;
}

// ---- table changes: a new table, a new column, a rename or a new description ---------------------------------------

type Mode = 'table' | 'column' | 'rename';
const MODES: [Mode, string][] = [['table', 'New table'], ['column', 'New column'], ['rename', 'Rename or redescribe']];

export function EditTablesPage({ mode }: { mode: string | null }) {
  const { me } = useApp();
  const m: Mode = mode === 'table' || mode === 'column' || mode === 'rename' ? mode : 'table';
  const state = usePage(() => (canWrite(me) ? specs(true) : Promise.resolve([] as TableInfo[])), [canWrite(me)]);
  if (!canWrite(me)) return <><PageHeader title="Change tables" /><NeedSignIn /></>;
  return <Loaded state={state}>{(all) => <TablesForm key={m} all={all} mode={m} />}</Loaded>;
}

function ModeTabs({ mode }: { mode: Mode }) {
  return <Tabs value={mode} className="mb-4">
    <TabsList className="h-auto max-w-full flex-wrap">
      {MODES.map(([k, label]) => <TabsTrigger key={k} value={k} asChild><a href={`#/edit-tables?mode=${k}`}>{label}</a></TabsTrigger>)}
    </TabsList>
  </Tabs>;
}

const crumbs = [{ href: '#/', label: 'Tables' }];

function TablesForm({ all, mode }: { all: TableInfo[]; mode: Mode }) {
  const { me } = useApp();
  const names = all.map((t) => t.name);
  if (mode !== 'table' && !names.length) return <>
    <PageHeader crumbs={crumbs} title="Change tables" />
    <ModeTabs mode={mode} />
    <Muted className="text-base">Mosaic has no tables yet, so there is nothing to {mode === 'column' ? 'add a column to' : 'rename'}. <A href="#/edit-tables?mode=table">Make the first table</A>.</Muted>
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
  const [err, setErr] = useState<FormErr | null>(null);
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
    try { const r = await api<Saved>('proposals', { message: v.message, changes }); clear(); location.hash = savedHash(r); }
    catch (x: any) { setBusy(false); setErr(saveError(x)); }
  };

  const t: any = all.find((x) => x.name === v.rt);
  return <>
    <PageHeader crumbs={crumbs} title="Change tables"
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
        <Button type="submit" disabled={busy}>Save the change</Button>
        <span className="text-muted-foreground text-sm">as {who}</span>
      </div>
      <FormError err={err} />
    </form>
  </>;
}
