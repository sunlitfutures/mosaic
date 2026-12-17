// The top of a page: breadcrumbs, its title with anything beside it, and a line under it.
import { Fragment, type ReactNode } from 'react';
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from '@/components/ui/breadcrumb';
import { cn } from '@/lib/utils';

export function Crumbs({ items }: { items: { href?: string; label: ReactNode }[] }) {
  return <Breadcrumb className="mb-2">
    <BreadcrumbList>
      {items.map((c, i) => <Fragment key={i}>
        {i ? <BreadcrumbSeparator /> : null}
        <BreadcrumbItem>{c.href ? <BreadcrumbLink href={c.href}>{c.label}</BreadcrumbLink> : <BreadcrumbPage>{c.label}</BreadcrumbPage>}</BreadcrumbItem>
      </Fragment>)}
    </BreadcrumbList>
  </Breadcrumb>;
}
export function PageHeader({ crumbs, title, side, lede, className }: { crumbs?: { href?: string; label: ReactNode }[]; title: ReactNode; side?: ReactNode; lede?: ReactNode; className?: string }) {
  return <div className={cn('mb-4', className)}>
    {crumbs?.length ? <Crumbs items={crumbs} /> : null}
    <div className="flex flex-wrap items-center gap-2"><h1 className="text-2xl font-semibold tracking-tight">{title}</h1>{side}</div>
    {lede ? <div className="text-muted-foreground mt-1">{lede}</div> : null}
  </div>;
}
export const H2 = ({ className, ...p }: React.ComponentProps<'h2'>) => <h2 className={cn('mt-8 mb-3 text-lg font-semibold tracking-tight', className)} {...p} />;
export const H3 = ({ className, ...p }: React.ComponentProps<'h3'>) => <h3 className={cn('text-base font-semibold', className)} {...p} />;
export const Actions = ({ className, ...p }: React.ComponentProps<'div'>) => <div className={cn('my-4 flex flex-wrap items-center gap-2', className)} {...p} />;
