// Files: documents and sources attached to rows (README.md, "Files"; sql/11-files.sql).
//
// A file is bytes that never change, named by their sha256. Uploading keeps the bytes (src/store.ts) and a row
// saying what they are; the same bytes uploaded twice are the same file. Uploading changes nothing in the canon:
// a row gets a file only through an edit proposal that sets one of its file columns to the sha256.
//
// Only a few kinds are taken, each told by its bytes, never by the name or type the uploader claims: PDF, PNG,
// JPEG, GIF, WebP, plain text, CSV, JSON, and Word, Excel and PowerPoint files (docx, xlsx, pptx).
import { createHash } from 'node:crypto';
import type pg from 'pg';
import { MosaicError, bad } from './errors.ts';
import type { Store } from './store.ts';
import { hiddenFiles, redactedOut } from './redact.ts';

export const MAX_FILE = 25 * 1024 * 1024;
export const SHA256 = /^[0-9a-f]{64}$/;

export const TYPES = {
  pdf: 'application/pdf', png: 'image/png', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  text: 'text/plain', csv: 'text/csv', json: 'application/json',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
} as const;
export type FileType = typeof TYPES[keyof typeof TYPES];

/** Images and PDFs open in the browser; everything else downloads. */
export const opensInline = (type: string) => type === TYPES.pdf || type.startsWith('image/');

export const ALLOWED_WORDS = 'PDF, PNG, JPEG, GIF, WebP, plain text, CSV, JSON, docx, xlsx or pptx';

// ---- what a file is ----------------------------------------------------------------------------------------

const starts = (b: Buffer, sig: number[] | string, at = 0) => {
  const s = typeof sig === 'string' ? Buffer.from(sig, 'latin1') : Buffer.from(sig);
  return b.length >= at + s.length && b.subarray(at, at + s.length).equals(s);
};

