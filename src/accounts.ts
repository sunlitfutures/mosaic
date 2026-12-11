// Accounts for the preview: a username, the real name shown with everything the account does, and a password
// kept only as a scrypt hash. A browser can be signed in to several accounts at once and switch between them.
// Emailed sign-in codes replace passwords when accounts are built for real (stage 5).
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import type pg from 'pg';
import { MosaicError, bad } from './errors.ts';
import { shortId } from './ids.ts';

export type Account = { id: string; username: string; name: string; admin: boolean };

const hashPass = (password: string, salt: Buffer) =>
  new Promise<Buffer>((ok, no) => scrypt(password, salt, 32, { N: 16384, r: 8, p: 1 }, (e, k) => (e ? no(e) : ok(k))));

async function makePass(password: string): Promise<string> {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString('base64')}$${(await hashPass(password, salt)).toString('base64')}`;
}

async function passMatches(password: string, stored: string): Promise<boolean> {
  const [kind, salt, want] = stored.split('$');
  if (kind !== 'scrypt' || !salt || !want) return false;
  const got = await hashPass(password, Buffer.from(salt, 'base64'));
  const w = Buffer.from(want, 'base64');
  return got.length === w.length && timingSafeEqual(got, w);
}

const tokenHash = (t: string) => createHash('sha256').update(t).digest('hex');
const row = (x: { id: string; username: string; name: string; admin: boolean }): Account => ({ id: x.id, username: x.username, name: x.name, admin: x.admin });

function checkNew(username: unknown, name: unknown, password: unknown) {
  if (typeof username !== 'string' || !/^[a-z0-9_]{2,30}$/.test(username.trim().toLowerCase())) throw bad('a username is 2 to 30 lowercase letters, digits or _');
  if (typeof name !== 'string' || name.trim().length < 2 || name.trim().length > 100) throw bad('your name is shown with everything you do: 2 to 100 characters');
  if (typeof password !== 'string' || password.length < 8 || password.length > 200) throw bad('a password is at least 8 characters');
}

export async function signup(p: pg.Pool, input: { username?: unknown; name?: unknown; password?: unknown }, opts: { admin?: boolean } = {}): Promise<Account> {
  checkNew(input.username, input.name, input.password);
  const username = String(input.username).trim().toLowerCase();
  try {
    const r = await p.query<Account>('INSERT INTO acct.accounts (id, username, name, pass, admin) VALUES ($1, $2, $3, $4, $5) RETURNING id, username, name, admin',
      [`u_${shortId()}`, username, String(input.name).trim(), await makePass(String(input.password)), opts.admin ?? false]);
    return row(r.rows[0]!);
  } catch (e) {
    if ((e as { code?: string }).code === '23505') throw new MosaicError(409, `the username "${username}" is taken`);
    throw e;
  }
}

export async function signin(p: pg.Pool, username: unknown, password: unknown): Promise<Account> {
  const r = await p.query<Account & { pass: string }>('SELECT id, username, name, admin, pass FROM acct.accounts WHERE username = $1', [String(username ?? '').trim().toLowerCase()]);
  const a = r.rows[0];
  if (!a || !(await passMatches(String(password ?? ''), a.pass))) throw new MosaicError(401, 'that username and password do not match');
  return row(a);
}

/** Set a new password (the preview's admin account gets its password this way at deploy). */
export async function setPassword(p: pg.Pool, username: string, password: string) {
  if (password.length < 8) throw bad('a password is at least 8 characters');
  const r = await p.query('UPDATE acct.accounts SET pass = $2 WHERE username = $1', [username, await makePass(password)]);
  if (!r.rowCount) throw bad(`no account "${username}"`);
}

/** A new session for an account: the token goes to the browser, only its hash stays here. */
export async function newSession(p: pg.Pool, account: string): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  await p.query('INSERT INTO acct.sessions (token_hash, account) VALUES ($1, $2)', [tokenHash(token), account]);
  return token;
}

/** The accounts a browser's tokens are signed in to, in the order given; unknown tokens are dropped. */
export async function sessions(p: pg.Pool, tokens: string[]): Promise<{ token: string; account: Account }[]> {
  if (!tokens.length) return [];
  const hashes = tokens.map(tokenHash);
  const r = await p.query<Account & { token_hash: string }>(
    `SELECT s.token_hash, a.id, a.username, a.name, a.admin FROM acct.sessions s JOIN acct.accounts a ON a.id = s.account WHERE s.token_hash = ANY($1)`, [hashes]);
  const by = new Map(r.rows.map((x) => [x.token_hash, row(x)]));
  return tokens.flatMap((t) => { const a = by.get(tokenHash(t)); return a ? [{ token: t, account: a }] : []; });
}

export async function endSession(p: pg.Pool, token: string) {
  await p.query('DELETE FROM acct.sessions WHERE token_hash = $1', [tokenHash(token)]);
}

// ---- keys ---------------------------------------------------------------------------------------------------

export type Key = { id: string; label: string; created_at: string; used_at: string | null; revoked_at: string | null };
const MAX_KEYS = 10;

/** A new key for an account. The key is returned once; only its hash is kept. */
export async function newKey(p: pg.Pool, account: string, label: unknown): Promise<{ id: string; label: string; key: string }> {
  if (typeof label !== 'string' || !label.trim() || label.trim().length > 60) throw bad('name the key (1 to 60 characters), like "my research agent"');
  const live = Number((await p.query<{ n: string }>('SELECT count(*) AS n FROM acct.keys WHERE account = $1 AND revoked_at IS NULL', [account])).rows[0]!.n);
  if (live >= MAX_KEYS) throw new MosaicError(409, `an account has at most ${MAX_KEYS} keys; revoke one first`);
  const key = `mk_${randomBytes(32).toString('base64url')}`;
  const id = `k_${shortId()}`;
  await p.query('INSERT INTO acct.keys (id, account, label, token_hash) VALUES ($1, $2, $3, $4)', [id, account, label.trim(), tokenHash(key)]);
  return { id, label: label.trim(), key };
}

export async function listKeys(p: pg.Pool, account: string): Promise<Key[]> {
  const r = await p.query<{ id: string; label: string; created_at: Date; used_at: Date | null; revoked_at: Date | null }>(
    'SELECT id, label, created_at, used_at, revoked_at FROM acct.keys WHERE account = $1 ORDER BY created_at DESC', [account]);
  return r.rows.map((x) => ({ id: x.id, label: x.label, created_at: x.created_at.toISOString(), used_at: x.used_at?.toISOString() ?? null, revoked_at: x.revoked_at?.toISOString() ?? null }));
}

export async function revokeKey(p: pg.Pool, account: string, id: unknown) {
  const r = await p.query('UPDATE acct.keys SET revoked_at = now() WHERE id = $1 AND account = $2 AND revoked_at IS NULL', [String(id ?? ''), account]);
  if (!r.rowCount) throw new MosaicError(404, 'no live key with that id on this account');
  return { id };
}

/** The account a key acts as, or null when the key is wrong or revoked. */
export async function keyAccount(p: pg.Pool, key: string): Promise<{ account: Account; key: { id: string; label: string } } | null> {
  if (!/^mk_[A-Za-z0-9_-]{20,100}$/.test(key)) return null;
  const r = await p.query<Account & { key_id: string; label: string; used_at: Date | null }>(
    `SELECT k.id AS key_id, k.label, k.used_at, a.id, a.username, a.name, a.admin FROM acct.keys k JOIN acct.accounts a ON a.id = k.account
      WHERE k.token_hash = $1 AND k.revoked_at IS NULL`, [tokenHash(key)]);
  const x = r.rows[0];
  if (!x) return null;
  if (!x.used_at || Date.now() - x.used_at.getTime() > 60_000) await p.query('UPDATE acct.keys SET used_at = now() WHERE id = $1', [x.key_id]);
  return { account: row(x), key: { id: x.key_id, label: x.label } };
}

