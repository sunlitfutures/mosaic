// Flags and redactions (docs/arbitration.md). A vouched account flags a row version, a proposal, a comment or a file
// for Arbitration, the admin account, which redacts it or dismisses the flag. Signed in as the admin account, the same
// place offers Redact… and Undo redaction….
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Textarea } from '@/components/ui/textarea';
import { api } from '@/lib/api';
import { canWrite, useApp, useHold } from '@/app/state';
import { cn } from '@/lib/utils';
import { ErrorLine } from './notice';

const WORDS = {
  flag: { h: 'Flag this for Arbitration', p: 'Say what in it must not be shown, and why. Arbitration decides: it hides it, with its reason shown in its place, or leaves it as it is.', go: 'Flag it', done: 'Flagged. Arbitration will decide; if it hides this, its reason shows here.' },
  redact: { h: 'Redact this', p: 'It will be hidden everywhere it is read, with “Redacted by Arbitration” and your reason in its place. Nothing is deleted, and it can be undone. Open flags on it are decided with it.', go: 'Redact it' },
  unredact: { h: 'Undo this redaction', p: 'It shows again everywhere. Say why; the undo is kept with the redaction for good.', go: 'Show it again' },
} as const;
type Kind = keyof typeof WORDS;

/** The Flag, Redact… or Undo redaction… button for one thing (as the server names it: "<row id>@<version>", a proposal, a comment or a file), and its panel. */
export function ModControls({ thing, redacted, className }: { thing: string; redacted?: boolean; className?: string }) {
  const { me, refresh } = useApp();
  const [open, setOpen] = useState(false);
  const [flagged, setFlagged] = useState(false);
  const admin = me.current?.admin;
  const kind: Kind | null = redacted ? (admin ? 'unredact' : null) : admin ? 'redact' : canWrite(me) ? 'flag' : null;
  if (!kind) return null;
  if (flagged) return <>
    <span className={cn('text-muted-foreground text-xs', className)}>Flagged</span>
    <Card className="my-3 basis-full border-emerald-600/40 py-4"><CardContent className="text-sm">{WORDS.flag.done}</CardContent></Card>
  </>;
  const label = kind === 'unredact' ? 'Undo redaction…' : kind === 'redact' ? 'Redact…' : 'Flag';
  return <>
    <Button variant="link" size="sm" className={cn('h-auto px-1 py-0 text-xs', className)} title={kind === 'flag' ? 'Ask Arbitration to look at this' : undefined} onClick={() => setOpen(true)}>{label}</Button>
    {open ? <ModPanel kind={kind} thing={thing} onClose={() => setOpen(false)} onFlagged={() => setFlagged(true)} onDone={refresh} /> : null}
  </>;
}

function ModPanel({ kind, thing, onClose, onFlagged, onDone }: { kind: Kind; thing: string; onClose: () => void; onFlagged: () => void; onDone: () => void }) {
  const w = WORDS[kind];
  const [why, setWhy] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useHold(true);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const reason = why.trim();
    if (reason.length < 3) return setErr('Say why, in a few words.');
    setBusy(true);
    try {
      if (kind === 'flag') { await api('flags', { thing, reason }); onFlagged(); return; }
      await api(kind === 'redact' ? 'redactions' : 'redactions/undo', { thing, reason });
      onClose(); onDone();
    } catch (x: any) { setBusy(false); setErr(x.message); }
  };
  return <Card className={cn('my-3 basis-full gap-3 py-4', kind !== 'unredact' && 'border-destructive/50')} ref={(el) => el?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })}>
    <CardHeader className="px-4"><CardTitle className="text-sm">{w.h}</CardTitle><CardDescription>{w.p}</CardDescription></CardHeader>
    <CardContent className="px-4">
      <form onSubmit={submit} className="grid gap-3">
        <Textarea autoFocus rows={3} maxLength={1000} placeholder="Why" value={why} onChange={(e) => setWhy(e.target.value)} />
        <div className="flex flex-wrap gap-2">
          <Button type="submit" variant={kind === 'flag' ? 'outline' : 'destructive'} disabled={busy}>{w.go}</Button>
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
        </div>
        <ErrorLine message={err} />
      </form>
    </CardContent>
  </Card>;
}
