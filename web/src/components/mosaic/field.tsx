// A form field: its label, a hint, the input, and the problem with it, shown where it is.
// Built on shadcn's Field. `changed` marks a value someone changed; `invalid` one with a problem.
import type { ReactNode } from 'react';
import { Field as F, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field';
import { cn } from '@/lib/utils';

export function FormField({ label, hint, error, changed, invalid, htmlFor, children, className, orientation }: {
  label?: ReactNode; hint?: ReactNode; error?: ReactNode; changed?: boolean; invalid?: boolean; htmlFor?: string; children: ReactNode; className?: string; orientation?: 'vertical' | 'horizontal';
}) {
  return <F data-invalid={invalid || Boolean(error) || undefined} orientation={orientation}
    className={cn(changed && 'border-l-2 border-blue-500 pl-3', (invalid || error) && 'border-l-2 border-destructive pl-3', className)}>
    {label ? <FieldLabel htmlFor={htmlFor}>{label}{hint ? <span className="text-muted-foreground font-normal">{hint}</span> : null}</FieldLabel> : null}
    {children}
    {error ? <FieldError>{error}</FieldError> : null}
  </F>;
}
export { FieldDescription };
