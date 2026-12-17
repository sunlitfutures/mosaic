// Arbitration's log: one step it took (said, thought, a tool call and its result, a decision), with a small link to
// the proposal or flag it was about. Tool calls and results fold.
import { useState, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { cn } from '@/lib/utils';
import { clock, firstWords, money } from '@/lib/words';
import { Tag } from './badges';
import { Redacted } from './redacted';
import { Linkified } from './text';

export type LogEntryData = {
  id: number; time: string; kind: string; tool?: string | null; text?: string | null; input?: string | null; output?: string | null;
  item?: string | null; cost_usd?: number | null; truncated?: boolean; redacted?: { note: string };
  usage?: { input: number; cache_write: number; cache_read: number; output: number; cost_usd: number };
};
export type LogItem = Record<string, any>;

const LOG_KIND_WORDS: Record<string, string> = { text: 'Said', thinking: 'Thinking', tool_call: 'Tool', tool_result: 'Result', decision: 'Decision', system: 'System' };

/** Where the thing a flag is on lives, when it has a page. */
export function thingHref(it: LogItem): string | null {
  if (it.thing_kind === 'version') { const [id, v] = String(it.thing).split('@'); return `#/r/${id}?v=${v}`; }
  if (it.thing_kind === 'proposal' || it.thing_kind === 'comment') return it.proposal ? `#/p/${it.proposal}` : null;
  return null;
}

/** The proposal or flag a step was about, as a small link; nothing when it was about neither. */
export function LogItemLink({ name, items }: { name?: string | null; items: Record<string, LogItem> }) {
  if (!name) return null;
  const it = items[name];
  const cls = 'text-sm font-medium text-primary underline underline-offset-4';
  if (it?.kind === 'proposal') return <a href={`#/p/${it.num}`} className={cls}>#{it.num} {it.redacted ? 'Redacted' : firstWords(it.title, 60)}</a>;
  if (it?.kind === 'flag') {
    const href = thingHref(it);
    return href ? <a href={href} className={cls}>Flag {it.id}</a> : <span className="text-sm font-medium">Flag {it.id}</span>;
  }
  return <span className="text-sm font-medium">{name}</span>;
}

const Text = ({ s, className }: { s: string; className?: string }) => <div className={cn('mt-1 whitespace-pre-wrap [overflow-wrap:anywhere]', className)}><Linkified text={s} /></div>;
const Pre = ({ s }: { s: string }) => <pre className="bg-muted my-2 max-h-[420px] overflow-auto rounded-md border p-2 font-mono text-xs whitespace-pre-wrap [overflow-wrap:anywhere]">{s}</pre>;

/** One step. A tool call or result folds; `open`/`onOpenChange` keep it open across redraws when given. */
export function LogEntry({ e, about, open, onOpenChange }: { e: LogEntryData; about?: ReactNode; open?: boolean; onOpenChange?: (open: boolean) => void }) {
  const [own, setOwn] = useState(false);
  const isOpen = open ?? own;
  const setOpen = onOpenChange ?? setOwn;
  const meta = <><span className="text-muted-foreground text-sm tabular-nums" title={e.time}>{clock(e.time)}</span>{about}</>;
  const cut = e.truncated ? <span className="text-muted-foreground text-sm">(cut to 20 KB)</span> : null;
  const u = e.usage;
  const cost = u ? <span className="text-muted-foreground text-sm">{(u.input + u.cache_write + u.cache_read + u.output).toLocaleString()} tokens · {money(u.cost_usd)}</span>
    : e.cost_usd != null && (e.kind === 'decision' || e.kind === 'system') ? <span className="text-muted-foreground text-sm">{money(e.cost_usd)} so far</span> : null;
  const kind = (w: ReactNode) => <Tag>{w}</Tag>;
  const row = 'flex flex-wrap items-center gap-x-2 gap-y-1';
  const body = e.text ?? e.output ?? e.input ?? '';
  if (e.redacted) return <div className={cn(row, 'py-2')}>{meta}{kind(LOG_KIND_WORDS[e.kind] ?? e.kind)}<Redacted note={e.redacted.note} /></div>;
  switch (e.kind) {
    case 'tool_call':
    case 'tool_result': {
      const gist = e.kind === 'tool_call' ? e.input ?? e.text : e.output ?? e.text;
      return <Collapsible open={isOpen} onOpenChange={setOpen} className="py-2">
        <CollapsibleTrigger className={cn(row, 'w-full cursor-pointer text-left [overflow-wrap:anywhere]')}>
          <ChevronRight className={cn('text-muted-foreground size-4 shrink-0 transition-transform', isOpen && 'rotate-90')} />
          {meta}{kind(e.kind === 'tool_call' ? 'Tool' : 'Result')}<b className="text-sm">{e.tool ?? ''}</b>
          <span className="text-muted-foreground min-w-0 text-sm">{firstWords(gist)}</span>{cut}
        </CollapsibleTrigger>
        <CollapsibleContent className="pl-6">
          {e.text ? <Text s={e.text} /> : null}
          {e.input ? <Pre s={e.input} /> : null}
          {e.output ? <Pre s={e.output} /> : null}
        </CollapsibleContent>
      </Collapsible>;
    }
    case 'decision':
      return <div className="bg-muted/60 -mx-4 my-1 px-4 py-2.5">
        <div className={row}>{meta}<Badge>Decision</Badge>{cost}{cut}</div>
        <Text s={body} />
      </div>;
    case 'thinking':
      return <div className="py-2"><div className={row}>{meta}{kind('Thinking')}{cut}</div><Text s={body} className="text-muted-foreground italic" /></div>;
    case 'system':
      return <div className={cn(row, 'text-muted-foreground py-2 text-[13px]')}>{meta}{kind('System')}{cost}{cut}<span className="whitespace-pre-wrap [overflow-wrap:anywhere]"><Linkified text={body} /></span></div>;
    default:
      return <div className="py-2"><div className={row}>{meta}{cut}</div><Text s={body} /></div>;
  }
}
