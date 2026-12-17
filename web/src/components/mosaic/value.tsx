// One value as people read it, by its column's datatype; and a row link by its title.
import { Fragment } from 'react';
import { isRedacted, newRowNames, type Column, type Titles } from '@/lib/data';
import { ROW_ID, SHA } from '@/lib/words';
import { A, MentionText, Mono } from './text';
import { Tag } from './badges';
import { Redacted } from './redacted';
import { FileLink } from './file-link';

export function RowLink({ id, t }: { id: string; t?: Titles }) {
  if (id.startsWith('$')) return <>{newRowNames[id] ?? id} <Tag>new</Tag></>;
  return <><A href={`#/r/${encodeURIComponent(id)}`}>{t?.[id]?.title ?? id}</A>{t?.[id]?.deleted ? <> <span className="text-destructive font-semibold">(deleted)</span></> : null}</>;
}
const Bad = ({ v }: { v: unknown }) => <span className="text-destructive">{JSON.stringify(v)}</span>;
const join = (xs: React.ReactNode[], sep: React.ReactNode) => xs.map((x, i) => <Fragment key={i}>{i ? sep : null}{x}</Fragment>);

export function Value({ f, v, t }: { f: Column; v: any; t?: Titles }) {
  if (v == null || v === '') return <span className="text-muted-foreground">—</span>;
  if (isRedacted(v)) return <Redacted note={v.note} />;
  switch (f.datatype) {
    case 'link': return typeof v === 'string' && (ROW_ID.test(v) || v.startsWith('$')) ? <RowLink id={v} t={t} /> : <Bad v={v} />;
    case 'links': return Array.isArray(v) ? <>{join(v.map((id) => <RowLink id={String(id)} t={t} />), ', ')}</> : <>{JSON.stringify(v)}</>;
    case 'list': return Array.isArray(v) ? <>{v.join(', ')}</> : <>{JSON.stringify(v)}</>;
    case 'file': return typeof v === 'string' && SHA.test(v) ? <FileLink sha={v} /> : <Bad v={v} />;
    case 'files': return Array.isArray(v) ? <>{join(v.map((x) => (SHA.test(x) ? <FileLink sha={x} /> : <>{JSON.stringify(x)}</>)), <br />)}</> : <>{JSON.stringify(v)}</>;
    case 'boolean': return <>{v ? 'Yes' : 'No'}</>;
    case 'url': return typeof v !== 'string' || !/^https?:\/\//i.test(v) ? <>{typeof v === 'string' ? v : JSON.stringify(v)}</> : <A href={v} rel="noopener noreferrer" target="_blank">{v}</A>;
    case 'number': case 'integer': return <Mono>{Math.abs(v) < 10000 ? String(v) : Number(v).toLocaleString()}</Mono>;
    case 'text': return <MentionText text={String(v)} t={t} />;
    default: return <>{typeof v === 'string' ? v : JSON.stringify(v)}</>;
  }
}
