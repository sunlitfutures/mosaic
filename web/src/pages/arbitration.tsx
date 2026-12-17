// ---- Arbitration's log ---------------------------------------------------------------------------------------------
// Every step the Arbitration agent takes, as it happens, for anyone to read: one day at a time, picked on a calendar
// where only days with steps can be picked (today by default), newest step first, each linked to the proposal or flag
// it was about, tool calls folded. ?item= (a link from a proposal or flag) shows every step on that one thing instead.
// Read only: nothing on this page reaches the agent.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { CalendarIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Calendar } from '@/components/ui/calendar';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { A, Actions, ErrorLine, Muted, PageHeader } from '@/components/mosaic';
import { LogEntry, LogItemLink, type LogEntryData, type LogItem } from '@/components/mosaic/log-entry';
import { useApp } from '@/app/state';
import { Loaded, usePage } from '@/app/load';
import { get } from '@/lib/api';
import { money, plural } from '@/lib/words';

type LogPage = { entries: LogEntryData[]; items: Record<string, LogItem>; first: number | null; last: number; more: boolean };
type Did = { reviewed: number; merged: number; rejected: number; commented: number; fixed: number; flags: number };
type Tokens = { input: number; cache_write: number; cache_read: number; output: number; total: number };
type Day = { day: string; entries: number; did: Did; tokens: Tokens | null; cost_usd: number };

// Days are the reader's own: counted in their time zone, written YYYY-MM-DD.
const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;
const keyOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const dateOf = (key: string) => { const [y, m, d] = key.split('-').map(Number); return new Date(y!, m! - 1, d!); };
const isDay = (s: string | null | undefined): s is string => Boolean(s && /^\d{4}-\d{2}-\d{2}$/.test(s) && keyOf(dateOf(s)) === s);
function dayWords(key: string) {
  const today = keyOf(new Date());
  const y = new Date(); y.setDate(y.getDate() - 1);
  if (key === today) return 'Today';
  if (key === keyOf(y)) return 'Yesterday';
  const d = dateOf(key);
  return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) });
}

export function ArbitrationPage({ item, day }: { item?: string | null; day?: string | null }) {
  const { onTick } = useApp();
  // Left open past midnight, the page moves on to the new day by itself.
  const [today, setToday] = useState(() => keyOf(new Date()));
  useEffect(() => onTick(() => setToday(keyOf(new Date()))), []);
  const shown = isDay(day) ? day : today;
  const by = item ? `&item=${encodeURIComponent(item)}` : `&day=${shown}&tz=${encodeURIComponent(TZ)}`;
  const state = usePage(() => Promise.all([get<LogPage>(`arbitration/log?limit=200${by}`), item ? Promise.resolve([] as Day[]) : get<Day[]>(`arbitration/days?tz=${encodeURIComponent(TZ)}`)]), [by]);
  return <Loaded state={state}>{([log, days]) => <ArbitrationDay key={by} log={log} days={days} item={item} shown={shown} today={today} by={by} />}</Loaded>;
}

function ArbitrationDay({ log, days: first, item, shown, today, by }: { log: LogPage; days: Day[]; item?: string | null; shown: string; today: string; by: string }) {
  // The day's summary keeps up as new steps come in.
  const [days, setDays] = useState(first);
  const fresh = () => { get<Day[]>(`arbitration/days?tz=${encodeURIComponent(TZ)}`).then(setDays, () => {}); };
  return <>
    <PageHeader title="Arbitration" lede={<p className="text-base">Arbitration is the agent that reviews every edit proposal and every flag. It comments, suggests changes, merges, rejects or redacts, and always says why. This is everything it does, step by step, as it happens.</p>} />
    <Muted>Read only: nothing on this page reaches the agent. Its decisions also show on each proposal, and anything a redaction hides stays hidden here.</Muted>
    <Actions>
      {item
        ? <Muted className="m-0">Showing every step on {item}. <A href="#/arbitration">See every step by day</A></Muted>
        : <DayPicker shown={shown} days={days} today={today} />}
    </Actions>
    {!item && days.find((d) => d.day === shown) ? <DaySummary d={days.find((d) => d.day === shown)!} /> : null}
    <LogView first={log} by={by} live={Boolean(item) || shown === today} onNew={item ? undefined : fresh} about={!item}
      empty={item ? 'Nothing logged for this yet.' : shown === today ? 'Nothing logged today yet. Steps show here as Arbitration takes them.' : 'Nothing logged on this day.'} />
  </>;
}

// The day picker: shadcn's Calendar in a popover. Days with no steps are grayed out and can't be picked; today always can.
function DayPicker({ shown, days, today }: { shown: string; days: Day[]; today: string }) {
  const [open, setOpen] = useState(false);
  const has = new Set(days.map((d) => d.day));
  const oldest = days.length ? dateOf(days[days.length - 1]!.day) : new Date();
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger asChild>
      <Button variant="outline" className="min-w-44 justify-start font-normal" data-live-ok>
        <CalendarIcon className="text-muted-foreground" />{dayWords(shown)}
      </Button>
    </PopoverTrigger>
    <PopoverContent className="w-auto p-0" align="start">
      <Calendar mode="single" required selected={dateOf(shown)} defaultMonth={dateOf(shown)}
        startMonth={new Date(oldest.getFullYear(), oldest.getMonth())} endMonth={new Date()}
        disabled={(d) => { const k = keyOf(d); return k !== today && !has.has(k); }}
        onSelect={(d) => { if (!d) return; setOpen(false); const k = keyOf(d); location.hash = k === today ? '#/arbitration' : `#/arbitration?day=${k}`; }} />
    </PopoverContent>
  </Popover>;
}

