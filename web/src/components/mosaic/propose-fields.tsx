// Proposing: the inputs for one value of each column kind, file fields with uploads, one column of a table as
// form fields, and the checks that say sooner what the server would refuse.
import { useRef, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Textarea } from '@/components/ui/textarea';
import { FILE_ACCEPT, uploadFile, type Column as Col, type TableInfo } from '@/lib/data';
import { cn } from '@/lib/utils';
import { FormField } from './field';
import { FileLink } from './file-link';

export type Opt = { value: string; label: string };
/** A form's values by input name: strings as the inputs hold them, string[] for links, boolean for checkboxes. */
export type Values = Record<string, any>;
export type Problem = { key?: string; msg: string };

export const fid = (name: string) => `pf-${name.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
const scrollUnderHeader = (el: Element) => {
  const h = document.querySelector('header')?.getBoundingClientRect().height ?? 0;
  window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY - h - 12, behavior: 'smooth' });
};
/** Bring the first part with a problem into view, just under the sticky header; or else the summary line. */
export function scrollToProblem(problems: Problem[]) {
  const k = problems.find((p) => p.key && document.querySelector(`[data-part-key="${CSS.escape(p.key)}"]`))?.key;
  const el = k ? document.querySelector(`[data-part-key="${CSS.escape(k)}"]`) : null;
  if (el) scrollUnderHeader(el);
  else requestAnimationFrame(() => document.getElementById('propose-err')?.scrollIntoView({ behavior: 'smooth', block: 'center' }));
}
/** The first problem said about each part, shown under it. */
export function errorsByPart(problems: Problem[]) {
  const out: Record<string, string> = {};
  for (const p of problems) if (p.key && !(p.key in out)) out[p.key] = p.msg;
  return out;
}

/** One part of a form: its label, its input, and the problem with it. Marked when changed or wrong. */
export function Part({ k, label, error, changed, children, className, htmlFor }: { k: string; label?: ReactNode; error?: string; changed?: boolean; children: ReactNode; className?: string; htmlFor?: string }) {
  return <div data-part-key={k} className={className}>
    <FormField label={label} error={error} changed={changed && !error} htmlFor={htmlFor ?? fid(k)}>
      <div className="*:w-full">{children}</div>
    </FormField>
  </div>;
}
/** A label: a bold name, then plain words after a dot. */
export const Lab = ({ b, rest }: { b: ReactNode; rest?: ReactNode }) => <span><span className="font-semibold">{b}</span>{rest ? <span className="text-muted-foreground font-normal"> · {rest}</span> : null}</span>;


/** What an input holds for a value when the form is drawn. */
export function rawFor(f: Col, v: any, opts: Opt[]): any {
  const val = v == null ? '' : v;
  switch (f.datatype) {
    case 'text': case 'integer': case 'number': case 'date': case 'url': return String(val);
    case 'enum': return (f.options ?? []).includes(val) ? val : '';
    case 'boolean': return val === true ? 'true' : val === false ? 'false' : '';
    case 'list': return Array.isArray(val) ? val.join('\n') : String(val);
    case 'link': return typeof val === 'string' ? val : String(val);
    case 'links': return Array.isArray(val) ? opts.filter((o) => val.includes(o.value)).map((o) => o.value) : [];
    case 'file': case 'files': return val === '' ? '' : JSON.stringify(val);
    default: return typeof val === 'string' ? val : JSON.stringify(val);
  }
}

/** The value an input says, or null when it is empty. */
export function readInput(f: Col, raw: any): any {
  if (f.datatype === 'links') return Array.isArray(raw) ? raw : [];
  if (raw == null || raw === '') return null;
  switch (f.datatype) {
    case 'file': case 'files': try { return JSON.parse(raw); } catch { return null; }
    case 'integer': case 'number': return Number(raw);
    case 'boolean': return raw === 'true';
    case 'list': return String(raw).split('\n').map((s) => s.trim()).filter(Boolean);
    default: return raw;
  }
}
export const same = (a: any, b: any) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null) || (Array.isArray(a) && !a.length && b == null) || (Array.isArray(b) && !b.length && a == null);
export const empty = (v: any) => v == null || v === '' || (Array.isArray(v) && !v.length);

// Why a value does not fit its column, in plain words, or null. The server checks the same; this says it sooner.
export function valueIssue(f: Col, v: any) {
  if (empty(v)) return null;
  if ((f.datatype === 'integer' || f.datatype === 'number') && !Number.isFinite(v)) return 'must be a number';
  if (f.datatype === 'integer' && !Number.isSafeInteger(v)) return 'must be a whole number';
  if (['integer', 'number', 'date', 'datetime'].includes(f.datatype)) {
    if (f.min !== undefined && f.max !== undefined && (v < f.min || v > f.max)) return `must be between ${f.min} and ${f.max}`;
    if (f.min !== undefined && v < f.min) return `must be ${f.min} or more`;
    if (f.max !== undefined && v > f.max) return `must be ${f.max} or less`;
  }
  if (f.max_length !== undefined) {
    if (typeof v === 'string' && [...v].length > f.max_length) return `can be at most ${f.max_length.toLocaleString()} characters; this is ${[...v].length.toLocaleString()}`;
    if (Array.isArray(v) && v.length > f.max_length) return `can have at most ${f.max_length} items; this has ${v.length}`;
  }
  return null;
}

/** A plain select that fills its row. */
export function Select({ id, value, onChange, children, invalid }: { id?: string; value: string; onChange: (v: string) => void; children: ReactNode; invalid?: boolean }) {
  return <NativeSelect id={id} value={value} onChange={(e) => onChange(e.target.value)} aria-invalid={invalid || undefined} className="w-full">{children}</NativeSelect>;
}
export const SelOpt = NativeSelectOption;

/** The input for one value of a column, by its kind. */
export function ValueInput({ f, name, value, onChange, opts, invalid, onFileError }: {
  f: Col; name: string; value: any; onChange: (v: any) => void; opts: Opt[]; invalid?: boolean; onFileError: (msg: string | null) => void;
}) {
  const id = fid(name);
  const val = value ?? '';
  const ai = invalid || undefined;
  const range = { ...(f.min !== undefined ? { min: f.min } : {}), ...(f.max !== undefined ? { max: f.max } : {}) };
  switch (f.datatype) {
    case 'text': return <Textarea id={id} rows={String(val).length > 120 ? 4 : 2} value={val} onChange={(e) => onChange(e.target.value)} aria-invalid={ai} className="min-h-0" />;
    case 'enum': return <Select id={id} value={val} onChange={onChange} invalid={invalid}><SelOpt value="">—</SelOpt>{(f.options ?? []).map((o) => <SelOpt key={o} value={o}>{o}</SelOpt>)}</Select>;
    case 'integer': return <Input id={id} type="number" step="1" {...range} value={val} onChange={(e) => onChange(e.target.value)} aria-invalid={ai} />;
    case 'number': return <Input id={id} type="number" step="any" {...range} value={val} onChange={(e) => onChange(e.target.value)} aria-invalid={ai} />;
    case 'date': return <Input id={id} type="date" {...range} value={val} onChange={(e) => onChange(e.target.value)} aria-invalid={ai} />;
    case 'url': return <Input id={id} type="url" value={val} onChange={(e) => onChange(e.target.value)} aria-invalid={ai} />;
    case 'boolean': return <Select id={id} value={val} onChange={onChange} invalid={invalid}><SelOpt value="">—</SelOpt><SelOpt value="true">Yes</SelOpt><SelOpt value="false">No</SelOpt></Select>;
    case 'list': return <Textarea id={id} rows={3} placeholder="One per line" value={val} onChange={(e) => onChange(e.target.value)} aria-invalid={ai} className="min-h-0" />;
    case 'link': return <Select id={id} value={val} onChange={onChange} invalid={invalid}>
      <SelOpt value="">—</SelOpt>
      {opts.map((o) => <SelOpt key={o.value} value={o.value}>{o.label}</SelOpt>)}
      {val && !opts.some((o) => o.value === val) ? <SelOpt value={val}>{val}</SelOpt> : null}
    </Select>;
    case 'links': {
      const on: string[] = Array.isArray(value) ? value : [];
      if (!opts.length) return <span className="text-muted-foreground text-sm">No rows to link yet.</span>;
      return <div id={id} className="grid max-h-[180px] gap-1.5 overflow-auto rounded-md border px-3 py-2">
        {opts.map((o) => { const cid = `${id}-${o.value.replace(/[^a-zA-Z0-9_-]/g, '_')}`; return <div key={o.value} className="flex items-center gap-2">
          <Checkbox id={cid} checked={on.includes(o.value)} onCheckedChange={(c) => onChange(c ? [...on, o.value] : on.filter((x) => x !== o.value))} />
          <Label htmlFor={cid} className="font-normal">{o.label}</Label>
        </div>; })}
      </div>;
    }
    case 'file': case 'files': return <FileField id={id} many={f.datatype === 'files'} value={val} onChange={onChange} onError={onFileError} />;
    default: return <Input id={id} type="text" value={typeof val === 'string' ? val : JSON.stringify(val)} onChange={(e) => onChange(e.target.value)} aria-invalid={ai} />;
  }
}

// A file column: pick files to upload; the value holds the sha256 (or a list of them) the form sends.
const fileValue = (raw: string) => { try { return JSON.parse(raw || 'null'); } catch { return null; } };
const fileRaw = (v: any) => (v == null || (Array.isArray(v) && !v.length) ? '' : JSON.stringify(v));
function FileField({ id, many, value, onChange, onError }: { id: string; many: boolean; value: string; onChange: (v: string) => void; onError: (msg: string | null) => void }) {
  const [note, setNote] = useState<string | null>(null);
  const cur = useRef(value);
  cur.current = value;
  const v = fileValue(value);
  const list: string[] = Array.isArray(v) ? v : typeof v === 'string' ? [v] : [];
  const pick = async (input: HTMLInputElement) => {
    const files = [...(input.files ?? [])];
    if (!files.length) return;
    onError(null);
    for (const file of files) {
      setNote(`Uploading ${file.name}…`);
      try {
        const f = await uploadFile(file);
        const now = fileValue(cur.current);
        const next = fileRaw(many ? [...new Set([...(Array.isArray(now) ? now : []), f.sha256])] : f.sha256);
        cur.current = next;
        onChange(next);
      } catch (x: any) { onError(x.message); }
    }
    setNote(null);
    input.value = '';
  };
  const remove = (sha: string) => { const now = fileValue(cur.current); onChange(fileRaw(Array.isArray(now) ? now.filter((x: string) => x !== sha) : null)); };
  return <div className="grid gap-1.5">
    <Input id={id} type="file" accept={FILE_ACCEPT} multiple={many} onChange={(e) => pick(e.target)} />
    {list.length ? <div className="grid gap-1">{list.map((sha) => <div key={sha} className="text-sm">
      <FileLink sha={sha} /> <Button type="button" variant="link" size="sm" className="h-auto p-0" onClick={() => remove(sha)}>Remove</Button>
    </div>)}</div> : null}
    {note ? <span className="text-muted-foreground text-sm">{note}</span> : null}
  </div>;
}

// ---- one column of a table, as form fields ---------------------------------------------------------------------

export const KINDS = [['text', 'Text'], ['integer', 'Whole number'], ['number', 'Number'], ['boolean', 'Yes or no'], ['date', 'Date'], ['datetime', 'Date and time'], ['url', 'Web address'], ['enum', 'Picklist'], ['list', 'List of text'], ['link', 'Link to a row'], ['links', 'Links to rows'], ['file', 'File'], ['files', 'Files']] as const;
export const COL_PARTS = ['cn', 'ck', 'cd', 'co', 'ct', 'cmin', 'cmax', 'cml', 'cr'] as const;
export const NEW_TABLE = '(this new table)';

/** A column's form values, under prefix, filled in from col as the old columnForm drew it. */
export function columnValues(prefix: string, tables: string[], col: Record<string, any> = {}, all: TableInfo[] = []): Values {
  const to = col.to ? all.find((t) => t.id === col.to)?.name ?? col.to : '';
  return {
    [`${prefix}.cn`]: col.name ?? '',
    [`${prefix}.ck`]: KINDS.some(([k]) => k === col.datatype) ? col.datatype : 'text',
    [`${prefix}.cd`]: col.description ?? '',
    [`${prefix}.co`]: (col.options ?? []).join(', '),
    [`${prefix}.ct`]: tables.includes(to) ? to : '',
    [`${prefix}.cmin`]: String(col.min ?? ''),
    [`${prefix}.cmax`]: String(col.max ?? ''),
    [`${prefix}.cml`]: String(col.max_length ?? ''),
    [`${prefix}.cr`]: Boolean(col.required),
  };
}

/** One column of a table as form fields. Only the parts its kind uses show. */
export function ColumnForm({ prefix, tables, v, set, errs, changed }: { prefix: string; tables: string[]; v: Values; set: (k: string, x: any) => void; errs: Record<string, string>; changed?: (k: string) => boolean }) {
  const k = (x: string) => `${prefix}.${x}`;
  const kind = v[k('ck')] ?? 'text';
  const p = (x: string) => ({ k: k(x), error: errs[k(x)], changed: changed?.(k(x)) });
  const text = (x: string, placeholder?: string, type = 'text', extra: Record<string, any> = {}) =>
    <Input id={fid(k(x))} type={type} placeholder={placeholder} value={v[k(x)] ?? ''} onChange={(e) => set(k(x), e.target.value)} aria-invalid={Boolean(errs[k(x)]) || undefined} {...extra} />;
  const isDate = kind === 'date' || kind === 'datetime';
  return <div className="grid gap-4">
    <div className="grid gap-4 sm:grid-cols-2">
      <Part {...p('cn')} label={<Lab b="Column name" />}>{text('cn', 'like capital')}</Part>
      <Part {...p('ck')} label={<Lab b="Kind" />}>
        <Select id={fid(k('ck'))} value={kind} onChange={(x) => set(k('ck'), x)}>{KINDS.map(([val, l]) => <SelOpt key={val} value={val}>{l}</SelOpt>)}</Select>
      </Part>
    </div>
    <Part {...p('cd')} label={<Lab b="What it means" rest="plain words, so anyone can fill it in right" />}>{text('cd', 'like Its capital city')}</Part>
    {kind === 'enum' ? <Part {...p('co')} label={<Lab b="Choices" rest="separated by commas" />}>{text('co', 'like country, state, city')}</Part> : null}
    {kind === 'link' || kind === 'links' ? <Part {...p('ct')} label={<Lab b="Points at rows of" />}>
      <Select id={fid(k('ct'))} value={v[k('ct')] ?? ''} onChange={(x) => set(k('ct'), x)} invalid={Boolean(errs[k('ct')])}>
        <SelOpt value="">Pick a table</SelOpt>{tables.map((t) => <SelOpt key={t} value={t}>{t}</SelOpt>)}
      </Select>
    </Part> : null}
    {['integer', 'number', 'date', 'datetime'].includes(kind) ? <div className="grid gap-4 sm:grid-cols-2">
      <Part {...p('cmin')} label={<Lab b="Smallest" rest="optional" />}>{text('cmin', isDate ? 'like 1900-01-01' : 'like 0')}</Part>
      <Part {...p('cmax')} label={<Lab b="Largest" rest="optional" />}>{text('cmax', isDate ? 'like 1900-01-01' : 'like 0')}</Part>
    </div> : null}
    {['text', 'list', 'links', 'files'].includes(kind) ? <Part {...p('cml')} label={<Lab b="Longest" rest="optional, in characters for text or items for a list" />}>{text('cml', undefined, 'number', { min: 1, step: 1 })}</Part> : null}
    <div data-part-key={k('cr')} className={cn('flex items-center gap-2', changed?.(k('cr')) && 'border-l-2 border-primary pl-3')}>
      <Checkbox id={fid(k('cr'))} checked={Boolean(v[k('cr')])} onCheckedChange={(c) => set(k('cr'), c === true)} />
      <Label htmlFor={fid(k('cr'))} className="font-normal">Every row must have this</Label>
    </div>
  </div>;
}

/** Read one column form. Problems go in problems, keyed by the part they are about. */
export function readColumn(v: Values, prefix: string, problems: Problem[], newTable?: string) {
  const el = (x: string) => v[`${prefix}.${x}`];
  const key = (x: string) => `${prefix}.${x}`;
  const kind = el('ck') ?? 'text';
  const col: Record<string, any> = { name: String(el('cn') ?? '').trim(), datatype: kind, description: String(el('cd') ?? '').trim() };
  if (!col.name) problems.push({ key: key('cn'), msg: 'Give the column a name.' });
  if (!col.description) problems.push({ key: key('cd'), msg: 'Say what the column means.' });
  if (el('cr')) col.required = true;
  if (kind === 'enum') {
    col.options = String(el('co') ?? '').split(',').map((x) => x.trim()).filter(Boolean);
    if (!col.options.length) problems.push({ key: key('co'), msg: 'A picklist needs at least one choice.' });
    else if (new Set(col.options).size !== col.options.length) problems.push({ key: key('co'), msg: 'Each choice can be there only once.' });
  }
  if (kind === 'link' || kind === 'links') {
    col.to = el('ct') === NEW_TABLE ? newTable : el('ct');
    if (!col.to) problems.push({ key: key('ct'), msg: 'Pick the table it points at.' });
  }
  if (['integer', 'number', 'date', 'datetime'].includes(kind)) {
    const isDate = kind === 'date' || kind === 'datetime';
    for (const [k, name] of [['cmin', 'min'], ['cmax', 'max']] as const) {
      const raw = String(el(k) ?? '').trim();
      if (!raw) continue;
      if (isDate) { if (!/^\d{4}-\d{2}-\d{2}/.test(raw) || Number.isNaN(Date.parse(raw))) problems.push({ key: key(k), msg: 'Write a date like 1900-01-01.' }); else col[name] = raw; }
      else if (!Number.isFinite(Number(raw))) problems.push({ key: key(k), msg: 'Write a number.' });
      else col[name] = Number(raw);
    }
    if (col.min !== undefined && col.max !== undefined && col.min > col.max) problems.push({ key: key('cmax'), msg: 'The largest is smaller than the smallest.' });
  }
  if (['text', 'list', 'links', 'files'].includes(kind) && String(el('cml') ?? '').trim()) {
    const n = Number(el('cml'));
    if (!Number.isSafeInteger(n) || n < 1) problems.push({ key: key('cml'), msg: 'Write a whole number, 1 or more.' }); else col.max_length = n;
  }
  return col;
}

