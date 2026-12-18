// A table of rows: header, cells, rows that open a page when tapped, and a line when there are none.
import type { ReactNode } from 'react';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { cn } from '@/lib/utils';

export type Column<T> = { head: ReactNode; cell: (row: T, i: number) => ReactNode; className?: string; num?: boolean; hideNarrow?: boolean };

export function DataTable<T>({ columns, rows, href, rowClass, none = 'None.', className }: {
  columns: Column<T>[]; rows: T[]; href?: (row: T) => string | undefined; rowClass?: (row: T) => string | undefined; none?: ReactNode; className?: string;
}) {
  const cls = (c: Column<T>) => cn(c.num && 'text-right tabular-nums', c.hideNarrow && 'hidden sm:table-cell', c.className);
  return <div className={cn('overflow-hidden rounded-md border', className)}>
    <Table className="table-fixed sm:table-auto">
      <TableHeader>
        <TableRow className="bg-muted hover:bg-muted">{columns.map((c, i) => <TableHead key={i} className={cn('text-muted-foreground h-9 text-xs font-semibold', cls(c))}>{c.head}</TableHead>)}</TableRow>
      </TableHeader>
      <TableBody>
        {rows.length === 0
          ? <TableRow className="hover:bg-transparent"><TableCell colSpan={columns.length} className="text-muted-foreground">{none}</TableCell></TableRow>
          : rows.map((r, i) => {
            const to = href?.(r);
            return <TableRow key={i} className={cn(to && 'cursor-pointer', rowClass?.(r))}
              onClick={to ? (e) => { if (!(e.target as Element).closest('a, button, input, textarea, select, summary')) location.hash = to; } : undefined}>
              {columns.map((c, j) => <TableCell key={j} className={cn('whitespace-normal align-top', cls(c))}>{c.cell(r, i)}</TableCell>)}
            </TableRow>;
          })}
      </TableBody>
    </Table>
  </div>;
}
