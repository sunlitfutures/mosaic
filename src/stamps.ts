// Stamps (README.md, "Stamps"; sql/14-stamps.sql): Mosaic signs every commit with its own Ed25519 key, over the
// commit's hash, which already covers the whole history before it. Anyone checks a stamp with the public key alone
// (GET /api/stamps/key), on the server (GET /api/verify) or offline from an export (mosaic verify).
//
// The private key comes from MOSAIC_STAMP_KEY: the 32-byte Ed25519 seed in base64 (in production, from Parameter
// Store at /sunlit/prod/mosaic-stamp-key). Without one, a dev or test server makes a throwaway key, and production
// stamps nothing until one is set; the commits it makes meanwhile are stamped, marked backfilled, at the next start.
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify, type KeyObject } from 'node:crypto';
import type pg from 'pg';
import { canon } from './canon.ts';

type Q = pg.Pool | pg.PoolClient;

// DER prefixes that wrap a raw Ed25519 key (RFC 8410): a public key in SPKI, a seed in PKCS#8.
const SPKI = Buffer.from('302a300506032b6570032100', 'hex');
const PKCS8 = Buffer.from('302e020100300506032b657004220420', 'hex');

export type Signer = { id: string; publicKey: string; key: KeyObject };

/** The exact text a commit's stamp signs. */
export const commitStatement = (seq: number, hash: string) => canon({ hash, seq, what: 'mosaic.commit' });

/** A key's id: the sha256 of its raw 32 bytes, in hex. */
export const keyId = (publicKey: string) => createHash('sha256').update(Buffer.from(publicKey, 'base64')).digest('hex');

export function publicKeyObject(publicKey: string): KeyObject {
  const raw = Buffer.from(publicKey, 'base64');
  if (raw.length !== 32) throw new Error('an Ed25519 public key is 32 bytes');
  return createPublicKey({ key: Buffer.concat([SPKI, raw]), format: 'der', type: 'spki' });
}

export function signerFrom(seedB64: string): Signer {
  const seed = Buffer.from(seedB64.trim(), 'base64');
  if (seed.length !== 32) throw new Error('MOSAIC_STAMP_KEY must be a 32-byte Ed25519 seed in base64');
  const key = createPrivateKey({ key: Buffer.concat([PKCS8, seed]), format: 'der', type: 'pkcs8' });
  const publicKey = createPublicKey(key).export({ format: 'der', type: 'spki' }).subarray(SPKI.length).toString('base64');
  return { id: keyId(publicKey), publicKey, key };
}

/** A new seed, in base64: what MOSAIC_STAMP_KEY holds. */
export function newSeed(): string {
  const { privateKey } = generateKeyPairSync('ed25519');
  return privateKey.export({ format: 'der', type: 'pkcs8' }).subarray(PKCS8.length).toString('base64');
}

export const signText = (s: Signer, text: string) => sign(null, Buffer.from(text, 'utf8'), s.key).toString('base64');

export function verifyText(publicKey: string, text: string, sig: string): boolean {
  try { return verify(null, Buffer.from(text, 'utf8'), publicKeyObject(publicKey), Buffer.from(sig, 'base64')); } catch { return false; }
}

// ---- this server's key ------------------------------------------------------------------------------------------

let signer: Signer | null = null;

/** The key this server signs with now, or null. */
export const currentSigner = () => signer;

/** What a signature on the command line covers: its exact bytes, by hash, and its version. */
export const cliStatement = (sha256: string, version: string) => canon({ sha256, version, what: 'mosaic.cli' });

/** Use this key from now on, and publish it if it is new. */
export async function useKey(q: Q, s: Signer | null) {
  signer = s;
  if (s) await q.query('INSERT INTO ds.stamp_keys (id, public_key) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING', [s.id, s.publicKey]);
}

/** The key from the environment, or a throwaway one outside production. */
export function signerFromEnv(env: NodeJS.ProcessEnv = process.env): { signer: Signer | null; note: string } {
  if (env.MOSAIC_STAMP_KEY) return { signer: signerFrom(env.MOSAIC_STAMP_KEY), note: 'stamps: signing with MOSAIC_STAMP_KEY' };
  if (env.NODE_ENV === 'production') return { signer: null, note: 'stamps: MOSAIC_STAMP_KEY is not set, so new commits are not stamped until it is' };
  return { signer: signerFrom(newSeed()), note: 'stamps: signing with a throwaway key (no MOSAIC_STAMP_KEY)' };
}

