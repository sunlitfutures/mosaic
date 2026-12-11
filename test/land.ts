// For tests: land changes in the canon the only way there is, as a proposal the admin account merges.
// A proposal whose checks fail is refused with its first problem, as the stage 1 tests expect.
import type pg from 'pg';
import { MosaicError } from '../src/errors.ts';
import { merge, open, type Actor } from '../src/proposals.ts';
import type { Author, Written } from '../src/record.ts';

export const admin: Actor = { person: 'u_adm0000000', name: 'Admin', admin: true };

export async function land(db: pg.Pool, a: Author, message: string, changes: unknown): Promise<Written> {
  const p = await open(db, a, { message, changes }, { noWait: true });
  if (!p.checks.ok) { const x = p.checks.problems[0]!; throw new MosaicError(x.status, x.message); }
  return (await merge(db, admin, p.num)).commit;
}
