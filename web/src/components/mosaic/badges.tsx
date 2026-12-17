// Badges for states: a proposal's state, waiting for Arbitration, checks, "new", "admin", redacted.
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import { STATES } from '@/lib/words';

type V = React.ComponentProps<typeof Badge>['variant'];
const STATE_VARIANT: Record<string, V> = { open: 'outline', merged: 'default', accepted: 'default', rejected: 'destructive', declined: 'destructive', withdrawn: 'secondary', closed: 'secondary' };

export function StateBadge({ state }: { state: string }) {
  return <Badge variant={STATE_VARIANT[state] ?? 'outline'}>{STATES[state] || state}</Badge>;
}
export function WaitingBadge({ p }: { p: { state: string; waiting?: boolean } }) {
  return p.state === 'open' && p.waiting ? <Badge variant="secondary" title="Arbitration hasn’t acted on its newest revision yet">Waiting for Arbitration</Badge> : null;
}
export function ChecksBadge({ c }: { c?: { ok: boolean; problems: number } | null }) {
  if (c == null) return null;
  return c.ok ? <Badge variant="outline">Checks pass</Badge> : <Badge variant="destructive">Checks fail{c.problems > 1 ? ` (${c.problems})` : ''}</Badge>;
}
/** A small outlined tag: "new", a column kind, "admin", "deleted". */
export function Tag({ children, tone, className, title }: { children: React.ReactNode; tone?: 'bad'; className?: string; title?: string }) {
  return <Badge variant={tone === 'bad' ? 'destructive' : 'outline'} className={cn('max-w-full truncate align-middle font-normal', className)} title={title}>{children}</Badge>;
}
export { Badge };
