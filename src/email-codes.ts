// Emailed codes (sql/10-email-codes.sql): six digits that prove an email, or sign in without a password.
// A code works for 15 minutes and dies after 5 wrong tries; asking for a new one makes the older one useless. An
// account gets at most one code a minute and 10 an hour (the server adds the same limits per address). Only a scrypt
// hash of a code is kept, and no code ever goes in the event log.
import { randomInt } from 'node:crypto';
import type pg from 'pg';
import { makePass, passMatches } from './accounts.ts';
import { MosaicError, bad } from './errors.ts';
import type { Mail, Mailer } from './mail.ts';

export type Purpose = 'verify' | 'signin';
export const CODE_TTL_MIN = 15;
export const MAX_TRIES = 5;
export const PER_HOUR = 10;

const FOR: Record<Purpose, string> = {
  verify: 'Enter it in Mosaic to verify this email address for your account.',
  signin: 'Enter it in Mosaic to sign in.',
};

/** The email itself: the code, what it is for, how long it works, and what to do if it wasn't you. */
export function codeMail(to: string, code: string, purpose: Purpose): Mail {
  const lines = [`Your Mosaic code is ${code}.`, FOR[purpose], `It works for ${CODE_TTL_MIN} minutes.`, 'If this wasn’t you, ignore this email.'];
  return {
    to,
    subject: `${code} is your Mosaic code`,
    text: `${lines.join('\n\n')}\n`,
    html: `<p>Your Mosaic code is</p><p style="font-size:24px;font-weight:600;letter-spacing:2px">${code}</p><p>${lines.slice(1).join('</p><p>')}</p>`,
  };
}

type Acct = { id: string; email: string | null; email_new: string | null; email_verified_at: Date | null };

/**
 * Email a new code to an account: for verify, to its new email if one is waiting, else to its email; for signin, to
 * its email. Returns where it went. Refused when the account asked for one less than a minute ago, or 10 in the hour.
 */
