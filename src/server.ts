// The preview's server: a small web API over the canon and its edit proposals, and the page itself (public/).
// Reading needs no account. Proposing, suggesting, commenting, accepting, merging and rejecting need one; a
// browser can be signed in to several accounts and switch between them. Run:
//   DATABASE_URL=postgres://... node src/server.ts  (PORT, default 8080)
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import pg from 'pg';
import { endSession, newSession, sessions, signin, signup, type Account } from './accounts.ts';
import { MosaicError, bad } from './errors.ts';
import { ROW_ID } from './ids.ts';
import * as proposals from './proposals.ts';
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

// ---- who is asking -----------------------------------------------------------------------------------------

type Me = { tokens: string[]; accounts: Account[]; current: Account | null; cookies: string[] };

function cookies(req: IncomingMessage): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

async function whoIs(req: IncomingMessage): Promise<Me> {
  const c = cookies(req);
  const tokens = (c.mosaic_s ?? '').split('.').filter((t) => /^[A-Za-z0-9_-]{20,100}$/.test(t)).slice(0, 10);
  const live = await sessions(pool, tokens);
  const accounts = live.map((s) => s.account);
  const current = accounts.find((a) => a.id === c.mosaic_cur) ?? accounts[0] ?? null;
  return { tokens: live.map((s) => s.token), accounts, current, cookies: [] };
}

function setSession(me: Me, tokens: string[], current: string | null) {
  const secure = process.env.INSECURE_COOKIES ? '' : '; Secure';
  const age = tokens.length ? 60 * 60 * 24 * 30 : 0;
  me.cookies.push(`mosaic_s=${tokens.join('.')}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${secure}`);
  me.cookies.push(`mosaic_cur=${current ?? ''}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${secure}`);
}

function actor(me: Me): proposals.Actor {
  if (!me.current) throw new MosaicError(401, 'sign in first');
  return { person: me.current.id, name: me.current.name, admin: me.current.admin };
}

const publicMe = (me: Me) => ({ current: me.current, accounts: me.accounts });

// New accounts from one address: a few an hour, so the preview can't be flooded.
const signups = new Map<string, number[]>();
function signupAllowed(ip: string): boolean {
  const now = Date.now();
  const recent = (signups.get(ip) ?? []).filter((t) => now - t < 3_600_000);
  if (recent.length >= 5) return false;
  recent.push(now);
  signups.set(ip, recent);
  return true;
}

async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const ch of req) {
    size += (ch as Buffer).length;
    if (size > 2_000_000) throw bad('that request is too big');
    chunks.push(ch as Buffer);
  }
  if (!size) return {};
  try {
    const v = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error();
    return v as Record<string, unknown>;
  } catch { throw bad('send JSON'); }
}

// ---- the API -----------------------------------------------------------------------------------------------

async function getApi(parts: string[], u: URLSearchParams, me: Me): Promise<unknown> {
  const [what, id] = parts;
  switch (what) {
    case 'head': {
      const r = await pool.query<{ seq: string; hash: string }>('SELECT seq, hash FROM ds.commits ORDER BY seq DESC LIMIT 1');
      const pr = await pool.query<{ n: string | null; c: string | null; o: string | null }>(
        `SELECT (SELECT max(num) FROM ds.proposals) AS n, (SELECT max(id) FROM ds.comments) AS c, (SELECT count(*) FROM ds.outcomes) AS o`);
      const x = pr.rows[0]!;
      return { build, seq: Number(r.rows[0]?.seq ?? 0), hash: r.rows[0]?.hash ?? null, activity: `${x.n ?? 0}.${x.c ?? 0}.${x.o ?? 0}` };
    }
    case 'me': return publicMe(me);
    case 'tables': return tables(pool);
    case 'rows': return rows(pool, u.get('table') ?? '', { q: u.get('q') ?? undefined, limit: int(u.get('limit')), offset: int(u.get('offset')) });
    case 'row': return row(pool, id, int(u.get('version')));
    case 'history': return history(pool, id);
    case 'diff': return diff(pool, id, int(u.get('from')), int(u.get('to')));
    case 'links': return linksHere(pool, id);
    case 'log': return log(pool, { limit: int(u.get('limit')), before: int(u.get('before')) });
    case 'titles': return titles(pool, (u.get('ids') ?? '').split(',').filter((x) => ROW_ID.test(x)).slice(0, 200));
    case 'proposals': return proposals.list(pool, { state: u.get('state') ?? undefined, person: u.get('person') ?? undefined, touches: u.get('touches') ?? undefined });
    case 'proposal': return proposals.get(pool, int(id ?? null));
    default: throw new MosaicError(404, 'no such path');
  }
}

