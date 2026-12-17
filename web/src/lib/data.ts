// Reads several pages share: table specs, row titles, file details, kept once fetched.
import { get } from './api';
import { MENTION, ROW_ID, SHA, bytesWords } from './words';

export type Column = { name: string; datatype: string; to?: string; options?: string[]; required?: boolean; [k: string]: any };
export type Spec = { name: string; fields: Column[]; aliases?: string[]; [k: string]: any };
export type TableInfo = { id: string; name: string; spec: Spec; [k: string]: any };
export type Titles = Record<string, { title: string; table: string; deleted?: boolean }>;

let tableSpecs: TableInfo[] | null = null;
export async function specs(fresh?: boolean): Promise<TableInfo[]> {
  if (!tableSpecs || fresh) tableSpecs = await get('tables');
  return tableSpecs!;
}
export const forgetSpecs = () => { tableSpecs = null; };
export const specOf = (all: TableInfo[], name: string) => all.find((t) => t.name === name || t.id === name || (t.spec.aliases || []).includes(name))?.spec;

export async function titlesFor(ids: string[]): Promise<Titles> { const u = [...new Set(ids)]; return u.length ? get(`titles?ids=${u.join(',')}`) : {}; }

export function pointers(spec: Spec, fields: Record<string, any>) {
  const ids = new Set<string>();
  for (const f of spec.fields) {
    const v = fields[f.name];
    if (v == null) continue;
    if (f.datatype === 'link' && typeof v === 'string') ids.add(v);
    else if (f.datatype === 'links' && Array.isArray(v)) v.forEach((x) => ids.add(x));
    else if (typeof v === 'string') for (const m of v.matchAll(MENTION)) ids.add(m[1]!);
  }
  return [...ids].filter((x) => ROW_ID.test(x));
}

// Files (src/files.ts): what each sha256 is, its name, type and size, fetched once and kept.
export type FileMeta = { sha256: string; name: string; type: string; size: number; redacted?: { note: string } };
export const fileMeta: Record<string, FileMeta> = {};
export function fileRefs(spec: Spec, fields: Record<string, any>) {
  const out: string[] = [];
  for (const f of spec.fields) {
    const v = fields[f.name];
    if (f.datatype === 'file' && typeof v === 'string') out.push(v);
    else if (f.datatype === 'files' && Array.isArray(v)) out.push(...v);
  }
  return out.filter((x) => SHA.test(x));
}
export async function loadFiles(shas: string[]) {
  const want = [...new Set(shas)].filter((x) => SHA.test(x) && !fileMeta[x]);
  for (let i = 0; i < want.length; i += 200) Object.assign(fileMeta, await get(`files?ids=${want.slice(i, i + 200).join(',')}`).catch(() => ({})));
}
export const FILE_TYPES: Record<string, string> = { 'application/pdf': 'PDF', 'image/png': 'PNG image', 'image/jpeg': 'JPEG image', 'image/gif': 'GIF image', 'image/webp': 'WebP image', 'text/plain': 'text', 'text/csv': 'CSV', 'application/json': 'JSON',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'Word', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'Excel', 'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'PowerPoint' };
export const FILE_ACCEPT = '.pdf,.png,.jpg,.jpeg,.gif,.webp,.txt,.md,.csv,.json,.docx,.xlsx,.pptx';
export const MAX_FILE = 25 * 1024 * 1024;

// Upload one file; Mosaic answers with its sha256, name, type and size. The same bytes again are the same file.
export async function uploadFile(file: File): Promise<FileMeta> {
  if (file.size > MAX_FILE) throw new Error(`${file.name} is ${bytesWords(file.size)}; a file can be at most 25 MB.`);
  let r: Response;
  try { r = await fetch(`/api/files?name=${encodeURIComponent(file.name)}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: file }); }
  catch { throw new Error('Mosaic can’t be reached right now. Check your connection, then try again.'); }
  const out = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${file.name}: ${out.error || `Mosaic answered with an error (${r.status}).`}`);
  fileMeta[out.sha256] = out;
  return out;
}

// Names of rows a proposal makes, by their key ($br), so a link to one reads "Brazil (new)".
export const newRowNames: Record<string, string> = {};

export const titleOf = (spec: Spec, fields: Record<string, any>, id: string) => {
  const f = spec.fields.find((f) => f.datatype === 'text' && typeof fields[f.name] === 'string');
  return f ? fields[f.name] : id;
};
export const isRedacted = (v: unknown): v is { redacted: true; note: string } => Boolean(v && typeof v === 'object' && !Array.isArray(v) && (v as any).redacted);

// A column's limits in words: "between 1000 and 2100", "at most 280 characters".
export function limitWords(f: Column) {
  const out: string[] = [];
  if (f.min !== undefined && f.max !== undefined) out.push(`between ${f.min} and ${f.max}`);
  else if (f.min !== undefined) out.push(`${f.min} or more`);
  else if (f.max !== undefined) out.push(`${f.max} or less`);
  if (f.max_length !== undefined) out.push(`at most ${Number(f.max_length).toLocaleString()} ${f.datatype === 'text' ? 'characters' : 'items'}`);
  return out.join(', ');
}
