// Person stamps (README.md, "Person stamps"; sql/15-person-stamps.sql): a person signs what they write and merge
// with their own Ed25519 key, so a revision or a merge can be traced to its author without trusting Mosaic. The
// private key never leaves their computer (mosaic stamp key add); Mosaic keeps the public key and each signature.
//
// A stamp signs a canonical JSON statement (src/canon.ts) made only of hashes and numbers:
//   revision  {"at","changes":sha256(canon(changes)),"message":sha256(message),"on":<proposal it is on, or null>,"person","what":"mosaic.revision"}
//   merge     {"at","changes":sha256(the revision's stored changes),"person","proposal","rev","what":"mosaic.merge"}
//   key       {"person","public_key","what":"mosaic.key"}, signed by the new key itself to prove it is held
// "on" is the parent for a suggestion, the proposal itself for a revise, and null for a new proposal. When a
// suggestion is accepted its stamp moves with it onto the parent's new revision, and still checks: "on" was the
// parent. A request may carry {"stamp": {"key","statement","sig"}}; the server checks it against exactly what it
// stores, in the same transaction, and refuses the whole request when it doesn't match. No stamp is fine.
import type pg from 'pg';
import { canon, sha } from './canon.ts';
import { MosaicError, bad } from './errors.ts';
import { keyId, verifyText } from './stamps.ts';

type Q = pg.Pool | pg.PoolClient;
type Actor = { person: string; name: string };

/** How far a statement's "at" may be from the server's clock. */
export const SKEW_MS = 10 * 60_000;

export const keyStatement = (person: string, publicKey: string) => canon({ person, public_key: publicKey, what: 'mosaic.key' });

// ---- keys -------------------------------------------------------------------------------------------------------

export type PersonKey = { id: string; person: string; public_key: string; label: string; added_at: string; revoked_at: string | null };

/** Register a stamp key for this account: proof is the new key's signature over its key statement. */
export async function addKey(q: Q, a: Actor, input: { public_key?: unknown; label?: unknown; proof?: unknown }): Promise<PersonKey> {
  const pk = input.public_key;
  if (typeof pk !== 'string' || !/^[A-Za-z0-9+/]{43}=$/.test(pk) || Buffer.from(pk, 'base64').length !== 32) throw bad('public_key is a raw 32-byte Ed25519 public key in base64');
  const label = typeof input.label === 'string' ? input.label.trim() : '';
  if (!label || label.length > 60) throw bad('a label is 1 to 60 characters');
  if (typeof input.proof !== 'string' || !verifyText(pk, keyStatement(a.person, pk), input.proof)) {
    throw bad(`the proof doesn't match: sign ${keyStatement(a.person, '<public_key>')} with the new key`);
  }
  const id = keyId(pk);
  const r = await q.query<{ added_at: Date }>(
    'INSERT INTO acct.stamp_keys (id, account, public_key, label) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING RETURNING added_at', [id, a.person, pk, label]);
  if (!r.rows[0]) throw new MosaicError(409, 'this key is already registered; make a new one');
  return { id, person: a.person, public_key: pk, label, added_at: r.rows[0].added_at.toISOString(), revoked_at: null };
}

/** An account's stamp keys, oldest first, revoked ones too: anyone may read them, to check stamps. */
export async function listKeys(q: Q, person: unknown): Promise<PersonKey[]> {
  if (typeof person !== 'string' || !/^u_[0-9a-hjkmnp-tv-z]{10}$/.test(person)) throw bad('person is an account id, like u_k3j9p2m7qx');
  const r = await q.query<{ id: string; account: string; public_key: string; label: string; added_at: Date; revoked_at: Date | null }>(
    'SELECT id, account, public_key, label, added_at, revoked_at FROM acct.stamp_keys WHERE account = $1 ORDER BY added_at, id', [person]);
  return r.rows.map((k) => ({ id: k.id, person: k.account, public_key: k.public_key, label: k.label, added_at: k.added_at.toISOString(), revoked_at: k.revoked_at?.toISOString() ?? null }));
}

/** Revoke one of this account's keys: it stamps nothing new, and what it stamped before still checks. */
export async function revokeKey(q: Q, a: Actor, id: unknown): Promise<{ id: string; revoked_at: string }> {
  if (typeof id !== 'string' || !/^[0-9a-f]{64}$/.test(id)) throw bad('a stamp key id is 64 hex characters');
  const k = (await q.query<{ account: string; revoked_at: Date | null }>('SELECT account, revoked_at FROM acct.stamp_keys WHERE id = $1', [id])).rows[0];
  if (!k || k.account !== a.person) throw new MosaicError(404, 'no such stamp key on this account');
  if (k.revoked_at) return { id, revoked_at: k.revoked_at.toISOString() };
  const r = await q.query<{ revoked_at: Date }>('UPDATE acct.stamp_keys SET revoked_at = now() WHERE id = $1 RETURNING revoked_at', [id]);
  return { id, revoked_at: r.rows[0]!.revoked_at.toISOString() };
}

