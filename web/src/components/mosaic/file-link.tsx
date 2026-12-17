// A file by its name, type and size. Images and PDFs open in a new tab; anything else downloads.
import { bytesWords } from '@/lib/words';
import { FILE_TYPES, fileMeta } from '@/lib/data';
import { A, Mono } from './text';
import { Redacted } from './redacted';

export function FileLink({ sha }: { sha: string }) {
  const m = fileMeta[sha];
  if (!m) return <><Mono title={sha}>{sha.slice(0, 12)}…</Mono> <span className="text-muted-foreground text-sm">(a file Mosaic doesn’t have)</span></>;
  if (m.redacted) return <><Redacted note={m.redacted.note} /> <Mono className="text-muted-foreground" title={sha}>{sha.slice(0, 12)}…</Mono></>;
  const opens = m.type === 'application/pdf' || m.type.startsWith('image/');
  return <>
    <A href={`/api/files/${m.sha256}`} {...(opens ? { target: '_blank', rel: 'noopener' } : { download: m.name })}>{m.name}</A>{' '}
    <span className="text-muted-foreground text-sm">{FILE_TYPES[m.type] ?? m.type} · {bytesWords(m.size)}</span>
  </>;
}
