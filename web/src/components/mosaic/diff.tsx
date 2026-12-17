// Exactly what changed in one value: text shows only the words that changed; anything else is one whole value.
import type { Column, Titles } from '@/lib/data';
import { textDiff } from '@/lib/diff';
import { MentionText } from './text';
import { Value } from './value';

const Del = ({ children }: { children: React.ReactNode }) => <del className="rounded-sm bg-destructive/10 px-0.5 text-destructive line-through">{children}</del>;
const Ins = ({ children }: { children: React.ReactNode }) => <ins className="rounded-sm bg-emerald-500/15 px-0.5 text-emerald-700 no-underline dark:text-emerald-400">{children}</ins>;

export function Counts({ added, removed }: { added: number; removed: number }) {
  return <span className="whitespace-nowrap text-xs tabular-nums"><span className="text-emerald-700 dark:text-emerald-400">+{added.toLocaleString()}</span> <span className="text-destructive">−{removed.toLocaleString()}</span></span>;
}

export function Diff({ f, before, after, t }: { f: Column; before: any; after: any; t?: Titles }) {
  if (f.datatype === 'text' && (typeof before === 'string' || before == null) && typeof after === 'string') {
    const d = textDiff(before ?? '', after);
    return <>
      <div className="leading-relaxed">{d.pieces.map(([op, x], i) => op === '=' ? <MentionText key={i} text={x} t={t} /> : op === '-' ? <Del key={i}><MentionText text={x} t={t} /></Del> : <Ins key={i}><MentionText text={x} t={t} /></Ins>)}</div>
      <Counts added={d.added} removed={d.removed} />
    </>;
  }
  return <div className="leading-relaxed">
    {before == null ? null : <><Del><Value f={f} v={before} t={t} /></Del> → </>}
    <Ins>{after == null ? <span className="text-muted-foreground">nothing</span> : <Value f={f} v={after} t={t} />}</Ins>
  </div>;
}
export { Del, Ins };
