// Check the whole chain (README.md, "How the record works"): every commit's hash is the sha256 of its header, each
// names the one before it, every row version and table version it names is there with the hash its header says, and
// every value is stored under the sha256 of its text. A redaction (src/redact.ts) changes none of this: it hides
// content where it is read, so the chain verifies the same before and after one. GET /api/verify runs it.
import type pg from 'pg';
import { sha } from './canon.ts';

type Q = pg.Pool | pg.PoolClient;

export async function verifyChain(q: Q): Promise<{ ok: boolean; commits: number; head: string | null; problems: string[] }> {
  const problems: string[] = [];
  const commits = (await q.query<{ seq: string; hash: string; parent: string | null; header: string }>('SELECT seq, hash, parent, header FROM ds.commits ORDER BY seq')).rows;
  let prev: string | null = null;
  for (const c of commits) {
    if (sha(c.header) !== c.hash) problems.push(`commit ${c.seq}: its hash is not the sha256 of its header`);
    if (c.parent !== prev) problems.push(`commit ${c.seq}: it does not follow commit ${Number(c.seq) - 1}`);
    const h = JSON.parse(c.header) as { seq?: number; parent?: string | null; versions?: { record: string; version: number; data: string }[]; types?: { type: string; version: number; spec: string }[] };
    if (h.seq !== Number(c.seq) || (h.parent ?? null) !== c.parent) problems.push(`commit ${c.seq}: its header names another place in the chain`);
    const vs = (await q.query<{ record: string; version: number; fields_text: string; data_hash: string }>('SELECT record, version, fields_text, data_hash FROM ds.versions WHERE commit_seq = $1', [c.seq])).rows;
    if (vs.length !== (h.versions ?? []).length) problems.push(`commit ${c.seq}: it names ${(h.versions ?? []).length} row versions and has ${vs.length}`);
    for (const v of vs) {
      if (sha(v.fields_text) !== v.data_hash) problems.push(`commit ${c.seq}: ${v.record} version ${v.version}: its values don't match their hash`);
      if (!(h.versions ?? []).some((x) => x.record === v.record && x.version === v.version && x.data === v.data_hash)) problems.push(`commit ${c.seq}: ${v.record} version ${v.version} is not named in its header`);
    }
    const ts = (await q.query<{ type: string; version: number; spec: string; spec_hash: string }>('SELECT type, version, spec, spec_hash FROM ds.type_versions WHERE commit_seq = $1', [c.seq])).rows;
    if (ts.length !== (h.types ?? []).length) problems.push(`commit ${c.seq}: it names ${(h.types ?? []).length} table versions and has ${ts.length}`);
    for (const t of ts) {
      if (sha(t.spec) !== t.spec_hash) problems.push(`commit ${c.seq}: table ${t.type} version ${t.version}: its spec doesn't match its hash`);
      if (!(h.types ?? []).some((x) => x.type === t.type && x.version === t.version && x.spec === t.spec_hash)) problems.push(`commit ${c.seq}: table ${t.type} version ${t.version} is not named in its header`);
    }
    prev = c.hash;
  }
  // Every value a version names is stored, under the sha256 of its text.
  const missing = Number((await q.query<{ n: string }>(
    `SELECT count(*) AS n FROM ds.versions v, jsonb_each_text(v.fields_text::jsonb) f WHERE NOT EXISTS (SELECT 1 FROM ds.blobs b WHERE b.hash = f.value)`)).rows[0]!.n);
  if (missing) problems.push(`${missing} values named by row versions are not stored`);
  const wrong = Number((await q.query<{ n: string }>(`SELECT count(*) AS n FROM ds.blobs WHERE encode(sha256(convert_to(text, 'UTF8')), 'hex') <> hash`)).rows[0]!.n);
  if (wrong) problems.push(`${wrong} stored values don't match their hash`);
  return { ok: problems.length === 0, commits: commits.length, head: prev, problems };
}
