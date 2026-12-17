// Arbitration's log (docs/arbitration.md, "The agent's log"): every step the Arbitration agent takes, as its box
// reports it: what it wrote and thought, each tool it called with what went in and came out, and each decision, tied to
// the proposal or flag it was working on, with what it had cost so far. Only an admin account writes to it
// (POST /api/arbitration/log); anyone may read it (GET /api/arbitration/log, and the page #/arbitration), and nobody
// can answer it or steer the agent from there. It is append-only (sql/12-arbitration.sql).
//
// What a redaction hides is taken out where the log is read, like everywhere else: an entry about a redacted proposal,
// or about a flag on something redacted, shows the redaction's note in place of what it said, and any hidden words
// quoted anywhere else read as [redacted] (src/redact.ts, scrubber).
import type pg from 'pg';
import { MosaicError, bad } from './errors.ts';
import { hiddenProposals, note, redactedOut, redactionOf, scrubber, thingOf, type Info, type Kind, type Who } from './redact.ts';

type Q = pg.Pool | pg.PoolClient;

export const LOG_KINDS = ['text', 'thinking', 'tool_call', 'tool_result', 'decision', 'system'] as const;
export type LogKind = typeof LOG_KINDS[number];
/** Each part of an entry (its text, a tool's input, its output) is cut to this many characters. */
export const PART_MAX = 20_000;
/** Entries one request may add. */
export const BATCH_MAX = 200;

