// Proposals: the list, by state and by person, and one proposal with its changes, checks, stack, talk and revisions.
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { A, Actions, ChecksBadge, DataTable, ErrorLine, H2, H3, Linkified, ModControls, Mono, Muted, NeedSignIn, Notice, PageHeader, PersonAvatar, QuietA, Redacted, RichText, StateBadge, Tag, WaitingBadge, RevisionStamp } from '@/components/mosaic';
import { CommentForm, CommentItem, ProposalCard, ProposalTable, ProposalTree, type CardContext, type Comment, type Problem, type ProposalRow } from '@/components/mosaic/proposal-card';
import { api, get } from '@/lib/api';
import { fileRefs, loadFiles, newRowNames, pointers, specOf, specs, titleOf, titlesFor, type TableInfo, type Titles } from '@/lib/data';
import { clearDraft, readDraft, useDraft } from '@/lib/drafts';
import { STATES, plural, when } from '@/lib/words';
import { cn } from '@/lib/utils';
import { canWrite, useApp, useHold } from '@/app/state';
import { Loaded, usePage } from '@/app/load';

const AllProposals = () => <A href="#/proposals">See all proposals</A>;

// ---- the list ----------------------------------------------------------------------------------------------------

export function ProposalsPage({ state: asked, person }: { state: string; person?: string | null }) {
  const { me } = useApp();
  const state = asked && STATES[asked] ? asked : '';
  const page = usePage<ProposalRow[]>(() => {
    const qs = new URLSearchParams();
    if (state) qs.set('state', state);
    if (person) qs.set('person', person);
    return get(`proposals?${qs}`);
  }, [state, person]);
  const tab = (s: string) => `#/proposals${s ? `?state=${s}` : ''}${person ? `${s ? '&' : '?'}person=${person}` : ''}`;
  return <Loaded state={page} next={<AllProposals />}>{(list) => <>
    <PageHeader title={person ? (person === me.current?.id ? 'My proposals' : 'Proposals by one person') : 'Edit proposals'}
      lede="Every change starts here, and stays here whatever happens to it." />
    <Tabs value={state}>
      <TabsList className="max-w-full flex-wrap justify-start group-data-[orientation=horizontal]/tabs:h-auto">
        {[['', 'All'], ...Object.entries(STATES)].map(([k, label]) => <TabsTrigger key={k} value={k!} asChild className="h-8 flex-none"><a href={tab(k!)}>{label}</a></TabsTrigger>)}
      </TabsList>
    </Tabs>
    {canWrite(me)
      ? <Actions><Button asChild><a href="#/propose">Propose table changes</a></Button><span className="text-muted-foreground text-sm">To change a row, open it and choose Propose an edit.</span></Actions>
      : <NeedSignIn />}
    <div className="mt-4"><ProposalTable list={list} none={`No ${state ? `${STATES[state]!.toLowerCase()} ` : ''}proposals${person ? ' by this person' : ''} yet.`} /></div>
  </>}</Loaded>;
}

// ---- one proposal --------------------------------------------------------------------------------------------------

type ProposalData = { p: any; all: TableInfo[]; t: Titles };

// A new row's label: its title column, as the proposal fills it in.
const newLabelIn = (all: TableInfo[]) => (op: any) => { const sp = specOf(all, op.type); return sp ? titleOf(sp, op.fields ?? {}, '') : ''; };

async function loadProposal(num: number, rev?: number): Promise<ProposalData> {
  const [p, all] = await Promise.all([get(`proposal/${num}${rev ? `?rev=${rev}` : ''}`), specs(true)]);
  const fieldOf = (table: string, col: string) => specOf(all, table)?.fields.find((f) => f.name === col) ?? { name: col, datatype: 'text' };
  const ids: string[] = [];
  const shas: string[] = [];
  for (const c of p.changes) for (const fv of c.fields ?? []) {
    const f = fieldOf(c.table, fv.column);
    for (const v of [fv.before, fv.after]) { ids.push(...pointers({ name: '', fields: [f] }, { [f.name ?? fv.column]: v })); shas.push(...fileRefs({ name: '', fields: [f] }, { [f.name ?? fv.column]: v })); }
  }
  const [t] = await Promise.all([titlesFor(ids), loadFiles(shas)]);
  // Rows this proposal makes are named by their key ($br): "Brazil (new)" wherever a change links to one.
  const newLabel = newLabelIn(all);
  for (const k of Object.keys(newRowNames)) delete newRowNames[k];
  for (const op of p.raw) if (op.op === 'put' && op.record === undefined && op.key) newRowNames[`$${op.key}`] = newLabel(op) || op.key;
  return { p, all, t };
}

