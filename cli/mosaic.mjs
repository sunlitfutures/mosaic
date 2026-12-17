#!/usr/bin/env node
// mosaic: Mosaic from the command line (README.md, "Command line"). One file, Node 20 or newer, nothing to install
// beside it, so any person or agent can run it. `mosaic login` signs in through the site, like `gh auth login`, and
// keeps a key for this computer in config.json in $XDG_CONFIG_HOME/mosaic (by default .config/mosaic in the home folder).
// It uses the same web API the page uses.
import { createHash } from 'node:crypto';
import { chmodSync, createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { parseArgs } from 'node:util';

const VERSION = '0.1.0';
const DEFAULT_URL = 'https://mosaic.sunlitfutures.com';
const STATES = ['open', 'merged', 'accepted', 'rejected', 'withdrawn', 'declined', 'closed'];

class Fail extends Error {
  constructor(message, { status = 0, detail, code = 1, hint } = {}) { super(message); Object.assign(this, { status, detail, code, hint }); }
}
const usage = (message) => new Fail(message, { code: 2 });

// ---- settings ------------------------------------------------------------------------------------------------

const configFile = () => join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'mosaic', 'config.json');

function loadConfig() {
  try { const c = JSON.parse(readFileSync(configFile(), 'utf8')); return c && typeof c === 'object' ? c : {}; } catch { return {}; }
}

/** Write the settings so only this user can read them: the key in them acts as their account. */
function saveConfig(c) {
  const f = configFile();
  mkdirSync(dirname(f), { recursive: true, mode: 0o700 });
  writeFileSync(`${f}.new`, `${JSON.stringify(c, null, 2)}\n`, { mode: 0o600 });
  chmodSync(`${f}.new`, 0o600);
  renameSync(`${f}.new`, f);
}

/** Which Mosaic, and the key for it. Keys are kept per address, so one is never sent to another server. */
function context(flags) {
  const config = loadConfig();
  const raw = flags.url || process.env.MOSAIC_URL || config.url || process.env.MOSAIC_DEFAULT_URL || DEFAULT_URL;
  if (!/^https?:\/\/[^\s/]+/.test(raw)) throw usage(`"${raw}" is not a web address like ${DEFAULT_URL}`);
  const url = raw.replace(/\/+$/, '');
  const saved = config.logins?.[url];
  return { url, config, saved, key: process.env.MOSAIC_KEY || saved?.key || null, json: Boolean(flags.json) };
}

// ---- the API -------------------------------------------------------------------------------------------------

/** One API request. body is JSON to send; raw is bytes to send as they are (an upload). */
async function api(ctx, path, body, { key = ctx.key, raw } = {}) {
  const headers = { 'x-mosaic-client': `mosaic-cli/${VERSION}`, 'user-agent': `mosaic-cli/${VERSION}` };
  if (key) headers.authorization = `Bearer ${key}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (raw) headers['content-type'] = 'application/octet-stream';
  let r;
  try { r = await fetch(`${ctx.url}/api/${path}`, raw ? { method: 'POST', headers, body: raw } : body === undefined ? { headers } : { method: 'POST', headers, body: JSON.stringify(body) }); }
  catch (e) { throw new Fail(`can't reach ${ctx.url}: ${e.cause?.code || e.cause?.message || e.message}`); }
  const text = await r.text();
  let out;
  try { out = JSON.parse(text); } catch { throw new Fail(`${ctx.url} answered ${r.status}, and not like Mosaic; check the address`, { status: r.status }); }
  if (!r.ok) {
    const msg = out.error || `Mosaic answered with an error (${r.status})`;
    let hint;
    if (r.status === 401 && key && /key is wrong or was revoked/.test(msg)) hint = process.env.MOSAIC_KEY ? 'Check MOSAIC_KEY.' : 'Run mosaic login.';
    if (r.status === 403 && /need a vouch/.test(msg) && ctx.saved?.account) hint = `Your page: ${ctx.url}/#/people/${ctx.saved.account.id}`;
    if (r.status === 403 && /verify your email/.test(msg)) hint = `Your account page: ${ctx.url}/#/account`;
    throw new Fail(msg, { status: r.status, detail: out.detail, hint });
  }
  return out;
}
const get = (ctx, path) => api(ctx, path);
const q = (params) => { const s = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '')).toString(); return s ? `?${s}` : ''; };
const needKey = (ctx) => { if (!ctx.key) throw new Fail(`not signed in to ${ctx.url}; run mosaic login`); };

// ---- printing ------------------------------------------------------------------------------------------------

