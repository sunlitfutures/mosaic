// Empty, error and not-found states.
import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { plainWords } from '@/lib/words';
import { A, RichText } from './text';

/** Nothing to show yet, inside a page: a dashed empty panel. */
export function EmptyState({ title, children, action }: { title?: ReactNode; children?: ReactNode; action?: ReactNode }) {
  return <Empty className="border border-dashed py-8 md:py-8">
    <EmptyHeader>
      {title ? <EmptyTitle className="text-base">{title}</EmptyTitle> : null}
      {children ? <EmptyDescription>{children}</EmptyDescription> : null}
    </EmptyHeader>
    {action ? <EmptyContent>{action}</EmptyContent> : null}
  </Empty>;
}

/** A page that can't be drawn: plain words, Try again, and where to go instead. */
export function ErrorState({ message, onRetry, next }: { message: string; onRetry?: () => void; next?: ReactNode }) {
  return <div className="space-y-3">
    <h1 className="text-2xl font-semibold tracking-tight">Can't show this</h1>
    <p className="text-muted-foreground"><RichText text={message} /></p>
    <div className="flex flex-wrap items-center gap-3">
      {onRetry ? <Button variant="outline" onClick={onRetry}>Try again</Button> : null}
      {next || <A href="#/">Back to Mosaic’s tables</A>}
    </div>
  </div>;
}

export function NotFound({ why, next }: { why?: string; next?: ReactNode }) {
  return <div className="space-y-3">
    <h1 className="text-2xl font-semibold tracking-tight">Not found</h1>
    <p className="text-muted-foreground">{why ? `${plainWords(why).replace(/^./, (c) => c.toUpperCase()).replace(/\.$/, '')}.` : 'There’s no page at this address.'}</p>
    <p>{next ? <>{next} · </> : null}<A href="#/">Go to Mosaic’s home page</A></p>
  </div>;
}
