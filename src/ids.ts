// Ids: ten random characters of Crockford's base32 (no i, l, o or u), so they are short, safe in a URL and
// hard to misread. A row's id is just the ten characters; a table's starts with t_ and a column's with f_.
import { randomBytes } from 'node:crypto';

const ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz';
export const ROW_ID = /^[0-9a-hjkmnp-tv-z]{10}$/;

export function shortId(): string {
  const b = randomBytes(10);
  let s = '';
  for (let i = 0; i < 10; i++) s += ALPHABET[b[i]! & 31];
  return s;
}