// ---- checking and keeping a stamp -------------------------------------------------------------------------------

export type StampIn = { key: string; statement: string; sig: string };

/** A request's "stamp", or null when it has none. */
export function stampOf(v: unknown): StampIn | null {
  if (v === undefined || v === null) return null;
  const s = v as Record<string, unknown>;
  if (typeof v !== 'object' || typeof s.key !== 'string' || typeof s.statement !== 'string' || typeof s.sig !== 'string') {
    throw bad('a stamp is {"key": <stamp key id>, "statement": <the exact text signed>, "sig": <base64 signature>}');
  }
  if (s.statement.length > 2000) throw bad('this stamp doesn\'t match: its statement is too long');
  return { key: s.key, statement: s.statement, sig: s.sig };
}

export type Expect =
  | { kind: 'revision'; on: number | null; changes: string; message: string }
  | { kind: 'merge'; proposal: number; rev: number; changes: string };

/** What the statement must say, field by field, for what is being stored. */
function expected(person: string, e: Expect): Record<string, unknown> {
  return e.kind === 'revision'
    ? { changes: sha(e.changes), message: sha(e.message), on: e.on, person, what: 'mosaic.revision' }
    : { changes: sha(e.changes), person, proposal: e.proposal, rev: e.rev, what: 'mosaic.merge' };
}

const FIELD_WORDS: Record<string, string> = {
  changes: 'these changes', message: 'this message', on: 'the proposal this is on', person: 'the account acting', proposal: 'this proposal', rev: 'the newest revision', what: `this kind of stamp`,
};

/**
 * Check a stamp against what is about to be stored and keep it, in the caller's transaction. Any mismatch throws
 * 400, which rolls the whole request back.
 */
export async function keep(c: Q, a: Actor, s: StampIn, num: number, rev: number, e: Expect) {
  const k = (await c.query<{ account: string; public_key: string; revoked_at: Date | null }>('SELECT account, public_key, revoked_at FROM acct.stamp_keys WHERE id = $1', [s.key])).rows[0];
  if (!k || k.account !== a.person) throw bad('this stamp doesn\'t match: its key is not one of this account\'s stamp keys (mosaic stamp key add)');
  if (k.revoked_at) throw bad('this stamp doesn\'t match: its key was revoked');
  if (!verifyText(k.public_key, s.statement, s.sig)) throw bad('this stamp doesn\'t match its signature');
  let st: Record<string, unknown>;
  try { st = JSON.parse(s.statement) as Record<string, unknown>; } catch { throw bad('this stamp doesn\'t match: its statement is not JSON'); }
  if (!st || typeof st !== 'object' || Array.isArray(st) || canon(st) !== s.statement) throw bad('this stamp doesn\'t match: its statement is not canonical JSON');
  const want = expected(a.person, e);
  const keys = Object.keys(st).sort();
  const wantKeys = [...Object.keys(want), 'at'].sort();
  if (canon(keys) !== canon(wantKeys)) throw bad(`this stamp doesn't match: a ${e.kind} statement has exactly ${wantKeys.join(', ')}`);
  for (const [f, v] of Object.entries(want)) if (st[f] !== v) throw bad(`this stamp doesn't match ${FIELD_WORDS[f] ?? f}`);
  const at = typeof st.at === 'string' ? Date.parse(st.at) : NaN;
  if (!Number.isFinite(at) || Math.abs(Date.now() - at) > SKEW_MS) throw bad('this stamp doesn\'t match the time: its "at" must be within 10 minutes of now');
  await c.query('INSERT INTO ds.person_stamps (proposal, rev, kind, person, name, key, statement, sig) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
    [num, rev, e.kind, a.person, a.name, s.key, s.statement, s.sig]);
}

/** An accepted suggestion's stamp moves with it onto the parent's new revision, as signed. */
export async function carry(c: Q, from: { proposal: number; rev: number }, to: { proposal: number; rev: number }) {
  await c.query(
    `INSERT INTO ds.person_stamps (proposal, rev, kind, person, name, key, statement, sig, at)
     SELECT $3, $4, 'revision', person, name, key, statement, sig, at FROM ds.person_stamps WHERE proposal = $1 AND rev = $2 AND kind = 'revision'`,
    [from.proposal, from.rev, to.proposal, to.rev]);
}

// ---- reading ----------------------------------------------------------------------------------------------------

export type Shown = { name: string; person: string; key: string; at: string };

/** Each revision's author stamp, by rev. */
export async function revisionStamps(q: Q, num: number): Promise<Map<number, Shown>> {
  const r = await q.query<{ rev: number; name: string; person: string; key: string; at: Date }>(
    "SELECT rev, name, person, key, at FROM ds.person_stamps WHERE proposal = $1 AND kind = 'revision'", [num]);
  return new Map(r.rows.map((x) => [x.rev, { name: x.name, person: x.person, key: x.key, at: x.at.toISOString() }]));
}