export async function sendCode(p: pg.Pool, mail: Mailer, account: string, purpose: Purpose): Promise<{ to: string; expires_in: number }> {
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  const hash = await makePass(code);
  const c = await p.connect();
  let id: string, to: string;
  try {
    await c.query('BEGIN');
    // The account's row is locked, so two requests at once can't both slip under the limits.
    const a = (await c.query<Acct>('SELECT id, email, email_new, email_verified_at FROM acct.accounts WHERE id = $1 FOR UPDATE', [account])).rows[0];
    if (!a) throw new MosaicError(404, 'no such account');
    const target = purpose === 'verify' ? (a.email_new ?? (a.email_verified_at ? null : a.email)) : a.email;
    if (!target) throw new MosaicError(409, purpose === 'verify' ? (a.email ? 'your email is already verified' : 'add an email to your account first') : 'this account has no email to send a code to');
    const r = (await c.query<{ n: string; last: Date | null }>(
      `SELECT count(*) AS n, max(created_at) AS last FROM acct.email_codes WHERE account = $1 AND created_at > now() - interval '1 hour'`, [account])).rows[0]!;
    if (r.last && Date.now() - r.last.getTime() < 60_000) throw new MosaicError(429, 'a code went out less than a minute ago; wait a minute before asking for another');
    if (Number(r.n) >= PER_HOUR) throw new MosaicError(429, `${PER_HOUR} codes in an hour is the most; wait a while and try again`);
    id = (await c.query<{ id: string }>(
      `INSERT INTO acct.email_codes (account, purpose, email, code_hash, expires_at) VALUES ($1, $2, $3, $4, now() + make_interval(mins => $5)) RETURNING id`,
      [account, purpose, target, hash, CODE_TTL_MIN])).rows[0]!.id;
    to = target;
    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally { c.release(); }
  try {
    await mail(codeMail(to, code, purpose));
  } catch (e) {
    // Not sent: take the code back so it doesn't count against the limits, and say so plainly.
    await p.query('DELETE FROM acct.email_codes WHERE id = $1', [id]).catch(() => {});
    if (e instanceof MosaicError) throw e;
    console.error('mail:', e instanceof Error ? e.message : e);
    throw new MosaicError(502, 'the email with your code couldn’t be sent; try again in a minute');
  }
  return { to, expires_in: CODE_TTL_MIN * 60 };
}

/** The same limits for one address, over the times (ms) it asked for codes: what to say when it must wait, else null. */
export function addressWait(times: number[], now = Date.now()): string | null {
  const r = times.filter((x) => now - x < 3_600_000);
  if (r.length && now - Math.max(...r) < 60_000) return 'a code went out from here less than a minute ago; wait a minute before asking for another';
  if (r.length >= PER_HOUR) return `${PER_HOUR} codes from here in an hour is the most; wait a while and try again`;
  return null;
}

/** A code as someone might type it: spaces and dashes are fine. */
function normal(v: unknown): string {
  const s = String(v ?? '').replace(/[\s-]/g, '');
  if (!/^\d{6}$/.test(s)) throw bad('a code is the 6 digits in the email');
  return s;
}

const NONE = 'no code is waiting for this; ask for a new one';

/**
 * Check a code against the newest one sent to the account for this purpose. Right: it is used up, and for verify the
 * email it was sent to becomes the account's verified email. Wrong: one of its 5 tries is gone.
 */
export async function checkCode(p: pg.Pool, account: string, purpose: Purpose, input: unknown): Promise<{ email: string }> {
  const code = normal(input);
  const c = await p.connect();
  try {
    await c.query('BEGIN');
    const a = (await c.query<Acct>('SELECT id, email, email_new, email_verified_at FROM acct.accounts WHERE id = $1 FOR UPDATE', [account])).rows[0];
    if (!a) throw new MosaicError(404, 'no such account');
    const x = (await c.query<{ id: string; email: string; code_hash: string; expires_at: Date; tries: number; used_at: Date | null }>(
      'SELECT id, email, code_hash, expires_at, tries, used_at FROM acct.email_codes WHERE account = $1 AND purpose = $2 ORDER BY id DESC LIMIT 1', [account, purpose])).rows[0];
    // A code for an address the account has moved on from does nothing.
    const wants = purpose === 'verify' ? (a.email_new ?? a.email) : a.email;
    if (!x || x.used_at || x.email !== wants) throw new MosaicError(410, NONE);
    if (x.tries >= MAX_TRIES) throw new MosaicError(410, `that code had ${MAX_TRIES} wrong tries and no longer works; ask for a new one`);
    if (x.expires_at.getTime() <= Date.now()) throw new MosaicError(410, 'that code expired; ask for a new one');
    if (!(await passMatches(code, x.code_hash))) {
      await c.query('UPDATE acct.email_codes SET tries = tries + 1 WHERE id = $1', [x.id]);
      await c.query('COMMIT');
      const left = MAX_TRIES - x.tries - 1;
      throw new MosaicError(400, left ? `that code is wrong; ${left} ${left === 1 ? 'try' : 'tries'} left` : 'that code is wrong, and that was its last try; ask for a new one');
    }
    await c.query('UPDATE acct.email_codes SET used_at = now() WHERE id = $1', [x.id]);
    // Either way the code proves the address it was sent to. A sign-in code leaves a new email that is waiting alone.
    // Proven here, so no other account may still name it: an unproven claim on the same address ends now.
    if (purpose === 'verify' || !a.email_verified_at) {
      await c.query('UPDATE acct.accounts SET email = NULL WHERE lower(email) = lower($1) AND id <> $2 AND email_verified_at IS NULL', [x.email, account]);
      await c.query('UPDATE acct.accounts SET email_new = NULL WHERE lower(email_new) = lower($1) AND id <> $2', [x.email, account]);
    }
    if (purpose === 'verify') await c.query('UPDATE acct.accounts SET email = $2, email_new = NULL, email_verified_at = now() WHERE id = $1', [account, x.email]);
    else if (!a.email_verified_at) await c.query('UPDATE acct.accounts SET email_verified_at = now() WHERE id = $1', [account]);
    await c.query('COMMIT');
    return { email: x.email };
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    if ((e as { code?: string }).code === '23505') throw new MosaicError(409, 'that email is already used by another account');
    throw e;
  } finally { c.release(); }
}

/** The account that has proven this email, if any. An address nobody has proven signs in to nothing. */
export async function accountByEmail(p: pg.Pool, email: string): Promise<string | null> {
  const r = await p.query<{ id: string }>('SELECT id FROM acct.accounts WHERE lower(email) = lower($1) AND email_verified_at IS NOT NULL', [email]);
  return r.rows[0]?.id ?? null;
}