/** A proposal or flag, as an entry names it: "#12" or "flag:3". */
export function itemOf(v: unknown): string | null {
  if (v === undefined || v === null || v === '') return null;
  const s = String(v).trim();
  let m: RegExpExecArray | null;
  if ((m = /^(?:#|p|proposal:)?(\d{1,12})$/i.exec(s))) return `#${Number(m[1])}`;
  if ((m = /^(?:flag:|f)(\d{1,15})$/i.exec(s))) return `flag:${Number(m[1])}`;
  throw bad(`item is a proposal (#12) or a flag (flag:3), not "${s.slice(0, 40)}"`);
}

/** One part as text, cut to PART_MAX characters with a note of how much was left out. */
function part(v: unknown): { text: string | null; cut: boolean } {
  if (v === undefined || v === null) return { text: null, cut: false };
  let t: string;
  try { t = typeof v === 'string' ? v : JSON.stringify(v, null, 2); } catch { throw bad('input and output are text or JSON'); }
  if (t === undefined) return { text: null, cut: false };
  if (t.length <= PART_MAX) return { text: t, cut: false };
  return { text: `${t.slice(0, PART_MAX)}\n… [cut: ${(t.length - PART_MAX).toLocaleString('en-US')} more characters]`, cut: true };
}

type In = Record<string, unknown>;

/** Check one entry and say what to store; a mistake names the entry by its place in the request. */
function entry(x: unknown, i: number) {
  const at = `entry ${i + 1}`;
  if (!x || typeof x !== 'object' || Array.isArray(x)) throw bad(`${at}: an entry is an object with "kind"`);
  const e = x as In;
  if (typeof e.kind !== 'string' || !(LOG_KINDS as readonly string[]).includes(e.kind)) throw bad(`${at}: kind is one of ${LOG_KINDS.join(', ')}`);
  const rawTime = e.time ?? e.at;
  const time = rawTime === undefined || rawTime === null ? new Date() : new Date(String(rawTime));
  if (Number.isNaN(time.getTime())) throw bad(`${at}: time is an ISO time, like 2026-12-17T16:00:00Z`);
  if (Math.abs(time.getTime() - Date.now()) > 7 * 24 * 3600_000) throw bad(`${at}: time is within a week of now`);
  const tool = e.tool === undefined || e.tool === null || e.tool === '' ? null : String(e.tool).slice(0, 200);
  if ((e.kind === 'tool_call' || e.kind === 'tool_result') && !tool) throw bad(`${at}: a ${e.kind} names its tool`);
  const text = part(e.text), input = part(e.input), output = part(e.output);
  if (text.text === null && input.text === null && output.text === null) throw bad(`${at}: say something: text, input or output`);
  const costRaw = e.cost_usd ?? e.cost;
  const cost = costRaw === undefined || costRaw === null || costRaw === '' ? null : Number(costRaw);
  if (cost !== null && !(Number.isFinite(cost) && cost >= 0 && cost < 1e8)) throw bad(`${at}: cost_usd is dollars spent so far, a number from 0`);
  const run = e.run === undefined || e.run === null || e.run === '' ? null : String(e.run).slice(0, 100);
  let item: string | null;
  try { item = itemOf(e.item); } catch (err) { throw bad(`${at}: ${(err as Error).message}`); }
  let usage: Usage | null;
  try { usage = usageOf(e.usage); } catch (err) { throw bad(`${at}: ${(err as Error).message}`); }
  return { time, kind: e.kind as LogKind, tool, text: text.text, input: input.text, output: output.text, item, cost, run, usage, truncated: text.cut || input.cut || output.cut };
}

/** What one turn used: tokens in four parts and the turn's own cost in dollars (not a running total). */
export type Usage = { input: number; cache_write: number; cache_read: number; output: number; cost_usd: number };
const USAGE_TOKENS = ['input', 'cache_write', 'cache_read', 'output'] as const;
function usageOf(v: unknown): Usage | null {
  if (v === undefined || v === null) return null;
  if (typeof v !== 'object' || Array.isArray(v)) throw bad('usage is {input, cache_write, cache_read, output, cost_usd}');
  const u = v as In;
  const out = {} as Usage;
  for (const k of USAGE_TOKENS) {
    const n = u[k] === undefined || u[k] === null ? 0 : Number(u[k]);
    if (!(Number.isSafeInteger(n) && n >= 0)) throw bad(`usage.${k} is a count of tokens, a whole number from 0`);
    out[k] = n;
  }
  const c = u.cost_usd === undefined || u.cost_usd === null ? 0 : Number(u.cost_usd);
  if (!(Number.isFinite(c) && c >= 0 && c < 1e6)) throw bad('usage.cost_usd is what the turn cost in dollars, a number from 0');
  out.cost_usd = c;
  return out;
}

/** Add entries to the log: {entries: [...]} or one entry. The admin account only. */
export async function append(p: pg.Pool, who: Who, body: In) {
  if (!who.admin) throw new MosaicError(403, 'only the Arbitration account writes its log');
  const list = Array.isArray(body.entries) ? body.entries : body.kind !== undefined ? [body] : null;
  if (!list || !list.length) throw bad('send {"entries": [...]}, each entry an object with kind, and text, input or output');
  if (list.length > BATCH_MAX) throw bad(`at most ${BATCH_MAX} entries in one request`);
  const rows = list.map(entry);
  const c = await p.connect();
  try {
    await c.query('BEGIN');
    const ids: number[] = [];
    for (const r of rows) {
      const x = await c.query<{ id: string }>(
        `INSERT INTO arb.log (time, person, run, kind, tool, text, input, output, item, cost_usd, usage, truncated)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id`,
        [r.time, who.person, r.run, r.kind, r.tool, r.text, r.input, r.output, r.item, r.cost, r.usage, r.truncated]);
      ids.push(Number(x.rows[0]!.id));
    }
    await c.query('COMMIT');
    return { ids, truncated: rows.filter((r) => r.truncated).length };
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally { c.release(); }
}

type Row = { id: string; at: Date; time: Date; run: string | null; kind: LogKind; tool: string | null; text: string | null; input: string | null; output: string | null; item: string | null; cost_usd: string | null; usage: Usage | null; truncated: boolean };

/** What each item an entry names is: a proposal's title and state, or a flag's thing and state, never a flag's reason. */
async function items(q: Q, names: string[], clean: (s: string) => string) {
  const out: Record<string, Record<string, unknown>> = {};
  const nums = names.filter((x) => x.startsWith('#')).map((x) => Number(x.slice(1)));
  const flags = names.filter((x) => x.startsWith('flag:')).map((x) => Number(x.slice(5)));
  if (nums.length) {
    const hidden = await hiddenProposals(q, nums);
    const r = await q.query<{ num: number; message: string; state: string; parent: number | null }>(
      `SELECT p.num::int AS num, r.message, COALESCE(o.kind, 'open') AS state, p.parent::int AS parent FROM ds.proposals p
         LEFT JOIN ds.outcomes o ON o.proposal = p.num
         JOIN LATERAL (SELECT message FROM ds.revisions WHERE proposal = p.num ORDER BY rev DESC LIMIT 1) r ON true WHERE p.num = ANY($1)`, [nums]);
    for (const x of r.rows) {
      const h = hidden.get(x.num);
      out[`#${x.num}`] = { kind: 'proposal', num: x.num, title: h ? note(h) : clean((x.message.split('\n').find((l) => l.trim()) ?? '').trim().slice(0, 140)), state: x.state, parent: x.parent, ...(h ? { redacted: redactedOut(h) } : {}) };
    }
  }
  if (flags.length) {
    const r = await q.query<{ id: string; kind: Kind; target: string; state: string | null; proposal: number | null }>(
      `SELECT f.id, f.kind, f.target, d.kind AS state,
              CASE f.kind WHEN 'proposal' THEN f.target::bigint WHEN 'comment' THEN (SELECT c.proposal FROM ds.comments c WHERE c.id = f.target::bigint) END::int AS proposal
         FROM arb.flags f LEFT JOIN arb.flag_decisions d ON d.flag = f.id WHERE f.id = ANY($1)`, [flags]);
    for (const x of r.rows) out[`flag:${x.id}`] = { kind: 'flag', id: Number(x.id), thing: thingOf(x.kind, x.target), thing_kind: x.kind, proposal: x.proposal, state: x.state ?? 'open' };
  }
  return out;
}

// A time zone name (America/New_York); days are counted in it. UTC when none is given.
function zoneOf(tz: unknown): string {
  if (tz === undefined || tz === null || tz === '') return 'UTC';
  // Only named zones: Postgres reads an offset like +05:00 the other way round (POSIX), so it would count days wrong.
  const no = () => bad(`tz is a time zone like America/New_York, not "${String(tz).slice(0, 40)}"`);
  let z: string;
  try { z = new Intl.DateTimeFormat('en-US', { timeZone: String(tz) }).resolvedOptions().timeZone; } catch { throw no(); }
  if (z !== 'UTC' && !/^[A-Za-z]+(\/[A-Za-z0-9_+-]+)+$/.test(z)) throw no();
  return z;
}
function dayOf(day: unknown): string | null {
  if (day === undefined || day === null || day === '') return null;
  const s = String(day);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(`${s}T00:00:00Z`)) || new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) !== s) throw bad(`day is a date like 2026-12-17, not "${s.slice(0, 40)}"`);
  return s;
}

/**
 * The log, oldest first: the newest limit entries, or those before an id (paging back), or after one (what is new).
 * item keeps only one proposal's or flag's entries; day (YYYY-MM-DD, in time zone tz) only one day's. Anyone may read it.
 */
export async function read(q: Q, opts: { before?: number; after?: number; limit?: number; item?: string; run?: string; day?: string; tz?: string } = {}) {
  for (const k of ['before', 'after'] as const) if (opts[k] !== undefined && !(Number.isSafeInteger(opts[k]) && opts[k]! >= 0)) throw bad(`${k} is an entry id, a whole number`);
  const limit = Math.min(Math.max(Number.isSafeInteger(opts.limit) ? opts.limit! : 200, 1), 500);
  const item = opts.item ? itemOf(opts.item) : null;
  const run = opts.run ? String(opts.run).slice(0, 100) : null;
  const day = dayOf(opts.day);
  const tz = zoneOf(opts.tz);
  const where = '($1::text IS NULL OR item = $1) AND ($2::text IS NULL OR run = $2) AND ($3::date IS NULL OR (time AT TIME ZONE $4)::date = $3)';
  const by = [item, run, day, tz];
  const cols = 'id, at, time, run, kind, tool, text, input, output, item, cost_usd, usage, truncated';
  const rows = opts.after !== undefined
    ? (await q.query<Row>(`SELECT ${cols} FROM arb.log WHERE ${where} AND id > $5 ORDER BY id LIMIT $6`, [...by, opts.after, limit])).rows
    : (await q.query<Row>(`SELECT ${cols} FROM arb.log WHERE ${where} AND ($5::bigint IS NULL OR id < $5) ORDER BY id DESC LIMIT $6`, [...by, opts.before ?? null, limit])).rows.reverse();
  const first = rows[0] ? Number(rows[0].id) : null;
  const more = first !== null && opts.after === undefined
    ? Boolean((await q.query(`SELECT 1 FROM arb.log WHERE ${where} AND id < $5 LIMIT 1`, [...by, first])).rowCount) : false;
  const clean = await scrubber(q);
  const names = [...new Set(rows.map((r) => r.item).filter((x): x is string => x !== null))];
  const info = await items(q, names, clean);
  // An entry about a redacted proposal, or a flag on something redacted, shows only the redaction's note.
  const hiddenBy = new Map<string, Info>();
  for (const n of names) {
    const it = info[n];
    if (!it) continue;
    if (it.kind === 'proposal' && it.redacted) hiddenBy.set(n, { id: (it.redacted as { redaction: number }).redaction, reason: (it.redacted as { reason: string }).reason, name: (it.redacted as { by: string }).by });
    if (it.kind === 'flag') {
      const [kind, target] = [it.thing_kind as Kind, String(it.thing).replace(/^#|^comment:/, '')];
      const h = await redactionOf(q, kind, target);
      if (h) hiddenBy.set(n, h);
    }
  }
  const last = opts.after !== undefined && !rows.length ? opts.after
    : rows.length ? Number(rows[rows.length - 1]!.id) : Number((await q.query<{ n: string | null }>('SELECT max(id) AS n FROM arb.log')).rows[0]!.n ?? 0);
  return {
    entries: rows.map((r) => {
      const h = r.item ? hiddenBy.get(r.item) : undefined;
      const show = (t: string | null) => (t === null ? null : h ? note(h) : clean(t));
      return {
        id: Number(r.id), at: r.at.toISOString(), time: r.time.toISOString(), run: r.run, kind: r.kind, tool: r.tool,
        text: show(r.text), input: show(r.input), output: show(r.output), item: r.item,
        cost_usd: r.cost_usd === null ? null : Number(r.cost_usd), truncated: r.truncated, ...(r.usage ? { usage: r.usage } : {}), ...(h ? { redacted: redactedOut(h) } : {}),
      };
    }),
    items: info, first, last, more,
  };
}

/** The items the log has entries for, newest first, with how many each. */
export async function logItems(q: Q, limit = 100) {
  const r = await q.query<{ item: string; n: number; last: string }>(
    'SELECT item, count(*)::int AS n, max(id) AS last FROM arb.log WHERE item IS NOT NULL GROUP BY item ORDER BY max(id) DESC LIMIT $1', [Math.min(Math.max(limit, 1), 500)]);
  const info = await items(q, r.rows.map((x) => x.item), await scrubber(q));
  return r.rows.map((x) => ({ item: x.item, entries: x.n, last: Number(x.last), ...(info[x.item] ?? {}) }));
}

/**
 * The days the log has entries on, newest first, counted in time zone tz (UTC when none): for the page's calendar and
 * each day's summary. Each day has its entry count; what Arbitration did that day (proposals it worked on, merged,
 * rejected and commented on, fixes it suggested, flags it decided); and what it cost. Tokens come from the turns that
 * reported usage; a day with none has tokens null, and its cost comes from the running totals in cost_usd instead.
 */
export async function logDays(q: Q, opts: { tz?: string } = {}) {
  const tz = zoneOf(opts.tz);
  const day = (col: string) => `(${col} AT TIME ZONE $1)::date::text`;
  const admins = 'person IN (SELECT id FROM acct.accounts WHERE admin)';
  const [entries, used, legacy, reviewed, outcomes, comments, fixes, flags] = await Promise.all([
    q.query<{ day: string; n: number }>(`SELECT ${day('time')} AS day, count(*)::int AS n FROM arb.log GROUP BY 1 ORDER BY 1 DESC`, [tz]),
    q.query<{ day: string; input: string; cache_write: string; cache_read: string; output: string; cost: string }>(
      `SELECT ${day('time')} AS day, sum((usage->>'input')::bigint) AS input, sum((usage->>'cache_write')::bigint) AS cache_write,
              sum((usage->>'cache_read')::bigint) AS cache_read, sum((usage->>'output')::bigint) AS output, sum((usage->>'cost_usd')::numeric) AS cost
         FROM arb.log WHERE usage IS NOT NULL GROUP BY 1`, [tz]),
    // Runs that never reported usage: cost_usd is what the run had spent so far, so a day's share is how much its
    // highest total rose since the day before (a total that drops is a new run under the same name).
    q.query<{ day: string; cost: string }>(
      `WITH d AS (SELECT ${day('time')} AS day, COALESCE(run, '') AS run, max(cost_usd) AS hi FROM arb.log
                   WHERE cost_usd IS NOT NULL
                     AND COALESCE(run, '') NOT IN (SELECT DISTINCT COALESCE(run, '') FROM arb.log WHERE usage IS NOT NULL) GROUP BY 1, 2),
            r AS (SELECT day, hi, lag(hi) OVER (PARTITION BY run ORDER BY day) AS prev FROM d)
       SELECT day, sum(CASE WHEN prev IS NULL OR hi < prev THEN hi ELSE hi - prev END) AS cost FROM r GROUP BY day`, [tz]),
    q.query<{ day: string; n: number }>(`SELECT ${day('time')} AS day, count(DISTINCT item)::int AS n FROM arb.log WHERE item LIKE '#%' GROUP BY 1`, [tz]),
    q.query<{ day: string; kind: string; n: number }>(`SELECT ${day('at')} AS day, kind, count(*)::int AS n FROM ds.outcomes WHERE ${admins} AND kind IN ('merged', 'accepted', 'rejected') GROUP BY 1, 2`, [tz]),
    q.query<{ day: string; n: number }>(`SELECT ${day('at')} AS day, count(*)::int AS n FROM ds.comments WHERE ${admins} GROUP BY 1`, [tz]),
    q.query<{ day: string; n: number }>(`SELECT ${day('at')} AS day, count(*)::int AS n FROM ds.proposals WHERE ${admins} AND parent IS NOT NULL GROUP BY 1`, [tz]),
    q.query<{ day: string; n: number }>(`SELECT ${day('at')} AS day, count(*)::int AS n FROM arb.flag_decisions GROUP BY 1`, [tz]),
  ]);
  const by = <T extends { day: string }>(rows: T[]) => new Map(rows.map((r) => [r.day, r]));
  const u = by(used.rows), l = by(legacy.rows), rv = by(reviewed.rows), cm = by(comments.rows), fx = by(fixes.rows), fl = by(flags.rows);
  const out = (d: string, kinds: string[]) => outcomes.rows.filter((r) => r.day === d && kinds.includes(r.kind)).reduce((n, r) => n + r.n, 0);
  return entries.rows.map(({ day: d, n }) => {
    const x = u.get(d);
    const tokens = x ? { input: Number(x.input), cache_write: Number(x.cache_write), cache_read: Number(x.cache_read), output: Number(x.output) } : null;
    return {
      day: d, entries: n,
      did: { reviewed: rv.get(d)?.n ?? 0, merged: out(d, ['merged', 'accepted']), rejected: out(d, ['rejected']), commented: cm.get(d)?.n ?? 0, fixed: fx.get(d)?.n ?? 0, flags: fl.get(d)?.n ?? 0 },
      tokens: tokens && { ...tokens, total: tokens.input + tokens.cache_write + tokens.cache_read + tokens.output },
      cost_usd: Math.round((Number(x?.cost ?? 0) + Number(l.get(d)?.cost ?? 0)) * 1e6) / 1e6,
    };
  });
}
