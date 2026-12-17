// For tests: the real server (src/server.ts) on a throwaway database, on a free port, stopped after. It has no
// RESEND_API_KEY, so it prints emailed codes instead of sending them, and mailed() reads them back. File bytes go
// in a throwaway folder (filesDir says which), never S3.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export type Server = { base: string; filesDir: string; stop: () => Promise<void>; mailed: (to: string) => Promise<string> };

export async function startServer(url: string): Promise<Server> {
  const port = 40000 + Math.floor(Math.random() * 20000);
  const filesDir = mkdtempSync(join(tmpdir(), 'mosaic-files-'));
  const env: NodeJS.ProcessEnv = { ...process.env, DATABASE_URL: url, PORT: String(port), INSECURE_COOKIES: '1', PUBLIC_URL: '', RESEND_API_KEY: '', NODE_ENV: 'test', MOSAIC_FILES_DIR: filesDir };
  delete env.MOSAIC_S3_BUCKET;
  const server = spawn(process.execPath, ['src/server.ts'], { env, stdio: ['ignore', 'pipe', 'ignore'] });
  let printed = '';
  server.stdout!.on('data', (c) => { printed += c; });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; ; i++) {
    try { if ((await fetch(`${base}/api/head`)).ok) break; } catch { /* not up yet */ }
    if (i > 100) throw new Error('the server did not start');
    await new Promise((r) => setTimeout(r, 100));
  }
  /** The newest code the server printed for this address, waiting a moment for it. */
  const mailed = async (to: string) => {
    for (let i = 0; i < 50; i++) {
      const all = [...printed.matchAll(/^mail to (\S+) \(not sent\): (\d{6}) is your Mosaic code$/gm)].filter((m) => m[1] === to);
      if (all.length) return all[all.length - 1]![2]!;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(`no code was printed for ${to}`);
  };
  return { base, filesDir, mailed, stop: async () => { server.kill('SIGINT'); await new Promise((r) => server.once('exit', r)); rmSync(filesDir, { recursive: true, force: true }); } };
}
/** A browser (its cookies) or an agent (its key); ip, when given, is the address the proxy in front says it saw. */
export type Client = { cookie: string; key?: string; ip?: string };

/** One API request as the page or an agent makes it, keeping a browser's cookies. */
export async function call(base: string, c: Client | null, path: string, body?: unknown): Promise<{ status: number; out: any }> {
  const headers: Record<string, string> = {};
  if (c?.cookie) headers.cookie = c.cookie;
  if (c?.key) headers.authorization = `Bearer ${c.key}`;
  if (c?.ip) headers['x-forwarded-for'] = c.ip;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const r = await fetch(`${base}/api/${path}`, body === undefined ? { headers } : { method: 'POST', headers, body: JSON.stringify(body) });
  if (c && !c.key) {
    const jar = new Map(c.cookie.split('; ').filter(Boolean).map((x) => [x.slice(0, x.indexOf('=')), x]));
    for (const sc of r.headers.getSetCookie()) { const kv = sc.split(';')[0]!; jar.set(kv.slice(0, kv.indexOf('=')), kv); }
    c.cookie = [...jar.values()].join('; ');
  }
  return { status: r.status, out: await r.json() };
}