export type StampedBy = { name: string; person: string; kind: 'revision' | 'merge'; key: string };

/** Who stamped each merged revision ("num:rev"): its author's stamp, then the merger's. */
export async function stampedBy(q: Q, merged: { num: number; rev: number }[]): Promise<Map<string, StampedBy[]>> {
  const out = new Map<string, StampedBy[]>();
  if (!merged.length) return out;
  const r = await q.query<{ proposal: string; rev: number; kind: 'revision' | 'merge'; name: string; person: string; key: string }>(
    `SELECT s.proposal, s.rev, s.kind, s.name, s.person, s.key FROM ds.person_stamps s
       JOIN unnest($1::bigint[], $2::int[]) AS m(proposal, rev) ON m.proposal = s.proposal AND m.rev = s.rev
      ORDER BY s.kind DESC, s.id`, [merged.map((m) => m.num), merged.map((m) => m.rev)]);
  for (const x of r.rows) {
    const k = `${x.proposal}:${x.rev}`;
    if (!out.has(k)) out.set(k, []);
    out.get(k)!.push({ name: x.name, person: x.person, kind: x.kind, key: x.key });
  }
  return out;
}

// ---- checking every stamp ---------------------------------------------------------------------------------------

/**
 * Check every person stamp: its key is the stamp's person's and was not revoked before it, its signature holds,
 * and its statement names its person, and for a revision the stored changes and message, for a merge its proposal
 * and revision.
 */
export async function verifyPersonStamps(q: Q): Promise<{ ok: boolean; checked: number; problems: string[] }> {
  const r = await q.query<{ proposal: string; rev: number; kind: string; person: string; key: string; statement: string; sig: string; at: Date;
    account: string; public_key: string; revoked_at: Date | null; changes: string; message: string; parent: string | null }>(
    `SELECT s.proposal, s.rev, s.kind, s.person, s.key, s.statement, s.sig, s.at, k.account, k.public_key, k.revoked_at, r.changes, r.message, p.parent
       FROM ds.person_stamps s JOIN acct.stamp_keys k ON k.id = s.key
       JOIN ds.revisions r ON r.proposal = s.proposal AND r.rev = s.rev JOIN ds.proposals p ON p.num = s.proposal ORDER BY s.id`);
  const problems: string[] = [];
  for (const s of r.rows) {
    const where = `#${s.proposal} revision ${s.rev}, ${s.kind} stamp`;
    if (s.account !== s.person) { problems.push(`${where}: its key is another account's`); continue; }
    if (s.revoked_at && s.revoked_at < s.at) { problems.push(`${where}: its key was revoked before it`); continue; }
    if (!verifyText(s.public_key, s.statement, s.sig)) { problems.push(`${where}: its signature doesn't match its statement`); continue; }
    let st: Record<string, unknown>;
    try { st = JSON.parse(s.statement) as Record<string, unknown>; } catch { problems.push(`${where}: its statement is not JSON`); continue; }
    if (st.person !== s.person) { problems.push(`${where}: its statement names another person`); continue; }
    if (st.changes !== sha(s.changes)) { problems.push(`${where}: its statement names other changes`); continue; }
    if (s.kind === 'merge') {
      if (st.what !== 'mosaic.merge' || st.proposal !== Number(s.proposal) || st.rev !== s.rev) problems.push(`${where}: its statement names another proposal or revision`);
    } else {
      const ons = [null, Number(s.proposal), s.parent === null ? null : Number(s.parent)];
      if (st.what !== 'mosaic.revision' || st.message !== sha(s.message) || !ons.includes(st.on as number | null)) problems.push(`${where}: its statement names another message or proposal`);
    }
  }
  return { ok: problems.length === 0, checked: r.rows.length, problems };
}

// ---- export -----------------------------------------------------------------------------------------------------

export async function exportPart(q: Q) {
  const keys = (await q.query<{ id: string; account: string; public_key: string; added_at: Date; revoked_at: Date | null }>(
    'SELECT id, account, public_key, added_at, revoked_at FROM acct.stamp_keys ORDER BY added_at, id')).rows;
  const stamps = (await q.query<{ proposal: string; rev: number; kind: string; person: string; name: string; key: string; statement: string; sig: string; at: Date }>(
    'SELECT proposal, rev, kind, person, name, key, statement, sig, at FROM ds.person_stamps ORDER BY id')).rows;
  return {
    person_keys: keys.map((k) => ({ id: k.id, person: k.account, public_key: k.public_key, added_at: k.added_at.toISOString(), revoked_at: k.revoked_at?.toISOString() ?? null })),
    person_stamps: stamps.map((s) => ({ proposal: Number(s.proposal), rev: s.rev, kind: s.kind, person: s.person, name: s.name, key: s.key, statement: s.statement, sig: s.sig, at: s.at.toISOString() })),
  };
}
