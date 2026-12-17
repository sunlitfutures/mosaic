// The whole record in one file, for checking offline (README.md, "Stamps"; mosaic verify): every commit with its
// header, every row and table version it names, every value, Mosaic's stamp on each commit and every key it stamped
// with. GET /api/export serves it to anyone.
//
// Redactions hold here as everywhere: a hidden value's text and a redacted proposal's commit header are left out
// (null, with the note in their place). The hashes stay, so the chain links and the stamps still check; only the
// hashes of what is hidden can't be recomputed, and mosaic verify says so.
import type pg from 'pg';
import { hiddenProposals, note } from './redact.ts';
import { exportPart as personStampsPart } from './person-stamps.ts';

type Q = pg.Pool | pg.PoolClient;

export async function exportAll(q: Q) {
  const commits = (await q.query<{ seq: string; hash: string; parent: string | null; header: string; proposal: number | null }>(
    "SELECT seq, hash, parent, header, (header_j->'proposal'->>'num')::int AS proposal FROM ds.commits ORDER BY seq")).rows;
  const hiddenP = await hiddenProposals(q, commits.map((c) => c.proposal));
  const stamps = new Map((await q.query<{ seq: string; key: string; sig: string; at: Date; backfilled: boolean }>('SELECT seq, key, sig, at, backfilled FROM ds.commit_stamps')).rows.map((s) => [s.seq, s]));
  const versions = (await q.query<{ commit_seq: string; record: string; version: number; type: string; type_version: number; op: string; fields_text: string; data_hash: string }>(
    'SELECT commit_seq, record, version, type, type_version, op, fields_text, data_hash FROM ds.versions ORDER BY commit_seq, record')).rows;
  const types = (await q.query<{ commit_seq: string; type: string; version: number; spec: string; spec_hash: string }>(
    'SELECT commit_seq, type, version, spec, spec_hash FROM ds.type_versions ORDER BY commit_seq, type')).rows;
  const hidden = new Set((await q.query<{ hash: string }>('SELECT DISTINCT hash FROM arb.hidden_values')).rows.map((r) => r.hash));
  const values = (await q.query<{ hash: string; text: string }>(
    'SELECT b.hash, b.text FROM ds.blobs b WHERE EXISTS (SELECT 1 FROM ds.versions v, jsonb_each_text(v.fields_text::jsonb) f WHERE f.value = b.hash) ORDER BY b.hash')).rows;
  const keys = (await q.query<{ id: string; public_key: string; added_at: Date }>('SELECT id, public_key, added_at FROM ds.stamp_keys ORDER BY added_at, id')).rows;
  const head = commits[commits.length - 1];
  // Person stamps: every account's stamp keys and every stamp, as signed. They hold only hashes, so nothing is hidden.
  const people = await personStampsPart(q);
  return {
    format: 'mosaic-export', v: 1, at: new Date().toISOString(),
    head: head ? { seq: Number(head.seq), hash: head.hash } : null,
    stamp_keys: keys.map((k) => ({ id: k.id, public_key: k.public_key, added_at: k.added_at.toISOString() })),
    commits: commits.map((c) => {
      const h = c.proposal === null ? undefined : hiddenP.get(c.proposal);
      const s = stamps.get(c.seq);
      return {
        seq: Number(c.seq), hash: c.hash, parent: c.parent,
        ...(h ? { header: null, redacted: note(h) } : { header: c.header }),
        stamp: s ? { key: s.key, sig: s.sig, at: s.at.toISOString(), backfilled: s.backfilled } : null,
      };
    }),
    versions: versions.map((v) => ({ commit: Number(v.commit_seq), record: v.record, version: v.version, type: v.type, type_version: v.type_version, op: v.op, fields: v.fields_text, data: v.data_hash })),
    types: types.map((t) => ({ commit: Number(t.commit_seq), type: t.type, version: t.version, spec: t.spec, spec_hash: t.spec_hash })),
    values: values.map((b) => (hidden.has(b.hash) ? { hash: b.hash, text: null, redacted: true } : { hash: b.hash, text: b.text })),
    person_keys: people.person_keys,
    person_stamps: people.person_stamps,
  };
}
