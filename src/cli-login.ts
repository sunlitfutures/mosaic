// Signing in the command line (README.md, "Command line"), like `gh auth login`. `mosaic login` starts a request
// and shows a link and a short code. The person opens the link, signs in to Mosaic, checks the code and approves.
// The command line, which has been polling with a token only it knows, then collects a key for that account, once.
// The key is made at that moment, so it is never stored anywhere but on the person's own computer.
import { createHash, randomBytes } from 'node:crypto';
import type pg from 'pg';
import { MAX_KEYS, newKey, type Account } from './accounts.ts';
import { MosaicError } from './errors.ts';

/** How long a request waits for its approval, and how often the command line should ask. */
export const LOGIN_TTL_S = 600;
export const POLL_INTERVAL_S = 3;

// Consonants only, so a code never spells a word and has no 0/O or 1/I to misread.
const LETTERS = 'BCDFGHJKLMNPQRSTVWXZ';
export const CODE = /^[B-DF-HJ-NP-TV-XZ]{4}-[B-DF-HJ-NP-TV-XZ]{4}$/;

const hash = (t: string) => createHash('sha256').update(t).digest('hex');

function newCode(): string {
  const b = randomBytes(8);
  let s = '';
  for (let i = 0; i < 8; i++) s += LETTERS[b[i]! % LETTERS.length];
  return `${s.slice(0, 4)}-${s.slice(4)}`;
}

/** A code as someone might type it (lowercase, no dash, spaces) in the form it is stored. */
export function normalCode(v: unknown): string {
  const s = String(v ?? '').toUpperCase().replace(/[^A-Z]/g, '');
  const c = s.length === 8 ? `${s.slice(0, 4)}-${s.slice(4)}` : s;
  if (!CODE.test(c)) throw new MosaicError(404, 'no sign-in with that code');
  return c;
}

/** The name the command line gave itself, like its computer's name: shown to the person who approves it. */
function clientName(v: unknown): string {
  const s = typeof v === 'string' ? v.replace(/[^\x20-\x7e]/g, '').replace(/\s+/g, ' ').trim().slice(0, 40) : '';
  return s || 'a command line';
}

export type LoginState = 'pending' | 'approved' | 'denied' | 'expired' | 'used';

type LRow = { code: string; client: string; created_at: Date; expires_at: Date; account: string | null; approved: boolean | null; used_at: Date | null; key_id: string | null };

function stateOf(x: LRow): LoginState {
  if (x.used_at) return 'used';
  if (x.expires_at.getTime() <= Date.now()) return 'expired';
  if (x.approved === false) return 'denied';
  return x.approved ? 'approved' : 'pending';
}

/** A new request: the code and link are for the person, the poll token stays with the command line. */
export async function startLogin(p: pg.Pool, client: unknown): Promise<{ code: string; poll_token: string; expires_in: number; interval: number }> {
  const name = clientName(client);
  const token = randomBytes(32).toString('base64url');
  for (let i = 0; ; i++) {
    const code = newCode();
    try {
      await p.query(`INSERT INTO acct.cli_logins (code, poll_hash, client, expires_at) VALUES ($1, $2, $3, now() + make_interval(secs => $4))`, [code, hash(token), name, LOGIN_TTL_S]);
      return { code, poll_token: token, expires_in: LOGIN_TTL_S, interval: POLL_INTERVAL_S };
    } catch (e) {
      // A code is never reused; on the rare clash, pick another.
      if ((e as { code?: string }).code !== '23505' || i >= 5) throw e;
    }
  }
}

/** What the approval page shows: which command line asks, and where its request stands. */
export async function loginRequest(p: pg.Pool, code: unknown) {
  const c = normalCode(code);
  const x = (await p.query<LRow>('SELECT * FROM acct.cli_logins WHERE code = $1', [c])).rows[0];
  if (!x) throw new MosaicError(404, 'no sign-in with that code');
  return { code: x.code, client: x.client, state: stateOf(x), expires_at: x.expires_at.toISOString() };
}

/** Approve or deny a request, as the account signed in on the page. Only a request still waiting can be decided. */
export async function decideLogin(p: pg.Pool, a: Account, code: unknown, approve: boolean) {
  const c = normalCode(code);
  const x = (await p.query<LRow>('SELECT * FROM acct.cli_logins WHERE code = $1', [c])).rows[0];
  if (!x) throw new MosaicError(404, 'no sign-in with that code');
  const s = stateOf(x);
  if (s === 'expired') throw new MosaicError(410, 'that code expired; run mosaic login again for a new one');
  if (s !== 'pending') throw new MosaicError(409, `that sign-in was already ${s}`);
  if (approve) {
    const live = Number((await p.query<{ n: string }>('SELECT count(*) AS n FROM acct.keys WHERE account = $1 AND revoked_at IS NULL', [a.id])).rows[0]!.n);
    if (live >= MAX_KEYS) throw new MosaicError(409, `an account has at most ${MAX_KEYS} keys; revoke one under Keys for agents first`);
  }
  const r = await p.query('UPDATE acct.cli_logins SET account = $2, approved = $3, decided_at = now() WHERE code = $1 AND approved IS NULL AND expires_at > now()', [c, a.id, approve]);
  if (!r.rowCount) throw new MosaicError(409, 'that sign-in changed just now; reload and look again');
  return { code: c, client: x.client, state: (approve ? 'approved' : 'denied') as LoginState };
}

export type PollOut = { state: Exclude<LoginState, 'approved'> } | { state: 'approved'; key: string; key_id: string; account: { id: string; username: string; name: string } };

/**
 * The command line asks whether its request was decided. Approved: a new key for the account, given out once, and
 * the request is used up. The key is labeled with the command line's name and the day, and shows under Keys for
 * agents like any other.
 */
export async function pollLogin(p: pg.Pool, token: unknown): Promise<PollOut> {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{20,100}$/.test(token)) throw new MosaicError(404, 'no sign-in with that token');
  const c = await p.connect();
  try {
    await c.query('BEGIN');
    const x = (await c.query<LRow>('SELECT * FROM acct.cli_logins WHERE poll_hash = $1 FOR UPDATE', [hash(token)])).rows[0];
    if (!x) throw new MosaicError(404, 'no sign-in with that token');
    const s = stateOf(x);
    if (s !== 'approved') { await c.query('COMMIT'); return { state: s }; }
    const a = (await c.query<{ id: string; username: string; name: string }>('SELECT id, username, name FROM acct.accounts WHERE id = $1', [x.account])).rows[0]!;
    const k = await newKey(c, a.id, `mosaic CLI on ${x.client.slice(0, 30)}, ${new Date().toISOString().slice(0, 10)}`);
    await c.query('UPDATE acct.cli_logins SET used_at = now(), key_id = $2 WHERE code = $1', [x.code, k.id]);
    await c.query('COMMIT');
    return { state: 'approved', key: k.key, key_id: k.id, account: a };
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

