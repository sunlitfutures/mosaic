// Canonical JSON and its hash: the exact text every hash in the record covers. Keys are sorted by UTF-16 code
// units, there are no spaces, and numbers and strings are written as JSON.stringify writes them. For the values
// Mosaic holds this is the same text RFC 8785 gives, so anyone can recompute a hash without this code.
import { createHash } from 'node:crypto';

export function canon(v: unknown): string {
  if (v === null) return 'null';
  switch (typeof v) {
    case 'string': return JSON.stringify(v);
    case 'boolean': return v ? 'true' : 'false';
    case 'number':
      if (!Number.isFinite(v)) throw new Error('numbers must be finite');
      return JSON.stringify(v);
    case 'object': {
      if (Array.isArray(v)) return `[${v.map(canon).join(',')}]`;
      const o = v as Record<string, unknown>;
      const keys = Object.keys(o).filter((k) => o[k] !== undefined).sort();
      return `{${keys.map((k) => `${JSON.stringify(k)}:${canon(o[k])}`).join(',')}}`;
    }
    default: throw new Error(`${typeof v} is not JSON`);
  }
}

export const sha = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');
