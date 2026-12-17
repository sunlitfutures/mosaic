// What a redaction hides reads as its note, never as what it held (docs/arbitration.md).
import { Badge } from '@/components/ui/badge';
export function Redacted({ note }: { note: string }) {
  return <Badge variant="outline" className="whitespace-normal text-left font-normal italic text-muted-foreground border-dashed border-destructive/50">{note}</Badge>;
}