// What Arbitration did on a day, in words, and what it used: tokens in four parts and the day's cost.
function didWords(d: Did) {
  const parts = [
    d.reviewed && `worked on ${plural(d.reviewed, 'proposal')}`, d.merged && `merged ${d.merged}`, d.rejected && `rejected ${d.rejected}`,
    d.commented && `commented ${d.commented === 1 ? 'once' : `${d.commented} times`}`, d.fixed && `suggested ${d.fixed === 1 ? 'a fix' : `${d.fixed} fixes`}`,
    d.flags && `decided ${plural(d.flags, 'flag')}`,
  ].filter(Boolean) as string[];
  if (!parts.length) return 'It took steps but decided nothing.';
  const s = parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
  return `It ${s}.`;
}
const n = (x: number) => x.toLocaleString();
function DaySummary({ d }: { d: Day }) {
  const t = d.tokens;
  const stat = (label: string, v: string) => <div className="min-w-0"><div className="text-muted-foreground text-xs">{label}</div><div className="font-medium tabular-nums">{v}</div></div>;
  return <Card className="mb-4 gap-3 py-4">
    <CardHeader className="px-4"><CardTitle className="text-sm">{didWords(d.did)}</CardTitle></CardHeader>
    <CardContent className="grid grid-cols-2 gap-x-6 gap-y-3 px-4 sm:grid-cols-6">
      {t ? <>
        {stat('New input', n(t.input))}{stat('Cache writes', n(t.cache_write))}{stat('Cache reads', n(t.cache_read))}{stat('Output', n(t.output))}{stat('Total tokens', n(t.total))}
      </> : <div className="text-muted-foreground col-span-2 self-end text-sm sm:col-span-5">Tokens weren’t recorded on this day.</div>}
      {stat('Cost', money(d.cost_usd))}
    </CardContent>
  </Card>;
}

const newestFirst = (entries: LogEntryData[]) => entries.slice().reverse();

function LogView({ first, by, live, empty, about, onNew }: { first: LogPage; by: string; live: boolean; empty: string; about: boolean; onNew?: () => void }) {
  const { onTick } = useApp();
  const [entries, setEntries] = useState(() => newestFirst(first.entries));
  const [items, setItems] = useState(first.items);
  const [more, setMore] = useState(first.more);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState<Set<number>>(() => new Set());
  const s = useRef({ last: first.last, first: first.first, ticking: false });
  const box = useRef<HTMLDivElement>(null);
  const anchor = useRef<{ el: Element; top: number } | null>(null);

  // Called by the page's poll while #/arbitration is open: on today (or one item), new steps join the top.
  useEffect(() => {
    if (!live) return;
    let alive = true;
    const off = onTick(async () => {
      if (s.current.ticking) return;
      s.current.ticking = true;
      try {
        const page = await get<LogPage>(`arbitration/log?after=${s.current.last}${by}`);
        if (!alive) return;
        s.current.last = page.last;
        if (!page.entries.length) return;
        // Someone reading further down keeps their place: remember where the first step they can see sits.
        anchor.current = null;
        if (window.scrollY > 200 && box.current) {
          const hdr = document.querySelector('header')?.getBoundingClientRect().bottom ?? 0;
          const el = [...box.current.querySelectorAll('[data-entry]')].find((x) => x.getBoundingClientRect().bottom > hdr);
          if (el) anchor.current = { el, top: el.getBoundingClientRect().top };
        }
        setItems((x) => ({ ...x, ...page.items }));
        setEntries((x) => [...newestFirst(page.entries), ...x]);
        onNew?.();
      } catch { /* the poll says Offline; the next tick tries again */ }
      finally { s.current.ticking = false; }
    });
    return () => { alive = false; off(); };
  }, [by, live]);
  useLayoutEffect(() => {
    const a = anchor.current;
    anchor.current = null;
    if (a && a.el.isConnected) window.scrollBy(0, a.el.getBoundingClientRect().top - a.top);
  }, [entries]);

  const older = async () => {
    setBusy(true); setErr(null);
    try {
      const page = await get<LogPage>(`arbitration/log?limit=200&before=${s.current.first}${by}`);
      setItems((x) => ({ ...x, ...page.items }));
      setEntries((x) => [...x, ...newestFirst(page.entries)]);
      s.current.first = page.first ?? s.current.first;
      setMore(page.more);
    } catch (x: any) { setErr(x.message); }
    finally { setBusy(false); }
  };
  const toggle = (id: number) => (on: boolean) => setOpen((x) => { const n = new Set(x); if (on) n.add(id); else n.delete(id); return n; });

  return <>
    <div ref={box}>
      {entries.length
        ? <Card className="gap-0 divide-y divide-dashed px-4 py-0">
          {entries.map((e) => <div key={e.id} data-entry={e.id}><LogEntry e={e} about={about ? <LogItemLink name={e.item} items={items} /> : null} open={open.has(e.id)} onOpenChange={toggle(e.id)} /></div>)}
        </Card>
        : <Muted>{empty}</Muted>}
    </div>
    {more ? <Actions><Button variant="outline" disabled={busy} onClick={older}>Show earlier steps</Button><ErrorLine message={err} /></Actions> : null}
  </>;
}
