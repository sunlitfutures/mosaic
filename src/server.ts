// The preview's server: a small web API over the canon and its edit proposals, and the page itself (web/, built into web/dist).
// Reading needs no account, and anyone can make one. Proposing, suggesting, commenting, accepting, merging and
// rejecting need an account that is vouched for (README.md, "Vouching"); a browser can be signed in to several
// accounts and switch between them. Run:
//   DATABASE_URL=postgres://... node src/server.ts  (PORT, default 8080; PUBLIC_URL, the address people reach it at,
//   when the Host and X-Forwarded-Proto headers don't say it; RESEND_API_KEY and MOSAIC_MAIL_FROM, src/mail.ts;
//   MOSAIC_S3_BUCKET or MOSAIC_FILES_DIR, where file bytes go: src/store.ts)
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import pg from 'pg';
import { accountById, emailVerified, endSession, isVouched, keyAccount, listKeys, mustBeVouched, newKey, newSession, person, photoOf, profile, revokeKey, revokeVouches, sessions, signin, signup, updateProfile, vouch, type Account } from './accounts.ts';
import { decideLogin, loginRequest, pollLogin, startLogin } from './cli-login.ts';
import { accountByEmail, addressWait, checkCode, sendCode, type Purpose } from './email-codes.ts';
import { mailerFromEnv } from './mail.ts';
import { MosaicError, bad } from './errors.ts';
import { logEvent, readerId, type Event } from './events.ts';
import { disposition, info as fileInfo, MAX_FILE, SHA256, upload } from './files.ts';
import { ROW_ID } from './ids.ts';
import * as proposals from './proposals.ts';
import { commit, diff, history, linksHere, log, row, rows, search, tables, titles } from './read.ts';
import { storeFromEnv } from './store.ts';
import * as redact from './redact.ts';
import { feed, type FeedEvent } from './feed.ts';
import { verifyChain } from './verify.ts';
import * as stamps from './stamps.ts';
import * as personStamps from './person-stamps.ts';
import { exportAll } from './export.ts';
import * as agentlog from './agentlog.ts';

// The page is the React app in web/, built into web/dist (cd web && npm run build). Every file in it is served.
const pub = new URL('../web/dist/', import.meta.url);
const TYPES: Record<string, string> = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', svg: 'image/svg+xml', woff2: 'font/woff2', png: 'image/png', ico: 'image/x-icon' };
const files = new Map<string, { body: Buffer; type: string }>();
for (const f of existsSync(pub) ? readdirSync(pub) : []) {
  const ext = f.split('.').pop() ?? '';
  if (TYPES[ext]) files.set(`/${f}`, { body: readFileSync(new URL(f, pub)), type: TYPES[ext]! });
}
// The page reloads itself when this changes, so a new version shows without a refresh.
const build = createHash('sha256').update([...files.values()].map((f) => f.body.toString('base64')).join()).digest('hex').slice(0, 12);
// The command line, one file, and the script that installs it (README.md, "Command line").
const cliFile = readFileSync(new URL('../cli/mosaic.mjs', import.meta.url));
const installSh = readFileSync(new URL('../cli/install.sh', import.meta.url), 'utf8');
const CLI_VERSION = /^const VERSION = '([^']+)';$/m.exec(cliFile.toString('utf8'))?.[1] ?? '0.0.0';
const DEFAULT_URL = 'https://mosaic.sunlitfutures.com';

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 8 });
const mailer = mailerFromEnv();
const store = storeFromEnv();
const int = (v: string | null) => (v === null || v === '' ? undefined : Number.isInteger(Number(v)) ? Number(v) : NaN);

// ---- who is asking -----------------------------------------------------------------------------------------

type Me = { tokens: string[]; accounts: Account[]; current: Account | null; cookies: string[]; key?: { id: string; label: string } };

function cookies(req: IncomingMessage): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

