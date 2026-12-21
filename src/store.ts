// Where file bytes live (README.md, "Files"). Each file is kept under files/<sha256>, so it never needs a
// database to find and moving every file is a copy plus a setting. Two places, behind one small interface:
//   S3, when MOSAIC_S3_BUCKET is set: signed with AWS Signature Version 4 using only node:crypto and fetch.
//     Credentials come from AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY (and AWS_SESSION_TOKEN), or else from the
//     instance's role through IMDSv2. The region is AWS_REGION, then AWS_DEFAULT_REGION, then the instance's own.
//     The app needs s3:PutObject and s3:GetObject on <bucket>/files/*.
//   A folder otherwise: MOSAIC_FILES_DIR, by default ./data/files, for trying it locally and for tests.
import { createHash, createHmac } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { MosaicError } from './errors.ts';

export type Store = {
  /** Where the bytes go, in words, for logs. */
  where: string;
  /** Keep bytes under their sha256. Writing the same bytes again is harmless. */
  put(sha256: string, bytes: Buffer, type: string): Promise<void>;
  /** The bytes, as a stream, or null when they are not there. */
  get(sha256: string): Promise<Readable | null>;
};

const SHA = /^[0-9a-f]{64}$/;
const key = (sha256: string) => {
  if (!SHA.test(sha256)) throw new MosaicError(400, 'a file is named by its sha256: 64 hex characters');
  return `files/${sha256}`;
};

// ---- a folder ----------------------------------------------------------------------------------------------

export function folderStore(dir: string): Store {
  const root = resolve(dir);
  return {
    where: root,
    async put(sha256, bytes) {
      key(sha256);
      mkdirSync(root, { recursive: true });
      const f = join(root, sha256);
      if (existsSync(f)) return;
      const tmp = `${f}.${process.pid}.${Date.now()}.tmp`;
      writeFileSync(tmp, bytes, { mode: 0o644 });
      renameSync(tmp, f);
    },
    async get(sha256) {
      key(sha256);
      const f = join(root, sha256);
      return existsSync(f) ? createReadStream(f) : null;
    },
  };
}

// ---- S3 ----------------------------------------------------------------------------------------------------

type Creds = { id: string; secret: string; token?: string; until: number };

const hex = (b: string | Buffer) => createHash('sha256').update(b).digest('hex');
const hmac = (k: string | Buffer, s: string) => createHmac('sha256', k).update(s, 'utf8').digest();
// S3 wants each part of a path encoded the RFC 3986 way, and slashes kept.
const enc = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/**
 * The Authorization header for one request, AWS Signature Version 4. headers must hold host, x-amz-date and
 * x-amz-content-sha256 (and x-amz-security-token with temporary credentials); every header given is signed.
 */