// Scroll so an element's top sits just under the sticky header.
function scrollUnderHeader(el: Element) {
  const head = document.querySelector('header')?.getBoundingClientRect().height ?? 0;
  window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY - head - 12, behavior: 'smooth' });
}

export function ProposalPage({ num, rev }: { num: number; rev?: number }) {
  const page = usePage(() => loadProposal(num, rev), [num, rev]);
  const next = (msg: string) => /has no revision/.test(msg) ? <A href={`#/p/${num}`}>See #{num} as it is now</A> : <AllProposals />;
  return <Loaded state={page} next={page.error ? next(page.error.message) : undefined}>{(d) => <Proposal {...d} />}</Loaded>;
}

type PanelName = 'merge' | 'withdraw' | 'reject' | 'decline';

function Proposal({ p, all, t }: ProposalData) {
  const { me, refresh } = useApp();
  const names: Record<string, string> = {};
  for (const x of [...p.revisions.map((r: any) => r.by), p.by, ...p.family.map((f: any) => f.by)]) names[x.person] = x.name;

  const old = p.viewing_rev !== p.latest_rev;
  const mine = Boolean(me.current && me.current.id === p.by.person);
  const admin = Boolean(me.current?.admin);
  const parent = p.family.find((x: any) => x.num === p.parent);
  const parentsAuthor = Boolean(me.current && parent && me.current.id === parent.by.person);
  const isOpen = p.state === 'open';
  const live = isOpen && !old;
  const writer = canWrite(me);
  // A redacted proposal can be rejected, withdrawn, declined or discussed, but nothing can be built from what it hides.
  const hiddenP = Boolean(p.redacted);
  const canMerge = live && admin && p.parent === null && !hiddenP;
  const canAccept = live && p.parent !== null && parent?.state === 'open' && !p.stale && (admin || parentsAuthor) && !hiddenP;
  const canDecline = live && p.parent !== null && parent?.state === 'open' && (admin || parentsAuthor);
  const canUpdate = live && mine && p.parent !== null && p.stale && parent?.state === 'open' && !hiddenP;
  const canEdit = live && mine && !canUpdate && !hiddenP;
  const canReject = live && admin;
  const canWithdraw = live && mine;

  // A reason someone was writing comes back with its panel open.
  const [panel, setPanel] = useState<PanelName | null>(() => {
    for (const k of ['reject', 'decline'] as const) {
      if (!(k === 'reject' ? canReject : canDecline)) continue;
      if (readDraft<{ why?: string }>(k)?.why?.trim()) return k;
    }
    return null;
  });
  const [err, setErr] = useState<string | null>(null);

  // Every problem, in plain words with rows linked; the ones about one change also show on that change.
  const checks = p.checks && (!old || p.checks.rev === p.viewing_rev) ? p.checks : null;
  const problems: Problem[] = checks ? checks.problems.map((x: any) => ({ ...x, text: Number.isInteger(x.change) ? x.message.replace(/^change \d+:\s*/, '') : x.message })) : [];
  const goto = (i: number) => { const el = document.getElementById(`change-${i}`); if (el) scrollUnderHeader(el); };

  const outcomeHead = (o: any) => ({
    merged: <>Merged into Mosaic by {o.by?.name} as <A href={`#/commit/${o.commit}`}>commit #{o.commit}</A></>,
    accepted: <>Accepted into #{p.parent} as its revision {o.into_rev}, by {o.by?.name}</>,
    rejected: <>Rejected by {o.by?.name}</>,
    withdrawn: <>Withdrawn by {o.by?.name}</>,
    declined: <>Declined by {o.by?.name}</>,
    closed: <>Closed</>,
  } as Record<string, React.ReactNode>)[o.kind] ?? o.kind;
  const outcomeTone = (k: string) => (({ merged: 'good', accepted: 'good', rejected: 'bad', declined: 'bad' } as const) as Record<string, 'good' | 'bad'>)[k];
  const title = old ? (p.message.split('\n').find((l: string) => l.trim()) ?? p.title) : p.title;

  const accept = async () => {
    try { await api(`proposal/${p.num}/accept`, {}); refresh(); } catch (x: any) { setErr(x.message); }
  };
  const ctx: CardContext = { p, all, t, names, canComment: writer && !old, newLabel: newLabelIn(all) };
  const general: Comment[] = p.comments.filter((c: Comment) => c.change === null);
  const revHref = (r: number) => `#/p/${p.num}${r === p.latest_rev ? '' : `?rev=${r}`}`;

  return <>
    <PageHeader crumbs={[{ href: '#/proposals', label: 'Proposals' }, ...(p.parent ? [{ href: `#/p/${p.parent}`, label: `#${p.parent}` }] : [])]}
      title={<>{title} <span className="text-muted-foreground font-normal">#{p.num}</span></>} />
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
      <StateBadge state={p.state} />
      {live ? <ChecksBadge c={p.checks && { ok: p.checks.ok, problems: p.checks.problems.length }} /> : null}
      <WaitingBadge p={p} />
      <span className="text-muted-foreground inline-flex flex-wrap items-center gap-1.5 text-sm">
        <PersonAvatar person={p.by.person} name={p.by.name} size={20} />
        <QuietA href={`#/people/${p.by.person}`}>{p.by.name}</QuietA> proposed this {when(p.revisions[0].at)}{p.latest_rev > 1 ? ` · revision ${p.viewing_rev} of ${p.latest_rev}` : ''}
      </span>
    </div>
    <div className="mt-1 flex flex-wrap items-center text-sm"><ModControls thing={`#${p.num}`} redacted={hiddenP} className="-ml-1" /></div>

    {hiddenP ? <Notice tone="bad" title={p.redacted.note}><span className="text-muted-foreground text-sm">Its messages and changes are hidden everywhere they are read. Nothing was deleted.</span></Notice> : null}
    {isOpen && p.waiting ? <Notice>Waiting for Arbitration. It reads every proposal and each new revision, then comments, suggests changes, merges or rejects, always saying why.</Notice> : null}
    {old ? <Notice>You’re reading revision {p.viewing_rev}, an older one. <A href={`#/p/${p.num}`}>See the newest, revision {p.latest_rev}</A>.</Notice> : null}
    {p.parent ? <Notice>A suggested revision of <A href={`#/p/${p.parent}`}>#{p.parent}</A>{parent ? ` (${parent.title})` : ''}, built on its revision {p.parent_rev}.
      {isOpen && p.stale ? ` #${p.parent} has a newer revision since. ${canUpdate ? 'Bring this up to date to build on it.' : `${p.by.name} can bring it up to date; until then it can’t be accepted.`}` : isOpen ? ` If accepted, it becomes #${p.parent}’s next revision.` : ''}</Notice> : null}
    {p.outcome ? <Notice tone={outcomeTone(p.outcome.kind)} title={outcomeHead(p.outcome)}>
      {p.outcome.reason ? <div className="text-foreground whitespace-pre-wrap [overflow-wrap:anywhere]"><Linkified text={p.outcome.reason} /></div> : null}
      <div className="text-muted-foreground text-sm">{when(p.outcome.at)}</div>
    </Notice> : null}

    {canMerge || canAccept || canUpdate || canEdit || (live && writer && !hiddenP) || canDecline || canReject || canWithdraw ? <Actions>
      {canMerge ? <><Button disabled={!p.checks?.ok} onClick={() => setPanel('merge')}>Merge into Mosaic</Button>{p.checks?.ok ? null : <span className="text-muted-foreground text-sm">Can’t merge while checks fail.</span>}</> : null}
      {canAccept ? <Button onClick={accept}>Accept into #{p.parent}</Button> : null}
      {canUpdate ? <Button asChild><a href={`#/p/${p.num}/update`}>Bring it up to date</a></Button> : null}
      {canEdit ? <Button asChild variant="outline"><a href={`#/p/${p.num}/edit`}>Edit</a></Button> : null}
      {live && writer && !hiddenP ? <Button asChild variant="outline"><a href={`#/p/${p.num}/suggest`} title="Change anything in it. Your version stacks on this one until it is accepted.">Suggest a revision</a></Button> : null}
      {canDecline ? <Button variant="destructive" onClick={() => setPanel('decline')}>Decline…</Button> : null}
      {canReject ? <Button variant="destructive" onClick={() => setPanel('reject')}>Reject…</Button> : null}
      {canWithdraw ? <Button variant="outline" onClick={() => setPanel('withdraw')}>Withdraw</Button> : null}
    </Actions> : null}
    {panel ? <AskPanel key={panel} name={panel} p={p} onClose={() => setPanel(null)} /> : null}
    <ErrorLine message={err} />
    {!writer && isOpen ? <NeedSignIn /> : null}

    {p.family.length > 1 ? <><H2>Stack</H2><Card className="py-4"><CardContent className="px-4"><ProposalTree family={p.family} here={p.num} /></CardContent></Card></> : null}

    <H2>Message</H2>
    <Card className="py-4"><CardContent className="px-4 whitespace-pre-wrap [overflow-wrap:anywhere]">{hiddenP ? <Redacted note={p.message} /> : <Linkified text={p.message} />}</CardContent></Card>

    {checks ? <Notice tone={checks.ok ? 'good' : 'bad'} title={checks.ok ? 'Checks pass' : `Checks fail: ${plural(problems.length, 'problem')}`}>
      {problems.length ? <ul className="text-foreground my-2 list-disc space-y-1 pl-5">{problems.map((x, i) => <li key={i}>
        {Number.isInteger(x.change) ? <><Button type="button" variant="link" className="h-auto p-0 align-baseline underline" onClick={() => goto(x.change!)}>Change {x.change! + 1}</Button>: </> : null}
        <RichText text={x.text} />
      </li>)}</ul> : null}
      <div className="text-muted-foreground text-sm">Run on revision {checks.rev} against Mosaic {checks.current ? 'as it stands now' : `as it stood at commit #${checks.canon_seq}`}. {checks.ok ? '' : live ? `It can’t merge until they pass. ${mine ? 'Edit it to fix them, or anyone can suggest a revision.' : 'A suggested revision can fix it.'}` : ''}</div>
    </Notice> : null}

    <H2>{hiddenP ? 'Changes' : plural(p.changes.length, 'change')}</H2>
    {hiddenP ? <p><Redacted note={p.redacted.note} /></p> : null}
    {p.changes.map((c: any) => <ProposalCard key={c.index} c={c} ctx={ctx} problems={problems.filter((x) => x.change === c.index)} />)}

    <H2>Conversation</H2>
    {general.length ? general.map((c) => <CommentItem key={c.id} c={c} latestRev={p.latest_rev} />) : <p className="text-muted-foreground">No comments yet.</p>}
    {writer ? <CommentForm num={p.num} placeholder="Comment on the whole proposal" button={`Comment as ${me.current!.name}`} className="mt-3" /> : null}

    <H2>Revisions</H2>
    <Muted className="mb-3">Open any revision to read it as it was.</Muted>
    <DataTable rows={p.revisions} href={(r: any) => revHref(r.rev)} rowClass={(r: any) => cn(r.rev === p.viewing_rev && 'bg-muted/50')} columns={[
      { head: 'Rev', num: true, className: 'w-14', cell: (r: any) => <Mono><A href={revHref(r.rev)}>{r.rev}</A></Mono> },
      { head: 'By', cell: (r: any) => <>{r.by.name}{r.stamp ? <> <RevisionStamp stamp={r.stamp} /></> : null}{r.rev === p.viewing_rev ? <> <Tag>shown</Tag></> : null}</> },
      { head: 'How', hideNarrow: true, cell: (r: any) => <>{r.from ? <>accepted <A href={`#/p/${r.from}`}>suggestion #{r.from}</A></> : r.rev === 1 ? 'opened' : 'edited'}{p.parent && r.parent_rev ? <span className="text-muted-foreground text-sm"> on #{p.parent} revision {r.parent_rev}</span> : null}</> },
      { head: 'When', cell: (r: any) => <span className="text-muted-foreground">{when(r.at)}</span> },
    ]} />
  </>;
}

// Merge, reject, decline and withdraw ask on the page, under the buttons, never in a browser popup.
function AskPanel({ name, p, onClose }: { name: PanelName; p: any; onClose: () => void }) {
  const { refresh } = useApp();
  const [d, setD] = useDraft<{ why: string }>(name, { why: '' });
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useHold(true);
  const why = (d.why ?? '').trim();
  const act = async (path: string, body: object) => {
    setBusy(true);
    try { await api(path, body); clearDraft(name); onClose(); refresh(); }
    catch (x: any) { setErr(x.message); setBusy(false); }
  };
  const needReason = (what: string) => { if (why.length < 3) { setErr(`Say why it is ${what}.`); return null; } return why; };
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (name === 'merge') {
      if (why && why.length < 3) return setErr('A note is at least 3 characters, or leave it empty.');
      return act(`proposal/${p.num}/merge`, why ? { message: why } : {});
    }
    if (name === 'withdraw') return act(`proposal/${p.num}/withdraw`, {});
    const reason = needReason(name === 'reject' ? 'rejected' : 'declined');
    if (reason) act(`proposal/${p.num}/${name}`, { reason });
  };
  const cancel = () => { clearDraft(name); onClose(); };
  const bad = name === 'reject' || name === 'decline';
  const box = (h: string, lede: string, field: React.ReactNode, go: string, stay: string) => <Card className={cn('my-3 gap-3 py-4', bad && 'border-destructive/50')} ref={(el) => el?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })}>
    <CardContent className="grid gap-3 px-4">
      <form onSubmit={submit} className="grid gap-3">
        <div><H3>{h}</H3><Muted className="mt-1">{lede}</Muted></div>
        {field}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" autoFocus={!field} variant={bad ? 'destructive' : name === 'merge' ? 'default' : 'outline'} disabled={busy}>{go}</Button>
          <Button type="button" variant="ghost" onClick={cancel}>{stay}</Button>
        </div>
        <ErrorLine message={err} />
      </form>
    </CardContent>
  </Card>;
  const area = (rows: number, placeholder?: string) => <Textarea name="why" autoFocus rows={rows} placeholder={placeholder} value={d.why ?? ''} onChange={(e) => setD({ why: e.target.value })} />;
  if (name === 'merge') return box(`Merge #${p.num} into Mosaic?`, 'This can’t be undone. Every change in it lands at once, as one commit. A note on why is kept with the merge and shows here.', area(2, 'Why it merges (optional)'), 'Merge', 'Cancel');
  if (name === 'withdraw') return box(`Withdraw #${p.num}?`, 'It closes, and stays visible with everything said on it. You can’t reopen it, but you can open a new one.', null, 'Withdraw it', 'Keep it open');
  if (name === 'reject') return box(`Reject #${p.num}`, 'Say why. The reason shows on the proposal for good, so write it for the author and anyone who reads it later.', area(3), `Reject #${p.num}`, 'Cancel');
  return box(`Decline suggestion #${p.num}`, `Say why, so ${p.by.name} knows. #${p.parent} stays as it is, and the reason stays on this suggestion for good.`, area(3), `Decline #${p.num}`, 'Cancel');
}