/** Stamp one commit, in the transaction that makes it. Nothing happens without a key; the next start backfills it. */
export async function stampCommit(c: Q, seq: number, hash: string, backfilled = false) {
  if (!signer) return null;
  const sig = signText(signer, commitStatement(seq, hash));
  await c.query('INSERT INTO ds.commit_stamps (seq, key, sig, backfilled) VALUES ($1, $2, $3, $4)', [seq, signer.id, sig, backfilled]);
  return { key: signer.id, sig, backfilled };
}

/** Stamp every commit that has none yet, marked backfilled. Returns how many. */
export async function backfill(p: pg.Pool): Promise<number> {
  if (!signer) return 0;
  const missing = (await p.query<{ seq: string; hash: string }>(
    'SELECT c.seq, c.hash FROM ds.commits c WHERE NOT EXISTS (SELECT 1 FROM ds.commit_stamps s WHERE s.seq = c.seq) ORDER BY c.seq')).rows;
  for (const m of missing) {
    await p.query('INSERT INTO ds.commit_stamps (seq, key, sig, backfilled) VALUES ($1, $2, $3, true) ON CONFLICT (seq) DO NOTHING',
      [m.seq, signer.id, signText(signer, commitStatement(Number(m.seq), m.hash))]);
  }
  return missing.length;
}

// ---- reading ----------------------------------------------------------------------------------------------------

export type StampKey = { id: string; public_key: string; added_at: string };

/** Every key Mosaic has stamped with, oldest first; the last is the one in use. */
export async function keys(q: Q): Promise<{ current: StampKey | null; keys: StampKey[]; statement: string }> {
  const r = await q.query<{ id: string; public_key: string; added_at: Date }>('SELECT id, public_key, added_at FROM ds.stamp_keys ORDER BY added_at, id');
  const all = r.rows.map((k) => ({ id: k.id, public_key: k.public_key, added_at: k.added_at.toISOString() }));
  const current = signer ? all.find((k) => k.id === signer!.id) ?? null : all[all.length - 1] ?? null;
  return { current, keys: all, statement: '{"hash":"<commit hash>","seq":<seq>,"what":"mosaic.commit"}' };
}

export type Stamp = { key: string; sig: string; at: string; backfilled: boolean };

export async function stampsFor(q: Q, seqs: number[]): Promise<Map<number, Stamp>> {
  const out = new Map<number, Stamp>();
  if (!seqs.length) return out;
  const r = await q.query<{ seq: string; key: string; sig: string; at: Date; backfilled: boolean }>('SELECT seq, key, sig, at, backfilled FROM ds.commit_stamps WHERE seq = ANY($1)', [seqs]);
  for (const s of r.rows) out.set(Number(s.seq), { key: s.key, sig: s.sig, at: s.at.toISOString(), backfilled: s.backfilled });
  return out;
}

/** Check every commit's stamp against the published keys: what passed, and every problem. */
export async function verifyStamps(q: Q): Promise<{ ok: boolean; stamped: number; backfilled: number; unstamped: number; problems: string[] }> {
  const ks = new Map((await q.query<{ id: string; public_key: string; added_at: Date }>('SELECT id, public_key, added_at FROM ds.stamp_keys')).rows.map((k) => [k.id, k]));
  const r = await q.query<{ seq: string; hash: string; key: string | null; sig: string | null; at: Date | null; backfilled: boolean | null }>(
    'SELECT c.seq, c.hash, s.key, s.sig, s.at, s.backfilled FROM ds.commits c LEFT JOIN ds.commit_stamps s ON s.seq = c.seq ORDER BY c.seq');
  const problems: string[] = [];
  let stamped = 0, backfilled = 0, unstamped = 0;
  for (const c of r.rows) {
    if (!c.sig || !c.key) { unstamped++; continue; }
    const k = ks.get(c.key);
    if (!k) { problems.push(`commit ${c.seq}: stamped with a key Mosaic never published`); continue; }
    if (!verifyText(k.public_key, commitStatement(Number(c.seq), c.hash), c.sig)) { problems.push(`commit ${c.seq}: its stamp does not match its hash`); continue; }
    stamped++;
    if (c.backfilled) backfilled++;
  }
  return { ok: problems.length === 0, stamped, backfilled, unstamped, problems };
}