const out = (s = '') => process.stdout.write(`${s}\n`);
const printJson = (v) => out(JSON.stringify(v, null, 2));
const when = (iso) => (iso ? `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC` : '');
const firstLine = (s) => (String(s ?? '').split('\n').find((l) => l.trim()) ?? '').trim();
const cut = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
/** A row's values in the order its table lists its columns. */
const inOrder = (fields, spec) => {
  const names = spec ? spec.fields.map((f) => f.name) : [];
  return Object.entries(fields).sort(([a], [b]) => (names.indexOf(a) + 1 || 1e9) - (names.indexOf(b) + 1 || 1e9));
};
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const pad = (rows) => {
  const w = [];
  for (const r of rows) r.forEach((c, i) => { w[i] = Math.max(w[i] ?? 0, String(c).length); });
  return rows.map((r) => r.map((c, i) => (i === r.length - 1 ? String(c) : String(c).padEnd(w[i]))).join('  ').trimEnd());
};
/** A value in words. A file's sha256 shows as its name and size when files (from fileNames) knows it. */
function value(v, files = {}) {
  if (v === null || v === undefined) return '(empty)';
  if (Array.isArray(v)) return v.length ? v.map((x) => value(x, files)).join(', ') : '(none)';
  if (typeof v === 'object') return JSON.stringify(v);
  if (typeof v === 'string' && files[v]) return `${files[v].name} (${bytesWords(files[v].size)}, ${v.slice(0, 12)})`;
  return String(v);
}
const SHA = /^[0-9a-f]{64}$/;
const MAX_FILE = 25 * 1024 * 1024;
const FILE_WORDS = { 'application/pdf': 'PDF', 'image/png': 'PNG image', 'image/jpeg': 'JPEG image', 'image/gif': 'GIF image', 'image/webp': 'WebP image', 'text/plain': 'text', 'text/csv': 'CSV', 'application/json': 'JSON',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'Word', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'Excel', 'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'PowerPoint' };
const ATTACH = 'Upload a file and set a file column to it: column=path, or n:column=path for change n. Repeat for more';
const bytesWords = (n) => (n < 1024 ? plural(n, 'byte') : n < 1024 * 1024 ? `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
/** What Mosaic knows of every file named anywhere in these values, by sha256. */
async function fileNames(ctx, values) {
  const shas = new Set();
  const walk = (v) => { if (typeof v === 'string' && SHA.test(v)) shas.add(v); else if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === 'object') Object.values(v).forEach(walk); };
  walk(values);
  const out = {};
  const all = [...shas];
  for (let i = 0; i < all.length; i += 200) Object.assign(out, await get(ctx, `files${q({ ids: all.slice(i, i + 200).join(',') })}`));
  return out;
}
function checksLine(c) {
  if (!c) return 'checks not run yet';
  return c.ok ? 'checks pass' : `checks fail (${plural(typeof c.problems === 'number' ? c.problems : c.problems.length, 'problem')})`;
}
function printChecks(c) {
  out(checksLine(c));
  if (c && !c.ok && Array.isArray(c.problems)) for (const p of c.problems) out(`  ${p.message}`);
}

// ---- reading input -------------------------------------------------------------------------------------------

function readInput(file) {
  try { return readFileSync(file === '-' ? 0 : file, 'utf8'); } catch (e) { throw new Fail(`can't read ${file}: ${e.code === 'ENOENT' ? 'no such file' : e.message}`); }
}

/** A changes file: a list of changes, or {"message", "changes"}. --message wins over the file's message. */
function changesFile(flags, { needMessage = true } = {}) {
  if (!flags.file) throw usage('give the changes with --file changes.json (or --file - to read them from stdin); mosaic propose --example shows one');
  let v;
  try { v = JSON.parse(readInput(flags.file)); } catch (e) { if (e instanceof Fail) throw e; throw new Fail(`${flags.file} is not JSON: ${e.message}`); }
  const changes = Array.isArray(v) ? v : v?.changes;
  if (!Array.isArray(changes)) throw new Fail(`${flags.file} needs a list of changes, or {"message": "...", "changes": [...]}`);
  const message = flags.message ?? (Array.isArray(v) ? undefined : v.message);
  if (needMessage && (typeof message !== 'string' || !message.trim())) throw usage('say what this changes and why, and where it comes from, with --message "..."');
  return { message, changes };
}

function num(v, what = 'proposal') {
  const n = /^#?\d+$/.test(String(v ?? '')) ? Number(String(v).replace('#', '')) : NaN;
  if (!Number.isSafeInteger(n) || n < 1) throw usage(v === undefined ? `name the ${what} by its number, like 12` : `"${v}" is not a ${what} number`);
  return n;
}
function count(v, flag) {
  if (v === undefined) return undefined;
  if (!/^\d+$/.test(v) || Number(v) < 1) throw usage(`--${flag} is a whole number from 1`);
  return Number(v);
}
const rowArg = (v) => {
  if (!v) throw usage('name the row by its id, ten characters like k3j9p2m7qx');
  if (!/^[0-9a-hjkmnp-tv-z]{10}$/.test(v)) throw usage(`"${v}" is not a row id; ids are ten characters like k3j9p2m7qx`);
  return v;
};

// ---- signing in ------------------------------------------------------------------------------------------------

const sleep = (s) => new Promise((r) => setTimeout(r, s * 1000));

async function login(ctx, flags) {
  if (flags['with-key']) {
    const key = readInput('-').trim();
    if (!/^mk_[A-Za-z0-9_-]{20,100}$/.test(key)) throw new Fail('send a key (mk_...) on stdin, like: mosaic login --with-key < key.txt');
    const me = await api(ctx, 'me', undefined, { key });
    if (!me.current) throw new Fail('that key is wrong or was revoked');
    return signedIn(ctx, key, me, 'key');
  }
  const config = ctx.config;
  let p = config.pending?.[ctx.url];
  if (!p || Date.parse(p.expires_at) - Date.now() < 15_000) {
    const s = await api(ctx, 'cli/start', { client: flags.name || hostname() }, { key: null });
    p = { code: s.code, link: s.link, poll_token: s.poll_token, interval: s.interval, expires_at: new Date(Date.now() + s.expires_in * 1000).toISOString() };
    config.pending = { ...config.pending, [ctx.url]: p };
    saveConfig(config);
  }
  const mins = Math.max(1, Math.round((Date.parse(p.expires_at) - Date.now()) / 60_000));
  if (ctx.json) out(JSON.stringify({ state: 'waiting', link: p.link, code: p.code, expires_at: p.expires_at }));
  else {
    out('Open this link, sign in to Mosaic, and approve the code:');
    out();
    out(`  ${p.link}`);
    out();
    out(`Code: ${p.code} (expires in ${plural(mins, 'minute')})`);
  }
  if (flags['no-wait']) {
    if (!ctx.json) out('Then run mosaic login again to finish.');
    return;
  }
  if (!ctx.json) out('Waiting for approval...');
  const forget = () => { delete config.pending[ctx.url]; saveConfig(config); };
  for (;;) {
    let r;
    try { r = await api(ctx, 'cli/poll', { poll_token: p.poll_token }, { key: null }); }
    catch (e) {
      if (e.status === 404) { forget(); throw new Fail('that sign-in is gone; run mosaic login again'); }
      if (e.status && e.status < 500 && e.status !== 429) throw e;
      r = { state: 'pending' }; // a blip: keep waiting
    }
    if (r.state === 'approved') {
      forget();
      const me = await api(ctx, 'me', undefined, { key: r.key });
      return signedIn(ctx, r.key, me, 'login');
    }
    if (r.state === 'denied') { forget(); throw new Fail('the sign-in was denied on the site'); }
    if (r.state === 'expired' || r.state === 'used') { forget(); throw new Fail(`that code ${r.state === 'used' ? 'was already used' : 'expired'}; run mosaic login again`); }
    if (Date.parse(p.expires_at) < Date.now()) { forget(); throw new Fail('that code expired; run mosaic login again'); }
    await sleep(p.interval || 3);
  }
}

async function signedIn(ctx, key, me, from) {
  const config = loadConfig();
  const old = config.logins?.[ctx.url];
  config.logins = { ...config.logins, [ctx.url]: { key, account: me.current, from, at: new Date().toISOString() } };
  config.url = ctx.url;
  saveConfig(config);
  // A key an earlier `mosaic login` made here is replaced, so it is revoked rather than left working.
  if (old?.from === 'login' && old.key !== key) await api(ctx, 'cli/logout', {}, { key: old.key }).catch(() => {});
  if (ctx.json) return out(JSON.stringify({ state: 'signed_in', url: ctx.url, account: me.current, vouched: me.vouched }));
  out(`Signed in to ${ctx.url} as ${me.current.name} (@${me.current.username}). The key is saved in ${configFile()}.`);
  if (!me.vouched) out(vouchNote(ctx, me));
}

// An account whose email isn't verified yet can't be vouched for, so that comes first.
const vouchNote = (ctx, me) => me.email_verified === false
  ? `Not vouched yet, and your email isn't verified: enter the code we emailed you on your account page, ${ctx.url}/#/account, then get a vouch from someone already vouched.`
  : `Not vouched yet: to propose, suggest or comment you need a vouch from someone already vouched. Share your page with someone who knows you: ${ctx.url}/#/people/${me.current.id}`;
const emailLine = (ctx, v) => v === true ? 'Email: verified.' : v === false ? `Email: not verified yet. Enter the code we emailed you on your account page: ${ctx.url}/#/account` : 'Email: none on this account.';

// ---- the commands ----------------------------------------------------------------------------------------------

const COMMANDS = {
  login: {
    args: '', group: 'Sign in', summary: 'Sign in through the site; keeps a key for this computer',
    help: () => `Shows a link and a short code. Open the link, sign in to Mosaic, check the code and approve; the command line
then gets a key for your account and keeps it in ${configFile()}, readable only by you.
The key shows on the site under Keys for agents, where you can revoke it.`,
    options: { 'no-wait': 'Print the link and code and stop; run mosaic login again to finish', name: 'What to call this computer on the approval page (default: its hostname)', 'with-key': 'Use a key made on the site instead, read from stdin' },
    run: (ctx, a, f) => login(ctx, f),
  },
  logout: {
    args: '', group: 'Sign in', summary: "Forget this computer's key and revoke it",
    run: async (ctx) => {
      const saved = ctx.saved;
      if (!saved) {
        if (process.env.MOSAIC_KEY) throw new Fail('the key comes from MOSAIC_KEY; unset it to sign out');
        throw new Fail(`not signed in to ${ctx.url}`);
      }
      let revoked = true, why = '';
      try { await api(ctx, 'cli/logout', {}, { key: saved.key }); } catch (e) { revoked = e.status === 401; why = e.message; }
      const config = loadConfig();
      delete config.logins[ctx.url];
      saveConfig(config);
      if (ctx.json) return printJson({ url: ctx.url, signed_out: true, revoked });
      out(revoked ? `Signed out of ${ctx.url}; the key no longer works.` : `Forgot the key for ${ctx.url}, but couldn't revoke it (${why}). Revoke it on the site under Keys for agents.`);
    },
  },
  whoami: {
    args: '', group: 'Sign in', summary: 'Who you are signed in as, and whether vouched and email verified',
    run: async (ctx) => {
      needKey(ctx);
      const me = await get(ctx, 'me');
      if (ctx.json) return printJson({ url: ctx.url, account: me.current, vouched: me.vouched, email_verified: me.email_verified ?? null, key: me.key?.label ?? null });
      out(`${me.current.name} (@${me.current.username})${me.current.admin ? ', admin' : ''} on ${ctx.url}`);
      out(emailLine(ctx, me.email_verified));
      out(me.vouched ? 'Vouched: you can propose, suggest and comment.' : vouchNote(ctx, me));
    },
  },
  tables: {
    args: '', group: 'Read', summary: 'Every table and what it means',
    run: async (ctx) => {
      const t = await get(ctx, 'tables');
      if (ctx.json) return printJson(t);
      if (!t.length) return out('No tables yet.');
      for (const l of pad(t.map((x) => [x.name, plural(x.rows, 'row'), x.description]))) out(l);
    },
  },
  table: {
    args: '<name>', group: 'Read', summary: "A table's columns and what each means",
    run: async (ctx, [name]) => {
      if (!name) throw usage('name the table, like: mosaic table laws');
      const all = await get(ctx, 'tables');
      const t = all.find((x) => x.name === name || x.id === name || x.spec.aliases.includes(name));
      if (!t) throw new Fail(`no table "${name}"; mosaic tables lists them`);
      if (ctx.json) return printJson(t);
      out(`${t.name}: ${t.description}`);
      out(`${plural(t.rows, 'row')}, version ${t.version}, id ${t.id}${t.spec.aliases.length ? `, once called ${t.spec.aliases.join(', ')}` : ''}`);
      out();
      out('Columns:');
      const kind = (f) => {
        const to = f.to ? ` to ${all.find((x) => x.id === f.to)?.name ?? f.to}` : '';
        const opts = f.options?.length ? ` (${f.options.join(', ')})` : '';
        const lim = [f.min !== undefined ? `min ${f.min}` : '', f.max !== undefined ? `max ${f.max}` : '', f.max_length !== undefined ? `at most ${f.max_length} long` : ''].filter(Boolean);
        return `${f.datatype}${to}${opts}${f.required ? ', required' : ''}${lim.length ? `, ${lim.join(', ')}` : ''}`;
      };
      for (const l of pad(t.spec.fields.map((f) => [`  ${f.name}`, kind(f), f.description]))) out(l);
    },
  },
  rows: {
    args: '<table>', group: 'Read', summary: 'Rows of a table, newest change first',
    options: { q: 'Only rows with these words in any value', limit: 'How many (default 100, at most 1000)' },
    run: async (ctx, [table], f) => {
      if (!table) throw usage('name the table, like: mosaic rows laws');
      const r = await get(ctx, `rows${q({ table, q: f.q, limit: count(f.limit, 'limit') })}`);
      if (ctx.json) return printJson(r);
      if (!r.rows.length) return out(f.q ? `No rows in ${r.table} with "${f.q}".` : `${r.table} has no rows yet.`);
      const spec = (await get(ctx, 'tables')).find((x) => x.name === r.table)?.spec;
      for (const x of r.rows) out(`${x.id}  ${cut(inOrder(x.fields, spec).map(([k, v]) => `${k}: ${value(v)}`).join('; ').replace(/\s+/g, ' '), 150)}`);
    },
  },
  show: {
    args: '<row id>', group: 'Read', summary: 'One row as it is now, or at an older version',
    options: { version: 'The version to show' },
    run: async (ctx, [id], f) => {
      const r = await get(ctx, `row/${rowArg(id)}${q({ version: count(f.version, 'version') })}`);
      if (ctx.json) return printJson(r);
      const spec = (await get(ctx, 'tables')).find((t) => t.name === r.table)?.spec;
      const linked = [];
      for (const fl of spec?.fields ?? []) {
        const v = r.fields[fl.name];
        if (fl.datatype === 'link' && typeof v === 'string') linked.push(v);
        if (fl.datatype === 'links' && Array.isArray(v)) linked.push(...v);
      }
      const t = linked.length ? await get(ctx, `titles${q({ ids: [...new Set(linked)].slice(0, 200).join(',') })}`) : {};
      const files = await fileNames(ctx, r.fields);
      const named = (x) => (t[x] ? `${t[x].title} (${x})` : x);
      out(`${r.table} ${r.id}, version ${r.version} of ${r.latest}${r.deleted ? ', deleted' : ''}`);
      const lines = inOrder(r.fields, spec).map(([k, v]) => {
        const fl = spec?.fields.find((x) => x.name === k);
        const shown = fl?.datatype === 'link' && typeof v === 'string' ? named(v) : fl?.datatype === 'links' && Array.isArray(v) ? v.map(named).join(', ') : value(v, files);
        return [`  ${k}`, shown.replace(/\n/g, '\n    ')];
      });
      for (const l of pad(lines)) out(l);
      out(`Version ${r.version} by ${r.by.name}, ${when(r.at)}, commit ${r.commit}: ${firstLine(r.why)}`);
    },
  },
  history: {
    args: '<row id>', group: 'Read', summary: 'Every version of a row: who, when, why, what changed',
    run: async (ctx, [id]) => {
      const h = await get(ctx, `history/${rowArg(id)}`);
      if (ctx.json) return printJson(h);
      for (const v of h) {
        const what = v.op === 'delete' ? 'deleted' : v.version === 1 ? 'made' : v.changed.length ? `changed ${v.changed.join(', ')}` : v.op;
        out(`v${v.version}  ${when(v.at)}  ${v.authors.map((a) => a.name).join(', ')}  ${v.proposal ? `#${v.proposal}  ` : ''}${what}: ${firstLine(v.why)}`);
      }
    },
  },
  links: {
    args: '<row id>', group: 'Read', summary: 'Rows that link to a row or mention it',
    run: async (ctx, [id]) => {
      const l = await get(ctx, `links/${rowArg(id)}`);
      if (ctx.json) return printJson(l);
      if (!l.length) return out(`Nothing links to or mentions ${id}.`);
      const t = await get(ctx, `titles${q({ ids: [...new Set(l.map((x) => x.record))].slice(0, 200).join(',') })}`);
      for (const x of l) out(`${x.type} ${x.record} ${t[x.record]?.title ?? ''}: ${x.how === 'link' ? 'links here' : 'mentions it'} in ${x.field}`);
    },
  },
  search: {
    args: '<words>', group: 'Read', summary: 'Rows in any table with these words in any value',
    options: { limit: 'How many (default 50, at most 200)' },
    run: async (ctx, words, f) => {
      if (!words.length) throw usage('say what to look for, like: mosaic search indonesia');
      const r = await get(ctx, `search${q({ q: words.join(' '), limit: count(f.limit, 'limit') })}`);
      if (ctx.json) return printJson(r);
      if (!r.rows.length) return out(`No rows with "${r.q}".`);
      for (const l of pad(r.rows.map((x) => [x.table, x.id, cut(x.title.replace(/\s+/g, ' '), 100)]))) out(l);
    },
  },
  log: {
    args: '', group: 'Read', summary: 'The newest commits to the record',
    options: { limit: 'How many (default 20, at most 500)' },
    run: async (ctx, a, f) => {
      const l = await get(ctx, `log${q({ limit: count(f.limit, 'limit') ?? 20 })}`);
      if (ctx.json) return printJson(l);
      if (!l.length) return out('Nothing merged yet.');
      for (const c of l) out(`commit ${c.seq}  ${when(c.at)}  ${c.authors.map((x) => x.name).join(', ')}  ${c.proposal ? `#${c.proposal} ` : ''}${firstLine(c.why)} (${plural(c.rows, 'row')}${c.tables ? `, ${plural(c.tables, 'table')}` : ''})`);
    },
  },
  proposals: {
    args: '', group: 'Propose', summary: 'Proposals, newest first',
    options: { state: `Only these: ${STATES.join(', ')}`, mine: 'Only your own' },
    run: async (ctx, a, f) => {
      if (f.state && !STATES.includes(f.state)) throw usage(`--state is one of ${STATES.join(', ')}`);
      let person;
      if (f.mine) { needKey(ctx); person = (await get(ctx, 'me')).current.id; }
      const l = await get(ctx, `proposals${q({ state: f.state, person })}`);
      if (ctx.json) return printJson(l);
      if (!l.length) return out('No proposals.');
      for (const l2 of pad(l.map((p) => [`#${p.num}`, p.state, checksLine(p.checks), p.by.name, `${p.parent ? `(suggests changes to #${p.parent}) ` : ''}${p.title}`]))) out(l2);
    },
  },
  proposal: {
    args: '<num>', group: 'Propose', summary: 'One proposal whole: message, checks, changes, comments',
    options: { rev: 'An older revision', changes: 'Print its changes file, to edit and pass to mosaic edit or mosaic suggest' },
    run: async (ctx, [n], f) => {
      const p = await get(ctx, `proposal/${num(n)}${q({ rev: count(f.rev, 'rev') })}`);
      if (f.changes) return printJson({ message: p.message, changes: p.raw });
      if (ctx.json) return printJson(p);
      out(`#${p.num} ${p.title}`);
      out(`${p.state}. By ${p.by.name}. Revision ${p.rev} of ${p.latest_rev}.${p.parent ? ` Suggests changes to #${p.parent}${p.stale ? ', which changed since' : ''}.` : ''}`);
      out(`${ctx.url}/#/p/${p.num}`);
      if (p.outcome) {
        const o = p.outcome;
        out(`${o.kind[0].toUpperCase()}${o.kind.slice(1)} by ${o.by.name}, ${when(o.at)}${o.commit ? `, commit ${o.commit}` : ''}${o.into_rev ? `, as revision ${o.into_rev}` : ''}${o.reason ? `: ${o.reason}` : ''}`);
      }
      out();
      printChecks(p.checks);
      out();
      out('Message:');
      for (const l of p.message.split('\n')) out(`  ${l}`);
      out();
      out('Changes:');
      const all = await get(ctx, 'tables');
      const files = await fileNames(ctx, p.changes.map((c) => c.fields ?? []));
      p.changes.forEach((c, i) => out(`  ${i + 1}. ${describe(c, all, files)}`));
      if (p.comments.length) {
        out();
        out('Comments:');
        for (const c of p.comments) out(`  ${c.by.name}, ${when(c.at)}${c.change !== null ? ` (on change ${c.change + 1}${c.column ? `, ${c.column}` : ''})` : ''}: ${c.body.replace(/\n/g, '\n    ')}`);
      }
      const kids = p.family.filter((x) => x.parent === p.num);
      if (kids.length) {
        out();
        out('Suggestions:');
        for (const k of kids) out(`  #${k.num} ${k.state}, ${k.by.name}: ${k.title}`);
      }
    },
  },
  propose: {
    args: '', group: 'Propose', summary: 'Open a proposal from a changes file',
    help: `A changes file is a list of changes, or {"message": "...", "changes": [...]}. The changes are type_add,
type_edit, field_add, field_edit, put (a new row, or a new version of one with "record" and "base"), delete and
restore. mosaic propose --example prints one built from Mosaic's tables as they are now.
A proposal is kept even when its checks fail; fix it with mosaic edit <num>.
--attach text=law.pdf uploads law.pdf and sets the file column text of the one new row or edit in the file to it;
2:sources=scan.png names change 2. A files column keeps the files it has and adds the new one.`,
    options: { file: 'The changes file (- for stdin)', message: 'What it changes and why, and where it comes from', attach: ATTACH, example: 'Print an example changes file and stop' },
    run: async (ctx, a, f) => {
      if (f.example) return printJson(await example(ctx));
      const c = changesFile(f);
      needKey(ctx);
      const uploads = await attach(ctx, c.changes, f.attach);
      const r = await api(ctx, 'proposals', c);
      if (ctx.json) return printJson(uploads.length ? { ...r, uploads } : r);
      out(`Opened #${r.num}: ${ctx.url}/#/p/${r.num}`);
      printChecks(r.checks);
    },
  },
  edit: {
    args: '<num>', group: 'Propose', summary: 'Save a new revision of your own proposal',
    help: 'The changes file replaces the whole set of changes. mosaic proposal <num> --changes prints the current one.',
    options: { file: 'The changes file (- for stdin)', message: 'A new message (default: keep the one it has)', attach: ATTACH },
    run: async (ctx, [n], f) => {
      const id = num(n);
      const c = changesFile(f, { needMessage: false });
      needKey(ctx);
      const message = c.message ?? (await get(ctx, `proposal/${id}`)).message;
      const uploads = await attach(ctx, c.changes, f.attach);
      const r = await api(ctx, `proposal/${id}/revise`, { message, changes: c.changes });
      if (ctx.json) return printJson(uploads.length ? { ...r, uploads } : r);
      out(`#${r.num} is at revision ${r.rev}.`);
      printChecks(r.checks);
    },
  },
  suggest: {
    args: '<num>', group: 'Propose', summary: "Suggest a revision of someone's proposal",
    help: `A suggestion is the whole set of changes as you would have it. Start from mosaic proposal <num> --changes.
Its author or an admin can accept it, and it becomes the proposal's next revision.`,
    options: { file: 'The changes file (- for stdin)', message: 'What you changed and why', attach: ATTACH },
    run: async (ctx, [n], f) => {
      const parent = num(n);
      const c = changesFile(f);
      needKey(ctx);
      const uploads = await attach(ctx, c.changes, f.attach);
      const r = await api(ctx, 'proposals', { ...c, parent });
      if (ctx.json) return printJson(uploads.length ? { ...r, uploads } : r);
      out(`Suggested #${r.num} on #${parent}: ${ctx.url}/#/p/${r.num}`);
      printChecks(r.checks);
    },
  },
  comment: {
    args: '<num> <text>', group: 'Propose', summary: 'Comment on a proposal, or on one column of one change',
    options: { change: 'The change to comment on, numbered from 1 as checks and mosaic proposal show them', column: 'The column of that change' },
    run: async (ctx, [n, ...words], f) => {
      const id = num(n);
      const body = words.length === 1 && words[0] === '-' ? readInput('-') : words.join(' ');
      if (!body.trim()) throw usage('say something, like: mosaic comment 12 "Where is this from?"');
      if (f.column && f.change === undefined) throw usage('--column goes with --change');
      needKey(ctx);
      const change = f.change === undefined ? undefined : count(f.change, 'change') - 1;
      const r = await api(ctx, `proposal/${id}/comment`, { body, change, column: f.column });
      if (ctx.json) return printJson(r);
      out(`Commented on #${id}.`);
    },
  },
  withdraw: {
    args: '<num>', group: 'Propose', summary: 'Withdraw your own open proposal',
    run: async (ctx, [n]) => {
      const id = num(n);
      needKey(ctx);
      const r = await api(ctx, `proposal/${id}/withdraw`, {});
      if (ctx.json) return printJson(r);
      out(`Withdrew #${r.num}.`);
    },
  },
  upload: {
    args: '<path>', group: 'Files', summary: 'Upload a file; prints its sha256, which a file column takes',
    help: `A file is named by the sha256 of its bytes, so the same bytes uploaded again are the same file. Uploading
changes no row: a proposal sets a file column to the sha256 (or mosaic propose --attach does both at once).
Files can be PDF, PNG, JPEG, GIF, WebP, plain text, CSV, JSON, docx, xlsx or pptx, up to 25 MB.`,
    options: { name: 'The name to keep it under (default: the file\'s own name)' },
    run: async (ctx, [path], f) => {
      if (!path) throw usage('name the file to upload, like: mosaic upload report.pdf');
      needKey(ctx);
      const r = await uploadPath(ctx, path, f.name);
      if (ctx.json) return printJson(r);
      out(`${r.sha256}  ${r.name}`);
      if (!process.stdout.isTTY) return;
      out(`${FILE_WORDS[r.type] ?? r.type}, ${bytesWords(r.size)}${r.existed ? `; Mosaic had these bytes already, uploaded by ${r.by.name}` : ''}`);
    },
  },
  download: {
    args: '<sha256>', group: 'Files', summary: 'Download a file by its sha256',
    help: 'Saves it under its own name in this folder, or where -o says (-o - writes it to stdout). Its bytes are checked against the sha256.',
    options: { output: 'Where to save it (- for stdout)' },
    run: async (ctx, [sha], f) => {
      if (!sha || !SHA.test(sha)) throw usage(sha ? `"${sha}" is not a sha256; it is 64 characters, 0-9 and a-f` : 'name the file by its sha256, like: mosaic download 9f86d0...');
      const meta = (await get(ctx, `files${q({ ids: sha })}`))[sha];
      if (!meta) throw new Fail(`Mosaic has no file ${sha}`, { status: 404 });
      const to = f.output ?? (basename(meta.name.replace(/\\/g, '/')) || sha);
      if (to !== '-' && !f.output && existsSync(to)) throw new Fail(`${to} is already here; say where to save it with -o`);
      let r;
      try { r = await fetch(`${ctx.url}/api/files/${sha}`, { headers: { 'x-mosaic-client': `mosaic-cli/${VERSION}`, 'user-agent': `mosaic-cli/${VERSION}` } }); }
      catch (e) { throw new Fail(`can't reach ${ctx.url}: ${e.cause?.code || e.cause?.message || e.message}`); }
      if (!r.ok || !r.body) { const e = await r.json().catch(() => ({})); throw new Fail(e.error || `Mosaic answered with an error (${r.status})`, { status: r.status }); }
      const hash = createHash('sha256');
      const tmp = to === '-' ? null : `${to}.part`;
      const body = Readable.fromWeb(r.body);
      body.on('data', (c) => hash.update(c));
      try { await pipeline(body, tmp ? createWriteStream(tmp) : process.stdout); }
      catch (e) { if (tmp && existsSync(tmp)) unlinkSync(tmp); throw new Fail(`the download stopped: ${e.message}`); }
      if (hash.digest('hex') !== sha) { if (tmp) unlinkSync(tmp); throw new Fail('the bytes that came are not the file asked for (their sha256 differs); nothing was saved'); }
      if (!tmp) return;
      renameSync(tmp, to);
      if (ctx.json) return printJson({ ...meta, saved: to });
      out(`Saved ${to} (${FILE_WORDS[meta.type] ?? meta.type}, ${bytesWords(meta.size)})`);
    },
  },
};


/** Upload the file at path; Mosaic answers with its sha256, name, type and size. */
async function uploadPath(ctx, path, name) {
  let st;
  try { st = statSync(path); } catch (e) { throw new Fail(`can't read ${path}: ${e.code === 'ENOENT' ? 'no such file' : e.message}`); }
  if (!st.isFile()) throw new Fail(`${path} is not a file`);
  if (st.size > MAX_FILE) throw new Fail(`${path} is ${bytesWords(st.size)}; a file can be at most 25 MB`);
  return api(ctx, `files${q({ name: name || basename(path) })}`, undefined, { raw: readFileSync(path) });
}

/**
 * --attach column=path (or n:column=path): upload each file and set the column of that change to it. A file column
 * takes the file; a files column gets it added to what the change sets, or, for an edit, to what the row holds.
 */
async function attach(ctx, changes, list = []) {
  if (!list.length) return [];
  const all = await get(ctx, 'tables');
  const puts = changes.map((c, i) => [c, i]).filter(([c]) => c && c.op === 'put');
  const plan = list.map((a) => {
    const m = /^(?:(\d+):)?([^=]+)=(.+)$/.exec(a);
    if (!m) throw usage(`--attach is column=path or n:column=path, like --attach source=report.pdf; not "${a}"`);
    let target;
    if (m[1]) {
      target = changes[Number(m[1]) - 1];
      if (!target || target.op !== 'put') throw usage(`--attach ${a}: change ${m[1]} is not a new row or an edit of one`);
    } else {
      if (puts.length !== 1) throw usage(`--attach ${a}: the changes file has ${puts.length === 0 ? 'no new row or edit' : `${puts.length} new rows or edits`}; say which with n:${m[2]}=${m[3]}`);
      target = puts[0][0];
    }
    return { arg: a, change: target, column: m[2].trim(), path: m[3] };
  });
  const rowOf = new Map();
  const one = new Set();
  for (const p of plan) {
    const c = p.change;
    let table = c.type, row = null;
    if (typeof c.record === 'string' && !c.record.startsWith('$')) {
      if (!rowOf.has(c.record)) rowOf.set(c.record, await get(ctx, `row/${c.record}${q({ version: c.base })}`));
      row = rowOf.get(c.record);
      table = row.table;
    } else if (typeof c.record === 'string') table = changes.find((x) => x?.key === c.record.slice(1))?.type;
    const t = all.find((x) => x.name === table || x.id === table || x.spec.aliases.includes(table));
    const fl = t?.spec.fields.find((x) => x.name === p.column || x.aliases.includes(p.column));
    if (!fl) throw new Fail(`--attach ${p.arg}: ${t ? `${t.name} has no column "${p.column}"` : `no table "${table}"`}`);
    if (fl.datatype !== 'file' && fl.datatype !== 'files') throw new Fail(`--attach ${p.arg}: ${p.column} is a ${fl.datatype} column, not a file or files column`);
    Object.assign(p, { field: fl, row });
    if (fl.datatype === 'file') {
      const k = `${changes.indexOf(c)}.${fl.id}`;
      if (one.has(k)) throw usage(`--attach: ${fl.name} holds one file; for several, it would need to be a files column`);
      one.add(k);
    }
  }
  const uploads = [];
  const done = new Map();
  for (const p of plan) {
    if (!done.has(p.path)) {
      const r = await uploadPath(ctx, p.path);
      done.set(p.path, r);
      uploads.push({ path: p.path, sha256: r.sha256, name: r.name, type: r.type, size: r.size, existed: r.existed });
      if (!ctx.json) out(`Uploaded ${p.path}: ${r.sha256}`);
    }
    const sha = done.get(p.path).sha256;
    const fields = (p.change.fields ??= {});
    const key = Object.keys(fields).find((k) => k === p.field.name || p.field.aliases.includes(k)) ?? p.field.name;
    if (p.field.datatype === 'file') {
      fields[key] = sha;
    } else {
      const had = Array.isArray(fields[key]) ? fields[key] : fields[key] === undefined && Array.isArray(p.row?.fields[p.field.name]) ? p.row.fields[p.field.name] : [];
      fields[key] = [...new Set([...had, sha])];
    }
  }
  return uploads;
}

// One change of a proposal in a line (the API describes each: src/proposals.ts, describe).
function describe(c, all = [], files = {}) {
  const spec = all.find((t) => t.name === c.table)?.spec;
  const names = spec ? spec.fields.map((f) => f.name) : [];
  const cols = (fs) => [...fs].sort((a, b) => (names.indexOf(a.column) + 1 || 1e9) - (names.indexOf(b.column) + 1 || 1e9)).map((x) => (x.before !== null && x.before !== undefined ? `${x.column}: ${value(x.before, files)} -> ${value(x.after, files)}` : `${x.column}: ${value(x.after, files)}`)).join('; ');
  if (c.missing) return `${c.op} ${c.record}, a row that doesn't exist`;
  if (c.op === 'put' && c.new) return `new row in ${c.table}${c.key ? ` (${c.key})` : ''}: ${cols(c.fields)}`;
  if (c.op === 'put') return `edit ${c.table} ${c.record} "${c.title}"${c.base ? `, read at version ${c.base}` : ''}: ${cols(c.fields)}`;
  if (c.op === 'delete') return `delete ${c.table} ${c.record} "${c.title}"`;
  if (c.op === 'restore') return `restore ${c.table} ${c.record} "${c.title}" to version ${c.version}`;
  const { op, ...rest } = c.raw ?? {};
  if (op === 'type_add') return `new table ${rest.name}: ${rest.description} (columns: ${(rest.fields ?? []).map((x) => x.name).join(', ')})`;
  if (op === 'field_add') return `new column ${rest.name} in ${rest.type}: ${rest.datatype}, ${rest.description}`;
  if (op === 'type_edit') return `change table ${rest.type}: ${JSON.stringify(rest)}`;
  if (op === 'field_edit') return `change column ${rest.field} in ${rest.type}: ${JSON.stringify(rest)}`;
  return JSON.stringify(c.raw ?? c);
}

/** An example changes file that fits Mosaic as it is now: a new row in a real table, and an edit of a real row. */
async function example(ctx) {
  const all = await get(ctx, 'tables');
  if (!all.length) {
    return {
      message: 'Start a places table\n\nSource: https://example.com/where-this-comes-from',
      changes: [{ op: 'type_add', name: 'places', description: 'A country, state or other place that makes its own laws', fields: [
        { name: 'name', datatype: 'text', required: true, description: 'Its common English name' }] }],
    };
  }
  const t = all.find((x) => x.rows > 0) ?? all[0];
  const sample = async (table) => (await get(ctx, `rows${q({ table, limit: 1 })}`)).rows[0] ?? null;
  const fields = {};
  for (const f of t.spec.fields) {
    const firstText = f === t.spec.fields.find((x) => x.datatype === 'text');
    if (!f.required && !firstText) continue;
    const target = f.to ? all.find((x) => x.id === f.to) : null;
    const linked = target ? await sample(target.name) : null;
    const v = {
      text: `Its ${f.name.replace(/_/g, ' ')}`, enum: f.options?.[0], boolean: true, url: 'https://example.com/source',
      number: typeof f.min === 'number' ? f.min : 1, integer: typeof f.min === 'number' ? f.min : 1,
      date: typeof f.min === 'string' ? f.min : '2024-01-01', datetime: '2024-01-01T00:00:00Z', list: ['one'],
      link: linked?.id ?? 'ROW_ID', links: linked ? [linked.id] : [],
    }[f.datatype];
    if (v !== undefined) fields[f.name] = v;
  }
  const changes = [{ op: 'put', type: t.name, fields }];
  const row = t.rows ? await sample(t.name) : null;
  const text = t.spec.fields.find((x) => x.datatype === 'text' && row && typeof row.fields[x.name] === 'string');
  if (row && text) changes.push({ op: 'put', record: row.id, base: row.version, fields: { [text.name]: `${row.fields[text.name]} (corrected)` } });
  return { message: `Add a row to ${t.name}${changes.length > 1 ? ' and correct another' : ''}\n\nSource: https://example.com/where-this-comes-from`, changes };
}

// ---- help and running ------------------------------------------------------------------------------------------

const GLOBAL = { json: 'Machine output: the API\'s own JSON', url: `Use another Mosaic (default ${DEFAULT_URL})`, help: 'Show help' };

function mainHelp() {
  const lines = ['mosaic: read Mosaic and propose changes to it from the command line.', '', 'Usage: mosaic <command> [options]'];
  const all = Object.entries(COMMANDS);
  const padded = pad(all.map(([n, c]) => [`  ${n}${c.args ? ` ${c.args}` : ''}`, c.summary]));
  for (const g of ['Sign in', 'Read', 'Propose', 'Files']) {
    lines.push('', g);
    all.forEach(([, c], i) => { if (c.group === g) lines.push(padded[i]); });
  }
  lines.push('', 'Every command takes --json (machine output), --url (another Mosaic) and --help.',
    `Settings: ${configFile()}. MOSAIC_URL and MOSAIC_KEY override them.`,
    'Start with: mosaic login, then mosaic tables. Details: mosaic <command> --help.');
  return lines.join('\n');
}

function commandHelp(name) {
  const c = COMMANDS[name];
  const opts = { ...c.options, ...GLOBAL };
  const lines = [`mosaic ${name}${c.args ? ` ${c.args}` : ''}: ${c.summary}`];
  if (c.help) lines.push('', typeof c.help === 'function' ? c.help() : c.help);
  lines.push('', 'Options:');
  for (const l of pad(Object.entries(opts).map(([k, d]) => [`  --${k}${OPTIONS[k]?.type === 'string' ? ' <value>' : ''}`, d]))) lines.push(l);
  return lines.join('\n');
}

const OPTIONS = {
  json: { type: 'boolean' }, url: { type: 'string' }, help: { type: 'boolean', short: 'h' },
  q: { type: 'string' }, limit: { type: 'string' }, version: { type: 'string' }, state: { type: 'string' }, mine: { type: 'boolean' },
  rev: { type: 'string' }, changes: { type: 'boolean' }, file: { type: 'string', short: 'f' }, message: { type: 'string', short: 'm' },
  example: { type: 'boolean' }, change: { type: 'string' }, column: { type: 'string' },
  'no-wait': { type: 'boolean' }, name: { type: 'string' }, 'with-key': { type: 'boolean' },
  attach: { type: 'string', multiple: true }, output: { type: 'string', short: 'o' },
};

async function main(argv) {
  if (argv[0] === '--version' || argv[0] === '-v') return out(VERSION);
  if (!argv.length || argv[0] === '--help' || argv[0] === '-h' || (argv[0] === 'help' && !argv[1])) return out(mainHelp());
  if (argv[0] === 'help') argv = [argv[1], '--help'];
  const name = argv[0];
  const cmd = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : null;
  if (!cmd) throw usage(`no command "${name}"; mosaic --help lists them`);
  let parsed;
  try { parsed = parseArgs({ args: argv.slice(1), options: OPTIONS, allowPositionals: true, strict: true }); }
  catch (e) { throw usage(`${e.message.replace(/\. To specify.*$/s, '')}; mosaic ${name} --help`); }
  const { values: flags, positionals } = parsed;
  if (flags.help) return out(commandHelp(name));
  for (const k of Object.keys(flags)) if (!(k in GLOBAL) && !(k in (cmd.options ?? {}))) throw usage(`mosaic ${name} has no option --${k}; mosaic ${name} --help`);
  const ctx = context(flags);
  await cmd.run(ctx, positionals, flags);
}

main(process.argv.slice(2)).catch((e) => {
  const json = process.argv.includes('--json');
  if (!(e instanceof Fail)) { process.stderr.write(`mosaic: ${e?.stack ?? e}\n`); process.exitCode = 1; return; }
  if (json) process.stderr.write(`${JSON.stringify({ error: e.message, status: e.status || undefined, detail: e.detail, hint: e.hint })}\n`);
  else process.stderr.write(`mosaic: ${e.message}\n${e.hint ? `${e.hint}\n` : ''}`);
  process.exitCode = e.code;
});
