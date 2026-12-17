// Text people read: links, mentions, plain words for errors, and rich text that links row ids by their titles.
import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { MENTION, ROW_ID_IN_TEXT, plainWords } from '@/lib/words';
import { titlesFor, type Titles } from '@/lib/data';

/** A link in running text, shadcn's typography link. */
export function A({ className, ...p }: React.ComponentProps<'a'>) {
  return <a className={cn('font-medium text-primary underline underline-offset-4', className)} {...p} />;
}
/** A quiet link: a crumb, a link in a muted line. */
export function QuietA({ className, ...p }: React.ComponentProps<'a'>) {
  return <a className={cn('underline-offset-4 hover:underline hover:text-foreground', className)} {...p} />;
}
export const Muted = ({ className, ...p }: React.ComponentProps<'p'>) => <p className={cn('text-muted-foreground text-sm', className)} {...p} />;
export const Mono = ({ className, ...p }: React.ComponentProps<'span'>) => <span className={cn('font-mono text-[13px]', className)} {...p} />;

/** Lines kept, links in the text made live. */
export function Linkified({ text }: { text: string }) {
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(/https?:\/\/[^\s<]+/g)) {
    out.push(text.slice(last, m.index));
    out.push(<A key={m.index} href={m[0]} target="_blank" rel="noopener noreferrer">{m[0]}</A>);
    last = m.index! + m[0].length;
  }
  out.push(text.slice(last));
  return <>{out}</>;
}

/** Text with [[id|words]] mentions as row links and line breaks kept. */
export function MentionText({ text, t }: { text: string; t?: Titles }) {
  const out: ReactNode[] = [];
  let last = 0;
  const lines = (s: string, k: string) => s.split('\n').map((x, i) => <Fragment key={`${k}-${i}`}>{i ? <br /> : null}{x}</Fragment>);
  for (const m of text.matchAll(MENTION)) {
    out.push(...lines(text.slice(last, m.index), `t${m.index}`));
    out.push(<A key={`m${m.index}`} href={`#/r/${m[1]}`}>{m[2] ? m[2] : t?.[m[1]!]?.title ?? m[1]}</A>);
    last = m.index! + m[0].length;
  }
  out.push(...lines(text.slice(last), 'end'));
  return <>{out}</>;
}

/** Error and problem text: plain words, and every bare row id that is a real row becomes a link with its title. */
export function RichText({ text }: { text: string }) {
  const s = plainWords(text);
  const ids = [...new Set(s.match(ROW_ID_IN_TEXT) ?? [])];
  const [t, setT] = useState<Titles>({});
  useEffect(() => { if (ids.length) titlesFor(ids).then(setT, () => {}); }, [s]);
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of s.matchAll(ROW_ID_IN_TEXT)) {
    const x = t[m[0]];
    if (!x) continue;
    out.push(s.slice(last, m.index));
    out.push(<Fragment key={m.index}><A href={`#/r/${m[0]}`}>{x.title}</A> <span className="text-muted-foreground text-sm">({x.table})</span></Fragment>);
    last = m.index! + m[0].length;
  }
  out.push(s.slice(last));
  return <>{out}</>;
}