async function postApi(parts: string[], b: Record<string, unknown>, me: Me, ip: string): Promise<unknown> {
  const [what, id, action] = parts;
  switch (what) {
    case 'signup': {
      if (!signupAllowed(ip)) throw new MosaicError(429, 'too many new accounts from here; try again in an hour');
      const a = await signup(pool, b);
      const t = await newSession(pool, a.id);
      setSession(me, [...me.tokens, t], a.id);
      return { current: a, accounts: [...me.accounts, a] };
    }
    case 'signin': {
      const a = await signin(pool, b.username, b.password);
      const already = me.accounts.find((x) => x.id === a.id);
      if (already) { setSession(me, me.tokens, a.id); return { current: a, accounts: me.accounts }; }
      const t = await newSession(pool, a.id);
      setSession(me, [...me.tokens, t], a.id);
      return { current: a, accounts: [...me.accounts, a] };
    }
    case 'switch': {
      const a = me.accounts.find((x) => x.id === b.account);
      if (!a) throw bad('this browser is not signed in to that account');
      setSession(me, me.tokens, a.id);
      return { current: a, accounts: me.accounts };
    }
    case 'signout': {
      if (!me.current) return publicMe(me);
      const i = me.accounts.findIndex((x) => x.id === me.current!.id);
      await endSession(pool, me.tokens[i]!);
      const tokens = me.tokens.filter((_, j) => j !== i);
      const accounts = me.accounts.filter((_, j) => j !== i);
      setSession(me, tokens, accounts[0]?.id ?? null);
      return { current: accounts[0] ?? null, accounts };
    }
    case 'proposals': return proposals.open(pool, actor(me), { message: b.message, changes: b.changes, parent: b.parent ?? undefined });
    case 'proposal': {
      const num = int(id ?? null);
      switch (action) {
        case 'merge': return proposals.merge(pool, actor(me), num);
        case 'accept': return proposals.accept(pool, actor(me), num);
        case 'reject': return proposals.reject(pool, actor(me), num, b.reason);
        case 'withdraw': return proposals.withdraw(pool, actor(me), num);
        case 'comment': return proposals.comment(pool, actor(me), num, { body: b.body, change: b.change, column: b.column });
      }
    }
  }
  throw new MosaicError(404, 'no such path');
}

function send(res: ServerResponse, status: number, type: string, payload: string | Buffer, extra: string[] = []) {
  const h: Record<string, string | string[]> = { 'content-type': type, 'cache-control': 'no-store' };
  if (extra.length) h['set-cookie'] = extra;
  res.writeHead(status, h);
  res.end(payload);
}

async function handle(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? '/', 'http://local');
  if (url.pathname.startsWith('/api/')) {
    const parts = url.pathname.slice(5).split('/').filter(Boolean);
    let me: Me = { tokens: [], accounts: [], current: null, cookies: [] };
    try {
      me = await whoIs(req);
      let out: unknown;
      if (req.method === 'GET' || req.method === 'HEAD') out = await getApi(parts, url.searchParams, me);
      else if (req.method === 'POST') {
        // Only this page may change things: a browser always says where a request came from.
        const origin = req.headers.origin;
        if (origin && new URL(origin).host !== req.headers.host) throw new MosaicError(403, 'requests come from this page only');
        if (!(req.headers['content-type'] ?? '').startsWith('application/json')) throw bad('send JSON');
        const ip = String(req.headers['x-forwarded-for'] ?? req.socket.remoteAddress ?? '').split(',')[0]!.trim();
        out = await postApi(parts, await body(req), me, ip);
      } else throw new MosaicError(405, 'GET or POST');
      return send(res, 200, 'application/json', JSON.stringify(out), me.cookies);
    } catch (e) {
      if (e instanceof MosaicError) return send(res, e.status, 'application/json', JSON.stringify({ error: e.message, detail: e.detail }), me.cookies);
      console.error(e);
      return send(res, 500, 'application/json', JSON.stringify({ error: 'something went wrong' }));
    }
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'text/plain', 'GET only');
  const f = files.get(url.pathname === '/' ? '/index.html' : url.pathname) ?? (url.pathname.includes('.') ? undefined : files.get('/index.html'));
  if (!f) return send(res, 404, 'text/plain', 'not found');
  send(res, 200, f.type, f.body);
}

const port = Number(process.env.PORT ?? 8080);
createServer((req, res) => { handle(req, res).catch(() => send(res, 500, 'text/plain', 'error')); })
  .listen(port, () => console.log(`mosaic preview on :${port}, build ${build}`));