async function whoIs(req: IncomingMessage): Promise<Me> {
  // A program or an agent: a key in the Authorization header acts as its account, and nothing else counts.
  const auth = req.headers.authorization;
  if (typeof auth === 'string' && /^Bearer\s/i.test(auth)) {
    const k = await keyAccount(pool, auth.replace(/^Bearer\s+/i, '').trim());
    if (!k) throw new MosaicError(401, 'that key is wrong or was revoked');
    return { tokens: [], accounts: [k.account], current: k.account, cookies: [], key: k.key };
  }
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

/** Whoever writes to proposals: signed in or with a key, and vouched for. */
async function writer(me: Me): Promise<proposals.Actor> {
  const a = actor(me);
  await mustBeVouched(pool, a.person);
  return a;
}

/** Who is signed in here, whether the current account is vouched for, and whether its email is verified (null: none). */
const meOut = async (current: Account | null, accounts: Account[]) => ({
  current, accounts, vouched: current ? await isVouched(pool, current.id) : false, email_verified: current ? await emailVerified(pool, current.id) : null,
});

// New accounts from one address: a few an hour, so the preview can't be flooded. Only accounts actually made count,
// so a typo or a taken username never uses up a turn; tries of any kind have a looser limit of their own.
const signups = new Map<string, number[]>();
const signupTries = new Map<string, number[]>();
// Wrong passwords: a few an hour from one address and against one username, so a password can't be guessed.
const signinMisses = new Map<string, number[]>();
// Command line sign-ins started from one address: plenty for anyone, too few to fill the table.
const cliStarts = new Map<string, number[]>();
// Emailed codes asked for from one address: one a minute and 10 an hour, like each account (src/email-codes.ts).
const codeSends = new Map<string, number[]>();
function recent(m: Map<string, number[]>, ip: string): number[] {
  const now = Date.now();
  const r = (m.get(ip) ?? []).filter((t) => now - t < 3_600_000);
  m.set(ip, r);
  return r;
}

/** Email a code, within this address's limits as well as the account's. */
async function emailCode(ip: string, account: string | null, purpose: Purpose) {
  const r = recent(codeSends, ip);
  const wait = addressWait(r);
  if (wait) throw new MosaicError(429, wait);
  // No account with that email: nothing is sent, but it counts the same, and the answer looks the same.
  const out = account ? await sendCode(pool, mailer.mail, account, purpose) : null;
  r.push(Date.now());
  return out;
}

/** Sign a browser in to an account, keeping the others it is signed in to. */
async function signInAs(me: Me, a: Account) {
  const already = me.accounts.find((x) => x.id === a.id);
  if (already) { setSession(me, me.tokens, a.id); return meOut(a, me.accounts); }
  const t = await newSession(pool, a.id);
  setSession(me, [...me.tokens, t], a.id);
  return meOut(a, [...me.accounts, a]);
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

/** Whether this database holds real data or the preview's example data (sql/06-keys.sql). */
let mode: { value: string; at: number } | null = null;
async function settings() {
  if (!mode || Date.now() - mode.at > 30_000) {
    const r = await pool.query<{ value: string }>("SELECT value FROM acct.settings WHERE name = 'mode'").catch(() => ({ rows: [] as { value: string }[] }));
    mode = { value: r.rows[0]?.value ?? 'preview', at: Date.now() };
  }
  return { mode: mode.value };
}

async function getApi(parts: string[], u: URLSearchParams, me: Me): Promise<unknown> {
  const [what, id] = parts;
  switch (what) {
    case 'head': {
      const r = await pool.query<{ seq: string; hash: string }>('SELECT seq, hash FROM ds.commits ORDER BY seq DESC LIMIT 1');
      const pr = await pool.query<{ n: string | null; c: string | null; o: string | null; r: string | null }>(
        `SELECT (SELECT max(num) FROM ds.proposals) AS n, (SELECT max(id) FROM ds.comments) AS c, (SELECT count(*) FROM ds.outcomes) AS o, (SELECT max(id) FROM arb.redactions) AS r`);
      const x = pr.rows[0]!;
      return { build, seq: Number(r.rows[0]?.seq ?? 0), hash: r.rows[0]?.hash ?? null, activity: `${x.n ?? 0}.${x.c ?? 0}.${x.o ?? 0}.${x.r ?? 0}`, mode: (await settings()).mode };
    }
    case 'me': return { ...(await meOut(me.current, me.accounts)), key: me.key ? { label: me.key.label } : undefined };
    case 'person': return person(pool, String(id ?? ''));
    case 'keys': return listKeys(pool, actor(me).person);
    case 'account': return profile(pool, actor(me).person);
    case 'settings': return settings();
    case 'tables': return tables(pool, { removed: u.get('removed') === '1' });
    case 'rows': return rows(pool, u.get('table') ?? '', { q: u.get('q') ?? undefined, limit: int(u.get('limit')), offset: int(u.get('offset')), where: u.getAll('where'), sort: u.get('sort') ?? undefined });
    case 'row': return row(pool, id, int(u.get('version')));
    case 'history': return history(pool, id);
    case 'diff': return diff(pool, id, int(u.get('from')), int(u.get('to')));
    case 'links': return linksHere(pool, id);
    case 'log': return log(pool, { limit: int(u.get('limit')), before: int(u.get('before')) });
    case 'commit': return commit(pool, int(id ?? null));
    case 'search': return search(pool, u.get('q') ?? '', { limit: int(u.get('limit')), table: u.get('table') || undefined });
    case 'cli': {
      // The command line asks this at most once a day, to say when a newer one is out (mosaic update).
      if (id === 'version') return { version: CLI_VERSION, url: '/cli/mosaic.mjs' };
      actor(me);
      return loginRequest(pool, id);
    }
    case 'files': return fileInfo(pool, (u.get('ids') ?? '').split(','));
    case 'titles': return titles(pool, (u.get('ids') ?? '').split(',').filter((x) => ROW_ID.test(x)).slice(0, 200));
    case 'proposals': return proposals.list(pool, { state: u.get('state') ?? undefined, person: u.get('person') ?? undefined, by: u.get('by') || undefined, touches: u.get('touches') ?? undefined, table: u.get('table') || undefined, limit: int(u.get('limit')) });
    case 'proposal': return proposals.get(pool, int(id ?? null), { rev: int(u.get('rev')) });
    // Arbitration (docs/arbitration.md): its queue and every flag are the admin account's; anyone else sees their own
    // flags (mine=1). Redactions, the feed and the chain's check are for anyone.
    case 'queue': {
      const a = actor(me);
      if (!a.admin) throw new MosaicError(403, 'the queue is the admin account’s; mosaic proposals --state open lists open proposals');
      return { at: new Date().toISOString(), proposals: await proposals.queue(pool), flags: await redact.flags(pool, a, { state: 'open' }) };
    }
    case 'flags': return redact.flags(pool, me.current ? actor(me) : null, { state: u.get('state') ?? undefined, mine: ['1', 'true'].includes(u.get('mine') ?? ''), limit: int(u.get('limit')) });
    case 'redactions': return redact.redactions(pool, { limit: int(u.get('limit')), thing: u.get('thing') || undefined });
    case 'feed': return feed(pool, { after: int(u.get('after')), limit: int(u.get('limit')), admin: Boolean(me.current?.admin) });
    case 'verify': {
      const chain = await verifyChain(pool);
      const st = await stamps.verifyStamps(pool);
      const ps = await personStamps.verifyPersonStamps(pool);
      return { ...chain, ok: chain.ok && st.ok && ps.ok, problems: [...chain.problems, ...st.problems, ...ps.problems],
        stamps: { stamped: st.stamped, backfilled: st.backfilled, unstamped: st.unstamped, people: { checked: ps.checked, problems: ps.problems } } };
    }
    // Stamps (src/stamps.ts): Mosaic's public keys, and everything needed to check the record offline.
    case 'stamps': {
      if (id === 'key') return stamps.keys(pool);
      // Person stamps (src/person-stamps.ts): anyone reads an account's public stamp keys.
      if (id === 'keys' && parts.length === 2) return personStamps.listKeys(pool, u.get('person'));
      throw new MosaicError(404, 'no such path');
    }
    case 'export': return exportAll(pool);
    // Arbitration's log (src/agentlog.ts): anyone reads it; nothing here answers or steers the agent.
    case 'arbitration': {
      if (id === 'log') return agentlog.read(pool, { before: int(u.get('before')), after: int(u.get('after')), limit: int(u.get('limit')), item: u.get('item') || undefined, run: u.get('run') || undefined, day: u.get('day') || undefined, tz: u.get('tz') || undefined });
      if (id === 'items') return agentlog.logItems(pool, int(u.get('limit')) ?? 100);
      if (id === 'days') return agentlog.logDays(pool, { tz: u.get('tz') || undefined });
      throw new MosaicError(404, 'no such path');
    }
    default: throw new MosaicError(404, 'no such path');
  }
}

async function postApi(parts: string[], b: Record<string, unknown>, me: Me, ip: string, origin: string): Promise<unknown> {
  const [what, id, action] = parts;
  // A key acts only within its account: it can't sign in or out, switch, or make and revoke keys.
  if (me.key && ['signup', 'signin', 'switch', 'signout', 'keys', 'account', 'email'].includes(what ?? '')) throw new MosaicError(403, 'a key can propose, suggest, comment and the like, but not manage accounts or keys; do that signed in on the site');
  if (me.key && what === 'vouch') throw new MosaicError(403, 'a key can’t vouch for anyone; vouch signed in on the site');
  switch (what) {
    case 'account': {
      // A new email gets a code at once; the change is saved even when the code can't go out yet (they can resend).
      const a = actor(me);
      const was = (await profile(pool, a.person)).email_new;
      const pr = await updateProfile(pool, a.person, b);
      if (!pr.email_new || pr.email_new === was) return pr;
      try { await emailCode(ip, a.person, 'verify'); return { ...pr, code_sent: true }; }
      catch (e) { if (e instanceof MosaicError) return { ...pr, code_sent: false, code_error: e.message }; throw e; }
    }
    case 'email': {
      // Verifying your email: ask for a code (again), then send it back. Signed in on the site, never with a key.
      const a = actor(me);
      if (id === 'send' && !action) return { ...(await emailCode(ip, a.person, 'verify'))! };
      if (id === 'verify' && !action) { await checkCode(pool, a.person, 'verify', b.code); return { ...(await profile(pool, a.person)), ...(await meOut(me.current, me.accounts)) }; }
      break;
    }
    case 'keys': {
      const a = actor(me);
      if (id && action === 'revoke') return revokeKey(pool, a.person, id);
      if (!id) return newKey(pool, a.person, b.label);
      break;
    }
    case 'vouch': {
      if (!me.current) throw new MosaicError(401, 'sign in first');
      if (!id || !/^u_[0-9a-hjkmnp-tv-z]{10}$/.test(id)) throw new MosaicError(404, 'no such account');
      if (action === 'revoke') return revokeVouches(pool, me.current, id);
      if (!action) return vouch(pool, me.current, id);
      break;
    }
    case 'signup': {
      if (recent(signups, ip).length >= 5) throw new MosaicError(429, 'five new accounts from here in the last hour is the most for now; try again later');
      const tries = recent(signupTries, ip);
      if (tries.length >= 30) throw new MosaicError(429, 'too many tries from here; wait a little and try again');
      tries.push(Date.now());
      const a = await signup(pool, b, { profile: true });
      recent(signups, ip).push(Date.now());
      const t = await newSession(pool, a.id);
      setSession(me, [...me.tokens, t], a.id);
      // The code to verify the email. The account is made either way; a code that can't go out now can be resent.
      let code_sent = false;
      try { await emailCode(ip, a.id, 'verify'); code_sent = true; } catch (e) { if (!(e instanceof MosaicError)) console.error(e); }
      return { ...(await meOut(a, [...me.accounts, a])), code_sent };
    }
    case 'signin': {
      // By email: {email} sends a code to it (signin/code), then {email, code} signs in. Otherwise a username and password.
      if (id === 'code' && !action) {
        const email = String(b.email ?? '').trim().toLowerCase();
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || email.length > 254) throw bad('that doesn’t look like an email address');
        await emailCode(ip, await accountByEmail(pool, email), 'signin');
        return { to: email, expires_in: 900 };
      }
      if (id) break;
      const byCode = b.code !== undefined;
      const who = byCode ? `e:${String(b.email ?? '').trim().toLowerCase()}` : `u:${String(b.username ?? '').trim().toLowerCase()}`;
      if (recent(signinMisses, ip).length >= 20 || recent(signinMisses, who).length >= 10) throw new MosaicError(429, byCode ? 'too many wrong codes; wait an hour and try again' : 'too many wrong passwords; wait an hour and try again');
      let a: Account;
      try {
        if (byCode) {
          const aid = await accountByEmail(pool, String(b.email ?? '').trim());
          if (!aid) throw new MosaicError(410, 'no code is waiting for this; ask for a new one');
          await checkCode(pool, aid, 'signin', b.code);
          a = (await accountById(pool, aid))!;
        } else a = await signin(pool, b.username, b.password);
      } catch (e) {
        if (e instanceof MosaicError && (e.status === 401 || (byCode && e.status === 400 && /wrong/.test(e.message)))) { recent(signinMisses, ip).push(Date.now()); recent(signinMisses, who).push(Date.now()); }
        throw e;
      }
      return signInAs(me, a);
    }
    case 'switch': {
      const a = me.accounts.find((x) => x.id === b.account);
      if (!a) throw bad('this browser is not signed in to that account');
      setSession(me, me.tokens, a.id);
      return meOut(a, me.accounts);
    }
    case 'signout': {
      if (!me.current) return meOut(null, me.accounts);
      const i = me.accounts.findIndex((x) => x.id === me.current!.id);
      await endSession(pool, me.tokens[i]!);
      const tokens = me.tokens.filter((_, j) => j !== i);
      const accounts = me.accounts.filter((_, j) => j !== i);
      setSession(me, tokens, accounts[0]?.id ?? null);
      return meOut(accounts[0] ?? null, accounts);
    }
    case 'cli': {
      // Signing in the command line (src/cli-login.ts). Starting and polling need no account; approving needs the
      // person signed in on the site, never a key.
      if (id === 'start' && !action) {
        const r = recent(cliStarts, ip);
        if (r.length >= 30) throw new MosaicError(429, 'too many sign-ins started from here in the last hour; wait a little and try again');
        r.push(Date.now());
        const s = await startLogin(pool, b.client);
        return { ...s, link: `${origin}/#/cli/${s.code}` };
      }
      if (id === 'poll' && !action) return pollLogin(pool, b.poll_token);
      if (id === 'logout' && !action) {
        if (!me.key || !me.current) throw bad('send the key to forget as "Authorization: Bearer mk_..."');
        await revokeKey(pool, me.current.id, me.key.id);
        return { revoked: me.key.label };
      }
      if (id && (action === 'approve' || action === 'deny')) {
        if (me.key) throw new MosaicError(403, 'a key can’t approve a sign-in; approve it signed in on the site');
        if (!me.current) throw new MosaicError(401, 'sign in first');
        return decideLogin(pool, me.current, id, action === 'approve');
      }
      break;
    }
    case 'proposals': return proposals.open(pool, await writer(me), { message: b.message, changes: b.changes, parent: b.parent ?? undefined, stamp: b.stamp });
    // Person stamps: register or revoke this account's own stamp keys, signed in or with its agent key.
    case 'stamps': {
      if (id !== 'keys') break;
      const a = actor(me);
      if (parts.length === 2) return personStamps.addKey(pool, a, { public_key: b.public_key, label: b.label, proof: b.proof });
      if (parts.length === 4 && parts[3] === 'revoke') return personStamps.revokeKey(pool, a, action);
      break;
    }
    case 'proposal': {
      const num = int(id ?? null);
      const a = await writer(me);
      switch (action) {
        case 'merge': return proposals.merge(pool, a, num, { message: b.message, stamp: b.stamp });
        case 'accept': return proposals.accept(pool, a, num);
        case 'reject': return proposals.reject(pool, a, num, b.reason);
        case 'withdraw': return proposals.withdraw(pool, a, num);
        case 'comment': return proposals.comment(pool, a, num, { body: b.body, change: b.change, column: b.column });
        case 'revise': return proposals.revise(pool, a, num, { message: b.message, changes: b.changes, stamp: b.stamp });
        case 'decline': return proposals.decline(pool, a, num, b.reason);
      }
      break;
    }
    // Flags: any vouched account flags; only the admin account dismisses one.
    case 'flags': {
      const a = await writer(me);
      if (!id) return redact.flag(pool, a, { thing: b.thing, kind: b.kind, target: b.target, reason: b.reason });
      if (action === 'dismiss') return redact.dismiss(pool, a, id, b.reason);
      break;
    }
    // Arbitration's log: its box appends each step, signed in as the Arbitration account (the admin account) only.
    case 'arbitration': {
      if (id === 'log' && !action) return agentlog.append(pool, actor(me), b);
      break;
    }
    // Redactions: the admin account only, to make one or undo one.
    case 'redactions': {
      const a = actor(me);
      if (!id) return redact.redact(pool, a, { thing: b.thing, kind: b.kind, target: b.target, reason: b.reason, columns: b.columns, flag: b.flag });
      if (id === 'undo' && !action) return redact.unredact(pool, a, { id: b.id, thing: b.thing, kind: b.kind, target: b.target, reason: b.reason });
      if (action === 'undo') return redact.unredact(pool, a, { id, reason: b.reason });
      break;
    }
  }
  throw new MosaicError(404, 'no such path');
}

// ---- the log of what happens (sql/04-events.sql) ------------------------------------------------------------

// The page polls these to stay current; they say nothing about what anyone read or did.
const QUIET = new Set(['stamps', 'export', 'head', 'me', 'titles', 'photo', 'account', 'cli', 'files', 'feed', 'queue', 'flags', 'verify', 'arbitration']);
const WRITES: Record<string, string> = { signup: 'signup', signin: 'signin', switch: 'switch', signout: 'signout', proposals: 'propose', account: 'account_update', vouch: 'vouch' };
// Emailed codes: each one sent, and each try, right or wrong. Never the code, and never the email.
const CODE_KINDS: Record<string, string> = { 'email/send': 'code_send', 'email/verify': 'email_verify', 'signin/code': 'code_send' };

// Which app asked: its own name if it gives one (x-mosaic-client), else "browser", else the first word of its
// user agent (like curl/8.5.0). Never the whole user agent, which could tell people apart.
function clientOf(req: IncomingMessage, me?: Me): string | null {
  const own = req.headers['x-mosaic-client'];
  if (typeof own === 'string' && own.trim()) return own.trim().slice(0, 100);
  if (me?.key) return `key: ${me.key.label}`.slice(0, 100);
  const ua = req.headers['user-agent'] ?? '';
  if (/Mozilla\//.test(ua)) return 'browser';
  return ua.split(/\s/)[0]?.slice(0, 60) || null;
}

function eventOf(req: IncomingMessage, parts: string[], q: URLSearchParams, me: Me, ip: string, b: Record<string, unknown>, out: unknown, status: number, ms: number, err?: MosaicError): Event | null {
  const [what, id, action] = parts;
  if (!what) return null;
  const o = (out ?? {}) as Record<string, any>;
  const base = { client: clientOf(req, me), path: `/api/${parts.join('/')}${q.size ? `?${q}` : ''}`, status, ms, ...(err ? { detail: { error: err.message } } : {}) };
  // Reads carry a reader id that changes daily, never an account; the IP and user agent only feed the hash.
  const reader = readerId(me.tokens[0] ?? `${ip} ${req.headers['user-agent'] ?? ''}`);
  if (req.method === 'GET' || req.method === 'HEAD') {
    if (QUIET.has(what)) return null;
    const one = id && ROW_ID.test(id) ? [id] : undefined;
    const ids = (what === 'rows' || what === 'search') && Array.isArray(o.rows) ? o.rows.map((r: { id: string }) => r.id).filter((x: unknown) => typeof x === 'string') : one;
    return { kind: `read_${what}`.slice(0, 40).replace(/[^a-z_]/g, '_'), reader, target: id ?? q.get('table') ?? null, ids, ...base };
  }
  // Arbitration's log is its own record of each step; the event log keeps only refused writes to it.
  if (what === 'arbitration' && !err) return null;
  // The command line's sign-in: polls that find it still waiting are not kept, and the key itself never is.
  if (what === 'cli') {
    if (id === 'poll' && o.state === 'pending') return null;
    const kind = id === 'start' ? 'cli_start' : id === 'poll' ? 'cli_poll' : id === 'logout' ? 'cli_logout' : action === 'approve' ? 'cli_approve' : action === 'deny' ? 'cli_deny' : 'unknown';
    const account = id === 'poll' ? (o.account?.id ?? null) : id === 'start' ? null : (me.current?.id ?? null);
    const target = id === 'start' ? (o.code ?? null) : action ? (id ?? null) : null;
    const detail = err ? { error: err.message } : id === 'poll' ? { state: o.state, key: o.key_id } : undefined;
    return { kind, account, reader: account ? null : reader, target, ...base, detail };
  }
  // An upload: which file, its name, type and size, and whether those bytes were there already.
  if (what === 'files') {
    const account = me.current?.id ?? null;
    return { kind: 'upload', account, reader: account ? null : reader, target: o.sha256 ?? null, ...base,
      detail: err ? { error: err.message } : { name: o.name, type: o.type, size: o.size, existed: o.existed } };
  }
  // Writes name the account that made them, or for a refused sign-in or sign-up, only the reader id.
  if (CODE_KINDS[`${what}/${id}`] && !action) {
    // Asking for a sign-in code names no account: nobody is signed in, and the answer is the same for any email.
    const account = what === 'email' ? (me.current?.id ?? null) : null;
    return { kind: CODE_KINDS[`${what}/${id}`]!, account, reader: account ? null : reader, target: null, ...base, detail: err ? { error: err.message } : { purpose: what === 'email' ? 'verify' : 'signin' } };
  }
  const account = (what === 'signup' || what === 'signin') ? (o.current?.id ?? null) : (me.current?.id ?? null);
  const kind = what === 'proposal' ? (action ?? 'proposal').replace(/[^a-z_]/g, '_') : what === 'keys' ? (action === 'revoke' ? 'key_revoke' : 'key_make')
    : what === 'vouch' ? (action === 'revoke' ? 'vouch_revoke' : 'vouch')
    : what === 'flags' ? (action === 'dismiss' ? 'flag_dismiss' : 'flag') : what === 'redactions' ? (id === 'undo' || action === 'undo' ? 'unredact' : 'redact') : WRITES[what] ?? 'unknown';
  const target = what === 'proposal' || what === 'vouch' ? (id ?? null) : what === 'proposals' ? (o.num != null ? String(o.num) : null) : what === 'switch' ? account
    : what === 'flags' || what === 'redactions' ? (o.thing ?? null) : null;
  const extra: Record<string, unknown> = {};
  if (what === 'proposals' && o.checks) extra.checks_ok = o.checks.ok;
  if (what === 'proposals' && o.num != null && b.parent != null) extra.parent = Number(b.parent);
  if (action === 'comment' && o.id) { extra.comment = o.id; extra.rev = o.rev; }
  // A flag's or redaction's number and what it names; never its reason, which can quote what it hides.
  if (what === 'flags' && !err) { extra.flag = o.id; extra.thing = o.thing; }
  if (what === 'redactions' && !err) { extra.redaction = o.id; extra.thing = o.thing; }
  if (action === 'merge' && o.commit) { extra.commit = o.commit.seq; }
  if (action === 'accept' && o.into) { extra.into = o.into; extra.rev = o.rev; }
  if (action === 'revise' && o.rev) { extra.rev = o.rev; extra.checks_ok = o.checks?.ok; }
  if (what === 'vouch' && !err) { extra.vouched = o.vouched; if (o.revoked) extra.revoked = o.revoked; }
  if (what === 'signin' && !err) extra.by = b.code !== undefined ? 'code' : 'password';
  if (typeof o.code_sent === 'boolean') extra.code_sent = o.code_sent;
  const ids = action === 'merge' && o.commit ? o.commit.records.map((r: { id: string }) => r.id) : undefined;
  return { kind, account, reader: account ? null : reader, target, ids, ...base, detail: err ? { error: err.message } : Object.keys(extra).length ? extra : undefined };
}

function record(e: Event | null) {
  if (e) logEvent(pool, e).catch((x) => console.error('event log:', x instanceof Error ? x.message : x));
}

/** Where people reach this server: PUBLIC_URL if set, else what the request says, if it is a plain address. */
function originOf(req: IncomingMessage): string {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.replace(/\/+$/, '');
  const proto = String(req.headers['x-forwarded-proto'] ?? '').split(',').pop()?.trim() || 'http';
  const host = String(req.headers.host ?? '');
  return /^https?$/.test(proto) && /^[A-Za-z0-9.-]+(:\d{1,5})?$/.test(host) ? `${proto}://${host}` : DEFAULT_URL;
}

function send(res: ServerResponse, status: number, type: string, payload: string | Buffer, extra: string[] = []) {
  const h: Record<string, string | string[]> = { 'content-type': type, 'cache-control': 'no-store' };
  if (extra.length) h['set-cookie'] = extra;
  res.writeHead(status, h);
  res.end(payload);
}

// ---- files (src/files.ts) -------------------------------------------------------------------------------------

// Uploads by one account in the last hour: enough for real work, too few to fill the bucket.
const uploads = new Map<string, { t: number; size: number }[]>();
const MAX_UPLOADS = 100, MAX_UPLOAD_BYTES = 500 * 1024 * 1024;

/** POST /api/files?name=report.pdf with the bytes as the body: a vouched account, signed in or with a key. */
async function uploadFile(req: IncomingMessage, res: ServerResponse, q: URLSearchParams, me: Me) {
  const a = await writer(me);
  if (!(req.headers['content-type'] ?? '').startsWith('application/octet-stream')) {
    throw bad('send the file itself as the body, with content-type application/octet-stream, and its name as ?name=report.pdf');
  }
  const tooBig = () => { res.setHeader('connection', 'close'); return new MosaicError(413, 'a file is at most 25 MB'); };
  if (Number(req.headers['content-length'] ?? 0) > MAX_FILE) throw tooBig();
  const now = Date.now();
  const mine = (uploads.get(a.person) ?? []).filter((x) => now - x.t < 3_600_000);
  uploads.set(a.person, mine);
  if (mine.length >= MAX_UPLOADS || mine.reduce((n, x) => n + x.size, 0) >= MAX_UPLOAD_BYTES) {
    throw new MosaicError(429, `${MAX_UPLOADS} files or 500 MB an hour is the most for now; try again later`);
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const ch of req) {
    size += (ch as Buffer).length;
    if (size > MAX_FILE) throw tooBig();
    chunks.push(ch as Buffer);
  }
  mine.push({ t: now, size });
  return upload(pool, store, { id: a.person, name: a.name }, q.get('name'), Buffer.concat(chunks));
}

/**
 * GET /api/files/<sha256>: the bytes, for anyone. The type is the one Mosaic found in the bytes, never what the
 * uploader said; images and PDFs open in the browser and everything else downloads; nothing is sniffed again.
 */
async function sendFile(req: IncomingMessage, res: ServerResponse, sha: string) {
  const started = Date.now();
  const c = cookies(req);
  const ip = (String(req.headers['x-forwarded-for'] ?? '').split(',').map((x) => x.trim()).filter(Boolean).pop() ?? req.socket.remoteAddress ?? '').trim();
  const done = (status: number) => record({ kind: 'read_file', reader: readerId(c.mosaic_s?.split('.')[0] || `${ip} ${req.headers['user-agent'] ?? ''}`),
    client: clientOf(req), path: `/api/files/${sha}`.slice(0, 300), target: sha.slice(0, 100), status, ms: Date.now() - started });
  const f = SHA256.test(sha) ? (await fileInfo(pool, [sha]))[sha] : undefined;
  if (!f) { send(res, 404, 'application/json', JSON.stringify({ error: 'no such file' })); return done(404); }
  // A redacted file's bytes are never sent: 451, with the note in their place (src/redact.ts).
  if (f.redacted) { send(res, 451, 'application/json', JSON.stringify({ error: f.redacted.note, redacted: f.redacted })); return done(451); }
  const h: Record<string, string> = {
    'content-type': f.type.startsWith('text/') || f.type === 'application/json' ? `${f.type}; charset=utf-8` : f.type,
    'content-length': String(f.size), 'content-disposition': disposition(f.type, f.name),
    // The bytes never change, but a redaction can stop them being sent, so a copy is kept an hour at most.
    'x-content-type-options': 'nosniff', 'cache-control': 'public, max-age=3600', etag: `"${f.sha256}"`,
  };
  // Nothing a file holds may run here. A PDF is left to the browser's own viewer, which a sandbox would block.
  if (f.type !== 'application/pdf') h['content-security-policy'] = "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox";
  if (req.headers['if-none-match'] === h.etag) { res.writeHead(304, { etag: h.etag, 'cache-control': h['cache-control']! }); res.end(); return done(304); }
  if (req.method === 'HEAD') { res.writeHead(200, h); res.end(); return done(200); }
  const body = await store.get(f.sha256);
  if (!body) {
    console.error(`file ${f.sha256} is in ds.files but not in ${store.where}`);
    send(res, 502, 'application/json', JSON.stringify({ error: 'that file’s bytes can’t be read right now' }));
    return done(502);
  }
  res.writeHead(200, h);
  body.on('error', (e) => { console.error('file read:', e.message); res.destroy(); });
  body.pipe(res);
  done(200);
}

// ---- the live feed (src/feed.ts) ---------------------------------------------------------------------------------

// Open watches: each polls the event log once a second for what came after the last event it sent.
const watchers = new Set<ServerResponse>();
const MAX_WATCHERS = 100;

/**
 * GET /api/watch: the feed as server-sent events, one per write, each with its event id. It starts after ?after=<id>,
 * or the Last-Event-ID a reconnecting client sends, or else from now. A comment line every 20 seconds keeps proxies
 * from closing it. Anyone may watch; flag events go only to the admin account.
 */
async function watch(req: IncomingMessage, res: ServerResponse, q: URLSearchParams) {
  let me: Me;
  try { me = await whoIs(req); } catch (e) {
    if (e instanceof MosaicError) return send(res, e.status, 'application/json', JSON.stringify({ error: e.message }));
    throw e;
  }
  if (watchers.size >= MAX_WATCHERS) return send(res, 503, 'application/json', JSON.stringify({ error: 'too many open watches right now; poll GET /api/feed?after=<id> instead' }));
  const admin = Boolean(me.current?.admin);
  const given = q.get('after') ?? (typeof req.headers['last-event-id'] === 'string' ? req.headers['last-event-id'] : null);
  if (given !== null && !/^\d{1,15}$/.test(given)) return send(res, 400, 'application/json', JSON.stringify({ error: 'after is an event id, a whole number' }));
  let cursor = given !== null ? Number(given) : (await feed(pool, { limit: 1, admin })).last;
  res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
  res.write(`retry: 3000\n: watching after event ${cursor}\n\n`);
  let open = true, busy = false;
  const tick = async () => {
    if (busy || !open) return;
    busy = true;
    try {
      for (;;) {
        const f = await feed(pool, { after: cursor, limit: 500, admin });
        for (const e of f.events as FeedEvent[]) if (open) res.write(`id: ${e.id}\nevent: ${e.kind}\ndata: ${JSON.stringify(e)}\n\n`);
        cursor = f.last;
        if (f.events.length < 500) break;
      }
    } catch (e) { console.error('watch:', e instanceof Error ? e.message : e); }
    finally { busy = false; }
  };
  const poll = setInterval(() => void tick(), 1000);
  const ping = setInterval(() => { if (open) res.write(': ping\n\n'); }, 20_000);
  watchers.add(res);
  const stop = () => { open = false; clearInterval(poll); clearInterval(ping); watchers.delete(res); };
  req.on('close', stop);
  res.on('error', stop);
  void tick();
}

async function handle(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? '/', 'http://local');
  if (url.pathname.startsWith('/api/')) {
    const parts = url.pathname.slice(5).split('/').filter(Boolean);
    if (parts[0] === 'watch' && parts.length === 1 && req.method === 'GET') return watch(req, res, url.searchParams);
    // A profile photo: the picture itself, not JSON.
    if (parts[0] === 'photo' && parts.length === 2 && req.method === 'GET') {
      const ph = /^u_[0-9a-hjkmnp-tv-z]{10}$/.test(parts[1]!) ? await photoOf(pool, parts[1]!).catch(() => null) : null;
      if (!ph) return send(res, 404, 'text/plain', 'no photo');
      res.writeHead(200, { 'content-type': ph.mime, 'cache-control': 'public, max-age=300', 'x-content-type-options': 'nosniff' });
      return void res.end(ph.bytes);
    }
    if (parts[0] === 'files' && parts.length === 2 && (req.method === 'GET' || req.method === 'HEAD')) return sendFile(req, res, parts[1]!);
    let me: Me = { tokens: [], accounts: [], current: null, cookies: [] };
    let b: Record<string, unknown> = {};
    const started = Date.now();
    // The proxy in front adds the address it saw last, so the last entry is the one a client can't make up.
    const ip = (String(req.headers['x-forwarded-for'] ?? '').split(',').map((x) => x.trim()).filter(Boolean).pop() ?? req.socket.remoteAddress ?? '').trim();
    try {
      me = await whoIs(req);
      let out: unknown;
      if (req.method === 'GET' || req.method === 'HEAD') out = await getApi(parts, url.searchParams, me);
      else if (req.method === 'POST') {
        // Only this page may change things: a browser always says where a request came from.
        const origin = req.headers.origin;
        if (origin && new URL(origin).host !== req.headers.host) throw new MosaicError(403, 'requests come from this page only');
        if (parts[0] === 'files' && parts.length === 1) out = await uploadFile(req, res, url.searchParams, me);
        else {
          if (!(req.headers['content-type'] ?? '').startsWith('application/json')) throw bad('send JSON');
          b = await body(req);
          out = await postApi(parts, b, me, ip, originOf(req));
        }
      } else throw new MosaicError(405, 'GET or POST');
      send(res, 200, 'application/json', JSON.stringify(out), me.cookies);
      return record(eventOf(req, parts, url.searchParams, me, ip, b, out, 200, Date.now() - started));
    } catch (e) {
      if (e instanceof MosaicError) {
        send(res, e.status, 'application/json', JSON.stringify({ error: e.message, detail: e.detail }), me.cookies);
        return record(eventOf(req, parts, url.searchParams, me, ip, b, null, e.status, Date.now() - started, e));
      }
      console.error(e);
      send(res, 500, 'application/json', JSON.stringify({ error: 'something went wrong' }));
      return record(eventOf(req, parts, url.searchParams, me, ip, b, null, 500, Date.now() - started, new MosaicError(500, 'something went wrong')));
    }
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'text/plain', 'GET only');
  if (url.pathname === '/cli/mosaic.mjs') return send(res, 200, 'text/javascript; charset=utf-8', cliFile);
  if (url.pathname === '/install') return send(res, 200, 'text/plain; charset=utf-8', installSh.replaceAll('__ORIGIN__', originOf(req)));
  const f = files.get(url.pathname === '/' ? '/index.html' : url.pathname) ?? (url.pathname.includes('.') ? undefined : files.get('/index.html'));
  if (!f) return files.size || url.pathname.includes('.') ? send(res, 404, 'text/plain', 'not found') : send(res, 503, 'text/plain', 'The page is not built: run npm run web');
  // Vite names each built file by its content, so those keep for good; index.html always comes fresh.
  if (f.type.startsWith('text/html')) return send(res, 200, f.type, f.body);
  res.writeHead(200, { 'content-type': f.type, 'cache-control': 'public, max-age=31536000, immutable' });
  res.end(f.body);
}

// Stamps: this server's signing key, published if new, and a stamp on every commit made before it had one.
const stamping = stamps.signerFromEnv();
await stamps.useKey(pool, stamping.signer);
const backfilled = await stamps.backfill(pool);

const port = Number(process.env.PORT ?? 8080);
createServer((req, res) => { handle(req, res).catch(() => send(res, 500, 'text/plain', 'error')); })
  .listen(port, () => {
    console.log(`mosaic preview on :${port}, build ${build}, files in ${store.where}`);
    if (!files.size) console.log('the page is not built (web/dist is missing): run npm run web');
    console.log(mailer.note);
    console.log(`${stamping.note}${backfilled ? `; stamped ${backfilled} earlier commits` : ''}`);
  });