export function sign(o: { method: string; path: string; query?: string; headers: Record<string, string>; region: string; service?: string; id: string; secret: string }): string {
  const service = o.service ?? 's3';
  const date = o.headers['x-amz-date']!;
  const day = date.slice(0, 8);
  const names = Object.keys(o.headers).map((k) => k.toLowerCase()).sort();
  const lower = Object.fromEntries(Object.entries(o.headers).map(([k, v]) => [k.toLowerCase(), v.trim().replace(/\s+/g, ' ')]));
  const canonical = [o.method, o.path, o.query ?? '', ...names.map((k) => `${k}:${lower[k]}`), '', names.join(';'), lower['x-amz-content-sha256']].join('\n');
  const scope = `${day}/${o.region}/${service}/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', date, scope, hex(canonical)].join('\n');
  const k = hmac(hmac(hmac(hmac(`AWS4${o.secret}`, day), o.region), service), 'aws4_request');
  return `AWS4-HMAC-SHA256 Credential=${o.id}/${scope}, SignedHeaders=${names.join(';')}, Signature=${createHmac('sha256', k).update(toSign, 'utf8').digest('hex')}`;
}

const IMDS = 'http://169.254.169.254';

async function imds(path: string): Promise<string> {
  const t = await fetch(`${IMDS}/latest/api/token`, { method: 'PUT', headers: { 'x-aws-ec2-metadata-token-ttl-seconds': '21600' }, signal: AbortSignal.timeout(2000) });
  if (!t.ok) throw new Error(`instance metadata token: ${t.status}`);
  const r = await fetch(`${IMDS}${path}`, { headers: { 'x-aws-ec2-metadata-token': await t.text() }, signal: AbortSignal.timeout(2000) });
  if (!r.ok) throw new Error(`instance metadata ${path}: ${r.status}`);
  return r.text();
}

export function s3Store(bucket: string, env: NodeJS.ProcessEnv = process.env): Store {
  let creds: Creds | null = null;
  let region = env.AWS_REGION || env.AWS_DEFAULT_REGION || '';
  async function credentials(): Promise<Creds> {
    if (env.AWS_ACCESS_KEY_ID && env.AWS_SECRET_ACCESS_KEY) return { id: env.AWS_ACCESS_KEY_ID, secret: env.AWS_SECRET_ACCESS_KEY, token: env.AWS_SESSION_TOKEN || undefined, until: Infinity };
    if (creds && creds.until - Date.now() > 5 * 60_000) return creds;
    // On the server: keys for the container's own role, which root renews every 15 minutes (hub repo,
    // ops/mosaic/creds.sh). The container can't reach the instance's role.
    if (env.MOSAIC_AWS_CREDS_FILE) {
      const c = JSON.parse(readFileSync(env.MOSAIC_AWS_CREDS_FILE, 'utf8')) as { AccessKeyId: string; SecretAccessKey: string; SessionToken: string; Expiration: string };
      creds = { id: c.AccessKeyId, secret: c.SecretAccessKey, token: c.SessionToken, until: Date.parse(c.Expiration) };
      return creds;
    }
    const role = (await imds('/latest/meta-data/iam/security-credentials/')).split('\n')[0]!.trim();
    const c = JSON.parse(await imds(`/latest/meta-data/iam/security-credentials/${role}`)) as { AccessKeyId: string; SecretAccessKey: string; Token: string; Expiration: string };
    creds = { id: c.AccessKeyId, secret: c.SecretAccessKey, token: c.Token, until: Date.parse(c.Expiration) };
    return creds;
  }
  async function request(method: 'PUT' | 'GET', sha256: string, body?: Buffer, type?: string): Promise<Response> {
    if (!region) region = (await imds('/latest/meta-data/placement/region')).trim();
    const c = await credentials();
    // Virtual-hosted addresses, unless a dot in the bucket's name would break its TLS certificate.
    const host = bucket.includes('.') ? `s3.${region}.amazonaws.com` : `${bucket}.s3.${region}.amazonaws.com`;
    const path = `${bucket.includes('.') ? `/${enc(bucket)}` : ''}/${key(sha256).split('/').map(enc).join('/')}`;
    const headers: Record<string, string> = {
      host, 'x-amz-date': new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, ''),
      // The payload's hash is the file's own name: S3 checks the bytes it gets against it.
      'x-amz-content-sha256': method === 'PUT' ? sha256 : hex(''),
    };
    if (type) headers['content-type'] = type;
    if (c.token) headers['x-amz-security-token'] = c.token;
    headers.authorization = sign({ method, path, headers, region, id: c.id, secret: c.secret });
    const { host: _h, ...send } = headers;
    return fetch(`https://${host}${path}`, { method, headers: send, body: body ? new Uint8Array(body) : undefined });
  }
  return {
    where: `s3://${bucket}/files/`,
    async put(sha256, bytes, type) {
      const r = await request('PUT', sha256, bytes, type);
      if (!r.ok) throw new Error(`S3 put ${sha256}: ${r.status} ${(await r.text()).slice(0, 300)}`);
    },
    async get(sha256) {
      const r = await request('GET', sha256);
      // Without s3:ListBucket a missing key reads as 403, which is also what wrong credentials say, so only a 404
      // counts as missing; anything else is a setup problem worth an error.
      if (r.status === 404) { await r.body?.cancel(); return null; }
      if (!r.ok || !r.body) throw new Error(`S3 get ${sha256}: ${r.status} ${(await r.text()).slice(0, 300)}`);
      return Readable.fromWeb(r.body as import('node:stream/web').ReadableStream);
    },
  };
}

/** The store this server uses, from its settings. */
export function storeFromEnv(env: NodeJS.ProcessEnv = process.env): Store {
  return env.MOSAIC_S3_BUCKET ? s3Store(env.MOSAIC_S3_BUCKET, env) : folderStore(env.MOSAIC_FILES_DIR || 'data/files');
}
