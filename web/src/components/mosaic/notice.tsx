// A box of words on a page: a note, a success, or a problem. shadcn's Alert.
import type { ReactNode } from 'react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { useEffect, useRef } from 'react';
import { cn } from '@/lib/utils';
import { RichText } from './text';

export function Notice({ title, children, tone, className }: { title?: ReactNode; children?: ReactNode; tone?: 'good' | 'bad'; className?: string }) {
  return <Alert variant={tone === 'bad' ? 'destructive' : 'default'} className={cn('my-3', tone === 'good' && 'border-emerald-600/40', className)}>
    {title ? <AlertTitle>{title}</AlertTitle> : null}
    {children ? <AlertDescription className="block">{children}</AlertDescription> : null}
  </Alert>;
}
/** An error line under a form or button; nothing when there is none. */
export function ErrorLine({ message, className }: { message?: string | null; className?: string }) {
  if (!message) return null;
  return <ErrorText message={message} className={className} />;
}
function ErrorText({ message, className }: { message: string; className?: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  // Brought into view once per new message, not on every redraw.
  useEffect(() => { ref.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }, [message]);
  return <p role="alert" ref={ref} className={cn('text-destructive text-sm', className)}><RichText text={message} /></p>;
}
