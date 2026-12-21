// Accounts for the preview: a username, the real name shown with everything the account does, an email proven by a
// code sent to it, and a password kept only as a scrypt hash. People sign in with the password or with a code sent to
// their email (src/email-codes.ts). A browser can be signed in to several accounts at once and switch between them.
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import type pg from 'pg';
import { MosaicError, bad } from './errors.ts';
import { shortId } from './ids.ts';

export type Account = { id: string; username: string; name: string; admin: boolean };

const hashPass = (password: string, salt: Buffer) =>
  new Promise<Buffer>((ok, no) => scrypt(password, salt, 32, { N: 16384, r: 8, p: 1 }, (e, k) => (e ? no(e) : ok(k))));

export async function makePass(password: string): Promise<string> {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString('base64')}$${(await hashPass(password, salt)).toString('base64')}`;
}

export async function passMatches(password: string, stored: string): Promise<boolean> {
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

type SignupIn = { username?: unknown; name?: unknown; password?: unknown; first_name?: unknown; last_name?: unknown; photo?: unknown; email?: unknown };

const EMAIL_NEEDED = 'your email is needed; it is never shown to anyone else';
const EMAIL_TAKEN = 'that email is already used by another account';

/**
 * A new account. With profile (what the sign-up page sends), it needs a first and last name, a profile photo and an
 * email; without it (the admin account, tests, example data), just a name.
 */
export async function signup(p: pg.Pool, input: SignupIn, opts: { admin?: boolean; profile?: boolean } = {}): Promise<Account> {
  let first: string | null = null, last: string | null = null, email: string | null = null;
  let photo: { mime: string; bytes: Buffer } | null = null;
  let name = input.name;
  if (opts.profile) {
    first = personName(input.first_name, 'first name');
    last = personName(input.last_name, 'last name');
    name = `${first} ${last}`;
    photo = parsePhoto(input.photo);
    if (!photo) throw bad('add a profile photo of yourself');
    email = parseEmail(input.email);
    if (!email) throw bad(EMAIL_NEEDED);
  }
  checkNew(input.username, name, input.password);
  const username = String(input.username).trim().toLowerCase();
  // An email someone has proven is theirs; one nobody has proven yet claims nothing (sql/17-verified-email-claims.sql).
  if (email && (await p.query('SELECT 1 FROM acct.accounts WHERE lower(email) = lower($1) AND email_verified_at IS NOT NULL', [email])).rowCount) throw new MosaicError(409, EMAIL_TAKEN);
  const c = await p.connect();
  try {
    await c.query('BEGIN');
    const r = await c.query<Account>(
      'INSERT INTO acct.accounts (id, username, name, pass, admin, first_name, last_name, email) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id, username, name, admin',
      [`u_${shortId()}`, username, String(name).trim(), await makePass(String(input.password)), opts.admin ?? false, first, last, email]);
    const a = row(r.rows[0]!);
    if (photo) await c.query('INSERT INTO acct.photos (account, mime, bytes) VALUES ($1, $2, $3)', [a.id, photo.mime, photo.bytes]);
    await c.query('COMMIT');
    return a;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    if ((e as { code?: string }).code === '23505') throw new MosaicError(409, (e as { constraint?: string }).constraint === 'accounts_email_verified' ? EMAIL_TAKEN : `the username "${username}" is taken`);
    throw e;
  } finally {
    c.release();
  }
}

// ---- profiles -----------------------------------------------------------------------------------------------

function personName(v: unknown, what: string): string {
  if (typeof v !== 'string' || !v.trim()) throw bad(`your ${what} is needed: it shows with everything you do`);
  if (v.trim().length > 60) throw bad(`a ${what} is at most 60 characters`);
  return v.trim().replace(/\s+/g, ' ');
}

function parseEmail(v: unknown): string | null {
  if (v === undefined || v === null || (typeof v === 'string' && !v.trim())) return null;
  if (typeof v !== 'string' || v.trim().length > 254 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v.trim())) throw bad('that doesn’t look like an email address');
  return v.trim().toLowerCase();
}

/** A profile photo sent as a data URL: JPEG, PNG or WebP, checked by its first bytes, at most 512 KB. */
export function parsePhoto(v: unknown): { mime: string; bytes: Buffer } | null {
  if (v === undefined || v === null || v === '') return null;
  const m = typeof v === 'string' ? /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(v) : null;
  if (!m) throw bad('a profile photo is a JPEG, PNG or WebP picture');
  const bytes = Buffer.from(m[2]!, 'base64');
  if (bytes.length < 100 || bytes.length > 524288) throw bad('that picture is too big; pick a smaller one');
  const isJpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  const isPng = bytes.subarray(0, 4).toString('hex') === '89504e47';
  const isWebp = bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP';
  const real = isJpeg ? 'image/jpeg' : isPng ? 'image/png' : isWebp ? 'image/webp' : null;
  if (!real) throw bad('a profile photo is a JPEG, PNG or WebP picture');
  return { mime: real, bytes };
}

/**
 * email_verified: whether a code sent to email came back (null when there is no email). email_new: a new email waiting
 * for its code; email stays until it comes back.
 */
export type Profile = { first_name: string | null; last_name: string | null; email: string | null; email_verified: boolean | null; email_new: string | null; photo: boolean };

/** An account's own profile, private fields included: only ever shown to that account. */
export async function profile(p: pg.Pool, account: string): Promise<Profile> {
  const r = await p.query<Omit<Profile, 'email_verified'> & { verified: boolean }>(
    `SELECT first_name, last_name, email, email_verified_at IS NOT NULL AS verified, email_new,
       EXISTS (SELECT 1 FROM acct.photos WHERE account = a.id) AS photo FROM acct.accounts a WHERE id = $1`, [account]);
  const x = r.rows[0];
  if (!x) throw new MosaicError(404, 'no such account');
  return { first_name: x.first_name, last_name: x.last_name, email: x.email, email_verified: x.email ? x.verified : null, email_new: x.email_new, photo: x.photo };
}

/** Whether an account's email is verified: null when it has none (the admin account, accounts made by scripts). */
export async function emailVerified(p: pg.Pool | pg.PoolClient, account: string): Promise<boolean | null> {
  const r = await p.query<{ email: string | null; verified: boolean }>('SELECT email, email_verified_at IS NOT NULL AS verified FROM acct.accounts WHERE id = $1', [account]);
  const x = r.rows[0];
  return x?.email ? x.verified : null;
}

/**
 * Change your own name, photo or email. An email can be changed but not taken away. A new email waits in email_new
 * until the code sent to it comes back (src/email-codes.ts); the old one stays until then. Giving the old one again
 * drops the change.
 */
export async function updateProfile(p: pg.Pool, account: string, input: SignupIn): Promise<Profile> {
  const now = await profile(p, account);
  const first = input.first_name !== undefined ? personName(input.first_name, 'first name') : now.first_name;
  const last = input.last_name !== undefined ? personName(input.last_name, 'last name') : now.last_name;
  const asked = input.email !== undefined ? parseEmail(input.email) : undefined;
  if (input.email !== undefined && !asked) throw bad(EMAIL_NEEDED);
  const email_new = asked === undefined ? now.email_new : asked === now.email ? null : asked;
  if (email_new && email_new !== now.email_new) {
    const taken = await p.query('SELECT 1 FROM acct.accounts WHERE lower(email) = lower($1) AND id <> $2 AND email_verified_at IS NOT NULL', [email_new, account]);
    if (taken.rowCount) throw new MosaicError(409, EMAIL_TAKEN);
  }
  const photo = input.photo !== undefined ? parsePhoto(input.photo) : null;
  if (input.photo !== undefined && !photo) throw bad('add a profile photo of yourself');
  const c = await p.connect();
  try {
    await c.query('BEGIN');
    await c.query(
      `UPDATE acct.accounts SET first_name = $2, last_name = $3, email_new = $4,
         name = CASE WHEN $2::text IS NOT NULL AND $3::text IS NOT NULL THEN $2 || ' ' || $3 ELSE name END
       WHERE id = $1`, [account, first, last, email_new]);
    if (photo) await c.query('INSERT INTO acct.photos (account, mime, bytes) VALUES ($1, $2, $3) ON CONFLICT (account) DO UPDATE SET mime = $2, bytes = $3, at = now()', [account, photo.mime, photo.bytes]);
    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    if ((e as { code?: string }).code === '23505') throw new MosaicError(409, EMAIL_TAKEN);
    throw e;
  } finally { c.release(); }
  return profile(p, account);
}

export async function photoOf(p: pg.Pool, account: string): Promise<{ mime: string; bytes: Buffer } | null> {
  const r = await p.query<{ mime: string; bytes: Buffer }>('SELECT mime, bytes FROM acct.photos WHERE account = $1', [account]);
  return r.rows[0] ?? null;
}

export async function signin(p: pg.Pool, username: unknown, password: unknown): Promise<Account> {
  const r = await p.query<Account & { pass: string }>('SELECT id, username, name, admin, pass FROM acct.accounts WHERE username = $1', [String(username ?? '').trim().toLowerCase()]);
  const a = r.rows[0];
  if (!a || !(await passMatches(String(password ?? ''), a.pass))) throw new MosaicError(401, 'that username and password do not match');
  return row(a);
}

/** An account by its id, or null. */
export async function accountById(p: pg.Pool, id: string): Promise<Account | null> {
  const r = await p.query<Account>('SELECT id, username, name, admin FROM acct.accounts WHERE id = $1', [id]);
  return r.rows[0] ? row(r.rows[0]) : null;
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
    `SELECT s.token_hash, a.id, a.username, a.name, a.admin FROM acct.sessions s JOIN acct.accounts a ON a.id = s.account WHERE s.token_hash = ANY($1) AND s.created_at > now() - interval '30 days'`, [hashes]);
  const by = new Map(r.rows.map((x) => [x.token_hash, row(x)]));
  return tokens.flatMap((t) => { const a = by.get(tokenHash(t)); return a ? [{ token: t, account: a }] : []; });
}

export async function endSession(p: pg.Pool, token: string) {
  await p.query('DELETE FROM acct.sessions WHERE token_hash = $1', [tokenHash(token)]);
}

// ---- keys ---------------------------------------------------------------------------------------------------

export type Key = { id: string; label: string; created_at: string; used_at: string | null; revoked_at: string | null };
export const MAX_KEYS = 10;

/** A new key for an account. The key is returned once; only its hash is kept. */
export async function newKey(p: pg.Pool | pg.PoolClient, account: string, label: unknown): Promise<{ id: string; label: string; key: string }> {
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


// ---- vouching (sql/08-vouches.sql) ----------------------------------------------------------------------------

/** What an unvouched account hears when it tries to write to proposals, signed in or with a key. */
export const NEED_VOUCH = 'to propose, suggest or comment you need a vouch from someone already vouched; share your page with someone who knows you';

/** Whether an account is vouched: an admin account, or vouched for by a vouched account, by a vouch not taken back. */
export async function isVouched(p: pg.Pool | pg.PoolClient, account: string): Promise<boolean> {
  return (await p.query('SELECT 1 FROM acct.vouched WHERE account = $1', [account])).rowCount === 1;
}

/** What an account whose email isn't verified yet hears instead: it can't be vouched for until it is. */
export const NEED_EMAIL = 'to propose, suggest or comment, first verify your email with the code we sent you (on your account page), then get a vouch from someone already vouched';

/** Refuse an account that isn't vouched, with what to do about it. */
export async function mustBeVouched(p: pg.Pool, account: string) {
  if (!(await isVouched(p, account))) throw new MosaicError(403, (await emailVerified(p, account)) === false ? NEED_EMAIL : NEED_VOUCH);
}

/** email_verified is null when the account has no email to verify, like the admin account. */
export type Person = { id: string; username: string; name: string; admin: boolean; photo: boolean; email_verified: boolean | null; vouched: boolean; vouched_by: { id: string; name: string }[] };

/**
 * What anyone may read about an account: never its email, only whether it is verified. vouched_by lists the vouched
 * accounts whose vouch stands.
 */
export async function person(p: pg.Pool, id: string): Promise<Person> {
  const r = await p.query<{ id: string; username: string; name: string; admin: boolean; photo: boolean }>(
    'SELECT id, username, name, admin, EXISTS (SELECT 1 FROM acct.photos WHERE account = a.id) AS photo FROM acct.accounts a WHERE id = $1', [id]);
  const a = r.rows[0];
  if (!a) throw new MosaicError(404, 'no such account');
  const by = await p.query<{ id: string; name: string }>(
    `SELECT a.id, a.name FROM acct.vouches x JOIN acct.accounts a ON a.id = x.voucher
      WHERE x.vouchee = $1 AND NOT EXISTS (SELECT 1 FROM acct.vouch_revokes r WHERE r.vouch = x.id)
        AND x.voucher IN (SELECT account FROM acct.vouched) ORDER BY x.id`, [id]);
  return { ...a, email_verified: await emailVerified(p, id), vouched: await isVouched(p, id), vouched_by: by.rows };
}

async function nameOf(p: pg.Pool, id: string): Promise<string> {
  const r = await p.query<{ name: string }>('SELECT name FROM acct.accounts WHERE id = $1', [id]);
  if (!r.rows[0]) throw new MosaicError(404, 'no such account');
  return r.rows[0].name;
}

/** Vouch for someone: only a vouched account, never for itself, once, and only for an account whose email is verified. */
export async function vouch(p: pg.Pool, voucher: Account, vouchee: string): Promise<{ id: string; name: string; vouched: boolean }> {
  const name = await nameOf(p, vouchee);
  if (voucher.id === vouchee) throw bad('you can’t vouch for yourself');
  if (!(await isVouched(p, voucher.id))) throw new MosaicError(403, 'only someone already vouched can vouch for others');
  if ((await emailVerified(p, vouchee)) === false) throw new MosaicError(409, `${name} hasn’t verified their email yet; you can vouch for them once they do`);
  const had = await p.query<{ revoked: boolean }>(
    'SELECT EXISTS (SELECT 1 FROM acct.vouch_revokes r WHERE r.vouch = x.id) AS revoked FROM acct.vouches x WHERE voucher = $1 AND vouchee = $2', [voucher.id, vouchee]);
  if (had.rows[0]) throw new MosaicError(409, had.rows[0].revoked ? `your vouch for ${name} was taken back, so it can’t be given again` : `you already vouched for ${name}`);
  try {
    await p.query('INSERT INTO acct.vouches (voucher, vouchee) VALUES ($1, $2)', [voucher.id, vouchee]);
  } catch (e) {
    const code = (e as { code?: string }).code;
    if (code === '23505') throw new MosaicError(409, `you already vouched for ${name}`);
    if (code === '23514') throw new MosaicError(403, 'only someone already vouched can vouch for others');
    throw e;
  }
  return { id: vouchee, name, vouched: await isVouched(p, vouchee) };
}

/**
 * Take back every vouch for an account: admin accounts only. The vouches stay, with a revoke beside each. Anyone
 * vouched only through this account loses their vouch too, unless another vouched account vouched for them.
 */
export async function revokeVouches(p: pg.Pool, by: Account, vouchee: string): Promise<{ id: string; name: string; revoked: number; vouched: boolean }> {
  if (!by.admin) throw new MosaicError(403, 'only an admin account takes back a vouch');
  const name = await nameOf(p, vouchee);
  const r = await p.query(
    `INSERT INTO acct.vouch_revokes (vouch, revoker) SELECT x.id, $2 FROM acct.vouches x
      WHERE x.vouchee = $1 AND NOT EXISTS (SELECT 1 FROM acct.vouch_revokes r WHERE r.vouch = x.id)`, [vouchee, by.id]);
  if (!r.rowCount) throw new MosaicError(404, `${name} has no vouch to take back`);
  return { id: vouchee, name, revoked: r.rowCount, vouched: await isVouched(p, vouchee) };
}
