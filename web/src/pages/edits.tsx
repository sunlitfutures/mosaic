// Edits: the list, all or one person's, and one edit with its message and changes. An old number that never went in
// (from before edits went in at once) still opens, and says plainly it was not kept.
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { A, Actions, ChangeCard, EditTable, H2, Linkified, ModControls, NeedSignIn, Notice, PageHeader, PersonAvatar, QuietA, Redacted, RevisionStamp, type CardContext, type EditRow } from '@/components/mosaic';
import { get } from '@/lib/api';
import { fileRefs, loadFiles, newRowNames, pointers, specOf, specs, titleOf, titlesFor, type TableInfo, type Titles } from '@/lib/data';
import { plural, wasKept, when } from '@/lib/words';
import { canWrite, useApp } from '@/app/state';
import { Loaded, usePage } from '@/app/load';

const AllEdits = () => <A href="#/edits">See all edits</A>;

// ---- the list ----------------------------------------------------------------------------------------------------

export function EditsPage({ person }: { person?: string | null }) {
  const { me } = useApp();
  const page = usePage<EditRow[]>(() => get(`proposals${person ? `?person=${encodeURIComponent(person)}` : ''}`), [person]);
  return <Loaded state={page} next={<AllEdits />}>{(list) => <>
    <PageHeader title={person ? (person === me.current?.id ? 'My edits' : 'Edits by one person') : 'Edits'}
      lede="Every change to Mosaic is an edit. It goes in as soon as its checks pass, and stays here for good." />
    {canWrite(me)
      ? <Actions><Button asChild><a href="#/edit-tables">Change tables</a></Button><span className="text-muted-foreground text-sm">To change a row, open it and choose Edit.</span></Actions>
      : <NeedSignIn />}
    <div className="mt-4"><EditTable list={list} none={`No edits${person ? ' by this person' : ''} yet.`} /></div>
  </>}</Loaded>;
}

// ---- one edit ------------------------------------------------------------------------------------------------------

type EditData = { p: any; all: TableInfo[]; t: Titles };

// A new row's label: its title column, as the edit fills it in.
const newLabelIn = (all: TableInfo[]) => (op: any) => { const sp = specOf(all, op.type); return sp ? titleOf(sp, op.fields ?? {}, '') : ''; };

async function loadEdit(num: number): Promise<EditData> {
  const [p, all] = await Promise.all([get(`proposal/${num}`), specs(true)]);
  const fieldOf = (table: string, col: string) => specOf(all, table)?.fields.find((f) => f.name === col) ?? { name: col, datatype: 'text' };
  const ids: string[] = [];
  const shas: string[] = [];
  for (const c of p.changes) for (const fv of c.fields ?? []) {
    const f = fieldOf(c.table, fv.column);
    for (const v of [fv.before, fv.after]) { ids.push(...pointers({ name: '', fields: [f] }, { [f.name ?? fv.column]: v })); shas.push(...fileRefs({ name: '', fields: [f] }, { [f.name ?? fv.column]: v })); }
  }
  const [t] = await Promise.all([titlesFor(ids), loadFiles(shas)]);
  // Rows this edit makes are named by their key ($br): "Brazil (new)" wherever a change links to one.
  const newLabel = newLabelIn(all);
  for (const k of Object.keys(newRowNames)) delete newRowNames[k];
  for (const op of p.raw) if (op.op === 'put' && op.record === undefined && op.key) newRowNames[`$${op.key}`] = newLabel(op) || op.key;
  return { p, all, t };
}

export function EditPage({ num, saved }: { num: number; saved?: boolean }) {
  const page = usePage(() => loadEdit(num), [num]);
  return <Loaded state={page} next={<AllEdits />} notFoundWords={(m) => (/no proposal/i.test(m) ? `there’s no edit #${num}` : m)}>{(d) => <Edit {...d} saved={saved} />}</Loaded>;
}

function Edit({ p, all, t, saved }: EditData & { saved?: boolean }) {
  const names: Record<string, string> = {};
  for (const x of [...p.revisions.map((r: any) => r.by), p.by]) names[x.person] = x.name;
  const hidden = Boolean(p.redacted);
  const kept = wasKept(p.state);
  const o = p.outcome;
  const stamp = p.revisions[p.revisions.length - 1]?.stamp;
  const ctx: CardContext = { p, all, t, names, newLabel: newLabelIn(all) };
  // Where it went: its commit, or, for an old one folded into another edit, that edit.
  const where = o?.kind === 'merged' && o.commit != null ? <>In Mosaic as <A href={`#/commit/${o.commit}`}>commit #{o.commit}</A></>
    : o?.kind === 'accepted' && p.parent ? <>Folded into <A href={`#/edits/${p.parent}`}>Edit #{p.parent}</A></> : null;

  return <>
    <PageHeader crumbs={[{ href: '#/edits', label: 'Edits' }]} title={<>{p.title} <span className="text-muted-foreground font-normal">Edit #{p.num}</span></>} />
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
      <span className="text-muted-foreground inline-flex flex-wrap items-center gap-1.5 text-sm">
        <PersonAvatar person={p.by.person} name={p.by.name} size={20} />
        <QuietA href={`#/people/${p.by.person}`}>{p.by.name}</QuietA> made this edit {when(p.revisions[0].at)}
        {where ? <> · {where}</> : null}
      </span>
      <RevisionStamp stamp={stamp} />
    </div>
    <div className="mt-1 flex flex-wrap items-center text-sm"><ModControls thing={`#${p.num}`} redacted={hidden} className="-ml-1" /></div>

    {hidden ? <Notice tone="bad" title={p.redacted.note}><span className="text-muted-foreground text-sm">Its message and changes are hidden everywhere they are read. Nothing was deleted.</span></Notice> : null}
    {saved && kept ? <Notice tone="good" title="Saved">Your edit is in Mosaic.</Notice> : null}
    {kept ? null : <Notice title="Not kept">This edit never went into Mosaic, so it changed nothing.</Notice>}

    <H2>Message</H2>
    <Card className="py-4"><CardContent className="px-4 whitespace-pre-wrap [overflow-wrap:anywhere]">{hidden ? <Redacted note={p.message} /> : <Linkified text={p.message} />}</CardContent></Card>

    <H2>{hidden ? 'Changes' : plural(p.changes.length, 'change')}</H2>
    {hidden ? <p><Redacted note={p.redacted.note} /></p> : null}
    {p.changes.map((c: any) => <ChangeCard key={c.index} c={c} ctx={ctx} />)}
  </>;
}
