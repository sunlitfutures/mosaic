// Badges: "Not kept" on an old edit that never went in, "new", "admin", redacted.
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import { wasKept } from '@/lib/words';

/** "Not kept" on an edit that never went into Mosaic; nothing on one that did. */
export function NotKept({ state }: { state: string }) {
  return wasKept(state) ? null : <Badge variant="secondary" title="This edit never went into Mosaic">Not kept</Badge>;
}
/** A small outlined tag: "new", a column kind, "admin", "deleted". */
export function Tag({ children, tone, className, title }: { children: React.ReactNode; tone?: 'bad'; className?: string; title?: string }) {
  return <Badge variant={tone === 'bad' ? 'destructive' : 'outline'} className={cn('max-w-full truncate align-middle font-normal', className)} title={title}>{children}</Badge>;
}
export { Badge };