/** The names inside a zip, from its central directory, or null when it is not a zip that reads cleanly. */
function zipNames(b: Buffer): string[] | null {
  // The end of central directory record is in the last 22 bytes, plus a comment of up to 65,535.
  const from = Math.max(0, b.length - 22 - 65_535);
  let end = -1;
  for (let i = b.length - 22; i >= from; i--) if (b.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  if (end < 0) return null;
  const count = b.readUInt16LE(end + 10);
  let at = b.readUInt32LE(end + 16);
  const names: string[] = [];
  for (let n = 0; n < count; n++) {
    if (at + 46 > b.length || b.readUInt32LE(at) !== 0x02014b50) return null;
    const len = b.readUInt16LE(at + 28), extra = b.readUInt16LE(at + 30), comment = b.readUInt16LE(at + 32);
    if (at + 46 + len > b.length) return null;
    names.push(b.toString('utf8', at + 46, at + 46 + len));
    at += 46 + len + extra + comment;
  }
  return names;
}

const TEXT_EXT = new Set(['', 'txt', 'text', 'md', 'markdown', 'log', 'tsv']);

/** What the bytes are, or why they are refused. The name only tells plain text from CSV and JSON. */
export function sniff(b: Buffer, name: string): FileType {
  if (starts(b, '%PDF-')) return TYPES.pdf;
  if (starts(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return TYPES.png;
  if (starts(b, [0xff, 0xd8, 0xff])) return TYPES.jpeg;
  if (starts(b, 'GIF87a') || starts(b, 'GIF89a')) return TYPES.gif;
  if (starts(b, 'RIFF') && starts(b, 'WEBP', 8)) return TYPES.webp;
  if (starts(b, [0x50, 0x4b, 0x03, 0x04])) {
    const names = zipNames(b);
    if (names?.includes('[Content_Types].xml')) {
      if (names.some((n) => /vbaProject\.bin$/i.test(n))) throw bad('files with macros are not taken; save it without them (docx, xlsx or pptx)');
      if (names.some((n) => n.startsWith('word/'))) return TYPES.docx;
      if (names.some((n) => n.startsWith('xl/'))) return TYPES.xlsx;
      if (names.some((n) => n.startsWith('ppt/'))) return TYPES.pptx;
    }
    throw bad(`that zip is not a Word, Excel or PowerPoint file; files can be ${ALLOWED_WORDS}`);
  }
  // Anything else must be text: UTF-8, no NUL bytes, with a name that says plain text, CSV or JSON. Text served
  // back is always text/plain, text/csv or application/json, so HTML or a script uploaded as text never runs.
  let text: string;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(b); } catch { throw bad(`that kind of file is not taken; files can be ${ALLOWED_WORDS}`); }
  if (text.includes('\u0000')) throw bad(`that kind of file is not taken; files can be ${ALLOWED_WORDS}`);
  const ext = /\.([A-Za-z0-9]{1,10})$/.exec(name)?.[1]?.toLowerCase() ?? '';
  if (ext === 'csv') return TYPES.csv;
  if (ext === 'json') {
    try { JSON.parse(text.replace(/^\uFEFF/, '')); } catch { throw bad('that .json file is not valid JSON'); }
    return TYPES.json;
  }
  if (TEXT_EXT.has(ext)) return TYPES.text;
  throw bad(`a .${ext} file is not taken; text goes in as .txt, .md, .csv or .json, and files can be ${ALLOWED_WORDS}`);
}

/** A file's name as it is kept: the last part of a path, without control characters, at most 200 characters. */
export function cleanName(v: unknown): string {
  if (typeof v !== 'string') throw bad('name the file, like ?name=report.pdf');
  let n = (v.split(/[/\\]/).pop() ?? '').replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim();
  if (!n || n === '.' || n === '..') throw bad('name the file, like ?name=report.pdf');
  if ([...n].length > 200) {
    const ext = /\.[A-Za-z0-9]{1,10}$/.exec(n)?.[0] ?? '';
    n = [...n.slice(0, n.length - ext.length)].slice(0, 200 - ext.length).join('') + ext;
  }
  return n;
}

// ---- keeping and reading -----------------------------------------------------------------------------------

/** redacted: the file is redacted (src/redact.ts): its name reads as the note, and its bytes are not sent. */
export type FileInfo = { sha256: string; name: string; type: string; size: number; by: { person: string; name: string }; at: string; redacted?: ReturnType<typeof redactedOut> };
type Q = pg.Pool | pg.PoolClient;

/** Keep a file: the bytes first, then the row, so a row always means the bytes are there. */
export async function upload(p: Q, store: Store, account: { id: string; name: string }, rawName: unknown, bytes: Buffer): Promise<FileInfo & { existed: boolean }> {
  const name = cleanName(rawName);
  if (!bytes.length) throw bad('that file is empty');
  if (bytes.length > MAX_FILE) throw new MosaicError(413, 'a file is at most 25 MB');
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const had = (await info(p, [sha256]))[sha256];
  if (had) return { ...had, existed: true };
  const type = sniff(bytes, name);
  await store.put(sha256, bytes, type);
  const made = await p.query('INSERT INTO ds.files (sha256, name, type, size, uploaded_by) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (sha256) DO NOTHING',
    [sha256, name, type, bytes.length, account.id]);
  return { ...(await info(p, [sha256]))[sha256]!, existed: made.rowCount === 0 };
}

/** What is known about each of these files, by sha256. Unknown ones are left out. */
export async function info(p: Q, shas: string[]): Promise<Record<string, FileInfo>> {
  const ids = [...new Set(shas.filter((s) => SHA256.test(s)))].slice(0, 500);
  const out: Record<string, FileInfo> = {};
  if (!ids.length) return out;
  const r = await p.query<{ sha256: string; name: string; type: string; size: number; uploaded_by: string; by_name: string | null; at: Date }>(
    `SELECT f.sha256, f.name, f.type, f.size, f.uploaded_by, a.name AS by_name, f.at FROM ds.files f LEFT JOIN acct.accounts a ON a.id = f.uploaded_by WHERE f.sha256 = ANY($1)`, [ids]);
  const hidden = r.rows.length ? await hiddenFiles(p, r.rows.map((x) => x.sha256)) : new Map();
  for (const x of r.rows) {
    const h = hidden.get(x.sha256);
    out[x.sha256] = { sha256: x.sha256, name: h ? `Redacted by ${h.name}: ${h.reason}` : x.name, type: x.type, size: x.size, by: { person: x.uploaded_by, name: x.by_name ?? x.uploaded_by }, at: x.at.toISOString(), ...(h ? { redacted: redactedOut(h) } : {}) };
  }
  return out;
}

/** A Content-Disposition header that every browser reads, for any name. */
export function disposition(type: string, name: string): string {
  const plain = name.replace(/[^\x20-\x7e]|["\\%;]/g, '_');
  return `${opensInline(type) ? 'inline' : 'attachment'}; filename="${plain}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}
