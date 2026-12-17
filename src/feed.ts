// The feed of what happens to proposals, flags and redactions (docs/arbitration.md, "Learning of new work"). It is
// read from the event log (sql/04-events.sql), which keeps every write in order, so a reader that drops off picks up
// where it left off by the last id it saw. GET /api/feed?after=<id> answers a page of it as JSON; GET /api/watch
// streams it as server-sent events, one per write; `mosaic watch --json` prints one line per event.
//
// An event names what happened and to what, never content: a proposal's number and revision, a comment's id, a
// flag's or redaction's number and the thing it names. Read it whole through the API. Flags are the admin
// account's to see, so flag events go only to it.
import type pg from 'pg';
import { bad } from './errors.ts';

type Q = pg.Pool | pg.PoolClient;

/** Event log kinds the feed carries, and the name each has in it. */
const KINDS: Record<string, string> = {
  propose: 'proposal', revise: 'revision', comment: 'comment', merge: 'merged', reject: 'rejected', withdraw: 'withdrawn',
  accept: 'accepted', decline: 'declined', redact: 'redacted', unredact: 'unredacted', flag: 'flag', flag_dismiss: 'flag_dismissed',
};
const ADMIN_ONLY = new Set(['flag', 'flag_dismiss']);
export const FEED_KINDS = Object.values(KINDS);

export type FeedEvent = {
  id: number; at: string; kind: string; by: { person: string; name: string } | null;
  proposal?: number; rev?: number; parent?: number | null; into?: number; comment?: number; commit?: number; flag?: number; redaction?: number; thing?: string;
};

type Row = { id: string; at: Date; kind: string; account: string | null; name: string | null; target: string | null; detail: Record<string, unknown> | null };

function shape(x: Row): FeedEvent {
  const d = x.detail ?? {};
  const n = (v: unknown) => (v === undefined || v === null || v === '' || !Number.isFinite(Number(v)) ? undefined : Number(v));
  const e: FeedEvent = { id: Number(x.id), at: x.at.toISOString(), kind: KINDS[x.kind]!, by: x.account ? { person: x.account, name: x.name ?? x.account } : null };
  switch (x.kind) {
    case 'propose': Object.assign(e, { proposal: n(x.target), rev: 1, parent: n(d.parent) ?? null }); break;
    case 'revise': Object.assign(e, { proposal: n(x.target), rev: n(d.rev) }); break;
    case 'comment': Object.assign(e, { proposal: n(x.target), rev: n(d.rev), comment: n(d.comment) }); break;
    case 'merge': Object.assign(e, { proposal: n(x.target), commit: n(d.commit) }); break;
    case 'accept': Object.assign(e, { proposal: n(x.target), into: n(d.into), rev: n(d.rev) }); break;
    case 'reject': case 'withdraw': case 'decline': Object.assign(e, { proposal: n(x.target) }); break;
    case 'flag': case 'flag_dismiss': Object.assign(e, { flag: n(d.flag), thing: typeof d.thing === 'string' ? d.thing : undefined }); break;
    case 'redact': case 'unredact': Object.assign(e, { redaction: n(d.redaction), thing: typeof d.thing === 'string' ? d.thing : undefined }); break;
  }
  for (const k of Object.keys(e) as (keyof FeedEvent)[]) if (e[k] === undefined) delete e[k];
  return e;
}

/** The newest event id there is: where a reader that wants only what comes next starts. */
export async function feedHead(q: Q): Promise<number> {
  return Number((await q.query<{ n: string | null }>('SELECT max(id) AS n FROM ev.events')).rows[0]!.n ?? 0);
}

/**
 * Events after an id, oldest first, at most limit. Without after, the newest limit events. An event shows only once
 * it is half a second old, so one written a moment before another, but saved a moment after it, is never skipped.
 * last is where to go on from: the last event read when the page is full, else everything settled so far.
 */
export async function feed(q: Q, opts: { after?: number; limit?: number; admin?: boolean } = {}): Promise<{ events: FeedEvent[]; last: number }> {
  if (opts.after !== undefined && !(Number.isSafeInteger(opts.after) && opts.after >= 0)) throw bad('after is an event id, a whole number');
  const limit = Math.min(Math.max(Number.isSafeInteger(opts.limit) ? opts.limit! : 100, 1), 1000);
  const kinds = Object.keys(KINDS).filter((k) => opts.admin || !ADMIN_ONLY.has(k));
  const settled = Number((await q.query<{ n: string | null }>("SELECT max(id) AS n FROM ev.events WHERE at < now() - interval '500 milliseconds'")).rows[0]!.n ?? 0);
  const cols = 'e.id, e.at, e.kind, e.account, a.name, e.target, e.detail';
  const where = 'e.status = 200 AND e.kind = ANY($1) AND e.id <= $2';
  const rows = opts.after === undefined
    ? (await q.query<Row>(`SELECT ${cols} FROM ev.events e LEFT JOIN acct.accounts a ON a.id = e.account WHERE ${where} ORDER BY e.id DESC LIMIT $3`, [kinds, settled, limit])).rows.reverse()
    : (await q.query<Row>(`SELECT ${cols} FROM ev.events e LEFT JOIN acct.accounts a ON a.id = e.account WHERE ${where} AND e.id > $4 ORDER BY e.id LIMIT $3`, [kinds, settled, limit, opts.after])).rows;
  const events = rows.map(shape);
  const full = opts.after !== undefined && events.length === limit;
  return { events, last: Math.max(opts.after ?? 0, full ? events[events.length - 1]!.id : settled) };
}
