// The browse page's server: a small read-only web API over the canon, and the page itself (public/).
// Nothing here writes. Run: DATABASE_URL=postgres://... node src/server.ts  (PORT, default 8080)
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import pg from 'pg';
import { MosaicError } from './errors.ts';
import { ROW_ID } from './ids.ts';
import { diff, history, linksHere, log, row, rows, tables, titles } from './read.ts';

const pub = new URL('../public/', import.meta.url);
const TYPES: Record<string, string> = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', svg: 'image/svg+xml' };
const files = new Map<string, { body: Buffer; type: string }>();
for (const f of readdirSync(pub)) {
  const ext = f.split('.').pop() ?? '';
  if (TYPES[ext]) files.set(`/${f}`, { body: readFileSync(new URL(f, pub)), type: TYPES[ext]! });
}
// The page reloads itself when this changes, so a new version shows without a refresh.
const build = createHash('sha256').update([...files.values()].map((f) => f.body.toString('base64')).join()).digest('hex').slice(0, 12);

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 8 });

const int = (v: string | null) => (v === null || v === '' ? undefined : Number.isInteger(Number(v)) ? Number(v) : NaN);

async function api(path: string, u: URLSearchParams): Promise<unknown> {
  const parts = path.split('/').filter(Boolean);
  const [what, id] = parts;
  switch (what) {
    case 'head': {
      const r = await pool.query<{ seq: string; hash: string }>('SELECT seq, hash FROM ds.commits ORDER BY seq DESC LIMIT 1');
      return { build, seq: Number(r.rows[0]?.seq ?? 0), hash: r.rows[0]?.hash ?? null };
    }
    case 'tables': return tables(pool);
    case 'rows': return rows(pool, u.get('table') ?? '', { q: u.get('q') ?? undefined, limit: int(u.get('limit')), offset: int(u.get('offset')) });
    case 'row': return row(pool, id, int(u.get('version')));
    case 'history': return history(pool, id);
    case 'diff': return diff(pool, id, int(u.get('from')), int(u.get('to')));
    case 'links': return linksHere(pool, id);
    case 'log': return log(pool, { limit: int(u.get('limit')), before: int(u.get('before')) });
    case 'titles': return titles(pool, (u.get('ids') ?? '').split(',').filter((x) => ROW_ID.test(x)).slice(0, 200));
    default: throw new MosaicError(404, 'no such path');
  }
}

function send(res: ServerResponse, status: number, type: string, body: string | Buffer) {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(body);
}

async function handle(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? '/', 'http://local');
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'text/plain', 'read only');
  if (url.pathname.startsWith('/api/')) {
    try {
      return send(res, 200, 'application/json', JSON.stringify(await api(url.pathname.slice(5), url.searchParams)));
    } catch (e) {
      if (e instanceof MosaicError) return send(res, e.status, 'application/json', JSON.stringify({ error: e.message }));
      console.error(e);
      return send(res, 500, 'application/json', JSON.stringify({ error: 'something went wrong' }));
    }
  }
  const f = files.get(url.pathname === '/' ? '/index.html' : url.pathname) ?? (url.pathname.includes('.') ? undefined : files.get('/index.html'));
  if (!f) return send(res, 404, 'text/plain', 'not found');
  send(res, 200, f.type, f.body);
}

const port = Number(process.env.PORT ?? 8080);
createServer((req, res) => { handle(req, res).catch(() => send(res, 500, 'text/plain', 'error')); })
  .listen(port, () => console.log(`mosaic browse page on :${port}, build ${build}`));
