// The log of everything that happens (sql/04-events.sql). Writes name their account; reads carry only a reader id
// that changes every day, so distinct readers can be counted without tracking anyone.
import { createHash, randomBytes } from 'node:crypto';
import type pg from 'pg';

export type Event = {
  kind: string;
  account?: string | null;
  reader?: string | null;
  client?: string | null;
  path?: string | null;
  target?: string | null;
  ids?: string[] | null;
  status?: number | null;
  ms?: number | null;
  detail?: unknown;
};

// The day's salt lives only in memory and is never stored, so yesterday's reader ids can't be matched to today's.
// A restart picks a new one, which can count the same reader twice on that day.
let salt = { day: '', key: randomBytes(32) };

/** A reader id for today: the same person reads as the same id all day, and as a different one tomorrow. */
export function readerId(who: string): string {
  const day = new Date().toISOString().slice(0, 10);
  if (salt.day !== day) salt = { day, key: randomBytes(32) };
  return createHash('sha256').update(salt.key).update(who).digest('hex').slice(0, 16);
}

export async function logEvent(p: pg.Pool, e: Event): Promise<void> {
  await p.query(
    'INSERT INTO ev.events (kind, account, reader, client, path, target, ids, status, ms, detail) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)',
    [e.kind, e.account ?? null, e.account ? null : e.reader ?? null, e.client?.slice(0, 100) ?? null, e.path?.slice(0, 300) ?? null,
      e.target?.slice(0, 100) ?? null, e.ids?.length ? e.ids.slice(0, 1000) : null, e.status ?? null, e.ms ?? null, e.detail === undefined ? null : JSON.stringify(e.detail)]);
}
