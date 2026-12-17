// For tests: the real server (src/server.ts) on a throwaway database, on a free port, stopped after. File bytes go
// in a throwaway folder (filesDir says which), never S3.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export async function startServer(url: string): Promise<{ base: string; filesDir: string; stop: () => Promise<void> }> {
  const port = 40000 + Math.floor(Math.random() * 20000);
  const filesDir = mkdtempSync(join(tmpdir(), 'mosaic-files-'));
  const env: NodeJS.ProcessEnv = { ...process.env, DATABASE_URL: url, PORT: String(port), INSECURE_COOKIES: '1', PUBLIC_URL: '', MOSAIC_FILES_DIR: filesDir };
  delete env.MOSAIC_S3_BUCKET;
  const server = spawn(process.execPath, ['src/server.ts'], { env, stdio: 'ignore' });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; ; i++) {
    try { if ((await fetch(`${base}/api/head`)).ok) break; } catch { /* not up yet */ }
    if (i > 100) throw new Error('the server did not start');
    await new Promise((r) => setTimeout(r, 100));
  }
  return { base, filesDir, stop: async () => { server.kill('SIGINT'); await new Promise((r) => server.once('exit', r)); rmSync(filesDir, { recursive: true, force: true }); } };
}

export type Client = { cookie: string; key?: string };

/** One API request as the page or an agent makes it, keeping a browser's cookies. */
export async function call(base: string, c: Client | null, path: string, body?: unknown): Promise<{ status: number; out: any }> {
  const headers: Record<string, string> = {};
  if (c?.cookie) headers.cookie = c.cookie;
  if (c?.key) headers.authorization = `Bearer ${c.key}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const r = await fetch(`${base}/api/${path}`, body === undefined ? { headers } : { method: 'POST', headers, body: JSON.stringify(body) });
  if (c && !c.key) {
    const jar = new Map(c.cookie.split('; ').filter(Boolean).map((x) => [x.slice(0, x.indexOf('=')), x]));
    for (const sc of r.headers.getSetCookie()) { const kv = sc.split(';')[0]!; jar.set(kv.slice(0, kv.indexOf('=')), kv); }
    c.cookie = [...jar.values()].join('; ');
  }
  return { status: r.status, out: await r.json() };
}
