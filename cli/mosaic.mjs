#!/usr/bin/env node
// mosaic: Mosaic from the command line (README.md, "Command line"). One file, Node 20 or newer, nothing to install
// beside it, so any person or agent can run it. `mosaic login` signs in through the site, like `gh auth login`, and
// keeps a key for this computer in config.json in $XDG_CONFIG_HOME/mosaic (by default .config/mosaic in the home folder).
// It uses the same web API the page uses.
import { spawnSync } from 'node:child_process';
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify as edVerify } from 'node:crypto';
import { chmodSync, createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const VERSION = '0.6.1';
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
  // With a stamp key for this account here, what it proposes, revises and merges goes out signed (mosaic stamp).
  if (body !== undefined && !raw && key === ctx.key && STAMPED.test(path)) body = await withStamp(ctx, path, body);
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
    if (r.status === 400 && /^this stamp doesn't match: its key (was revoked|is not one)/.test(msg)) hint = 'mosaic stamp key add makes a new stamp key for this computer.';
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
  if (typeof v === 'object') return v.redacted ? `(${v.note})` : JSON.stringify(v);
  if (typeof v === 'string' && files[v]) return `${files[v].name} (${bytesWords(files[v].size)}, ${v.slice(0, 12)})`;
  return String(v);
}
const SHA = /^[0-9a-f]{64}$/;
const MAX_FILE = 25 * 1024 * 1024;
const ALLOWED_WORDS = 'PDF, PNG, JPEG, GIF, WebP, plain text (.txt, .md), CSV, JSON, docx, xlsx or pptx';
const FILE_WORDS = { 'application/pdf': 'PDF', 'image/png': 'PNG image', 'image/jpeg': 'JPEG image', 'image/gif': 'GIF image', 'image/webp': 'WebP image', 'text/plain': 'text', 'text/csv': 'CSV', 'application/json': 'JSON',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'Word', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'Excel', 'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'PowerPoint' };
const ON = 'Stack it as a suggestion on this proposal: its changes with this one on top';
const ACCEPT = 'With --on: accept the suggestion into the proposal at once (its author or an admin)';
const THING_SHORT = 'A row version is <row id>@<version> (a row id alone: its newest), a proposal #12, a comment comment:45, a file its sha256.';
const THING_HELP = `What to name: k3j9p2m7qx@2 (a row version; a row id alone means its newest), #12 (a proposal: its
messages and changes), comment:45 (a comment; mosaic proposal shows each comment's id), or a file's sha256.`;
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

// ---- person stamps ---------------------------------------------------------------------------------------------
// README.md, "Person stamps". `mosaic stamp key add` makes an Ed25519 key for the signed-in account and keeps its
// private half in the config folder, readable only by you; Mosaic gets the public half. From then on every proposal,
// edit, suggestion and merge this account sends from here carries a stamp: the key's signature over a short
// statement of hashes, which the server checks against exactly what it stores.

/** Canonical JSON, the same rules as the server's src/canon.ts: sorted keys, no spaces, JSON.stringify values. */
function canon(v) {
  if (v === null) return 'null';
  switch (typeof v) {
    case 'string': return JSON.stringify(v);
    case 'boolean': return v ? 'true' : 'false';
    case 'number': if (!Number.isFinite(v)) throw new Error('numbers must be finite'); return JSON.stringify(v);
    case 'object': {
      if (Array.isArray(v)) return `[${v.map(canon).join(',')}]`;
      const keys = Object.keys(v).filter((k) => v[k] !== undefined).sort();
      return `{${keys.map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}`;
    }
    default: throw new Error(`${typeof v} is not JSON`);
  }
}
const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex');
const SPKI_ED25519 = 12; // bytes of DER before the raw 32-byte Ed25519 public key
const STAMPED = /^(proposals|proposal\/\d+\/(revise|merge))$/;
const stampFile = (account) => join(dirname(configFile()), `stamp-${account}.pem`);

// ---- verify: the whole record checked offline (README.md, "Stamps") -------------------------------------------

const SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
/** Whether sig (base64) is the Ed25519 signature of text by the raw public key (base64). */
function sigOk(publicKey, text, sig) {
  try {
    const raw = Buffer.from(publicKey, 'base64');
    if (raw.length !== 32) return false;
    const key = createPublicKey({ key: Buffer.concat([SPKI_PREFIX, raw]), format: 'der', type: 'spki' });
    return edVerify(null, Buffer.from(text, 'utf8'), key, Buffer.from(sig, 'base64'));
  } catch { return false; }
}

/**
 * Check an export (GET /api/export) with nothing but this file: the chain, every row and table version against its
 * commit, every value against its hash, Mosaic's stamp on every commit, and every person's stamp. Trusts nothing the
 * server says about itself beyond the export.
 */
function verifyExport(x) {
  const problems = [];
  const r = { commits: 0, head: null, headers: { checked: 0, redacted: 0 }, versions: 0, tables: 0, values: { checked: 0, redacted: 0 },
    stamps: { valid: 0, backfilled: 0, missing: 0, keys: [] }, people: { valid: 0, revisions: 0, merges: 0, by: {} }, problems };
  if (!x || x.format !== 'mosaic-export' || !Array.isArray(x.commits)) { problems.push('this is not a Mosaic export'); return { ok: false, ...r }; }
  const versions = new Map(), types = new Map();
  for (const v of x.versions ?? []) { if (!versions.has(v.commit)) versions.set(v.commit, []); versions.get(v.commit).push(v); }
  for (const t of x.types ?? []) { if (!types.has(t.commit)) types.set(t.commit, []); types.get(t.commit).push(t); }
  const keys = new Map((x.stamp_keys ?? []).map((k) => [k.id, k]));
  const usedKeys = new Set();
  const merged = new Map();
  let prev = null;
  for (const c of x.commits) {
    r.commits++;
    if (c.parent !== prev) problems.push(`commit ${c.seq}: it does not follow commit ${c.seq - 1}`);
    if (c.seq !== r.commits) problems.push(`commit ${c.seq}: expected commit ${r.commits} here`);
    const vs = versions.get(c.seq) ?? [], ts = types.get(c.seq) ?? [];
    for (const v of vs) { r.versions++; if (sha256(v.fields) !== v.data) problems.push(`commit ${c.seq}: ${v.record} version ${v.version}: its values don't match their hash`); }
    for (const t of ts) { r.tables++; if (sha256(t.spec) !== t.spec_hash) problems.push(`commit ${c.seq}: table ${t.type} version ${t.version}: its spec doesn't match its hash`); }
    if (c.header === null) r.headers.redacted++;
    else {
      r.headers.checked++;
      if (sha256(c.header) !== c.hash) problems.push(`commit ${c.seq}: its hash is not the sha256 of its header`);
      let h = {};
      try { h = JSON.parse(c.header); } catch { problems.push(`commit ${c.seq}: its header is not JSON`); }
      if (h.seq !== c.seq || (h.parent ?? null) !== c.parent) problems.push(`commit ${c.seq}: its header names another place in the chain`);
      const hv = h.versions ?? [], ht = h.types ?? [];
      if (hv.length !== vs.length) problems.push(`commit ${c.seq}: it names ${hv.length} row versions and has ${vs.length}`);
      if (ht.length !== ts.length) problems.push(`commit ${c.seq}: it names ${ht.length} table versions and has ${ts.length}`);
      for (const v of vs) if (!hv.some((y) => y.record === v.record && y.version === v.version && y.data === v.data)) problems.push(`commit ${c.seq}: ${v.record} version ${v.version} is not named in its header`);
      for (const t of ts) if (!ht.some((y) => y.type === t.type && y.version === t.version && y.spec === t.spec_hash)) problems.push(`commit ${c.seq}: table ${t.type} version ${t.version} is not named in its header`);
      if (h.proposal?.num) merged.set(`${h.proposal.num}/${h.proposal.rev}`, c.seq);
    }
    // Mosaic's stamp: its key's signature over {"hash","seq","what":"mosaic.commit"}.
    if (!c.stamp) r.stamps.missing++;
    else {
      const k = keys.get(c.stamp.key);
      if (!k) problems.push(`commit ${c.seq}: stamped with a key the export doesn't publish`);
      else if (!sigOk(k.public_key, canon({ hash: c.hash, seq: c.seq, what: 'mosaic.commit' }), c.stamp.sig)) problems.push(`commit ${c.seq}: Mosaic's stamp does not match its hash`);
      else { r.stamps.valid++; usedKeys.add(k.id); if (c.stamp.backfilled) r.stamps.backfilled++; }
    }
    prev = c.hash;
  }
  r.head = prev;
  if (x.head && (x.head.hash !== prev || x.head.seq !== r.commits)) problems.push('the export\'s head is not its last commit');
  for (const b of x.values ?? []) {
    if (b.text === null) { r.values.redacted++; continue; }
    r.values.checked++;
    if (sha256(b.text) !== b.hash) problems.push(`value ${b.hash.slice(0, 12)}: its text doesn't match its hash`);
  }
  r.stamps.keys = [...usedKeys];
  // Person stamps: each person's own key, over the statement they signed.
  const pkeys = new Map((x.person_keys ?? []).map((k) => [k.id, k]));
  for (const s of x.person_stamps ?? []) {
    const where = `${s.kind} stamp on #${s.proposal} revision ${s.rev}`;
    const k = pkeys.get(s.key);
    let st = {};
    try { st = JSON.parse(s.statement); } catch { problems.push(`${where}: its statement is not JSON`); continue; }
    if (!k) { problems.push(`${where}: its key isn't published`); continue; }
    if (k.person !== s.person || st.person !== s.person) { problems.push(`${where}: the key or the statement is someone else's`); continue; }
    if (k.revoked_at && s.at > k.revoked_at) { problems.push(`${where}: made after its key was revoked`); continue; }
    if (st.what !== `mosaic.${s.kind}`) { problems.push(`${where}: its statement is for something else`); continue; }
    if (s.kind === 'merge' && (st.proposal !== s.proposal || st.rev !== s.rev)) { problems.push(`${where}: its statement names another merge`); continue; }
    if (!sigOk(k.public_key, s.statement, s.sig)) { problems.push(`${where}: the signature doesn't match`); continue; }
    r.people.valid++;
    if (s.kind === 'merge') r.people.merges++; else r.people.revisions++;
    r.people.by[s.name] = (r.people.by[s.name] ?? 0) + 1;
  }
  return { ok: problems.length === 0, ...r };
}

function verifyWords(v, source) {
  const lines = [`Checked ${source}.`];
  lines.push(`Chain: ${plural(v.commits, 'commit')}, each following the one before${v.head ? `; head ${v.head.slice(0, 16)}` : ''}.`);
  lines.push(`Headers: ${v.headers.checked} recomputed from their text${v.headers.redacted ? `; ${v.headers.redacted} redacted, so their hashes were taken as given` : ''}.`);
  lines.push(`Contents: ${plural(v.versions, 'row version')}, ${plural(v.tables, 'table version')} and ${plural(v.values.checked, 'value')} match their hashes${v.values.redacted ? ` (${v.values.redacted} redacted values not shown)` : ''}.`);
  lines.push(`Mosaic's stamps: ${v.stamps.valid} of ${v.commits} commits signed and valid${v.stamps.backfilled ? ` (${v.stamps.backfilled} stamped later, marked backfilled)` : ''}${v.stamps.missing ? `; ${v.stamps.missing} not stamped yet` : ''}${v.stamps.keys.length ? `; key ${v.stamps.keys.map((k) => k.slice(0, 16)).join(', ')}` : ''}.`);
  const by = Object.entries(v.people.by).map(([n, c]) => `${n} ${c}`).join(', ');
  lines.push(`Person stamps: ${v.people.valid} valid (${plural(v.people.revisions, 'revision')}, ${plural(v.people.merges, 'merge')})${by ? `: ${by}` : ''}.`);
  lines.push(v.ok ? 'Everything checks out.' : `${plural(v.problems.length, 'problem')}:`);
  for (const p of v.problems.slice(0, 50)) lines.push(`  ${p}`);
  if (v.problems.length > 50) lines.push(`  and ${v.problems.length - 50} more (--json lists all)`);
  return lines.join('\n');
}

/** The account the key in use acts as: saved by mosaic login, or asked of the server for MOSAIC_KEY. */
async function accountId(ctx) {
  if (!process.env.MOSAIC_KEY && ctx.saved?.account?.id) return ctx.saved.account.id;
  if (ctx.accountId === undefined) ctx.accountId = ctx.key ? (await api(ctx, 'me')).current?.id ?? null : null;
  return ctx.accountId;
}

/** This computer's stamp key for the signed-in account at this address, or null. */
async function localStampKey(ctx) {
  const here = loadConfig().stamp_keys?.[ctx.url];
  if (!here || !ctx.key) return null;
  const account = await accountId(ctx);
  const k = account && here[account];
  if (!k || !existsSync(stampFile(account))) return null;
  return { ...k, account, pem: readFileSync(stampFile(account), 'utf8') };
}

const signWith = (pem, text) => sign(null, Buffer.from(text, 'utf8'), createPrivateKey(pem)).toString('base64');

async function withStamp(ctx, path, body) {
  const k = await localStampKey(ctx);
  if (!k || body.stamp) return body;
  let st;
  const at = new Date().toISOString();
  const m = /^proposal\/(\d+)\/(revise|merge)$/.exec(path);
  if (m?.[2] === 'merge') {
    // A merge stamp names the newest revision and its changes, exactly as the server keeps them.
    const p = await api(ctx, `proposal/${m[1]}`);
    const r = p.revisions.find((x) => x.rev === p.latest_rev);
    if (!r?.changes_hash) return body;
    st = { at, changes: r.changes_hash, person: k.account, proposal: Number(m[1]), rev: r.rev, what: 'mosaic.merge' };
  } else {
    if (typeof body.message !== 'string' || !Array.isArray(body.changes)) return body;
    // The server keeps the changes as their canonical JSON, after a JSON round trip.
    const changes = JSON.parse(JSON.stringify(body.changes));
    st = { at, changes: sha256(canon(changes)), message: sha256(body.message), on: m ? Number(m[1]) : body.parent ?? null, person: k.account, what: 'mosaic.revision' };
  }
  const statement = canon(st);
  return { ...body, stamp: { key: k.id, statement, sig: signWith(k.pem, statement) } };
}

async function stampStatus(ctx) {
  needKey(ctx);
  const me = await get(ctx, 'me');
  const mine = await localStampKey(ctx);
  const keys = await get(ctx, `stamps/keys${q({ person: me.current.id })}`);
  const server = await get(ctx, 'stamps/key').catch(() => null);
  const onServer = mine ? keys.find((k) => k.id === mine.id) : null;
  const local = mine ? { id: mine.id, label: mine.label, registered: Boolean(onServer), revoked: Boolean(onServer?.revoked_at) } : null;
  if (ctx.json) return printJson({ url: ctx.url, account: me.current, key: local, keys, mosaic_key: server?.current?.id ?? null });
  out(`Signed in to ${ctx.url} as ${me.current.name} (@${me.current.username}).`);
  if (!local) out('This computer has no stamp key for this account, so what you send is not stamped. mosaic stamp key add makes one.');
  else out(`This computer's stamp key: ${local.id} (${local.label}), ${!local.registered ? 'not on the server' : local.revoked ? 'revoked on the server' : 'on the server'}. What you propose, edit, suggest and merge from here is stamped.`);
  out(`${plural(keys.filter((k) => !k.revoked_at).length, 'stamp key')} in use on this account.`);
  out(server?.current ? `Mosaic's own key (it stamps every commit): ${server.current.id}` : 'Mosaic has no stamp key of its own yet.');
}

async function stampKeyAdd(ctx, f) {
  needKey(ctx);
  const account = await accountId(ctx);
  if (!account) throw new Fail(`not signed in to ${ctx.url}; run mosaic login`);
  const file = stampFile(account);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  chmodSync(dirname(file), 0o700);
  // A key file this account already has here is used again; otherwise a new key, readable only by you.
  if (!existsSync(file)) {
    const { privateKey } = generateKeyPairSync('ed25519');
    writeFileSync(`${file}.new`, privateKey.export({ format: 'pem', type: 'pkcs8' }), { mode: 0o600 });
    chmodSync(`${file}.new`, 0o600);
    renameSync(`${file}.new`, file);
  }
  const pem = readFileSync(file, 'utf8');
  const public_key = createPublicKey(createPrivateKey(pem)).export({ format: 'der', type: 'spki' }).subarray(SPKI_ED25519).toString('base64');
  const label = f.name || hostname();
  const proof = signWith(pem, canon({ person: account, public_key, what: 'mosaic.key' }));
  let k;
  try { k = await api(ctx, 'stamps/keys', { public_key, label, proof }); }
  catch (e) {
    if (e.status !== 409) throw e;
    // This key is on the server already: remake it, so the new one is this computer's.
    unlinkSync(file);
    return stampKeyAdd(ctx, f);
  }
  const config = loadConfig();
  config.stamp_keys = { ...config.stamp_keys, [ctx.url]: { ...config.stamp_keys?.[ctx.url], [account]: { id: k.id, label: k.label, at: k.added_at } } };
  saveConfig(config);
  if (ctx.json) return printJson({ ...k, file });
  out(`Made stamp key ${k.id} (${k.label}) and registered it with ${ctx.url}.`);
  out(`The private key is in ${file}, readable only by you. What you propose, edit, suggest and merge from here is stamped.`);
}

async function stampKeyList(ctx) {
  needKey(ctx);
  const account = await accountId(ctx);
  const mine = await localStampKey(ctx);
  const keys = await get(ctx, `stamps/keys${q({ person: account })}`);
  if (ctx.json) return printJson(keys);
  if (!keys.length) return out('No stamp keys on this account. mosaic stamp key add makes one.');
  for (const l of pad(keys.map((k) => [k.id.slice(0, 16), k.label, k.revoked_at ? `revoked ${when(k.revoked_at)}` : `added ${when(k.added_at)}`, mine?.id === k.id ? 'this computer' : '']))) out(l);
}

async function stampKeyRevoke(ctx, id) {
  needKey(ctx);
  if (!id) throw usage('name the key to revoke by its id; mosaic stamp key list shows them');
  const keys = await get(ctx, `stamps/keys${q({ person: await accountId(ctx) })}`);
  const found = keys.filter((k) => k.id.startsWith(id));
  if (found.length !== 1) throw new Fail(found.length ? `"${id}" names more than one key; give more of its id` : `no stamp key ${id} on this account`);
  const r = await api(ctx, `stamps/keys/${found[0].id}/revoke`, {});
  // This computer's own key: forget it, so nothing goes out signed with a revoked key.
  const mine = await localStampKey(ctx);
  if (mine?.id === r.id) {
    const config = loadConfig();
    delete config.stamp_keys[ctx.url][mine.account];
    saveConfig(config);
    unlinkSync(stampFile(mine.account));
  }
  if (ctx.json) return printJson(r);
  out(`Revoked stamp key ${r.id}. It stamps nothing new; what it stamped before still checks.${mine?.id === r.id ? ' This computer forgot it.' : ''}`);
}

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
  verify: {
    args: '', group: 'Read', summary: 'Check the whole record offline: the chain, its contents and every stamp',
    help: `mosaic verify downloads an export of the whole record (GET /api/export) and checks it here, trusting nothing
the server says about it: every commit follows the one before and its hash is the sha256 of its header, every row and
table version and every value matches the hash its commit names, Mosaic's stamp on each commit is a valid signature
by a published key (GET /api/stamps/key), and every person's stamp is a valid signature by their own key. It says
what passed, lists every problem, and exits 1 if there is one. --file checks an export saved earlier (-o saves one).
Redacted things are left out of an export; their hashes still check, and it says how many.`,
    options: { file: 'Check this saved export instead of downloading one', output: 'Also save the downloaded export here' },
    async run(ctx, args, flags) {
      if (args.length) throw usage('mosaic verify takes no arguments; --file <export.json> checks a saved one');
      let x, source;
      if (flags.file) { try { x = JSON.parse(readFileSync(flags.file, 'utf8')); } catch (e) { throw new Fail(`can't read ${flags.file}: ${e.message}`); } source = flags.file; }
      else { x = await get(ctx, 'export'); source = `an export of ${ctx.url} (${x.at ?? 'now'})`; if (flags.output) writeFileSync(flags.output, `${JSON.stringify(x)}\n`); }
      const v = verifyExport(x);
      if (ctx.json) printJson(v); else out(verifyWords(v, source));
      if (!v.ok) process.exitCode = 1;
    },
  },
  stamp: {
    args: '[key add|list|revoke]', group: 'Sign in', summary: 'Sign what you propose and merge with your own key',
    help: `mosaic stamp shows who you are signed in as, this computer's stamp key and whether the server has it, and
Mosaic's own key. mosaic stamp key add makes an Ed25519 key for this account, keeps the private key in
${dirname(configFile())} (readable only by you) and registers the public key with Mosaic. From then on every
proposal, edit, suggestion and merge sent from here is stamped: signed by you, checked by the server, and shown with
the revision and the commit. mosaic stamp key list lists this account's keys; mosaic stamp key revoke <id> revokes
one (what it stamped before still checks).`,
    options: { name: 'With key add: what to call the key (default: this computer\'s hostname)' },
    run: async (ctx, [a, b, c], f) => {
      if (!a) return stampStatus(ctx);
      if (a !== 'key') throw usage('mosaic stamp, mosaic stamp key add, mosaic stamp key list or mosaic stamp key revoke <id>');
      if (b === 'add') return stampKeyAdd(ctx, f);
      if (b === 'list') return stampKeyList(ctx);
      if (b === 'revoke') return stampKeyRevoke(ctx, c);
      throw usage('mosaic stamp key add, mosaic stamp key list or mosaic stamp key revoke <id>');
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
    args: '<table>', group: 'Read', summary: 'Rows of a table, filtered and sorted (--where, --sort, --fields, --all)',
    help: `--where takes a column, an operator and a value, and may be given several times; a row must match all:
  =  !=  <  <=  >  >=  ~ (contains, any case)  :empty  :not-empty
like --where year>=2020 --where kind=statute --where name~privacy --where summary:empty. Values are read as the
column's kind: numbers, dates like 2026-12-07, true or false, row ids for links. On a list, links or files
column, = means it holds that item. "field=" alone means empty, and "field!=" not empty.
--sort year sorts by a column, smallest first; --sort -year largest first. The default is newest change first.
--format: table (the default on a terminal), csv, jsonl (the default when piped: one row per line) or json.`,
    options: {
      where: 'Only rows where a column matches, like year>=2020 (repeat for more)', sort: 'Sort by a column; -column for largest first',
      fields: 'Only these columns, like name,year', q: 'Only rows with these words in any value', limit: 'How many (default 100)',
      all: 'Every row that matches, page after page', format: 'table, csv, jsonl or json',
    },
    run: async (ctx, [table], f) => {
      if (!table) throw usage('name the table, like: mosaic rows laws');
      const format = f.format ?? (process.stdout.isTTY ? 'table' : 'jsonl');
      if (!['table', 'csv', 'jsonl', 'json'].includes(format)) throw usage('--format is table, csv, jsonl or json');
      const t = findTable(await get(ctx, 'tables'), table);
      if (!t) throw new Fail(`no table "${table}"; mosaic tables lists them`);
      let cols = t.spec.fields.map((x) => x.name);
      if (f.fields) {
        const want = f.fields.split(',').map((x) => x.trim()).filter(Boolean);
        const bad = want.filter((x) => !findColumn(t, x));
        if (bad.length) throw usage(`${t.name} has no column ${bad.map((x) => `"${x}"`).join(', ')}; its columns are ${cols.join(', ')}`);
        cols = want.map((x) => findColumn(t, x).name);
      }
      const wanted = count(f.limit, 'limit') ?? (f.all ? Infinity : 100);
      const got = [];
      let page, offset = 0;
      do {
        page = await get(ctx, `rows${q({ table: t.name, q: f.q, sort: f.sort, limit: Math.min(1000, wanted - got.length), offset })}${(f.where ?? []).map((w) => `&where=${encodeURIComponent(w)}`).join('')}`);
        got.push(...page.rows);
        offset = page.next;
      } while (offset !== null && offset !== undefined && got.length < wanted);
      if (ctx.json) return printJson({ ...page, offset: 0, rows: got, next: got.length < page.total ? got.length : null });
      const pick = (r) => Object.fromEntries(cols.filter((c) => c in r.fields).map((c) => [c, r.fields[c]]));
      if (format === 'jsonl') { for (const r of got) out(JSON.stringify({ id: r.id, version: r.version, changed_at: r.changed_at, fields: pick(r) })); return; }
      if (format === 'json') return printJson(got.map((r) => ({ id: r.id, version: r.version, changed_at: r.changed_at, fields: pick(r) })));
      if (format === 'csv') {
        const cell = (v) => {
          const s = v === null || v === undefined ? '' : Array.isArray(v) ? v.join('; ') : typeof v === 'object' ? JSON.stringify(v) : String(v);
          return /[",\r\n]|^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
        };
        out(['id', ...cols].map(cell).join(','));
        for (const r of got) out([r.id, ...cols.map((c) => r.fields[c])].map(cell).join(','));
        return;
      }
      if (!got.length) return out(f.where?.length || f.q ? `No rows in ${t.name} match.` : `${t.name} has no rows yet.`);
      const lines = pad([['id', ...cols], ...got.map((r) => [r.id, ...cols.map((c) => (c in r.fields ? cut(value(r.fields[c]).replace(/\s+/g, ' '), 40) : ''))])]);
      for (const l of lines) out(l);
      if (got.length < page.total) process.stderr.write(`${got.length} of ${page.total} rows; --all shows every one\n`);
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
    options: { table: 'Only rows of this table', limit: 'How many (default 50, at most 200)' },
    run: async (ctx, words, f) => {
      if (!words.length) throw usage('say what to look for, like: mosaic search indonesia');
      const r = await get(ctx, `search${q({ q: words.join(' '), table: f.table, limit: count(f.limit, 'limit') })}`);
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
    args: '', group: 'Propose', summary: 'Proposals, newest first (--state, --by, --table, --mine)',
    options: { state: `Only these: ${STATES.join(', ')}`, mine: 'Only your own', by: 'Only those by this username', table: 'Only those that change this table or its rows', limit: 'How many (default 200, at most 500)' },
    run: async (ctx, a, f) => {
      if (f.state && !STATES.includes(f.state)) throw usage(`--state is one of ${STATES.join(', ')}`);
      let person;
      if (f.mine) { needKey(ctx); person = (await get(ctx, 'me')).current.id; }
      const l = await get(ctx, `proposals${q({ state: f.state, person, by: f.by, table: f.table, limit: count(f.limit, 'limit') })}`);
      if (ctx.json) return printJson(l);
      if (!l.length) return out('No proposals.');
      const rows = l.map((p) => [`#${p.num}`, p.waiting ? 'open, waiting for Arbitration' : p.state, checksLine(p.checks), cut(`${p.parent ? `(suggests changes to #${p.parent}) ` : ''}${p.title}`, 70), p.by.name, ago(p.at), plural(p.comments ?? 0, 'comment')]);
      for (const l2 of pad(rows)) out(l2);
    },
  },
  proposal: {
    args: '<num>', group: 'Propose', summary: 'One proposal whole: message, checks, changes, comments, revisions',
    help: `Each change shows what it does to each column: on a terminal removed words are red and added ones
green; piped, they are marked [-removed-] and {+added+}. Comments show under the change and column they are on.`,
    options: { rev: 'An older revision', changes: 'Print its changes file, to edit and pass to mosaic edit or mosaic suggest' },
    run: async (ctx, [n], f) => {
      const p = await get(ctx, `proposal/${num(n)}${q({ rev: count(f.rev, 'rev') })}`);
      if (f.changes) return printJson({ message: p.message, changes: p.raw });
      if (ctx.json) return printJson(p);
      out(`#${p.num} ${p.title}`);
      out(`${p.state}. By ${p.by.name}. Revision ${p.rev} of ${p.latest_rev}.${p.parent ? ` Suggests changes to #${p.parent}${p.stale ? ', which changed since' : ''}.` : ''}`);
      out(`${ctx.url}/#/p/${p.num}`);
      if (p.redacted) out(p.redacted.note);
      if (p.waiting) out('Waiting for Arbitration: it hasn\'t acted on this revision yet.');
      if (p.outcome) {
        const o = p.outcome;
        out(`${o.kind[0].toUpperCase()}${o.kind.slice(1)} by ${o.by.name}, ${when(o.at)}${o.commit ? `, commit ${o.commit}` : ''}${o.into_rev ? `, as revision ${o.into_rev}` : ''}${o.reason ? `: ${o.reason}` : ''}`);
      }
      out();
      if (p.rev !== p.latest_rev) out(`checks are for revision ${p.checks?.rev ?? p.latest_rev}, the newest`);
      printChecks(p.checks);
      out();
      out('Message:');
      for (const l of p.message.split('\n')) out(`  ${l}`);
      out();
      out('Changes:');
      // Comments go under the change and column they are on; ones made on another revision say which.
      const notes = p.comments.map((c) => ({ ...c, note: c.rev !== p.rev ? ` (on revision ${c.rev})` : '' }));
      const placed = notes.filter((c) => c.change !== null && c.change < p.changes.length);
      for (const l of await changesText(ctx, p, placed)) out(`  ${l}`);
      const rest = notes.filter((c) => !placed.includes(c));
      if (rest.length) {
        out();
        out('Comments:');
        for (const c of rest) out(`  ${c.by.name}, ${when(c.at)}, comment:${c.id}${c.change !== null ? ` (on change ${c.change + 1}${c.column ? `, ${c.column}` : ''})` : ''}${c.note}: ${c.body.replace(/\n/g, '\n    ')}`);
      }
      if (p.revisions.length > 1) {
        out();
        out('Revisions:');
        for (const r of [...p.revisions].reverse()) {
          out(`  ${r.rev === p.rev ? '*' : ' '} ${r.rev}  ${when(r.at)}  ${r.by.name}  ${plural(r.changes, 'change')}${r.from ? `, from suggestion #${r.from}` : ''}: ${firstLine(r.message)}`);
        }
        out(`  mosaic proposal ${p.num} --rev <n> shows one`);
      }
      // Suggestions stacked on it, and on them.
      const depth = new Map([[p.num, 0]]);
      const kids = [];
      for (const x of p.family) if (depth.has(x.parent)) { depth.set(x.num, depth.get(x.parent) + 1); kids.push(x); }
      if (kids.length) {
        out();
        out('Suggestions:');
        for (const k of kids) out(`  ${'  '.repeat(depth.get(k.num) - 1)}#${k.num} ${k.state}, ${k.ok === null ? 'checks not run yet' : k.ok ? 'checks pass' : 'checks fail'}, ${k.by.name}: ${k.title}`);
      }
    },
  },
  diff: {
    args: '<num>', group: 'Propose', summary: "Only a proposal's changes, column by column, for reading or piping",
    help: 'Removed words are red and added ones green on a terminal; piped, they are marked [-removed-] and {+added+}.',
    options: { rev: 'An older revision' },
    run: async (ctx, [n], f) => {
      const p = await get(ctx, `proposal/${num(n)}${q({ rev: count(f.rev, 'rev') })}`);
      if (ctx.json) return printJson(p.changes);
      for (const l of await changesText(ctx, p)) out(l);
    },
  },
  set: {
    args: '<row id> <field=value>...', group: 'Propose', summary: 'Propose an edit of one row, field=value for each column',
    help: `Opens a proposal that edits the row as it is now. Each value is read as its column's kind: numbers,
true or false, dates like 2026-12-07, row ids for links. A list, links or files column takes several
(sources=@a.pdf sources=@b.pdf, or tags='["a","b"]'). @path uploads a file for a file or files column; a files
column keeps the files it has and adds these, unless --replace. field= with nothing after clears a column.
  mosaic set k3j9p2m7qx year=2024 summary="What it does" -m "Fix the year

Source: https://example.com/law"`,
    options: { message: 'What it changes and why, and where it comes from (required)', replace: 'A files column holds only the files given, instead of adding them', on: ON, accept: ACCEPT },
    run: async (ctx, [id, ...args], f) => {
      rowArg(id);
      const message = needMessage(f, 'changes');
      needKey(ctx);
      const { row, t } = await liveRow(ctx, id);
      if (row.deleted) throw new Fail(`${id} is deleted; there is nothing to edit`);
      const a = assignments(t, args, { row, replace: f.replace });
      const uploads = await uploadInto(ctx, a.fields, a.uploads);
      await openOne(ctx, message, [{ op: 'put', record: id, base: row.version, fields: a.fields }], uploads, f);
    },
  },
  add: {
    args: '<table> <field=value>...', group: 'Propose', summary: 'Propose a new row, field=value for each column',
    help: `Opens a proposal that adds one row. Values are read as in mosaic set; @path uploads a file for a file or
files column. Required columns must be given. mosaic table <name> lists the columns.
  mosaic add laws name="Colorado AI Act" where=k3j9p2m7qx kind=statute text=@sb24-205.pdf -m "Add it

Source: https://leg.colorado.gov/bills/sb24-205"`,
    options: { message: 'What it adds and why, and where it comes from (required)', on: ON, accept: ACCEPT },
    run: async (ctx, [table, ...args], f) => {
      if (!table) throw usage('name the table, like: mosaic add laws name="AI Act" -m "why"');
      const message = needMessage(f, 'adds');
      needKey(ctx);
      const t = findTable(await get(ctx, 'tables'), table);
      if (!t) throw new Fail(`no table "${table}"; mosaic tables lists them`);
      const a = assignments(t, args, { adding: true });
      const missing = t.spec.fields.filter((x) => x.required && !(x.name in a.fields) && !a.uploads.some((u) => u.field === x.name)).map((x) => x.name);
      if (missing.length) throw usage(`${t.name} needs ${missing.join(', ')} too`);
      const uploads = await uploadInto(ctx, a.fields, a.uploads);
      await openOne(ctx, message, [{ op: 'put', type: t.name, fields: a.fields }], uploads, f);
    },
  },
  delete: {
    args: '<row id>', group: 'Propose', summary: 'Propose deleting one row',
    help: 'A deleted row keeps every version and can be restored. A row that others link to or mention can\'t be deleted until they change.',
    options: { message: 'Why it should go (required)', on: ON, accept: ACCEPT },
    run: async (ctx, [id, ...rest], f) => {
      rowArg(id);
      if (rest.length) throw usage('mosaic delete takes one row id');
      const message = needMessage(f, 'deletes');
      needKey(ctx);
      const { row } = await liveRow(ctx, id);
      if (row.deleted) throw new Fail(`${id} is already deleted`);
      await openOne(ctx, message, [{ op: 'delete', record: id, base: row.version }], [], f);
    },
  },
  schema: {
    args: '<action> <table> [column] [value]', group: 'Propose', summary: 'Propose a change to a table or a column (add, rename, describe, retype, remove, restore)',
    help: `Actions on a table:
  add-table <table> --description "..." --columns '[{"name":..,"datatype":..,"description":..}]'
  rename-table <table> <new name>         the old name keeps working
  describe-table <table> "<what one row is>"
  remove-table <table>                    once it has no rows and nothing links to it
  restore-table <table>
Actions on a column:
  add-column <table> <column> <kind> --description "..." [--required] [--to <table>] [--choices a,b,c]
  rename-column <table> <column> <new name>
  describe-column <table> <column> "<what it means>"
  retype-column <table> <column> <kind> [--to <table>] [--choices a,b,c]
  choices <table> <column> a,b,c          a picklist's values
  require <table> <column>  /  unrequire <table> <column>
  remove-column <table> <column>          its values stay in every row's history
  restore-column <table> <column>         its values come back where rows still hold them
Kinds: text, number, integer, boolean, date, datetime, url, enum, list, link, links, file, files.
Every action opens one proposal; -m says why. Nothing is ever erased: mosaic history shows the old versions.`,
    options: { message: 'Why (required)', description: 'What a new table or column means', columns: 'A new table\'s columns, as JSON', required: 'A new column every row must have', to: 'The table a link column points at', choices: 'A picklist\'s values, comma separated', on: ON, accept: ACCEPT },
    run: async (ctx, [action, table, col, value, ...rest], f) => {
      if (!action || !table) throw usage('say what to change, like: mosaic schema remove-column person role -m "why"');
      if (rest.length) throw usage('too many words; quote a value with spaces in it');
      const message = needMessage(f, 'changes');
      needKey(ctx);
      const all = await get(ctx, 'tables?removed=1');
      const find = (live) => all.find((x) => Boolean(x.spec.deleted) !== live && (x.name === table || x.id === table || x.spec.aliases.includes(table)));
      const t = action === 'add-table' ? null : find(action !== 'restore-table');
      if (action !== 'add-table' && !t) throw new Fail(`no ${action === 'restore-table' ? 'removed ' : ''}table "${table}"; mosaic tables lists them`);
      const base = t?.version;
      const need = (x, what) => { if (!x) throw usage(`${action} needs ${what}`); return x; };
      const choices = () => f.choices ? f.choices.split(',').map((x) => x.trim()).filter(Boolean) : undefined;
      const col1 = { type: t?.name, base, field: col };
      let op;
      switch (action) {
        case 'add-table': op = { op: 'type_add', name: table, description: need(f.description, '--description'), fields: JSON.parse(need(f.columns, '--columns')) }; break;
        case 'rename-table': op = { op: 'type_edit', type: t.name, base, name: need(col, 'the new name') }; break;
        case 'describe-table': op = { op: 'type_edit', type: t.name, base, description: need(col, 'the description') }; break;
        case 'remove-table': op = { op: 'type_remove', type: t.name, base }; break;
        case 'restore-table': op = { op: 'type_restore', type: t.id, base }; break;
        case 'add-column': op = { op: 'field_add', type: t.name, name: need(col, 'the column name'), datatype: need(value, 'the kind'), description: need(f.description, '--description'),
          ...(f.required ? { required: true } : {}), ...(f.to ? { to: f.to } : {}), ...(choices() ? { options: choices() } : {}) }; break;
        case 'rename-column': op = { op: 'field_edit', ...col1, name: need(value, 'the new name') }; break;
        case 'describe-column': op = { op: 'field_edit', ...col1, description: need(value, 'the description') }; break;
        case 'retype-column': op = { op: 'field_edit', ...col1, datatype: need(value, 'the kind'), ...(f.to ? { to: f.to } : {}), ...(choices() ? { options: choices() } : {}) }; break;
        case 'choices': op = { op: 'field_edit', ...col1, options: need(value, 'the values').split(',').map((x) => x.trim()).filter(Boolean) }; break;
        case 'require': op = { op: 'field_edit', ...col1, required: true }; break;
        case 'unrequire': op = { op: 'field_edit', ...col1, required: false }; break;
        case 'remove-column': op = { op: 'field_remove', ...col1 }; break;
        case 'restore-column': op = { op: 'field_restore', ...col1 }; break;
        default: throw usage(`no action "${action}"; mosaic schema --help lists them`);
      }
      if (op.op.startsWith('field_') && op.op !== 'field_add') need(col, 'the column');
      await openOne(ctx, message, [op], [], f);
    },
  },
  propose: {
    args: '', group: 'Propose', summary: 'Open a proposal from a changes file',
    help: `A changes file is a list of changes, or {"message": "...", "changes": [...]}. The changes are type_add,
type_edit, type_remove, type_restore, field_add, field_edit, field_remove, field_restore, put (a new row, or a new version of one with "record" and "base"), delete and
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
    options: { file: 'The changes file (- for stdin)', message: 'What you changed and why', attach: ATTACH, accept: 'Accept it into the proposal at once (its author or an admin)' },
    run: async (ctx, [n], f) => {
      const parent = num(n);
      const c = changesFile(f);
      needKey(ctx);
      const uploads = await attach(ctx, c.changes, f.attach);
      await suggestOne(ctx, parent, c.message, c.changes, uploads, f.accept);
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
  accept: {
    args: '<num>', group: 'Propose', summary: 'Accept a suggestion into the proposal it stacks on (its author or an admin)',
    help: 'The suggestion becomes the proposal\'s next revision, credited to whoever wrote each part of it.',
    run: async (ctx, [n]) => {
      const id = num(n);
      needKey(ctx);
      const r = await api(ctx, `proposal/${id}/accept`, {});
      if (ctx.json) return printJson(r);
      out(`Accepted #${r.num} into #${r.into} as its revision ${r.rev}.`);
    },
  },
  decline: {
    args: '<num>', group: 'Propose', summary: 'Decline a suggestion, saying why (the proposal\'s author or an admin)',
    options: { reason: 'Why it is declined (required)' },
    run: async (ctx, [n], f) => {
      const id = num(n);
      const reason = needReason(f, 'declined');
      needKey(ctx);
      const r = await api(ctx, `proposal/${id}/decline`, { reason });
      if (ctx.json) return printJson(r);
      out(`Declined #${r.num}.`);
    },
  },
  flag: {
    args: '<thing>', group: 'Flag and redact', summary: 'Ask Arbitration to look at something that must not be shown',
    help: `${THING_HELP}
Arbitration redacts it or dismisses the flag, with a reason either way. Any vouched account can flag; mosaic
flags --mine shows yours and what was decided.
  mosaic flag k3j9p2m7qx@2 --reason "It gives a private person's home address"`,
    options: { reason: 'Why it must not be shown (required)' },
    run: async (ctx, [thing, ...rest], f) => {
      if (!thing || rest.length) throw usage(`name one thing to flag. ${THING_SHORT}`);
      const reason = needReason(f, 'it must not be shown');
      needKey(ctx);
      const r = await api(ctx, 'flags', { thing, reason });
      if (ctx.json) return printJson(r);
      out(`Flagged ${r.thing} for Arbitration (flag ${r.id}).`);
    },
  },
  flags: {
    args: '', group: 'Flag and redact', summary: 'Flags and what Arbitration decided (every flag: admin; --mine: yours)',
    options: { state: 'open (the default), redacted, dismissed, decided or all', mine: 'Only your own flags', limit: 'How many (default 200)' },
    run: async (ctx, a, f) => {
      needKey(ctx);
      const l = await get(ctx, `flags${q({ state: f.state, mine: f.mine ? 1 : undefined, limit: count(f.limit, 'limit') })}`);
      if (ctx.json) return printJson(l);
      if (!l.length) return out(`No ${f.state && f.state !== 'all' ? f.state : 'open'} flags.`);
      for (const x of l) out(flagLine(x));
    },
  },
  'dismiss-flag': {
    args: '<flag>', group: 'Arbitration (admin)', summary: 'Dismiss a flag, saying why; what it names stays as it is',
    options: { reason: 'Why it stays (required)' },
    run: async (ctx, [id], f) => {
      const n = num(id, 'flag');
      const reason = needReason(f, 'the flag is dismissed');
      needKey(ctx);
      const r = await api(ctx, `flags/${n}/dismiss`, { reason });
      if (ctx.json) return printJson(r);
      out(`Dismissed flag ${r.id} on ${r.thing}.`);
    },
  },
  redact: {
    args: '<thing>', group: 'Arbitration (admin)', summary: 'Hide something on every read, with a reason shown in its place',
    help: `${THING_HELP}
Every read shows "Redacted by Arbitration: <reason>" in its place: rows, history, diffs, proposals, comments,
files, search, the command line, the API and the feed. Nothing is deleted, every hash stays, and mosaic unredact
undoes it. A row version's redaction hides its values wherever the row still holds them; --columns hides only
some. Every open flag on the same thing is decided with it; --flag names one more, or names the thing alone.
  mosaic redact k3j9p2m7qx@2 --columns address --reason "A private person's home address" --flag 4`,
    options: { reason: 'Why it is hidden, shown in its place (required)', columns: 'Only these columns of a row version, like address,phone', flag: 'The flag this decides; alone, it names the thing too' },
    run: async (ctx, [thing, ...rest], f) => {
      if (rest.length || (!thing && !f.flag)) throw usage(`name one thing to redact, or --flag <n>. ${THING_SHORT}`);
      const reason = needReason(f, 'it is hidden');
      needKey(ctx);
      const r = await api(ctx, 'redactions', { thing, reason, columns: f.columns ? f.columns.split(',').map((x) => x.trim()).filter(Boolean) : undefined, flag: f.flag ? num(f.flag, 'flag') : undefined });
      if (ctx.json) return printJson(r);
      out(`Redacted ${r.thing} (redaction ${r.id}${r.values ? `, ${plural(r.values, 'value')} hidden in rows` : ''}${r.flags.length ? `, deciding ${plural(r.flags.length, 'flag')}` : ''}): ${r.note}`);
    },
  },
  unredact: {
    args: '<redaction | thing>', group: 'Arbitration (admin)', summary: 'Undo a redaction, saying why; kept as a new row',
    help: 'Name the redaction by its number (mosaic redactions lists them) or by the thing it hides.',
    options: { reason: 'Why it can be shown again (required)' },
    run: async (ctx, [what, ...rest], f) => {
      if (!what || rest.length) throw usage('name the redaction by its number, or the thing it hides');
      const reason = needReason(f, 'it can be shown again');
      needKey(ctx);
      const r = await api(ctx, 'redactions/undo', /^\d+$/.test(what) ? { id: Number(what), reason } : { thing: what, reason });
      if (ctx.json) return printJson(r);
      out(`Undid redaction ${r.undoes} of ${r.thing}; it shows again.`);
    },
  },
  redactions: {
    args: '', group: 'Flag and redact', summary: 'Every redaction and undo, newest first: what, why and by whom',
    options: { limit: 'How many (default 200)' },
    run: async (ctx, a, f) => {
      const l = await get(ctx, `redactions${q({ limit: count(f.limit, 'limit') })}`);
      if (ctx.json) return printJson(l);
      if (!l.length) return out('Nothing is redacted.');
      for (const x of l) out(x.undoes ? `${x.id}  ${when(x.at)}  undid ${x.undoes} on ${x.thing}, by ${x.by}: ${x.reason}` : `${x.id}  ${when(x.at)}  ${x.thing}  ${x.active ? 'in force' : `undone by ${x.undone_by}`}  ${x.note}`);
    },
  },
  queue: {
    args: '', group: 'Arbitration (admin)', summary: 'Open proposals whose newest revision Arbitration hasn\'t acted on, and open flags',
    help: `A proposal leaves the queue when Arbitration comments on its newest revision, stacks a suggestion on it,
accepts a suggestion of its own into it, merges it or rejects it; a new revision puts it back. A flag leaves it
when Arbitration redacts what it names or dismisses it. Oldest first.`,
    run: async (ctx) => {
      needKey(ctx);
      const r = await get(ctx, 'queue');
      if (ctx.json) return printJson(r);
      if (!r.proposals.length && !r.flags.length) return out('Nothing waiting for Arbitration.');
      if (r.proposals.length) {
        out(`Proposals waiting (${r.proposals.length}):`);
        for (const l of pad(r.proposals.map((p) => [`  #${p.num}`, `rev ${p.rev}`, checksLine(p.checks), cut(`${p.parent ? `(suggests changes to #${p.parent}) ` : ''}${p.title}`, 70), p.rev_by.name, ago(p.rev_at)]))) out(l);
      }
      if (r.flags.length) {
        out(`${r.proposals.length ? '\n' : ''}Flags to decide (${r.flags.length}):`);
        for (const x of r.flags) out(`  ${flagLine(x)}`);
      }
    },
  },
  merge: {
    args: '<num>', group: 'Arbitration (admin)', summary: 'Merge a proposal into Mosaic as one commit',
    help: '--message is the merger\'s note, kept with the merge and shown on the proposal; the commit keeps the proposal\'s own message.',
    options: { message: 'A note on why it merges' },
    run: async (ctx, [n], f) => {
      const id = num(n);
      needKey(ctx);
      const r = await api(ctx, `proposal/${id}/merge`, f.message ? { message: f.message } : {});
      if (ctx.json) return printJson(r);
      out(`Merged #${r.num} as commit ${r.commit.seq}: ${ctx.url}/#/commit/${r.commit.seq}`);
    },
  },
  reject: {
    args: '<num>', group: 'Arbitration (admin)', summary: 'Reject a proposal, saying why',
    options: { reason: 'Why, shown on the proposal for good (required)' },
    run: async (ctx, [n], f) => {
      const id = num(n);
      const reason = needReason(f, 'it is rejected');
      needKey(ctx);
      const r = await api(ctx, `proposal/${id}/reject`, { reason });
      if (ctx.json) return printJson(r);
      out(`Rejected #${r.num}.`);
    },
  },
  'agent-log': {
    args: '[append]', group: 'Arbitration (admin)', summary: 'Arbitration\'s log: read it, or append its steps from stdin (admin)',
    help: `mosaic agent-log reads the log anyone can read on the site (#/arbitration): --item #12 or --item flag:3 for one
item, --after <id> for what came after an entry. mosaic agent-log append reads entries from stdin, one JSON
object per line (or one JSON list), and adds them in order, signed in as the Arbitration account:
  {"time": "2026-12-17T16:00:00Z", "kind": "tool_call", "tool": "Bash", "input": "mosaic proposal 12 --json",
   "item": "#12", "cost_usd": 0.42, "run": "a run id"}
kind is text, thinking, tool_call, tool_result, decision or system; text, input and output are text or JSON, each
cut to about 20 KB. Nothing can be sent to the agent this way: the log only goes out.`,
    options: { item: 'Only this proposal (#12) or flag (flag:3)', after: 'Only entries after this id', limit: 'How many (default 200, at most 500)' },
    run: async (ctx, [sub, ...rest], f) => {
      if (rest.length || (sub && sub !== 'append')) throw usage('mosaic agent-log, or mosaic agent-log append < entries.jsonl');
      if (sub === 'append') {
        needKey(ctx);
        const raw = readInput('-').trim();
        if (!raw) throw usage('send entries on stdin, one JSON object per line');
        let entries;
        try { entries = raw.startsWith('[') ? JSON.parse(raw) : raw.split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l)); }
        catch (e) { throw new Fail(`stdin is not JSON lines: ${e.message}`); }
        if (!Array.isArray(entries)) throw new Fail('send a JSON list, or one JSON object per line');
        const ids = [];
        let truncated = 0;
        for (let i = 0; i < entries.length; i += 50) {
          const r = await api(ctx, 'arbitration/log', { entries: entries.slice(i, i + 50) });
          ids.push(...r.ids);
          truncated += r.truncated;
        }
        if (ctx.json) return printJson({ ids, truncated });
        return out(`Added ${plural(ids.length, 'entry')} to Arbitration's log${truncated ? ` (${truncated} cut to 20 KB)` : ''}.`);
      }
      const r = await get(ctx, `arbitration/log${q({ item: f.item, after: f.after, limit: count(f.limit, 'limit') })}`);
      if (ctx.json) return printJson(r);
      if (!r.entries.length) return out('Nothing logged.');
      for (const e of r.entries) {
        const body = e.redacted ? e.redacted.note : e.kind === 'tool_call' ? `${e.tool} ${firstLine(e.input ?? e.text ?? '')}` : e.kind === 'tool_result' ? `${e.tool} -> ${firstLine(e.output ?? e.text ?? '')}` : firstLine(e.text ?? e.output ?? e.input ?? '');
        out(`${e.id}  ${when(e.time)}  ${e.item ?? '-'}  ${e.kind}  ${cut(body, 160)}${e.cost_usd != null ? `  ($${e.cost_usd})` : ''}`);
      }
    },
  },
  watch: {
    args: '', group: 'Read', summary: 'Print what happens as it happens: proposals, revisions, comments, merges, flags',
    help: `One line per event; with --json, one JSON object per line, like
  {"id":812,"at":"...","kind":"revision","by":{"person":"u_...","name":"Ada Example"},"proposal":14,"rev":2}
Kinds: proposal, revision, comment, merged, rejected, withdrawn, accepted, declined, redacted, unredacted, and
for the admin account flag and flag_dismissed. It starts from now, or after the event id --after names, and
reconnects by itself, going on after the last event it printed. Ctrl-C stops it.`,
    options: { after: 'Start after this event id (0 for everything kept)' },
    run: (ctx, a, f) => watchFeed(ctx, f),
  },
  upload: {
    args: '<path>...', group: 'Files', summary: 'Upload files; prints the name, size and sha256 of each',
    help: `A file is named by the sha256 of its bytes, so the same bytes uploaded again are the same file ("already there").
Uploading changes no row: a proposal sets a file column to the sha256 (mosaic set id text=@law.pdf does both).
Files can be ${ALLOWED_WORDS}, up to 25 MB. Each file is checked here first, and if
any would be refused, nothing is uploaded.`,
    options: { name: 'The name to keep it under (default: the file\'s own name); one file only' },
    run: async (ctx, paths, f) => {
      if (!paths.length) throw usage('name the files to upload, like: mosaic upload report.pdf scan.png');
      if (f.name && paths.length > 1) throw usage('--name goes with one file');
      const files = paths.map(checkFile);
      needKey(ctx);
      const done = [];
      for (const file of files) {
        const r = await uploadChecked(ctx, file, f.name);
        done.push(r);
        if (!ctx.json) out(`${r.name}  ${bytesWords(r.size)}  ${r.sha256}${r.existed ? '  already there' : ''}`);
      }
      if (ctx.json) printJson(done.length === 1 ? done[0] : done);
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
      if (meta.redacted) throw new Fail(meta.redacted.note, { status: 451 });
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
  file: {
    args: '<get|info> <sha256>', group: 'Files', summary: 'A file by its sha256: get saves it (-o path), info says what it is',
    help: 'mosaic file get <sha256> -o path saves it, checked against its sha256 (-o - writes it to stdout). A redacted file is refused with the reason.',
    options: { output: 'Where to save it (- for stdout)' },
    run: async (ctx, [sub, sha, ...rest], f) => {
      if (rest.length || !['get', 'info'].includes(sub)) throw usage('mosaic file get <sha256> -o <path>, or mosaic file info <sha256>');
      if (sub === 'get') return COMMANDS.download.run(ctx, [sha], f);
      if (!sha || !SHA.test(sha)) throw usage(sha ? `"${sha}" is not a sha256; it is 64 characters, 0-9 and a-f` : 'name the file by its sha256');
      const meta = (await get(ctx, `files${q({ ids: sha })}`))[sha];
      if (!meta) throw new Fail(`Mosaic has no file ${sha}`, { status: 404 });
      if (ctx.json) return printJson(meta);
      out(meta.redacted ? `${sha}: ${meta.redacted.note}` : `${meta.name}  ${FILE_WORDS[meta.type] ?? meta.type}  ${bytesWords(meta.size)}  uploaded by ${meta.by.name}, ${when(meta.at)}`);
    },
  },
  update: {
    args: '', group: 'Update', summary: 'Replace this program with the newest version from Mosaic',
    help: `Downloads <Mosaic's address>/cli/mosaic.mjs, checks that it runs, and puts it in place of this file in one step.
Once a day at most, other commands ask Mosaic whether a newer version is out and say so on stderr (never with
--json). MOSAIC_NO_UPDATE_CHECK=1 turns that off.`,
    run: (ctx) => update(ctx),
  },
};


// ---- one-line edits: set, add, delete --------------------------------------------------------------------------

const ROW_ID = /^[0-9a-hjkmnp-tv-z]{10}$/;
const ARRAY_KINDS = new Set(['list', 'links', 'files']);
const KIND_WORDS = {
  number: 'a number', integer: 'a whole number', boolean: 'true or false', date: 'a date like 2026-12-07',
  datetime: 'a time like 2026-12-07T09:30:00Z', url: 'an http or https address', link: 'a row id, ten characters like k3j9p2m7qx',
  file: 'a file: @path to upload one, or the sha256 an upload gave',
};
const findTable = (all, name) => all.find((x) => x.name === name || x.id === name || x.spec.aliases.includes(name));
const findColumn = (t, name) => t.spec.fields.find((x) => x.name === name || x.aliases.includes(name));
const columnList = (t) => t.spec.fields.map((x) => `${x.name} (${x.datatype}${x.required ? ', required' : ''})`).join(', ');

/** One value as its column's kind reads it; a file to upload comes back as {upload: path}. */
function readValue(t, fl, raw, arg) {
  const no = (what = KIND_WORDS[fl.datatype]) => usage(`${arg}: ${fl.name} takes ${what}${raw ? `, not "${raw}"` : ''}`);
  switch (fl.datatype) {
    case 'number': { if (!/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(raw) || !Number.isFinite(Number(raw))) throw no(); return Number(raw); }
    case 'integer': { if (!/^[-+]?\d+$/.test(raw) || !Number.isSafeInteger(Number(raw))) throw no(); return Number(raw); }
    case 'boolean': {
      const v = raw.toLowerCase();
      if (['true', 'yes', '1'].includes(v)) return true;
      if (['false', 'no', '0'].includes(v)) return false;
      throw no();
    }
    case 'date': { const d = new Date(`${raw}T00:00:00Z`); if (!/^\d{4}-\d{2}-\d{2}$/.test(raw) || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== raw) throw no(); return raw; }
    case 'datetime': { if (!/^\d{4}-\d{2}-\d{2}T/.test(raw) || Number.isNaN(Date.parse(raw))) throw no(); return raw; }
    case 'url': { try { const u = new URL(raw); if (u.protocol !== 'http:' && u.protocol !== 'https:') throw 0; } catch { throw no(); } return raw; }
    case 'enum': { if (!(fl.options ?? []).includes(raw)) throw no(`one of: ${(fl.options ?? []).join(', ')}`); return raw; }
    case 'link': case 'links': { if (!ROW_ID.test(raw)) throw no(KIND_WORDS.link); return raw; }
    case 'file': case 'files': {
      if (raw.startsWith('@') && raw.length > 1) return { upload: raw.slice(1) };
      if (!SHA.test(raw)) throw no(KIND_WORDS.file);
      return raw;
    }
    default: return raw; // text and list items are taken as written
  }
}

/**
 * field=value arguments to the fields of one change. A list, links or files column takes several (field=a
 * field=b, or field='["a","b"]'); field= (nothing after) clears a column. A files column keeps what the row holds
 * and adds to it, unless replace. Answers the fields and the files to upload into them.
 */
function assignments(t, args, { row = null, replace = false, adding = false } = {}) {
  if (!args.length) throw usage(`say what to set, like name="New name"; ${t.name}'s columns are ${columnList(t)}`);
  const by = new Map();
  for (const arg of args) {
    const m = /^([^=]+)=([\s\S]*)$/.exec(arg);
    if (!m) throw usage(`"${arg}" is not field=value; ${t.name}'s columns are ${columnList(t)}`);
    const fl = findColumn(t, m[1].trim());
    if (!fl) throw usage(`${t.name} has no column "${m[1].trim()}"; its columns are ${columnList(t)}`);
    if (!by.has(fl)) by.set(fl, []);
    by.get(fl).push({ raw: m[2], arg });
  }
  const fields = {}, uploads = [];
  for (const [fl, given] of by) {
    if (given.length === 1 && given[0].raw === '') {
      if (adding) throw usage(`${given[0].arg}: say a value for ${fl.name}, or leave it out`);
      if (fl.required) throw usage(`${fl.name} is required, so it can't be cleared`);
      fields[fl.name] = null;
      continue;
    }
    if (!ARRAY_KINDS.has(fl.datatype)) {
      if (given.length > 1) throw usage(`${fl.name} holds one value, and it was given ${given.length} times`);
      const v = readValue(t, fl, given[0].raw, given[0].arg);
      if (v && typeof v === 'object') uploads.push({ field: fl.name, path: v.upload, many: false });
      fields[fl.name] = v && typeof v === 'object' ? null : v;
      continue;
    }
    const items = [];
    for (const { raw, arg } of given) {
      if (raw === '') throw usage(`${arg}: an empty item; to clear ${fl.name}, give ${fl.name}= alone`);
      let list = [raw];
      if (raw.trimStart().startsWith('[')) {
        try { list = JSON.parse(raw); } catch (e) { throw usage(`${arg}: not a JSON list (${e.message})`); }
        if (!Array.isArray(list) || !list.every((x) => typeof x === 'string')) throw usage(`${arg}: a JSON list of texts, like ["a","b"]`);
      }
      for (const x of list) items.push(readValue(t, fl, x, arg));
    }
    const keep = fl.datatype === 'files' && !replace && Array.isArray(row?.fields[fl.name]) ? row.fields[fl.name] : [];
    fields[fl.name] = [...new Set([...keep, ...items.filter((x) => typeof x === 'string')])];
    for (const x of items) if (typeof x === 'object') uploads.push({ field: fl.name, path: x.upload, many: true });
  }
  return { fields, uploads };
}

/** Check, then upload, the files set or add named with @path, and put their sha256s in place. */
async function uploadInto(ctx, fields, wanted) {
  const checked = new Map();
  for (const u of wanted) if (!checked.has(u.path)) checked.set(u.path, checkFile(u.path));
  const done = new Map(), uploads = [];
  for (const [path, file] of checked) {
    const r = await uploadChecked(ctx, file);
    done.set(path, r);
    uploads.push({ path, sha256: r.sha256, name: r.name, type: r.type, size: r.size, existed: r.existed });
    if (!ctx.json) out(`Uploaded ${path}: ${r.sha256}${r.existed ? ' (already there)' : ''}`);
  }
  for (const u of wanted) {
    const sha = done.get(u.path).sha256;
    if (u.many) fields[u.field] = [...new Set([...(fields[u.field] ?? []), sha])];
    else fields[u.field] = sha;
  }
  return uploads;
}

const needMessage = (f, what) => {
  if (typeof f.message !== 'string' || !f.message.trim()) throw usage(`say why with -m "...": what this ${what}, and where it comes from`);
  return f.message;
};
const needReason = (f, what) => {
  if (typeof f.reason !== 'string' || f.reason.trim().length < 3) throw usage(`say why ${what} with --reason "..." (at least 3 characters)`);
  return f.reason.trim();
};

// ---- flags, redactions and the feed (docs/arbitration.md) -------------------------------------------------------


function flagLine(x) {
  const d = x.decision;
  return `flag ${x.id}  ${x.state}  ${x.thing}  ${x.by.name}, ${ago(x.at)}: ${x.reason}${d ? `\n    ${d.kind} by ${d.by}, ${ago(d.at)}: ${d.reason}` : ''}`;
}

/** One event of the feed in words. */
function eventLine(e) {
  const by = e.by ? ` by ${e.by.name}` : '';
  const p = e.proposal ? `#${e.proposal}` : '';
  const what = {
    proposal: `${p} opened${e.parent ? ` (suggests changes to #${e.parent})` : ''}`, revision: `${p} revision ${e.rev}`, comment: `comment:${e.comment} on ${p}`,
    merged: `${p} merged as commit ${e.commit}`, rejected: `${p} rejected`, withdrawn: `${p} withdrawn`, accepted: `${p} accepted into #${e.into} as revision ${e.rev}`,
    declined: `${p} declined`, redacted: `${e.thing} redacted (redaction ${e.redaction})`, unredacted: `${e.thing} shown again (undo ${e.redaction})`,
    flag: `${e.thing} flagged (flag ${e.flag})`, flag_dismissed: `flag ${e.flag} on ${e.thing} dismissed`,
  }[e.kind] ?? e.kind;
  return `${e.id}  ${when(e.at)}  ${what}${by}`;
}

/** Follow GET /api/watch: server-sent events, one line each. On a drop it reconnects after the last event printed. */
async function watchFeed(ctx, f) {
  let after = f.after === undefined ? undefined : /^\d+$/.test(f.after) ? Number(f.after) : NaN;
  if (Number.isNaN(after)) throw usage('--after is an event id, a whole number');
  let wait = 1, said = false;
  for (;;) {
    const headers = { 'x-mosaic-client': `mosaic-cli/${VERSION}`, 'user-agent': `mosaic-cli/${VERSION}`, accept: 'text/event-stream' };
    if (ctx.key) headers.authorization = `Bearer ${ctx.key}`;
    let r;
    try { r = await fetch(`${ctx.url}/api/watch${after === undefined ? '' : `?after=${after}`}`, { headers }); }
    catch (e) {
      process.stderr.write(`can't reach ${ctx.url} (${e.cause?.code || e.message}); trying again in ${wait}s\n`);
      await sleep(wait); wait = Math.min(wait * 2, 30); continue;
    }
    if (!r.ok) {
      const e = await r.json().catch(() => ({}));
      if (r.status < 500 && r.status !== 429) throw new Fail(e.error || `Mosaic answered with an error (${r.status})`, { status: r.status });
      process.stderr.write(`${e.error || `Mosaic answered ${r.status}`}; trying again in ${wait}s\n`);
      await sleep(wait); wait = Math.min(wait * 2, 30); continue;
    }
    wait = 1;
    if (!said && !ctx.json) { process.stderr.write(`Watching ${ctx.url}. Ctrl-C stops.\n`); said = true; }
    const dec = new TextDecoder();
    let buf = '';
    try {
      for await (const chunk of r.body) {
        buf += dec.decode(chunk, { stream: true }).replace(/\r\n/g, '\n');
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          // The server says where it starts; a reconnect before any event goes on from there.
          const start = /^: watching after event (\d+)$/m.exec(block);
          if (start && after === undefined) after = Number(start[1]);
          const data = block.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).replace(/^ /, '')).join('\n');
          if (!data) continue;
          let e;
          try { e = JSON.parse(data); } catch { continue; }
          if (Number.isSafeInteger(e.id)) after = e.id;
          out(ctx.json ? JSON.stringify(e) : eventLine(e));
        }
      }
    } catch { /* the connection dropped: go on after the last event */ }
    await sleep(1);
  }
}


/**
 * Open a proposal of these changes and say what happened, like propose does. With --on, the change goes on top of
 * that proposal's own changes as a suggestion for it: an edit of a row it already edits joins that edit.
 */
async function openOne(ctx, message, changes, uploads, f = {}) {
  if (f.accept && !f.on) throw usage('--accept goes with --on <num>');
  if (f.on) {
    const parent = num(f.on);
    const p = await get(ctx, `proposal/${parent}`);
    const all = p.raw.map((x) => ({ ...x }));
    for (const c of changes) {
      const i = typeof c.record === 'string' ? all.findIndex((x) => x.record === c.record && (x.op === 'put' || x.op === 'delete')) : -1;
      if (i < 0) all.push(c);
      else if (c.op === 'put' && all[i].op === 'put') all[i] = { ...all[i], fields: { ...all[i].fields, ...c.fields } };
      else all[i] = { ...c, base: all[i].base ?? c.base };
    }
    return suggestOne(ctx, parent, message, all, uploads, f.accept);
  }
  const r = await api(ctx, 'proposals', { message, changes });
  if (ctx.json) return printJson(uploads.length ? { ...r, uploads } : r);
  out(`Opened #${r.num}: ${ctx.url}/#/p/${r.num}`);
  printChecks(r.checks);
}

/** Suggest a revision of a proposal; with accept, accept it into the proposal at once. */
async function suggestOne(ctx, parent, message, changes, uploads, accept) {
  const r = await api(ctx, 'proposals', { message, changes, parent });
  let accepted = null;
  if (accept) {
    if (!r.checks.ok) {
      if (ctx.json) return printJson({ ...r, ...(uploads.length ? { uploads } : {}), accepted: null });
      out(`Suggested #${r.num} on #${parent}: ${ctx.url}/#/p/${r.num}`);
      printChecks(r.checks);
      throw new Fail(`#${r.num} was not accepted because its checks fail; fix it with mosaic edit ${r.num}`);
    }
    accepted = await api(ctx, `proposal/${r.num}/accept`, {});
  }
  if (ctx.json) return printJson({ ...r, ...(uploads.length ? { uploads } : {}), ...(accept ? { accepted } : {}) });
  out(`Suggested #${r.num} on #${parent}: ${ctx.url}/#/p/${r.num}`);
  printChecks(r.checks);
  if (accepted) out(`Accepted #${r.num} into #${accepted.into} as its revision ${accepted.rev}.`);
}

/** A row as it stands now, and its table; refused when the row is deleted. */
async function liveRow(ctx, id) {
  const row = await get(ctx, `row/${rowArg(id)}`);
  const all = await get(ctx, 'tables');
  return { row, t: findTable(all, row.table) };
}

// ---- files: what Mosaic takes, checked here before anything is sent (src/files.ts, sniff) ----------------------

const TEXT_EXT = new Set(['', 'txt', 'text', 'md', 'markdown', 'log', 'tsv']);
const starts = (b, sig, at = 0) => { const s = typeof sig === 'string' ? Buffer.from(sig, 'latin1') : Buffer.from(sig); return b.length >= at + s.length && b.subarray(at, at + s.length).equals(s); };

/** The names inside a zip, from its central directory, or null when it is not a zip that reads cleanly. */
function zipNames(b) {
  const from = Math.max(0, b.length - 22 - 65_535);
  let end = -1;
  for (let i = b.length - 22; i >= from; i--) if (b.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  if (end < 0) return null;
  const n = b.readUInt16LE(end + 10);
  let at = b.readUInt32LE(end + 16);
  const names = [];
  for (let k = 0; k < n; k++) {
    if (at + 46 > b.length || b.readUInt32LE(at) !== 0x02014b50) return null;
    const len = b.readUInt16LE(at + 28), extra = b.readUInt16LE(at + 30), comment = b.readUInt16LE(at + 32);
    if (at + 46 + len > b.length) return null;
    names.push(b.toString('utf8', at + 46, at + 46 + len));
    at += 46 + len + extra + comment;
  }
  return names;
}

/** What kind of file the bytes are, as Mosaic will tell it, or why Mosaic would refuse it. */
function fileKind(b, name) {
  if (starts(b, '%PDF-')) return 'application/pdf';
  if (starts(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (starts(b, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (starts(b, 'GIF87a') || starts(b, 'GIF89a')) return 'image/gif';
  if (starts(b, 'RIFF') && starts(b, 'WEBP', 8)) return 'image/webp';
  if (starts(b, [0x50, 0x4b, 0x03, 0x04])) {
    const names = zipNames(b);
    if (names?.includes('[Content_Types].xml')) {
      if (names.some((n) => /vbaProject\.bin$/i.test(n))) return { no: 'files with macros are not taken; save it without them (docx, xlsx or pptx)' };
      if (names.some((n) => n.startsWith('word/'))) return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
      if (names.some((n) => n.startsWith('xl/'))) return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
      if (names.some((n) => n.startsWith('ppt/'))) return 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
    }
    return { no: `that zip is not a Word, Excel or PowerPoint file; files can be ${ALLOWED_WORDS}` };
  }
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(b); } catch { return { no: `that kind of file is not taken; files can be ${ALLOWED_WORDS}` }; }
  if (text.includes('\u0000')) return { no: `that kind of file is not taken; files can be ${ALLOWED_WORDS}` };
  const ext = /\.([A-Za-z0-9]{1,10})$/.exec(name)?.[1]?.toLowerCase() ?? '';
  if (ext === 'csv') return 'text/csv';
  if (ext === 'json') {
    try { JSON.parse(text.replace(/^﻿/, '')); } catch { return { no: 'that .json file is not valid JSON' }; }
    return 'application/json';
  }
  if (TEXT_EXT.has(ext)) return 'text/plain';
  return { no: `a .${ext} file is not taken; text goes in as .txt, .md, .csv or .json, and files can be ${ALLOWED_WORDS}` };
}

/** Read a file to upload and check it as Mosaic would, with no network: it is there, at most 25 MB, of a kind taken. */
function checkFile(path) {
  let st;
  try { st = statSync(path); } catch (e) { throw new Fail(e.code === 'ENOENT' || e.code === 'ENOTDIR' ? `no file at ${path}` : `can't read ${path}: ${e.message}`); }
  if (!st.isFile()) throw new Fail(`${path} is a folder, not a file`);
  if (st.size > MAX_FILE) throw new Fail(`${path} is ${bytesWords(st.size)}; a file can be at most 25 MB`);
  if (!st.size) throw new Fail(`${path} is empty`);
  let bytes;
  try { bytes = readFileSync(path); } catch (e) { throw new Fail(`can't read ${path}: ${e.message}`); }
  const kind = fileKind(bytes, basename(path));
  if (typeof kind !== 'string') throw new Fail(`${path}: ${kind.no}`);
  return { path, bytes, size: st.size, type: kind };
}

/** Upload a file checkFile read; Mosaic answers with its sha256, name, type and size. Big ones say so on stderr. */
async function uploadChecked(ctx, file, name) {
  if (file.size > 1024 * 1024 && !ctx.json) process.stderr.write(`Uploading ${basename(file.path)} (${bytesWords(file.size)})...\n`);
  return api(ctx, `files${q({ name: name || basename(file.path) })}`, undefined, { raw: file.bytes });
}
const uploadPath = (ctx, path, name) => uploadChecked(ctx, checkFile(path), name);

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
  const checked = new Map(plan.map((p) => [p.path, null]));
  for (const path of checked.keys()) checked.set(path, checkFile(path));
  const uploads = [];
  const done = new Map();
  for (const p of plan) {
    if (!done.has(p.path)) {
      const r = await uploadChecked(ctx, checked.get(p.path));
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

// ---- reading a proposal's changes ------------------------------------------------------------------------------

// On a terminal, removed words are red and added ones green; piped, they are marked [-like this-] and {+like this+}.
const colors = () => Boolean(process.stdout.isTTY) && !process.env.NO_COLOR && process.env.TERM !== 'dumb';
const removed = (s) => (colors() ? `\x1b[31m${s}\x1b[0m` : `[-${s}-]`);
const added = (s) => (colors() ? `\x1b[32m${s}\x1b[0m` : `{+${s}+}`);

/** Two texts with the words that changed marked: the longest run of words in common stays as it is. */
function wordDiff(a, b) {
  const x = a.match(/\s+|[^\s]+/g) ?? [], y = b.match(/\s+|[^\s]+/g) ?? [];
  if (x.length * y.length > 4_000_000) return `${removed(a)}${added(b)}`;
  const n = x.length, m = y.length;
  const L = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = x[i] === y[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const parts = [];
  const push = (t, s) => { const last = parts[parts.length - 1]; if (last?.t === t) last.s += s; else parts.push({ t, s }); };
  let i = 0, j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && x[i] === y[j]) { push('=', x[i]); i++; j++; }
    else if (i < n && (j === m || L[i + 1][j] >= L[i][j + 1])) push('-', x[i++]);
    else push('+', y[j++]);
  }
  return parts.map((p) => (p.t === '=' ? p.s : p.t === '-' ? removed(p.s) : added(p.s))).join('');
}

/** One column of one change: its new value, or what it was and what it becomes. */
function fieldChange(c, x, fl, files) {
  const { before, after } = x;
  const shown = (v) => value(v, files).replace(/\n/g, '\n         ');
  if (c.new || c.op !== 'put') return shown(after);
  if (Array.isArray(before) || Array.isArray(after)) {
    const was = Array.isArray(before) ? before : [], now = Array.isArray(after) ? after : [];
    const items = [...was.map((v) => (now.includes(v) ? shown(v) : removed(shown(v)))), ...now.filter((v) => !was.includes(v)).map((v) => added(shown(v)))];
    return items.length ? items.join(', ') : '(none)';
  }
  if (before === null || before === undefined) return after === null ? '(empty)' : added(shown(after));
  if (after === null || after === undefined) return `${removed(shown(before))} (cleared)`;
  if (typeof before === 'string' && typeof after === 'string' && (fl?.datatype === 'text' || !fl) && !SHA.test(after)) return wordDiff(before, after).replace(/\n/g, '\n         ');
  return `${removed(shown(before))} -> ${added(shown(after))}`;
}

/** One change of a proposal (the API describes each: src/proposals.ts, describe): a heading, then a line per column. */
function changeLines(c, all = [], files = {}, comments = []) {
  const spec = all.find((t) => t.name === c.table)?.spec;
  const names = spec ? spec.fields.map((f) => f.name) : [];
  let head;
  if (c.missing) head = `${c.op} ${c.record}, a row that doesn't exist`;
  else if (c.op === 'put' && c.new) head = `new row in ${c.table}${c.key ? ` (${c.key})` : ''}`;
  else if (c.op === 'put') head = `edit ${c.table} ${c.record} "${c.title}"${c.base ? `, read at version ${c.base}` : ''}`;
  else if (c.op === 'delete') head = `delete ${c.table} ${c.record} "${c.title}"`;
  else if (c.op === 'restore') head = `restore ${c.table} ${c.record} "${c.title}" to version ${c.version}`;
  else {
    const { op, ...rest } = c.raw ?? {};
    head = op === 'type_add' ? `new table ${rest.name}: ${rest.description} (columns: ${(rest.fields ?? []).map((x) => x.name).join(', ')})`
      : op === 'field_add' ? `new column ${rest.name} in ${rest.type}: ${rest.datatype}, ${rest.description}`
        : op === 'type_edit' ? `change table ${rest.type}: ${JSON.stringify(rest)}`
          : op === 'field_edit' ? `change column ${rest.field} in ${rest.type}: ${JSON.stringify(rest)}`
            : op === 'field_remove' ? `remove column ${rest.field} from ${rest.type} (its values stay in history)`
              : op === 'field_restore' ? `restore column ${rest.field} in ${rest.type}`
                : op === 'type_remove' ? `remove table ${rest.type} (its rows' history stays)`
                  : op === 'type_restore' ? `restore table ${rest.type}` : JSON.stringify(c.raw ?? c);
  }
  const said = (x) => `> ${x.by.name}, ${when(x.at)}, comment:${x.id}${x.note ?? ''}: ${x.body.replace(/\n/g, '\n           ')}`;
  const lines = [head, ...comments.filter((x) => !x.column || !(c.fields ?? []).some((f) => f.column === x.column)).map((x) => `   ${said(x)}`)];
  const fields = [...(c.fields ?? [])].sort((a, b) => (names.indexOf(a.column) + 1 || 1e9) - (names.indexOf(b.column) + 1 || 1e9));
  for (const x of fields) {
    lines.push(`   ${x.column}: ${fieldChange(c, x, spec?.fields.find((f) => f.name === x.column), files)}`);
    for (const k of comments.filter((k) => k.column === x.column)) lines.push(`     ${said(k)}`);
  }
  return lines;
}

/** Every change of a proposal, numbered from 1, with the comments on each placed under it. */
async function changesText(ctx, p, comments = []) {
  const all = await get(ctx, 'tables');
  const files = await fileNames(ctx, p.changes.map((c) => (c.fields ?? []).map((x) => [x.before, x.after])));
  const lines = [];
  p.changes.forEach((c, i) => {
    const mine = comments.filter((k) => k.change === i);
    const [head, ...rest] = changeLines(c, all, files, mine);
    lines.push(`${i + 1}. ${head}`, ...rest);
  });
  return lines;
}

const ago = (iso) => {
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 30 * 86400) return `${Math.floor(s / 86400)}d ago`;
  return iso.slice(0, 10);
};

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

// ---- keeping the command line current --------------------------------------------------------------------------

const newer = (a, b) => {
  const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
};
const checkFile_ = () => join(dirname(configFile()), 'update-check.json');
const DAY = 24 * 3600 * 1000;

/**
 * Once a day at most, ask Mosaic which version of the command line is current. Answers a line to print when a
 * newer one is out, or null. Never throws: an answer that doesn't come, or a failure, is silent.
 */
function updateCheck(ctx) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 3000);
  timer.unref();
  const run = (async () => {
    let last = {};
    try { last = JSON.parse(readFileSync(checkFile_(), 'utf8')); } catch { /* never checked */ }
    if (last.url === ctx.url && Date.now() - Date.parse(last.checked_at) < DAY) return null;
    const note = (latest) => {
      try {
        mkdirSync(dirname(checkFile_()), { recursive: true, mode: 0o700 });
        writeFileSync(checkFile_(), `${JSON.stringify({ url: ctx.url, checked_at: new Date().toISOString(), latest })}\n`);
      } catch { /* a folder we can't write: try again next time */ }
    };
    try {
      const r = await fetch(`${ctx.url}/api/cli/version`, { signal: ac.signal, headers: { 'x-mosaic-client': `mosaic-cli/${VERSION}`, 'user-agent': `mosaic-cli/${VERSION}` } });
      const v = r.ok ? (await r.json()).version : null;
      note(typeof v === 'string' ? v : null);
      if (!(typeof v === 'string' && /^\d+\.\d+\.\d+$/.test(v) && newer(v, VERSION))) return null;
      const hint = `mosaic ${v} is out (you have ${VERSION}): run mosaic update`;
      // Update itself, unless told not to or run from a copy of the repository. A failed update only says so.
      if (process.env.MOSAIC_NO_UPDATE === '1' || fromRepo()) return hint;
      return { pending: install(ctx).then((r) => (r.updated ? `Updated mosaic to ${r.to}` : null), () => hint) };
    } catch {
      note(null);
      return null;
    }
  })().catch(() => null);
  return { run, stop: () => { clearTimeout(timer); ac.abort(); } };
}

/** Where this program is: the file the installer put in place, or a copy of the repository. */
const selfFile = () => fileURLToPath(import.meta.url);

const fromRepo = () => existsSync(join(dirname(selfFile()), '..', '.git'));

async function update(ctx) {
  const file = selfFile();
  if (fromRepo()) throw new Fail(`this mosaic runs from a copy of the repository (${file}); update it with git pull`);
  const r = await install(ctx);
  if (!r.updated) {
    if (ctx.json) return printJson({ updated: false, version: VERSION, latest: r.latest, file });
    return out(`mosaic ${VERSION} is the newest${r.latest !== VERSION ? ` (${ctx.url} has ${r.latest})` : ''}; nothing to do.`);
  }
  if (ctx.json) return printJson({ updated: true, from: VERSION, to: r.to, file });
  out(`Updated mosaic ${VERSION} -> ${r.to} (${file})`);
}

/** Put the newest command line in place of this file, in one step, once it parses and runs. Throws Fail and changes nothing when it can't. */
async function install(ctx) {
  const file = selfFile();
  let r;
  try { r = await fetch(`${ctx.url}/cli/mosaic.mjs`, { headers: { 'x-mosaic-client': `mosaic-cli/${VERSION}`, 'user-agent': `mosaic-cli/${VERSION}` } }); }
  catch (e) { throw new Fail(`can't reach ${ctx.url}: ${e.cause?.code || e.cause?.message || e.message}`); }
  const text = r.ok ? await r.text() : '';
  const latest = /^const VERSION = '(\d+\.\d+\.\d+)';$/m.exec(text)?.[1];
  if (!r.ok || !text.startsWith('#!/usr/bin/env node') || !latest) throw new Fail(`${ctx.url}/cli/mosaic.mjs is not the mosaic command line (${r.status}); nothing was changed`);
  if (!newer(latest, VERSION)) return { updated: false, latest };
  // The new file goes beside the old one, is checked, and then takes its place in one step.
  const tmp = join(dirname(file), `.mosaic-${process.pid}.mjs`);
  try {
    writeFileSync(tmp, text, { mode: statSync(file).mode & 0o777 });
    const check = spawnSync(process.execPath, ['--check', tmp], { encoding: 'utf8' });
    if (check.status !== 0) throw new Fail(`the new version doesn't parse; nothing was changed\n${check.stderr.trim()}`);
    const said = spawnSync(process.execPath, [tmp, '--version'], { encoding: 'utf8', env: { ...process.env, MOSAIC_NO_UPDATE_CHECK: '1' } });
    if (said.status !== 0 || said.stdout.trim() !== latest) throw new Fail(`the new version doesn't run (it said "${(said.stdout || said.stderr).trim()}"); nothing was changed`);
    renameSync(tmp, file);
  } catch (e) {
    try { unlinkSync(tmp); } catch { /* not made */ }
    if (e instanceof Fail) throw e;
    throw new Fail(`can't replace ${file}: ${e.code === 'EACCES' || e.code === 'EPERM' ? 'permission denied; run the install script again' : e.message}`);
  }
  try { writeFileSync(checkFile_(), `${JSON.stringify({ url: ctx.url, checked_at: new Date().toISOString(), latest })}\n`); } catch { /* fine */ }
  return { updated: true, to: latest, latest };
}

// ---- help and running ------------------------------------------------------------------------------------------

const GLOBAL = { json: 'Machine output: the API\'s own JSON', url: `Use another Mosaic (default ${DEFAULT_URL})`, help: 'Show help' };

function mainHelp() {
  const lines = ['mosaic: read Mosaic and propose changes to it from the command line.', '', 'Usage: mosaic <command> [options]'];
  const all = Object.entries(COMMANDS);
  const padded = pad(all.map(([n, c]) => [`  ${n}${c.args ? ` ${c.args}` : ''}`, c.summary]));
  for (const g of ['Sign in', 'Read', 'Propose', 'Files', 'Flag and redact', 'Arbitration (admin)', 'Update']) {
    lines.push('', g);
    all.forEach(([, c], i) => { if (c.group === g) lines.push(padded[i]); });
  }
  lines.push('', 'Every command takes --json (machine output), --url (another Mosaic) and --help.',
    `Settings: ${configFile()}. MOSAIC_URL and MOSAIC_KEY override them.`,
    'Stamps: after mosaic stamp key add, what you propose, edit, suggest and merge from here is signed by you.',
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
  example: { type: 'boolean' }, change: { type: 'string' }, column: { type: 'string' }, replace: { type: 'boolean' },
  where: { type: 'string', multiple: true }, sort: { type: 'string' }, fields: { type: 'string' }, all: { type: 'boolean' }, format: { type: 'string' },
  by: { type: 'string' }, table: { type: 'string' },
  item: { type: 'string' }, reason: { type: 'string' }, columns: { type: 'string' }, flag: { type: 'string' }, after: { type: 'string' }, accept: { type: 'boolean' }, on: { type: 'string' },
  description: { type: 'string' }, required: { type: 'boolean' }, to: { type: 'string' }, choices: { type: 'string' },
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
  // A value that starts with a dash, like --sort -year, belongs to its option when it isn't an option itself.
  const args = [];
  const shorts = new Map(Object.entries(OPTIONS).filter(([, o]) => o.short).map(([k, o]) => [o.short, k]));
  const known = (x) => (x.startsWith('--') ? Object.hasOwn(OPTIONS, x.slice(2).split('=')[0]) : shorts.has(x.slice(1, 2)));
  for (let i = 1; i < argv.length; i++) {
    const x = argv[i], next = argv[i + 1];
    const opt = x.startsWith('--') ? x.slice(2) : x.length === 2 && x[0] === '-' ? shorts.get(x[1]) : null;
    if (opt && OPTIONS[opt]?.type === 'string' && !x.includes('=') && typeof next === 'string' && next.length > 1 && next.startsWith('-') && next !== '--' && !known(next)) {
      args.push(`--${opt}=${next}`);
      i++;
    } else args.push(x);
  }
  let parsed;
  try { parsed = parseArgs({ args, options: OPTIONS, allowPositionals: true, strict: true }); }
  catch (e) { throw usage(`${e.message.replace(/\. To specify.*$/s, '')}; mosaic ${name} --help`); }
  const { values: flags, positionals } = parsed;
  if (flags.help) return out(commandHelp(name));
  for (const k of Object.keys(flags)) if (!(k in GLOBAL) && !(k in (cmd.options ?? {}))) throw usage(`mosaic ${name} has no option --${k}; mosaic ${name} --help`);
  const ctx = context(flags);
  // Whether a newer command line is out: asked beside the command, never in its way, and never with --json.
  const check = ctx.json || name === 'update' || process.env.MOSAIC_NO_UPDATE_CHECK ? null : updateCheck(ctx);
  try {
    await cmd.run(ctx, positionals, flags);
    let line = check && await Promise.race([check.run, new Promise((ok) => setTimeout(ok, 500, null).unref())]);
    if (line?.pending) line = await Promise.race([line.pending, new Promise((ok) => setTimeout(ok, 20_000, null).unref())]);
    if (line) process.stderr.write(`${line}\n`);
  } finally { check?.stop(); }
}

main(process.argv.slice(2)).catch((e) => {
  const json = process.argv.includes('--json');
  if (!(e instanceof Fail)) { process.stderr.write(`mosaic: ${e?.stack ?? e}\n`); process.exitCode = 1; return; }
  if (json) process.stderr.write(`${JSON.stringify({ error: e.message, status: e.status || undefined, detail: e.detail, hint: e.hint })}\n`);
  else process.stderr.write(`mosaic: ${e.message}\n${e.hint ? `${e.hint}\n` : ''}`);
  process.exitCode = e.code;
});
