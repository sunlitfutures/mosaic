// Stamps (README.md, "Stamps"): a small mark that says a commit or a revision is signed, and on a tap, by whom,
// with which key, and how anyone can check it. Nothing shows when there is no stamp.
import { BadgeCheck } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { when } from '@/lib/words';

type Server = { key: string; sig: string; at: string; backfilled: boolean } | null | undefined;
type Person = { name: string; person: string; kind?: 'revision' | 'merge'; key: string; at?: string };

const short = (k: string) => k.slice(0, 16);

/** The mark for a commit: Mosaic's stamp, and the people who stamped what it merged. */
export function CommitStamp({ stamp, people = [] }: { stamp: Server; people?: Person[] }) {
  if (!stamp && !people.length) return null;
  const names = [...new Set(people.map((p) => p.name))];
  return <Popover>
    <PopoverTrigger asChild>
      <Badge variant="secondary" asChild><button type="button" className="cursor-pointer align-middle"><BadgeCheck />{names.length ? `Stamped by ${names.join(', ')}` : 'Stamped'}</button></Badge>
    </PopoverTrigger>
    <PopoverContent className="w-80 space-y-2 text-sm">
      {stamp ? <p><span className="font-medium">Signed by Mosaic</span> over this commit’s fingerprint{stamp.backfilled ? ', added after the commit was made (it came before stamps)' : ''}, {when(stamp.at)}. Key <span className="font-mono text-xs">{short(stamp.key)}</span>.</p> : null}
      {people.map((p) => <p key={`${p.kind}-${p.key}`}><span className="font-medium">{p.name}</span> {p.kind === 'merge' ? 'signed the merge' : 'signed the changes it merged'} with their own key <span className="font-mono text-xs">{short(p.key)}</span>.</p>)}
      <p className="text-muted-foreground text-xs">Anyone can check every stamp offline: <span className="font-mono">mosaic verify</span>.</p>
    </PopoverContent>
  </Popover>;
}

/** The mark for a revision its author signed. */
export function RevisionStamp({ stamp }: { stamp: Person | null | undefined }) {
  if (!stamp) return null;
  return <Popover>
    <PopoverTrigger asChild>
      <Badge variant="secondary" asChild><button type="button" className="cursor-pointer align-middle"><BadgeCheck />Stamped</button></Badge>
    </PopoverTrigger>
    <PopoverContent className="w-72 space-y-2 text-sm">
      <p><span className="font-medium">Stamped by {stamp.name}</span>: they signed exactly this message and these changes with their own key <span className="font-mono text-xs">{short(stamp.key)}</span>{stamp.at ? `, ${when(stamp.at)}` : ''}.</p>
      <p className="text-muted-foreground text-xs">Anyone can check it offline: <span className="font-mono">mosaic verify</span>.</p>
    </PopoverContent>
  </Popover>;
}
