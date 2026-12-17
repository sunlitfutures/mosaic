// A column of a table, in words: its kind ("whole number", "link to person"), and a header button that opens what it
// means, its kind, limits and options. A popover, not a tooltip, so a tap on a phone opens it too.
import { Info } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { limitWords, type Column, type TableInfo } from '@/lib/data';
import { cn } from '@/lib/utils';

const KINDS: Record<string, string> = { text: 'text', integer: 'whole number', number: 'number', boolean: 'yes or no', date: 'date', datetime: 'date and time', url: 'web address', enum: 'picklist', list: 'list of text', link: 'link', links: 'links', file: 'file', files: 'files' };

/** "text", "link to person", "picklist". */
export function kindOf(f: Column, all?: TableInfo[]) {
  const to = f.to ? all?.find((t) => t.id === f.to || t.name === f.to)?.name ?? f.to : '';
  return `${KINDS[f.datatype] ?? f.datatype}${to ? ` to ${to}` : ''}`;
}

/** A column's name and kind as a table header; tap it for the full story. */
export function ColumnHead({ f, all, className }: { f: Column; all?: TableInfo[]; className?: string }) {
  const limits = limitWords(f);
  return <Popover>
    <PopoverTrigger className={cn('group -mx-1 flex max-w-full cursor-pointer flex-col items-start rounded-sm px-1 py-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring hover:bg-accent', className)}>
      <span className="flex items-center gap-1 font-medium text-foreground">
        {f.name}{f.required ? <span className="text-muted-foreground" aria-label="required">*</span> : null}
        <Info className="text-muted-foreground size-3.5 shrink-0 opacity-60 group-hover:opacity-100" aria-hidden />
      </span>
      <span className="text-muted-foreground text-xs font-normal">{kindOf(f, all)}</span>
    </PopoverTrigger>
    <PopoverContent align="start" className="w-72 text-sm">
      <div className="font-medium">{f.name}</div>
      <div className="text-muted-foreground text-xs">{kindOf(f, all)}{f.required ? ' · required' : ' · optional'}</div>
      {f.description ? <p className="mt-2">{f.description}</p> : <p className="text-muted-foreground mt-2">No description.</p>}
      {limits ? <p className="text-muted-foreground mt-2 text-xs">{limits.replace(/^./, (c) => c.toUpperCase())}.</p> : null}
      {f.options?.length ? <div className="mt-2 flex flex-wrap gap-1">{f.options.map((o) => <span key={o} className="bg-muted rounded px-1.5 py-0.5 text-xs">{o}</span>)}</div> : null}
    </PopoverContent>
  </Popover>;
}
