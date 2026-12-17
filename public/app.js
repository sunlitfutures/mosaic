// The preview page: tables and rows, every version, the log, accounts, and edit proposals with stacked suggestions.
// Plain script, no build step. It reads the API and redraws itself when anything changes.
'use strict';
const main = document.getElementById('main');
const live = document.getElementById('live');
const acct = document.getElementById('acct');
let tableSpecs = null;
let head = null;
let me = { current: null, accounts: [], vouched: false };

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
async function api(path, body) {
  let r;
  try { r = await fetch(`/api/${path}`, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); }
  catch { throw Object.assign(new Error('Mosaic can’t be reached right now. Check your connection, then try again.'), { status: 0 }); }
  const out = await r.json().catch(() => ({}));
  if (!r.ok) {
    // A server error or a page from a proxy says nothing useful: say it plainly instead.
    const msg = r.status >= 500 && (!out.error || out.error === 'something went wrong') ? 'Something went wrong on Mosaic’s side. Try again in a moment.'
      : out.error || (r.status === 429 ? 'Too many tries; wait a moment and try again.' : `Mosaic answered with an error (${r.status}). Try again in a moment.`);
    throw Object.assign(new Error(msg), { status: r.status });
  }
  return out;
}
const get = (path) => api(path);
const when = (iso) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const MENTION = /\[\[([0-9a-hjkmnp-tv-z]{10})(?:\|([^\]\n]{1,200}))?\]\]/g;
const linkify = (s) => esc(s).replace(/https?:\/\/[^\s<]+/g, (u) => `<a href="${u}" target="_blank" rel="noopener noreferrer">${u}</a>`);

// Words people read: no "canon", no op names.
const OP_WORDS = { type_add: 'New table', type_edit: 'Change table', field_add: 'New column', field_edit: 'Change column', put: 'Edit', delete: 'Delete', restore: 'Restore' };
const plainWords = (s) => String(s)
  .replace(/\bthe canon\b/gi, 'Mosaic').replace(/\bcanon\b/gi, 'Mosaic')
  .replace(/\b(type_add|type_edit|field_add|field_edit)\b/g, (m) => OP_WORDS[m].toLowerCase())
  .replace(/"(put|delete|restore)"/g, (_, m) => `"${OP_WORDS[m].toLowerCase()}"`);
const ROW_ID_IN_TEXT = /\b[0-9a-hjkmnp-tv-z]{10}\b/g;
// Error and problem text as HTML: plain words, and every bare row id that is a real row becomes a link with its title.
async function richText(msg) {
  const s = plainWords(msg);
  const ids = [...new Set(s.match(ROW_ID_IN_TEXT) ?? [])];
  let t = {};
  if (ids.length) t = await titlesFor(ids).catch(() => ({}));
  return esc(s).replace(ROW_ID_IN_TEXT, (id) => t[id] ? `<a href="#/r/${id}">${esc(t[id].title)}</a> <span class="muted small">(${esc(t[id].table)})</span>` : id);
}
// Show an error right where it happened, and bring it into view on a small screen.
async function showError(el, msg) {
  if (!el) return;
  el.innerHTML = msg ? await richText(msg) : '';
  el.hidden = !msg;
  if (msg) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
}
const headerHeight = () => document.querySelector('header')?.getBoundingClientRect().height ?? 0;
// Scroll so an element's top sits just under the sticky header.
function scrollUnderHeader(el) {
  const top = el.getBoundingClientRect().top + window.scrollY - headerHeight() - 12;
  window.scrollTo({ top, behavior: 'smooth' });
}

// ---- drafts: half-filled forms survive leaving the page, Back, and a refresh --------------------------------------

const draftKey = (form) => `mosaic.draft:${location.hash.split('?')[0]}:${form.dataset.draft}`;
function readDraft(form) { try { return JSON.parse(sessionStorage.getItem(draftKey(form)) ?? 'null'); } catch { return null; } }
function saveDraft(form) {
  const d = {};
  let any = false;
  for (const el of form.elements) {
    if (!el.name || el.type === 'submit' || el.type === 'button') continue;
    if (el.type === 'checkbox' || el.type === 'radio') { d[`${el.name}\u0000${el.value}`] = el.checked; any = true; }
    else { d[el.name] = el.value; any = true; }
  }
  for (const x of form.querySelectorAll('[data-left-out]')) d[`left-out\u0000${x.dataset.leftOut}`] = x.classList.contains('out');
  if (any) sessionStorage.setItem(draftKey(form), JSON.stringify(d));
}
function clearDraft(form) { sessionStorage.removeItem(draftKey(form)); }
// Put a saved draft back. Selects fire change so whatever depends on them redraws before later fields are filled.
function restoreDraft(form, d = readDraft(form)) {
  if (!d) return false;
  for (const el of [...form.elements]) {
    if (!el.name) continue;
    if (el.type === 'checkbox' || el.type === 'radio') { const k = `${el.name}\u0000${el.value}`; if (k in d) el.checked = d[k]; }
    else if (el.name in d && el.value !== d[el.name]) { el.value = d[el.name]; if (el.tagName === 'SELECT') el.dispatchEvent(new Event('change', { bubbles: true })); }
  }
  for (const x of form.querySelectorAll('[data-left-out]')) { const k = `left-out\u0000${x.dataset.leftOut}`; if (k in d) x.classList.toggle('out', d[k]); }
  form.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
}
function keepDrafts(form, name) {
  form.dataset.draft = name;
  form.addEventListener('input', () => saveDraft(form));
  form.addEventListener('change', () => saveDraft(form));
}

async function specs(fresh) {
  if (!tableSpecs || fresh) tableSpecs = await get('tables');
  return tableSpecs;
}
const specOf = (all, name) => all.find((t) => t.name === name || t.id === name || (t.spec.aliases || []).includes(name))?.spec;

function pointers(spec, fields) {
  const ids = new Set();
  for (const f of spec.fields) {
    const v = fields[f.name];
    if (v == null) continue;
    if (f.datatype === 'link' && typeof v === 'string') ids.add(v);
    else if (f.datatype === 'links' && Array.isArray(v)) v.forEach((x) => ids.add(x));
    else if (typeof v === 'string') for (const m of v.matchAll(MENTION)) ids.add(m[1]);
  }
  return [...ids].filter((x) => /^[0-9a-hjkmnp-tv-z]{10}$/.test(x));
}
// Files (src/files.ts): what each sha256 is, its name, type and size, fetched once and kept.
const fileMeta = {};
const SHA = /^[0-9a-f]{64}$/;
function fileRefs(spec, fields) {
  const out = [];
  for (const f of spec.fields) {
    const v = fields[f.name];
    if (f.datatype === 'file' && typeof v === 'string') out.push(v);
    else if (f.datatype === 'files' && Array.isArray(v)) out.push(...v);
  }
  return out.filter((x) => SHA.test(x));
}
async function loadFiles(shas) {
  const want = [...new Set(shas)].filter((x) => SHA.test(x) && !fileMeta[x]);
  for (let i = 0; i < want.length; i += 200) Object.assign(fileMeta, await get(`files?ids=${want.slice(i, i + 200).join(',')}`).catch(() => ({})));
}
const FILE_TYPES = { 'application/pdf': 'PDF', 'image/png': 'PNG image', 'image/jpeg': 'JPEG image', 'image/gif': 'GIF image', 'image/webp': 'WebP image', 'text/plain': 'text', 'text/csv': 'CSV', 'application/json': 'JSON',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'Word', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'Excel', 'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'PowerPoint' };
const FILE_ACCEPT = '.pdf,.png,.jpg,.jpeg,.gif,.webp,.txt,.md,.csv,.json,.docx,.xlsx,.pptx';
const MAX_FILE = 25 * 1024 * 1024;
const bytesWords = (n) => n < 1024 ? plural(n, 'byte') : n < 1024 * 1024 ? `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;
// A file by its name, type and size. Images and PDFs open in a new tab; anything else downloads.
function fileLink(sha) {
  const m = fileMeta[sha];
  if (!m) return `<span class="mono" title="${esc(sha)}">${esc(String(sha).slice(0, 12))}…</span> <span class="muted small">(a file Mosaic doesn’t have)</span>`;
  if (m.redacted) return `${redactedHtml(m.redacted.note)} <span class="muted small mono" title="${esc(sha)}">${esc(String(sha).slice(0, 12))}…</span>`;
  const opens = m.type === 'application/pdf' || m.type.startsWith('image/');
  return `<a href="/api/files/${m.sha256}" ${opens ? 'target="_blank" rel="noopener"' : `download="${esc(m.name)}"`}>${esc(m.name)}</a> <span class="muted small">${esc(FILE_TYPES[m.type] ?? m.type)} · ${bytesWords(m.size)}</span>`;
}
// Upload one file; Mosaic answers with its sha256, name, type and size. The same bytes again are the same file.
async function uploadFile(file) {
  if (file.size > MAX_FILE) throw new Error(`${file.name} is ${bytesWords(file.size)}; a file can be at most 25 MB.`);
  let r;
  try { r = await fetch(`/api/files?name=${encodeURIComponent(file.name)}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: file }); }
  catch { throw new Error('Mosaic can’t be reached right now. Check your connection, then try again.'); }
  const out = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${file.name}: ${out.error || `Mosaic answered with an error (${r.status}).`}`);
  fileMeta[out.sha256] = out;
  return out;
}
async function titlesFor(ids) { const u = [...new Set(ids)]; return u.length ? get(`titles?ids=${u.join(',')}`) : {}; }
// Names of rows a proposal makes, by their key ($br), so a link to one reads "Brazil (new)".
let newRowNames = {};
const rowLink = (id, t) => id.startsWith('$') ? `${esc(newRowNames[id] ?? id)} <span class="kind">new</span>`
  : `<a href="#/r/${encodeURIComponent(id)}">${esc(t?.[id]?.title ?? id)}</a>${t?.[id]?.deleted ? ' <span class="deleted">(deleted)</span>' : ''}`;

// A value, file, comment or proposal a redaction hides reads as its note, never as what it held (docs/arbitration.md).
const isRedacted = (v) => Boolean(v && typeof v === 'object' && !Array.isArray(v) && v.redacted);
const redactedHtml = (noteText) => `<span class="redacted">${esc(noteText)}</span>`;

function show(f, v, t) {
  if (v == null || v === '') return '<span class="muted">—</span>';
  if (isRedacted(v)) return redactedHtml(v.note);
  switch (f.datatype) {
    case 'link': return typeof v === 'string' && (/^[0-9a-hjkmnp-tv-z]{10}$/.test(v) || v.startsWith('$')) ? rowLink(v, t) : `<span class="err">${esc(JSON.stringify(v))}</span>`;
    case 'links': return Array.isArray(v) ? v.map((id) => rowLink(String(id), t)).join(', ') : esc(JSON.stringify(v));
    case 'list': return Array.isArray(v) ? v.map(esc).join(', ') : esc(JSON.stringify(v));
    case 'file': return typeof v === 'string' && SHA.test(v) ? fileLink(v) : `<span class="err">${esc(JSON.stringify(v))}</span>`;
    case 'files': return Array.isArray(v) ? v.map((x) => (SHA.test(x) ? fileLink(x) : esc(JSON.stringify(x)))).join('<br>') : esc(JSON.stringify(v));
    case 'boolean': return v ? 'Yes' : 'No';
    case 'url': return typeof v !== 'string' || !/^https?:\/\//i.test(v) ? esc(typeof v === 'string' ? v : JSON.stringify(v)) : `<a href="${esc(v)}" rel="noopener noreferrer" target="_blank">${esc(v)}</a>`;
    case 'number': case 'integer': return `<span class="mono">${esc(Math.abs(v) < 10000 ? String(v) : Number(v).toLocaleString())}</span>`;
    case 'text': return esc(v).replace(MENTION, (_, id, words) => `<a href="#/r/${id}">${words ? words : esc(t?.[id]?.title ?? id)}</a>`).replace(/\n/g, '<br>');
    default: return esc(typeof v === 'string' ? v : JSON.stringify(v));
  }
}
// Text as people read it: mentions become links, line breaks stay.
const textHtml = (v, t) => esc(v).replace(MENTION, (_, id, words) => `<a href="#/r/${id}">${words ? words : esc(t?.[id]?.title ?? id)}</a>`).replace(/\n/g, '<br>');
const counts = (d) => `<span class="counts"><span class="add">+${d.added.toLocaleString()}</span> <span class="rem">−${d.removed.toLocaleString()}</span></span>`;
// Exactly what changed in one value: text shows only the words and letters that changed; anything else is one whole value.
function changeHtml(f, before, after, t) {
  if (f.datatype === 'text' && (typeof before === 'string' || before == null) && typeof after === 'string') {
    const d = mosaicDiff.diff(before ?? '', after);
    const body = d.pieces.map(([op, x]) => op === '=' ? textHtml(x, t) : op === '-' ? `<del>${textHtml(x, t)}</del>` : `<ins>${textHtml(x, t)}</ins>`).join('');
    return `<div class="diff">${body}</div>${counts(d)}`;
  }
  return `<div class="diff">${before == null ? '' : `<del>${show(f, before, t)}</del> → `}<ins>${after == null ? '<span class="muted">nothing</span>' : show(f, after, t)}</ins></div>`;
}
const titleOf = (spec, fields, id) => {
  const f = spec.fields.find((f) => f.datatype === 'text' && typeof fields[f.name] === 'string');
  return f ? fields[f.name] : id;
};
const STATES = { open: 'Open', merged: 'Merged', accepted: 'Accepted', rejected: 'Rejected', withdrawn: 'Withdrawn', declined: 'Declined', closed: 'Closed' };
const stateBadge = (s) => `<span class="badge b-${esc(s)}">${STATES[s] || esc(s)}</span>`;
const waitingBadge = (p) => p.state === 'open' && p.waiting ? '<span class="badge b-wait" title="Arbitration hasn’t acted on its newest revision yet">Waiting for Arbitration</span>' : '';
const checksBadge = (c) => c == null ? '' : c.ok ? '<span class="badge b-pass">Checks pass</span>' : `<span class="badge b-fail">Checks fail${c.problems > 1 ? ` (${c.problems})` : ''}</span>`;
// A person's photo, or their initials when they have none.
const initials = (name) => esc(String(name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase());
const avatar = (person, name, size = 24) => `<span class="avatar" style="width:${size}px;height:${size}px;font-size:${Math.round(size * 0.42)}px"><span>${initials(name)}</span>${person ? `<img src="/api/photo/${esc(person)}" alt="" loading="lazy" onerror="this.remove()">` : ''}</span>`;
// Proposing, suggesting and commenting need an account that someone already vouched for.
const canWrite = () => Boolean(me.current && me.vouched);
const needSignIn = () => me.unknown ? `<div class="box">Mosaic can’t be reached right now, so it can’t tell whether you’re signed in. This page tries again by itself.</div>`
  : me.current && me.email_verified === false && !me.vouched
  ? `<div class="box">To propose, suggest or comment, first <a href="#/account">verify your email</a> with the code we sent you. Then you need a vouch from someone already vouched.</div>`
  : me.current
  ? `<div class="box">To propose, suggest or comment you need a vouch from someone already vouched. Share <a href="#/people/${esc(me.current.id)}">your page</a> with someone who knows you.</div>`
  : `<div class="box">To propose, suggest or comment, <a href="#/signin">sign in</a> or <a href="#/signup">make an account</a>.</div>`;

// ---- accounts --------------------------------------------------------------------------------------------------

// ---- flags and redactions (docs/arbitration.md) ------------------------------------------------------------------
// A vouched account flags a row version, a proposal, a comment or a file for Arbitration, the admin account, which
// redacts it or dismisses the flag. Signed in as the admin account, the same buttons redact and undo.
function modControls(thing, redacted) {
  const admin = me.current?.admin;
  if (redacted) return admin ? `<button type="button" class="linkbtn small" data-mod="unredact" data-thing="${esc(thing)}">Undo redaction…</button>` : '';
  if (admin) return `<button type="button" class="linkbtn small" data-mod="redact" data-thing="${esc(thing)}">Redact…</button>`;
  return canWrite() ? `<button type="button" class="linkbtn small" data-mod="flag" data-thing="${esc(thing)}" title="Ask Arbitration to look at this">Flag</button>` : '';
}
const MOD_WORDS = {
  flag: { h: 'Flag this for Arbitration', p: 'Say what in it must not be shown, and why. Arbitration decides: it hides it, with its reason shown in its place, or leaves it as it is.', go: 'Flag it', done: 'Flagged. Arbitration will decide; if it hides this, its reason shows here.' },
  redact: { h: 'Redact this', p: 'It will be hidden everywhere it is read, with “Redacted by Arbitration” and your reason in its place. Nothing is deleted, and it can be undone. Open flags on it are decided with it.', go: 'Redact it' },
  unredact: { h: 'Undo this redaction', p: 'It shows again everywhere. Say why; the undo is kept with the redaction for good.', go: 'Show it again' },
};
function openModPanel(b) {
  const kind = b.dataset.mod, thing = b.dataset.thing, w = MOD_WORDS[kind];
  if (!w) return;
  for (const x of main.querySelectorAll('.modpanel')) x.remove();
  const f = document.createElement('form');
  f.className = `box modpanel${kind === 'unredact' ? '' : ' badbox'}`;
  f.innerHTML = `<h3>${esc(w.h)}</h3><p class="muted small">${esc(w.p)}</p>
    <textarea name="why" rows="3" maxlength="1000" placeholder="Why"></textarea>
    <div class="actions"><button class="btn${kind === 'flag' ? '' : ' danger'}">${esc(w.go)}</button><button type="button" class="btn" data-cancel>Cancel</button></div><div class="err" hidden></div>`;
  (b.closest('.modhost, .comment, .ver') ?? b.parentElement).append(f);
  f.querySelector('[data-cancel]').onclick = () => f.remove();
  f.elements.why.focus({ preventScroll: true });
  f.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  f.onsubmit = async (e) => {
    e.preventDefault();
    const reason = f.elements.why.value.trim();
    if (reason.length < 3) return showError(f.querySelector('.err'), 'Say why, in a few words.');
    const go = f.querySelector('button:not([data-cancel])');
    go.disabled = true;
    try {
      if (kind === 'flag') {
        await api('flags', { thing, reason });
        f.className = 'box modpanel good';
        f.innerHTML = `<div>${esc(w.done)}</div>`;
        b.replaceWith(Object.assign(document.createElement('span'), { className: 'muted small', textContent: 'Flagged' }));
        return;
      }
      await api(kind === 'redact' ? 'redactions' : 'redactions/undo', { thing, reason });
      await route();
    } catch (x) { go.disabled = false; showError(f.querySelector('.err'), x.message); }
  };
}
main.addEventListener('click', (e) => { const b = e.target.closest('[data-mod]'); if (b) openModPanel(b); });

async function loadMe() { me = await get('me'); drawAcct(); }
// On first load a failed /api/me still draws the page, signed out; poll() says Offline.
// poll() tries again once Mosaic answers.
const firstMe = () => loadMe().catch(() => { me = { current: null, accounts: [], unknown: true }; drawAcct(); });
function drawAcct() {
  if (!me.current) { acct.innerHTML = `<a class="btn" href="#/signin">Sign in</a>`; return; }
  acct.innerHTML = `<button class="who" id="who">${avatar(me.current.id, me.current.name, 22)}<span class="who-name">${esc(me.current.name)}${me.current.admin ? ' · admin' : ''}</span> ▾</button>
    <div class="menu" id="menu" hidden>
      ${me.accounts.map((a) => `<button data-switch="${a.id}" class="${a.id === me.current.id ? 'cur' : ''}">${esc(a.name)} <span class="muted small">@${esc(a.username)}${a.admin ? ' · admin' : ''}</span></button>`).join('')}
      <hr><a href="#/signin">Add another account</a><a href="#/people/${me.current.id}">Your page</a><a href="#/proposals?person=${me.current.id}">My proposals</a><a href="#/account">Your account</a><a href="#/keys">Keys for agents</a>
      <button id="signout">Sign out of ${esc(me.current.name)}</button>
      <div class="err small" id="menuerr" hidden></div>
    </div>`;
  const menu = document.getElementById('menu');
  document.getElementById('who').onclick = (e) => { e.stopPropagation(); menu.hidden = !menu.hidden; };
  menu.onclick = async (e) => {
    const b = e.target.closest('[data-switch]');
    try {
      if (b) { me = await api('switch', { account: b.dataset.switch }); drawAcct(); route(); }
      if (e.target.id === 'signout') { me = await api('signout', {}); drawAcct(); route(); }
    } catch (x) { const m = document.getElementById('menuerr'); if (m) { m.textContent = x.message; m.hidden = false; menu.hidden = false; } }
  };
}
document.addEventListener('click', () => { const m = document.getElementById('menu'); if (m) m.hidden = true; });

// Shrink a chosen picture to a 256 by 256 square (cropped from the middle), as a JPEG data URL.
function squarePhoto(file) {
  return new Promise((ok, no) => {
    if (!file || !/^image\//.test(file.type)) return no(new Error('pick a picture: a JPEG, PNG or WebP'));
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = c.height = 256;
      const side = Math.min(img.naturalWidth, img.naturalHeight);
      c.getContext('2d').drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, 256, 256);
      URL.revokeObjectURL(img.src);
      ok(c.toDataURL('image/jpeg', 0.85));
    };
    img.onerror = () => no(new Error('that picture can’t be read; try another'));
    img.src = URL.createObjectURL(file);
  });
}
function photoPicker(id, current) {
  return `<div class="photo-pick"><span class="avatar big" id="${id}-show">${current ? `<img src="${esc(current)}" alt="">` : '<span>+</span>'}</span>
    <label class="btn">Choose a photo<input type="file" accept="image/*" id="${id}" hidden></label></div>`;
}
function wirePhoto(id, onPhoto) {
  document.getElementById(id).onchange = async (e) => {
    try { const url = await squarePhoto(e.target.files[0]); document.getElementById(`${id}-show`).innerHTML = `<img src="${url}" alt="">`; onPhoto(url); }
    catch (err) { onPhoto(null, err.message); }
  };
}

const goBack = () => { location.hash = sessionStorage.getItem('mosaic.back') || '#/'; };

// Sign in with a username and password, or with a code sent to your email.
function authPage(kind, by) {
  if (kind === 'signup') return signupPage();
  const byCode = by === 'code';
  main.innerHTML = `<h1>Sign in</h1>
    <p class="muted">Signing in adds an account to this browser. You can switch between accounts from the top right.</p>
    ${byCode ? `<form class="stack" id="ef">
        <label>Email <span class="hint">the one on your account</span><input type="email" name="email" autocomplete="email" required></label>
        <div><button class="btn primary">Email me a code</button></div>
        <div class="err" id="ee" hidden></div>
      </form>
      <form class="stack" id="cf" hidden>
        <p id="cto"></p>
        ${codeInput()}
        <div><button class="btn primary">Sign in</button> <button type="button" class="btn" id="again">Send a new code</button> <span class="muted small" id="csent" hidden></span></div>
        <div class="err" id="ce" hidden></div>
      </form>
      <p class="small"><a href="#/signin">Sign in with your password instead</a></p>`
    : `<form class="stack" id="f">
        <label>Username<input type="text" name="username" autocomplete="username" required></label>
        <label>Password<input type="password" name="password" autocomplete="current-password" required></label>
        <div><button class="btn primary">Sign in</button></div>
        <div class="err" id="e" hidden></div>
      </form>
      <p class="small"><a href="#/signin?by=code">Sign in with a code sent to your email instead</a></p>`}
    <p class="small">New here? <a href="#/signup">Make an account</a></p>`;
  if (!byCode) {
    const f = document.getElementById('f');
    f.onsubmit = async (e) => {
      e.preventDefault();
      try { me = await api('signin', Object.fromEntries(new FormData(f))); drawAcct(); goBack(); }
      catch (err) { showError(document.getElementById('e'), err.message); }
    };
    return;
  }
  const ef = document.getElementById('ef'), cf = document.getElementById('cf');
  let email = '';
  const ask = async (errEl) => {
    const r = await api('signin/code', { email });
    document.getElementById('cto').innerHTML = `If <b>${esc(r.to)}</b> is the email on a Mosaic account, a 6-digit code is on its way. Enter it here. It works for 15 minutes.`;
  };
  ef.onsubmit = async (e) => {
    e.preventDefault();
    email = String(new FormData(ef).get('email') ?? '').trim();
    try { await ask(); ef.hidden = true; cf.hidden = false; cf.querySelector('input').focus(); }
    catch (x) { showError(document.getElementById('ee'), x.message); }
  };
  document.getElementById('again').onclick = async () => {
    try { await ask(); document.getElementById('ce').hidden = true; const m = document.getElementById('csent'); m.textContent = 'Sent'; m.hidden = false; }
    catch (x) { showError(document.getElementById('ce'), x.message); }
  };
  cf.onsubmit = async (e) => {
    e.preventDefault();
    try { me = await api('signin', { email, code: new FormData(cf).get('code') }); drawAcct(); goBack(); }
    catch (x) { showError(document.getElementById('ce'), x.message); }
  };
}

// ---- emailed codes ----------------------------------------------------------------------------------------------

const codeInput = () => `<label>Code <span class="hint">the 6 digits in the email</span><input type="text" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="7" required></label>`;

// The box that asks for the code that verifies your email, with a way to send another. pr is GET /api/account.
function verifyHtml(pr) {
  const to = pr.email_new ?? pr.email;
  const why = pr.email_new ? `Your email stays ${esc(pr.email ?? 'empty')} until you do.`
    : me.vouched ? 'Your vouch stands meanwhile.' : 'Until you do, nobody can vouch for you, so you can read but not propose.';
  return `<div class="box" id="verify"><h3>Verify your email</h3>
    <p class="small">Enter the 6-digit code we emailed to <b>${esc(to)}</b>, or send a new one. ${why}</p>
    <form class="stack" id="vf">
      ${codeInput()}
      <div><button class="btn primary">Verify</button> <button type="button" class="btn" id="resend">Send a new code</button> <span class="muted small" id="vsent" hidden></span></div>
      <div class="err" id="ve" hidden></div>
    </form></div>`;
}
function wireVerify(done) {
  const f = document.getElementById('vf');
  if (!f) return;
  const err = document.getElementById('ve');
  f.onsubmit = async (e) => {
    e.preventDefault();
    try { await api('email/verify', { code: new FormData(f).get('code') }); await loadMe(); done(); }
    catch (x) { showError(err, x.message); }
  };
  document.getElementById('resend').onclick = async () => {
    try { const r = await api('email/send', {}); err.hidden = true; const m = document.getElementById('vsent'); m.textContent = `Sent to ${r.to}`; m.hidden = false; }
    catch (x) { showError(err, x.message); }
  };
}

// Right after making an account: the code that verifies the email.
async function verifyPage() {
  if (!me.current) { main.innerHTML = `<h1>Verify your email</h1>${needSignIn()}`; return; }
  const pr = await get('account');
  if (pr.email_verified !== false && !pr.email_new) {
    main.innerHTML = `<h1>Verify your email</h1><p>${pr.email ? 'Your email is verified.' : 'This account has no email to verify.'}</p><p><a href="${esc(sessionStorage.getItem('mosaic.back') || '#/')}">Go on</a></p>`;
    return;
  }
  main.innerHTML = `<h1>Check your email</h1>${verifyHtml(pr)}
    <p class="small">Wrong address? Change it on <a href="#/account">your account page</a>.</p>`;
  wireVerify(goBack);
}

function signupPage() {
  let photo = null;
  main.innerHTML = `<h1>Make an account</h1>
    <p class="muted">Register with your real first and last name and a photo of yourself: they show with everything you propose. Your email is never shown to anyone else; we send it a code to check it is yours. To propose, you then need a vouch from someone already vouched.</p>
    <form class="stack" id="f">
      <div class="row2"><label>First name<input type="text" name="first_name" autocomplete="given-name" required maxlength="60"></label>
        <label>Last name<input type="text" name="last_name" autocomplete="family-name" required maxlength="60"></label></div>
      <div><div class="label">Profile photo <span class="hint">a clear photo of you</span></div>${photoPicker('ph')}</div>
      <label>Email <span class="hint">never shown to anyone else</span><input type="email" name="email" autocomplete="email" required></label>
      <label>Username <span class="hint">2 to 30 lowercase letters, digits or _</span><input type="text" name="username" autocomplete="username" required></label>
      <label>Password <span class="hint">at least 8 characters</span><input type="password" name="password" autocomplete="new-password" required minlength="8"></label>
      <div><button class="btn primary">Make the account</button></div>
      <div class="err" id="e" hidden></div>
    </form>
    <p class="small">Have one? <a href="#/signin">Sign in</a></p>`;
  const f = document.getElementById('f');
  const err = document.getElementById('e');
  wirePhoto('ph', (url, problem) => { photo = url; if (problem) showError(err, problem); else err.hidden = true; });
  f.onsubmit = async (e) => {
    e.preventDefault();
    if (!photo) return showError(err, 'add a profile photo of yourself');
    const d = Object.fromEntries(new FormData(f));
    try { me = await api('signup', { ...d, photo }); drawAcct(); location.hash = '#/verify'; }
    catch (x) { showError(err, x.message); }
  };
}

async function accountPage(note) {
  if (!me.current) { main.innerHTML = `<h1>Your account</h1>${needSignIn()}`; return; }
  const pr = await get('account');
  let photo;
  main.innerHTML = `<h1>Your account</h1>
    <p class="muted">@${esc(me.current.username)}${me.current.admin ? ' · admin' : ''}. Your name and photo show with everything you do. Your email is only ever shown to you. <a href="#/people/${me.current.id}">Your public page</a></p>
    ${pr.email_verified === false || pr.email_new ? verifyHtml(pr) : ''}
    ${note ? `<p class="err">${esc(note)}</p>` : ''}
    <form class="stack" id="af">
      <div><div class="label">Profile photo</div>${photoPicker('aph', pr.photo ? `/api/photo/${me.current.id}?t=${Date.now()}` : '')}</div>
      <div class="row2"><label>First name<input type="text" name="first_name" value="${esc(pr.first_name ?? '')}" maxlength="60" ${pr.first_name ? 'required' : ''}></label>
        <label>Last name<input type="text" name="last_name" value="${esc(pr.last_name ?? '')}" maxlength="60" ${pr.last_name ? 'required' : ''}></label></div>
      <label>Email <span class="hint">never shown to anyone else; ${pr.email_new ? `waiting for the code sent to ${esc(pr.email_new)}` : pr.email_verified ? 'verified' : pr.email ? 'not verified yet' : 'a new one gets a code to check it'}</span><input type="email" name="email" autocomplete="email" value="${esc(pr.email ?? '')}" ${pr.email ? 'required' : ''}></label>
      <div><button class="btn primary">Save</button> <span class="muted small" id="saved" hidden>Saved</span></div>
      <div class="err" id="ae" hidden></div>
    </form>
    <p><a href="#/keys">Keys for agents</a> <span class="muted small">Agents should use the command line, not keys: <code>curl -fsSL ${esc(location.origin)}/install | sh</code>, then <code>mosaic login</code>.</span></p>`;
  const f = document.getElementById('af');
  const err = document.getElementById('ae');
  wirePhoto('aph', (url, problem) => { photo = url ?? undefined; if (problem) showError(err, problem); });
  f.onsubmit = async (e) => {
    e.preventDefault();
    const d = Object.fromEntries(new FormData(f));
    const body = {};
    for (const k of ['first_name', 'last_name', 'email']) if ((d[k] ?? '') !== (pr[k] ?? '')) body[k] = d[k];
    if (photo) body.photo = photo;
    try {
      const r = await api('account', body);
      await loadMe();
      // A new email: draw the page again with the box for its code.
      if ('code_sent' in r) return accountPage(r.code_error ? `Saved, but the code couldn’t be sent: ${r.code_error}` : undefined);
      err.hidden = true; document.getElementById('saved').hidden = false;
    } catch (x) { showError(err, x.message); }
  };
  wireVerify(() => accountPage());
}

// ---- tables, rows and the log ------------------------------------------------------------------------------------

async function home() {
  const [all, commits, props] = await Promise.all([specs(true), get('log?limit=6'), get('proposals?state=open')]);
  main.innerHTML = `
    <p class="lede">Mosaic is an open set of facts, kept in tables. Anyone can propose a change, nothing changes until it is merged, and nothing is ever erased.</p>
    <h1>Tables</h1>
    <p class="muted">Each table holds one kind of thing. Every column says what it means. Nothing changes here except through an edit proposal.</p>
    <table><thead><tr><th>Table</th><th class="hide-narrow">What it holds</th><th class="n">Rows</th></tr></thead><tbody>
    ${all.map((t) => `<tr class="click" data-href="#/t/${encodeURIComponent(t.name)}"><td><a href="#/t/${encodeURIComponent(t.name)}">${esc(t.name)}</a></td>
      <td class="hide-narrow muted">${esc(t.description)}</td><td class="n">${t.rows.toLocaleString()}</td></tr>`).join('') || '<tr><td colspan="3" class="muted">No tables yet. <a href="#/propose">Propose the first one</a>.</td></tr>'}
    </tbody></table>
    <h2>Open proposals</h2>${proposalTable(props.slice(0, 6), 'None open right now.')}
    <p class="small"><a href="#/proposals">All proposals</a> · <a href="#/propose">Propose table changes</a></p>
    <h2>Latest commits</h2>${commitTable(commits)}
    <p class="small"><a href="#/log">The whole log</a></p>`;
}

function commitTable(commits) {
  if (!commits.length) return '<p class="muted">No commits yet. Each proposal that merges lands here as one commit.</p>';
  return `<table><thead><tr><th class="n">#</th><th>Why</th><th>Who</th><th class="hide-narrow">When</th></tr></thead><tbody>
    ${commits.map((c) => `<tr class="click" data-href="#/commit/${c.seq}"><td class="n mono"><a href="#/commit/${c.seq}">${c.seq}</a></td><td><a class="quiet" href="#/commit/${c.seq}">${esc(c.why.split('\n')[0])}</a>${c.kind === 'schema' ? ' <span class="kind">tables</span>' : ''}</td>
      <td>${(c.authors ?? [c.by]).map((a) => esc(a.name)).join(', ')}</td>
      <td class="hide-narrow muted">${when(c.at)}</td></tr>`).join('')}
    </tbody></table>`;
}

async function commitPage(seq) {
  const c = await get(`commit/${seq}`);
  const ops = { put: 'changed', delete: 'deleted', restore: 'restored' };
  const byTable = {};
  for (const r of c.records) (byTable[r.table] ??= []).push(r);
  const [title, ...rest] = c.message.split('\n');
  main.innerHTML = `<div class="crumbs"><a href="#/log">Log</a></div>
    <h1>${esc(title)} <span class="muted">commit #${c.seq}</span></h1>
    <div class="muted small">${when(c.at)}${c.merged_by ? ` · merged by ${esc(c.merged_by.name)}` : ''}${c.proposal ? ` · from <a href="#/p/${c.proposal.num}?rev=${c.proposal.rev}">proposal #${c.proposal.num}</a>, revision ${c.proposal.rev}` : ''}</div>
    ${rest.join('\n').trim() ? `<div class="box msg">${linkify(rest.join('\n').trim())}</div>` : ''}
    <h2>Written by</h2><p>${c.authors.map((a) => esc(a.name)).join(', ')}</p>
    ${c.records.length ? `<h2>${plural(c.records.length, 'row')} it changed</h2>
      ${Object.entries(byTable).map(([t, rs]) => `<h3 class="small muted">${esc(t)}</h3><ul class="plain">${rs.map((r) => `<li><a href="#/r/${r.id}?v=${r.version}">${esc(r.title)}</a> <span class="muted small">version ${r.version}${r.op !== 'put' ? `, ${ops[r.op] ?? esc(r.op)}` : r.version === 1 ? ', new' : ''}</span></li>`).join('')}</ul>`).join('')}` : ''}
    ${c.tables.length ? `<h2>${plural(c.tables.length, 'table')} it changed</h2><ul class="plain">${c.tables.map((t) => `<li><a href="#/t/${encodeURIComponent(t.name)}">${esc(t.name)}</a> <span class="muted small">version ${t.version}${t.version === 1 ? ', new' : ''}</span></li>`).join('')}</ul>` : ''}
    <details><summary>Fingerprint</summary><div class="mono small">${esc(c.hash)}</div>${c.parent ? `<div class="mono small muted">after ${esc(c.parent)}</div>` : ''}</details>`;
}

async function logPage() {
  const commits = await get('log?limit=200');
  main.innerHTML = `<h1>Log</h1><p class="muted">Every commit, newest first. Each is the merge of one edit proposal, and records the fingerprint of the commit before it, so the history can't be quietly changed. Open one to see every row it changed.</p>
    ${commitTable(commits)}
    ${commits.length ? `<details><summary>Fingerprints</summary><ul class="plain mono small">${commits.map((c) => `<li>#${c.seq} ${esc(c.hash)}</li>`).join('')}</ul></details>` : '<p class="small"><a href="#/proposals?state=open">See open proposals</a></p>'}`;
}

async function tablePage(name, q) {
  const all = await specs();
  const spec = specOf(all, name) ?? specOf(await specs(true), name);
  if (!spec) throw new Error(`No table named “${name}”.`);
  const data = await get(`rows?table=${encodeURIComponent(name)}&limit=500${q ? `&q=${encodeURIComponent(q)}` : ''}`);
  const shown = spec.fields.slice(0, 4);
  const [t] = await Promise.all([titlesFor(data.rows.flatMap((r) => pointers({ fields: shown }, r.fields))), loadFiles(data.rows.flatMap((r) => fileRefs({ fields: shown }, r.fields)))]);
  main.innerHTML = `
    <div class="crumbs"><a href="#/">Tables</a></div>
    <h1>${esc(spec.name)}</h1><p class="muted">${esc(spec.description)}</p>
    <div class="actions"><a class="btn" href="#/t/${encodeURIComponent(spec.name)}/new">Propose a new row</a></div>
    <details><summary>${plural(spec.fields.length, 'column')}</summary>
      <table style="margin-top:8px"><thead><tr><th>Column</th><th>Kind</th><th>What it means</th></tr></thead><tbody>
      ${spec.fields.map((f) => `<tr><td>${esc(f.name)}${f.required ? ' <span class="muted small">required</span>' : ''}</td>
        <td><span class="kind">${esc(f.datatype === 'enum' ? 'picklist' : f.datatype)}${f.to ? ` → ${esc(all.find((x) => x.id === f.to)?.name ?? f.to)}` : ''}</span></td>
        <td class="muted">${esc(f.description)}${f.options ? `<div class="small">${f.options.map(esc).join(' · ')}</div>` : ''}</td></tr>`).join('')}
      </tbody></table></details>
    <input type="search" id="q" placeholder="Search ${esc(spec.name)}" value="${esc(q ?? '')}">
    <table><thead><tr>${shown.map((f) => `<th>${esc(f.name)}</th>`).join('')}<th class="n hide-narrow">Version</th></tr></thead><tbody>
    ${data.rows.map((r) => `<tr class="click" data-href="#/r/${r.id}">${shown.map((f, i) => `<td>${i === 0 && f.datatype !== 'file' && f.datatype !== 'files' ? `<a href="#/r/${r.id}">${show(f, r.fields[f.name], t)}</a>` : show(f, r.fields[f.name], t)}</td>`).join('')}
      <td class="n hide-narrow mono">v${r.version}</td></tr>`).join('') || `<tr><td colspan="${shown.length + 1}" class="muted">${q ? 'Nothing matches.' : 'No rows yet.'}</td></tr>`}
    </tbody></table>`;
  const box = document.getElementById('q');
  let timer;
  // Searching replaces this page's place in history, so Back leaves the table instead of stepping through each pause.
  box.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { history.replaceState(history.state, '', `#/t/${encodeURIComponent(name)}${box.value ? `?q=${encodeURIComponent(box.value)}` : ''}`); route(); }, 250); });
  if (q) { box.focus(); box.setSelectionRange(box.value.length, box.value.length); }
}

// How much each column changed in one version: "summary +35 −0".
// Only text is counted in characters; a link, number, date or picklist value is one whole value.
function versionCounts(d, h, spec) {
  if (!d) return h.changed.map(esc).join(', ');
  return d.changes.map((c) => {
    const f = spec.fields.find((x) => x.name === c.column);
    return (f && f.datatype !== 'text') || isRedacted(c.from) || isRedacted(c.to) ? esc(c.column) : `${esc(c.column)} ${counts(mosaicDiff.diff(c.from, c.to))}`;
  }).join('<br>');
}

async function rowAuthors(id, spec, hist, perVersion, upto) {
  const props = {};
  await Promise.all([...new Set(hist.map((h) => h.proposal).filter(Boolean))].map(async (n) => { props[n] = await get(`proposal/${n}`).catch(() => null); }));
  const names = {};
  for (const h of hist) for (const a of h.authors ?? [h.by]) names[a.person] = a.name;
  for (const p of Object.values(props)) if (p) for (const x of [p.by, ...p.revisions.map((r) => r.by), ...p.family.map((f) => f.by)]) names[x.person] ??= x.name;
  // Which change in the proposal made this row, then who wrote this column of it.
  const colAuthor = (h, col, values) => {
    const p = h.proposal && props[h.proposal];
    if (p) {
      let i = p.raw.findIndex((op) => op.record === id);
      if (i < 0) {
        let best = -1, score = -1;
        p.raw.forEach((op, j) => {
          if (op.op !== 'put' || op.record !== undefined || specOf(tableSpecs ?? [], op.type)?.name !== spec.name) return;
          let sc = 0;
          for (const [k, x] of Object.entries(op.fields ?? {})) if (JSON.stringify(values[k]) === JSON.stringify(x) || (typeof x === 'string' && x.startsWith('$'))) sc++;
          if (sc > score) { score = sc; best = j; }
        });
        i = best;
      }
      const w = i >= 0 ? p.credit[`${i}.${col}`] ?? p.credit[String(i)] : null;
      if (w) return w;
    }
    return h.by.person;
  };
  const seg = {}, val = {}, people = {}, byVersion = {};
  const person = (w) => (people[w] ??= { person: w, name: names[w] ?? w, chars: 0, values: 0, versions: [] });
  for (const h of [...hist].reverse()) {
    const dd = perVersion[hist.indexOf(h)];
    if (!dd) continue;
    const values = Object.fromEntries(dd.changes.map((c) => [c.column, c.to]));
    // Who wrote this version's values: credited per version on the versions list, whatever version is shown.
    const wrote = byVersion[h.version] = [];
    for (const c of dd.changes) { const w = colAuthor(h, c.column, values); if (!wrote.some((x) => x.person === w)) wrote.push({ person: w, name: names[w] ?? w }); }
    if (h.version > upto) continue;
    for (const c of dd.changes) {
      const f = spec.fields.find((x) => x.name === c.column);
      if (!f) continue;
      const who = colAuthor(h, c.column, values);
      const d = isRedacted(c.from) || isRedacted(c.to) ? { added: 0, removed: 0 } : mosaicDiff.diff(c.from, c.to);
      person(who).versions.push({ version: h.version, proposal: h.proposal, column: c.column, text: f.datatype === 'text', added: d.added, removed: d.removed });
      if (f.datatype === 'text' && (typeof c.to === 'string' || c.to == null)) {
        const old = seg[f.name] ?? [];
        const out = [];
        let si = 0, off = 0;
        const take = (len, keep) => {
          while (len > 0 && si < old.length) {
            const [t, w] = old[si];
            const n = Math.min(t.length - off, len);
            if (keep) out.push([t.slice(off, off + n), w]);
            off += n; len -= n;
            if (off >= t.length) { si++; off = 0; }
          }
        };
        const td = mosaicDiff.diff(typeof c.from === 'string' ? c.from : '', c.to ?? '');
        for (const [op, t] of td.pieces) { if (op === '=') take(t.length, true); else if (op === '-') take(t.length, false); else out.push([t, who]); }
        const merged = [];
        for (const [t, w] of out) { const last = merged[merged.length - 1]; if (last && last[1] === w) last[0] += t; else merged.push([t, w]); }
        seg[f.name] = merged;
      } else if (c.to == null) delete val[f.name]; else val[f.name] = who;
    }
  }
  for (const segs of Object.values(seg)) for (const [t, w] of segs) person(w).chars += mosaicDiff.count(t);
  for (const w of Object.values(val)) person(w).values += 1;
  const list = Object.values(people).filter((x) => x.chars || x.values).sort((a, b) => b.chars - a.chars || b.values - a.values);
  return { seg, val, list, byVersion };
}

// The row's columns; with an author chosen, what they wrote is highlighted.
function fieldsHtml(spec, fields, changed, t, who, blame) {
  return spec.fields.map((f) => {
    let body = show(f, fields[f.name], t);
    // Each file can be flagged (or, by the admin account, redacted) on its own.
    const files = !who && !isRedacted(fields[f.name]) ? fileRefs({ fields: [f] }, fields) : [];
    if (files.length) body = files.map((x) => `<span class="modhost">${fileLink(x)} ${modControls(x, Boolean(fileMeta[x]?.redacted))}</span>`).join('<br>');
    let mine = false;
    if (who && f.datatype === 'text' && blame.seg[f.name]) {
      body = blame.seg[f.name].map(([x, w]) => (w === who ? `<mark>${textHtml(x, t)}</mark>` : textHtml(x, t))).join('');
    } else if (who && blame.val[f.name] === who) mine = true;
    return `<dt>${esc(f.name)}</dt><dd class="${changed.has(f.name) && !who ? 'chg' : ''}${mine ? ' mine' : ''}">${body}</dd>`;
  }).join('');
}

async function rowPage(id, v) {
  const [r, hist, links, all, pending] = await Promise.all([get(`row/${id}${v ? `?version=${v}` : ''}`), get(`history/${id}`), get(`links/${id}`), specs(), get(`proposals?state=open&touches=${id}`)]);
  const perVersion = await Promise.all(hist.slice(0, 30).map((h) => h.op === 'put' ? get(`diff/${id}?to=${h.version}`).catch(() => null) : null));
  const spec = specOf(all, r.table) ?? specOf(await specs(true), r.table);
  const d = r.version > 1 ? await get(`diff/${id}?to=${r.version}`) : null;
  const changed = new Set(d ? d.changes.map((c) => c.column) : []);
  const changedIds = (dd) => (dd ? dd.changes.flatMap((c) => pointers(spec, { [c.column]: c.from }).concat(pointers(spec, { [c.column]: c.to }))) : []);
  const changedFiles = (dd) => (dd ? dd.changes.flatMap((c) => fileRefs(spec, { [c.column]: c.from }).concat(fileRefs(spec, { [c.column]: c.to }))) : []);
  const [t] = await Promise.all([titlesFor([...pointers(spec, r.fields), ...links.map((l) => l.record), ...changedIds(d), ...perVersion.flatMap(changedIds)]),
    loadFiles([...fileRefs(spec, r.fields), ...changedFiles(d), ...perVersion.flatMap(changedFiles)])]);
  const blame = await rowAuthors(id, spec, hist, perVersion, r.version);
  const old = r.version !== r.latest;
  const redactedV = new Set((r.redactions ?? []).map((x) => x.version));
  main.innerHTML = `
    <div class="crumbs"><a href="#/">Tables</a> / <a href="#/t/${encodeURIComponent(r.table)}">${esc(r.table)}</a></div>
    <h1>${esc(titleOf(spec, r.fields, id))}</h1>
    <div class="muted small modhost"><span class="mono">${id}</span> · version ${r.version} of ${r.latest}${r.deleted ? ' · <span class="deleted">deleted</span>' : ''}
      ${r.deleted || redactedV.has(r.version) ? '' : modControls(`${id}@${r.version}`, false)}</div>
    ${r.redactions?.length ? `<div class="box badbox">${r.redactions.map((x) => `<div class="modhost">${x.version === r.version ? 'This version' : `<a href="#/r/${id}?v=${x.version}">Version ${x.version}</a>`}: ${redactedHtml(x.note)} ${modControls(x.thing, true)}</div>`).join('')}
      <div class="muted small">What a redacted version held shows as its note wherever the row still holds it. Nothing was deleted.</div></div>` : ''}
    ${r.latest > 1 ? `<div class="stepper">
      ${r.version > 1 ? `<a class="btn" href="#/r/${id}?v=${r.version - 1}">‹ Version ${r.version - 1}</a>` : '<span></span>'}
      <span class="muted small">${old ? `As it was ${when(hist.find((h) => h.version === r.version)?.at ?? r.at)}` : 'As it is now'}</span>
      ${old ? `<a class="btn" href="#/r/${id}${r.version + 1 === r.latest ? '' : `?v=${r.version + 1}`}">Version ${r.version + 1} ›</a>` : '<span></span>'}
    </div>` : ''}
    ${old ? `<div class="note">You're reading an older version. <a href="#/r/${id}">See it as it is now</a>.</div>` : ''}
    ${!old && !r.deleted ? `<div class="actions"><a class="btn" href="#/r/${id}/edit">Propose an edit</a><a class="btn danger" href="#/r/${id}/delete">Propose deleting it</a></div>` : ''}
    ${pending.length ? `<div class="box"><h3>${pending.length === 1 ? 'An open proposal would change this row' : `${pending.length} open proposals would change this row`}</h3>
      <ul class="plain">${pending.map((x) => `<li><a href="#/p/${x.num}">#${x.num} ${esc(x.title)}</a> ${checksBadge(x.checks)} <span class="muted small">${esc(x.by.name)}</span></li>`).join('')}</ul></div>` : ''}
    <dl class="fields" id="fields">${fieldsHtml(spec, r.fields, changed, t, null, blame)}</dl>
    <h2>Every version</h2>
    ${hist.map((h, i) => { const dd = perVersion[i]; const by = (blame.byVersion[h.version]?.length ? blame.byVersion[h.version] : [h.by]).map((a) => esc(a.name)).join(', '); return `<div class="ver${h.version === r.version ? ' here' : ''}">
      <div class="vhead"><a href="#/r/${id}${h.version === r.latest ? '' : `?v=${h.version}`}"><b>Version ${h.version}</b></a>${h.version === r.latest ? ' <span class="kind">now</span>' : ''}${h.version === 1 ? ' <span class="muted small">created</span>' : ''} <span class="muted small">${when(h.at)} · ${by}</span>${redactedV.has(h.version) ? ' <span class="badge b-red">Redacted</span>' : ''}
        ${h.op === 'put' ? modControls(`${id}@${h.version}`, redactedV.has(h.version)) : ''}</div>
      <div class="vwhy">${h.proposal ? `<a href="#/p/${h.proposal}">#${h.proposal}</a> ` : ''}${esc(h.why.split('\n')[0])}</div>
      ${h.op === 'delete' ? '<div class="vwhy deleted">Deleted</div>' : dd && dd.changes.length ? `<table><tbody>${[...dd.changes].sort((a, b) => spec.fields.findIndex((f) => f.name === a.column) - spec.fields.findIndex((f) => f.name === b.column)).map((c) => { const f = spec.fields.find((x) => x.name === c.column) ?? { datatype: 'text' }; return `<tr><td class="col">${esc(c.column)}</td><td>${changeHtml(f, c.from, c.to, t)}</td></tr>`; }).join('')}</tbody></table>` : ''}
    </div>`; }).join('')}
    <h2>What links here</h2>
    ${links.length ? `<ul class="plain">${links.map((l) => `<li>${rowLink(l.record, t)} <span class="muted small">${esc(l.how === 'mention' ? `mentions it in ${l.field}` : `${l.field}`)}</span></li>`).join('')}</ul>` : '<p class="muted">Nothing links here yet.</p>'}
    <h2>Who wrote this row</h2>
    <p class="muted small">Most first, by what of theirs is still here${old ? ' in this version' : ''}. Tap a name to see it.</p>
    <div class="authors">${blame.list.map((a, i) => `<button class="author" data-who="${esc(a.person)}"><b>${esc(a.name)}</b> <span class="muted small">${[a.chars && plural(a.chars, 'character'), a.values && plural(a.values, 'value')].filter(Boolean).join(' · ')}</span></button>`).join('') || '<span class="muted">Nobody yet.</span>'}</div>
    <div id="theirs"></div>`;
  // Tapping a name highlights what they wrote above and lists their changes; tapping it again clears it.
  let who = null;
  main.querySelector('.authors')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-who]');
    if (!b) return;
    who = who === b.dataset.who ? null : b.dataset.who;
    for (const x of main.querySelectorAll('.author')) x.classList.toggle('on', x.dataset.who === who);
    document.getElementById('fields').innerHTML = fieldsHtml(spec, r.fields, changed, t, who, blame);
    const a = blame.list.find((x) => x.person === who);
    document.getElementById('theirs').innerHTML = a ? `<div class="box"><h3>What ${esc(a.name)} wrote</h3>
      <p class="muted small">Highlighted above. Their changes to this row:</p>
      <ul class="plain">${a.versions.map((x) => `<li><a href="#/r/${id}?v=${x.version}">Version ${x.version}</a>${x.proposal ? ` · <a href="#/p/${x.proposal}">#${x.proposal}</a>` : ''} · ${esc(x.column)} ${x.text ? counts(x) : ''}</li>`).join('')}</ul></div>` : '';
    const fl = document.getElementById('fields');
    if (a && fl.getBoundingClientRect().top < headerHeight()) scrollUnderHeader(fl);
  });
}

// ---- proposals -----------------------------------------------------------------------------------------------

function proposalTable(list, none = 'None.') {
  if (!list.length) return `<p class="muted">${none}</p>`;
  return `<table><thead><tr><th class="n">#</th><th>Proposal</th><th class="hide-narrow">By</th><th>State</th></tr></thead><tbody>
    ${list.map((p) => `<tr class="click" data-href="#/p/${p.num}"><td class="n mono">${p.num}</td>
      <td><a href="#/p/${p.num}">${p.redacted ? redactedHtml(p.title) : esc(p.title)}</a>${p.parent ? ` <span class="kind">on #${p.parent}</span>` : ''}${p.suggestions ? ` <span class="muted small">${plural(p.suggestions, 'suggestion')}</span>` : ''}
        <div class="muted small">${plural(p.changes, 'change')}${p.revisions > 1 ? ` · revision ${p.revisions}` : ''} · ${when(p.at)}</div></td>
      <td class="hide-narrow">${esc(p.by.name)}</td><td>${stateBadge(p.state)} ${p.state === 'open' ? checksBadge(p.checks) : ''} ${waitingBadge(p)}</td></tr>`).join('')}
    </tbody></table>`;
}

async function proposalsPage(state, person) {
  if (state && !STATES[state]) state = '';
  const qs = new URLSearchParams();
  if (state) qs.set('state', state);
  if (person) qs.set('person', person);
  const list = await get(`proposals?${qs}`);
  const tab = (s, label) => `<a href="#/proposals${s ? `?state=${s}` : ''}${person ? `${s ? '&' : '?'}person=${person}` : ''}" class="${(state || '') === s ? 'on' : ''}">${label}</a>`;
  main.innerHTML = `<h1>${person ? (person === me.current?.id ? 'My proposals' : 'Proposals by one person') : 'Edit proposals'}</h1>
    <p class="muted">Every change starts here, and stays here whatever happens to it.</p>
    <div class="tabs">${tab('', 'All')}${Object.entries(STATES).map(([k, v]) => tab(k, v)).join('')}</div>
    ${canWrite() ? '<div class="actions"><a class="btn" href="#/propose">Propose table changes</a><span class="muted small">To change a row, open it and choose Propose an edit.</span></div>' : needSignIn()}
    ${proposalTable(list, `No ${state ? `${STATES[state].toLowerCase()} ` : ''}proposals${person ? ' by this person' : ''} yet.`)}`;
}

function treeHtml(family, here) {
  const kids = (n) => family.filter((x) => x.parent === n);
  const node = (x) => `<li><span class="${x.num === here ? 'here' : ''}"><a href="#/p/${x.num}">#${x.num}</a> ${x.redacted ? redactedHtml(x.title) : esc(x.title)}</span> ${stateBadge(x.state)} ${x.state === 'open' && x.ok != null ? checksBadge({ ok: x.ok, problems: 1 }) : ''} <span class="muted small">${esc(x.by.name)}</span>
    ${kids(x.num).length ? `<ul>${kids(x.num).map(node).join('')}</ul>` : ''}</li>`;
  const root = family.find((x) => x.parent === null) ?? family[0];
  return `<ul class="tree">${node(root)}</ul>`;
}

const KIND_WORDS = { text: 'text', integer: 'whole number', number: 'number', boolean: 'yes or no', date: 'date', datetime: 'date and time', url: 'web address', enum: 'picklist', list: 'list of text', link: 'link', links: 'links', file: 'file', files: 'files' };
const kindWords = (f, all) => `${KIND_WORDS[f.datatype] ?? f.datatype}${f.to ? ` to ${esc(all.find((t) => t.id === f.to || t.name === f.to)?.name ?? f.to)}` : ''}`;
// A column's limits in words: "between 1000 and 2100", "at most 280 characters".
function limitWords(f) {
  const out = [];
  if (f.min !== undefined && f.max !== undefined) out.push(`between ${f.min} and ${f.max}`);
  else if (f.min !== undefined) out.push(`${f.min} or more`);
  else if (f.max !== undefined) out.push(`${f.max} or less`);
  if (f.max_length !== undefined) out.push(`at most ${Number(f.max_length).toLocaleString()} ${f.datatype === 'text' ? 'characters' : 'items'}`);
  return out.join(', ');
}
// A table change, in words: a new table and its columns, a new column, or what a rename or new description changes.
function schemaChange(op, all) {
  const cols = (fields) => `<table><thead><tr><th>Column</th><th>Kind</th><th>What it means</th></tr></thead><tbody>${fields.map((f) => `<tr><td>${esc(f.name ?? '')}${f.required ? ' <span class="muted small">required</span>' : ''}</td>
    <td><span class="kind">${kindWords(f, all)}</span>${limitWords(f) ? `<div class="small muted">${esc(limitWords(f))}</div>` : ''}</td><td class="muted">${esc(f.description ?? '')}${f.options ? `<div class="small">${f.options.map(esc).join(' · ')}</div>` : ''}</td></tr>`).join('')}</tbody></table>`;
  if (op.op === 'type_add') return `<div class="pad">${esc(op.description ?? '')}</div>${cols(op.fields ?? [])}`;
  if (op.op === 'field_add') return cols([op]);
  const t = specOf(all, op.type);
  const was = op.op === 'field_edit' ? t?.fields.find((f) => f.name === op.field || (f.aliases || []).includes(op.field)) : t;
  const word = (k, v) => v === undefined || v === null || v === '' ? '—' : k === 'datatype' ? KIND_WORDS[v] ?? v : k === 'to' ? all.find((x) => x.id === v || x.name === v)?.name ?? v
    : k === 'required' ? (v ? 'Yes' : 'No') : Array.isArray(v) ? v.join(', ') : String(v);
  const LABELS = { name: 'name', description: 'what it means', datatype: 'kind', required: 'every row must have it', options: 'choices', to: 'points at', min: 'smallest', max: 'largest', max_length: 'longest' };
  const rows = [];
  for (const k of Object.keys(LABELS)) if (op[k] !== undefined) rows.push([LABELS[k], word(k, k === 'name' ? was?.name ?? op.field ?? op.type : was?.[k]), word(k, op[k])]);
  return `<table><tbody>${rows.map(([k, a, b]) => `<tr><td class="col">${esc(k)}</td><td><div class="from">${esc(a)}</div><div class="to">${esc(b)}</div></td></tr>`).join('')}</tbody></table>`;
}

function changeHead(c, label) {
  if (c.op === 'put' && c.new) return `<b>New row</b>${label ? ` ${esc(label)}` : ''} in <span class="kind">${esc(c.table ?? '?')}</span>`;
  if (c.op === 'put') return `<b>Edit</b> <a href="#/r/${encodeURIComponent(c.record)}">${esc(c.title)}</a> <span class="kind">${esc(c.table)}</span> <span class="muted small">from version ${esc(c.base ?? '?')}</span>`;
  if (c.op === 'delete') return `<b>Delete</b> <a href="#/r/${encodeURIComponent(c.record)}">${esc(c.title ?? c.record)}</a> <span class="kind">${esc(c.table ?? '')}</span>`;
  if (c.op === 'restore') return `<b>Restore</b> <a href="#/r/${encodeURIComponent(c.record)}">${esc(c.title ?? c.record)}</a> to version ${esc(c.version)}`;
  const what = { type_add: 'New table', field_add: 'New column in', type_edit: 'Change table', field_edit: `Change column ${esc(c.raw?.field ?? '')} in` }[c.op] ?? 'Change';
  return `<b>${what}</b> <span class="kind">${esc(c.table ?? '')}</span>`;
}

async function proposalPage(num, viewRev) {
  const [p, all] = await Promise.all([get(`proposal/${num}${viewRev ? `?rev=${viewRev}` : ''}`), specs(true)]);
  const names = {};
  for (const x of [...p.revisions.map((r) => r.by), p.by, ...p.family.map((f) => f.by)]) names[x.person] = x.name;
  const byOrder = (table, fields) => { const sp = specOf(all, table); const at = (n) => { const i = sp ? sp.fields.findIndex((f) => f.name === n || (f.aliases || []).includes(n)) : -1; return i < 0 ? 999 : i; }; return [...fields].sort((a, b) => at(a.column) - at(b.column)); };
  const fieldOf = (table, col) => specOf(all, table)?.fields.find((f) => f.name === col) ?? { datatype: 'text' };
  const ids = [];
  const shas = [];
  for (const c of p.changes) for (const fv of c.fields ?? []) {
    const f = fieldOf(c.table, fv.column);
    for (const v of [fv.before, fv.after]) { ids.push(...pointers({ fields: [f] }, { [f.name ?? fv.column]: v })); shas.push(...fileRefs({ fields: [f] }, { [f.name ?? fv.column]: v })); }
  }
  const [t] = await Promise.all([titlesFor(ids), loadFiles(shas)]);
  newRowNames = {};
  const newLabel = (op) => { const sp = specOf(all, op.type); return sp ? titleOf(sp, op.fields ?? {}, '') : ''; };
  for (const op of p.raw) if (op.op === 'put' && op.record === undefined && op.key) newRowNames[`$${op.key}`] = newLabel(op) || op.key;
  // A name shows on a value only when someone other than the change's author wrote it.
  const headBy = (c) => p.credit[String(c.index)] ?? p.by.person;
  const valueBy = (c, col) => { const w = p.credit[`${c.index}.${col}`]; return w && w !== headBy(c) ? `<div class="credit">by ${esc(names[w] ?? w)}</div>` : ''; };
  const old = p.viewing_rev !== p.latest_rev;
  const mine = me.current && me.current.id === p.by.person;
  const admin = me.current?.admin;
  const parent = p.family.find((x) => x.num === p.parent);
  const parentsAuthor = me.current && parent && me.current.id === parent.by.person;
  const isOpen = p.state === 'open';
  const live = isOpen && !old;
  // A redacted proposal can be rejected, withdrawn, declined or discussed, but nothing can be built from what it hides.
  const hiddenP = Boolean(p.redacted);
  const canMerge = live && admin && p.parent === null && !hiddenP;
  const canAccept = live && p.parent !== null && parent?.state === 'open' && !p.stale && (admin || parentsAuthor) && !hiddenP;
  const canDecline = live && p.parent !== null && parent?.state === 'open' && (admin || parentsAuthor);
  const canUpdate = live && mine && p.parent !== null && p.stale && parent?.state === 'open' && !hiddenP;
  const canEdit = live && mine && !canUpdate && !hiddenP;
  const commentsFor = (i, col) => p.comments.filter((c) => c.change === i && c.column === col);
  // Arbitration's comments stand out; a redacted comment shows its note; each can be flagged on its own.
  const commentHtml = (c) => `<div class="comment${c.admin ? ' arb' : ''}" id="comment-${c.id}"><div class="who">${esc(c.by.name)}${c.admin && c.by.name !== 'Arbitration' ? ' <span class="kind">Arbitration</span>' : ''} · ${when(c.at)}${c.rev !== p.latest_rev ? ` · on revision ${c.rev}` : ''} ${modControls(`comment:${c.id}`, Boolean(c.redacted))}</div><div class="msg">${c.redacted ? redactedHtml(c.body) : linkify(c.body)}</div></div>`;
  // Every problem, in plain words with rows linked; the ones about one change also show on that change.
  const checks = p.checks && (!old || p.checks.rev === p.viewing_rev) ? p.checks : null;
  const problems = checks ? await Promise.all(checks.problems.map(async (x) => ({ ...x, html: await richText(Number.isInteger(x.change) ? x.message.replace(/^change \d+:\s*/, '') : x.message) }))) : [];
  const changeLabel = (i) => `<button type="button" class="linkbtn" data-goto="change-${i}">Change ${i + 1}</button>`;
  const outcomeHead = (o) => ({
    merged: `Merged into Mosaic by ${esc(o.by.name)} as <a href="#/commit/${o.commit}">commit #${o.commit}</a>`,
    accepted: `Accepted into #${p.parent} as its revision ${o.into_rev}, by ${esc(o.by.name)}`,
    rejected: `Rejected by ${esc(o.by.name)}`,
    withdrawn: `Withdrawn by ${esc(o.by.name)}`,
    declined: `Declined by ${esc(o.by.name)}`,
    closed: 'Closed',
  }[o.kind] ?? esc(o.kind));
  const outcomeClass = (k) => ({ merged: 'good', accepted: 'good', rejected: 'badbox', declined: 'badbox' }[k] ?? '');
  const title = old ? (p.message.split('\n').find((l) => l.trim()) ?? p.title) : p.title;
  main.innerHTML = `
    <div class="crumbs"><a href="#/proposals">Proposals</a>${p.parent ? ` / <a href="#/p/${p.parent}">#${p.parent}</a>` : ''}</div>
    <h1>${esc(title)} <span class="muted">#${p.num}</span></h1>
    <div>${stateBadge(p.state)} ${live ? checksBadge(p.checks && { ok: p.checks.ok, problems: p.checks.problems.length }) : ''} ${waitingBadge(p)}
      <span class="muted small byline">${avatar(p.by.person, p.by.name, 20)} <a class="quiet" href="#/people/${esc(p.by.person)}">${esc(p.by.name)}</a> proposed this ${when(p.revisions[0].at)}${p.latest_rev > 1 ? ` · revision ${p.viewing_rev} of ${p.latest_rev}` : ''}</span></div>
    <div class="modhost small">${modControls(`#${p.num}`, hiddenP)}</div>
    ${hiddenP ? `<div class="box badbox"><h3>${esc(p.redacted.note)}</h3><div class="muted small">Its messages and changes are hidden everywhere they are read. Nothing was deleted.</div></div>` : ''}
    ${p.state === 'open' && p.waiting ? '<div class="note">Waiting for Arbitration. It reads every proposal and each new revision, then comments, suggests changes, merges or rejects, always saying why.</div>' : ''}
    ${old ? `<div class="note">You’re reading revision ${p.viewing_rev}, an older one. <a href="#/p/${p.num}">See the newest, revision ${p.latest_rev}</a>.</div>` : ''}
    ${p.parent ? `<div class="note">A suggested revision of <a href="#/p/${p.parent}">#${p.parent}</a>${parent ? ` (${esc(parent.title)})` : ''}, built on its revision ${p.parent_rev}.
      ${isOpen && p.stale ? ` #${p.parent} has a newer revision since. ${canUpdate ? 'Bring this up to date to build on it.' : `${esc(p.by.name)} can bring it up to date; until then it can’t be accepted.`}` : isOpen ? ` If accepted, it becomes #${p.parent}’s next revision.` : ''}</div>` : ''}
    ${p.outcome ? `<div class="box ${outcomeClass(p.outcome.kind)}"><h3>${outcomeHead(p.outcome)}</h3>
      ${p.outcome.reason ? `<div class="msg">${linkify(p.outcome.reason)}</div>` : ''}<div class="muted small">${when(p.outcome.at)}</div></div>` : ''}
    <div class="actions">
      ${canMerge ? `<button class="btn primary" id="merge" ${p.checks?.ok ? '' : 'disabled'}>Merge into Mosaic</button>${p.checks?.ok ? '' : '<span class="muted small">Can’t merge while checks fail.</span>'}` : ''}
      ${canAccept ? `<button class="btn primary" id="accept">Accept into #${p.parent}</button>` : ''}
      ${canUpdate ? `<a class="btn primary" href="#/p/${p.num}/update">Bring it up to date</a>` : ''}
      ${canEdit ? `<a class="btn" href="#/p/${p.num}/edit">Edit</a>` : ''}
      ${live && canWrite() && !hiddenP ? `<a class="btn" href="#/p/${p.num}/suggest" title="Change anything in it. Your version stacks on this one until it is accepted.">Suggest a revision</a>` : ''}
      ${canDecline ? `<button class="btn danger" id="decline">Decline…</button>` : ''}
      ${live && admin ? `<button class="btn danger" id="reject">Reject…</button>` : ''}
      ${live && mine ? `<button class="btn" id="withdraw">Withdraw</button>` : ''}
    </div>
    <div id="panel"></div>
    <div class="err" id="e" hidden></div>
    ${!canWrite() && isOpen ? needSignIn() : ''}
    ${p.family.length > 1 ? `<h2>Stack</h2><div class="box">${treeHtml(p.family, p.num)}</div>` : ''}
    <h2>Message</h2><div class="box msg">${hiddenP ? redactedHtml(p.message) : linkify(p.message)}</div>
    ${checks ? `<div class="box ${checks.ok ? 'good' : 'badbox'}"><h3>${checks.ok ? 'Checks pass' : `Checks fail: ${plural(problems.length, 'problem')}`}</h3>
      ${problems.length ? `<ul class="problems">${problems.map((x) => `<li>${Number.isInteger(x.change) ? `${changeLabel(x.change)}: ` : ''}${x.html}</li>`).join('')}</ul>` : ''}
      <div class="muted small">Run on revision ${checks.rev} against Mosaic ${checks.current ? 'as it stands now' : `as it stood at commit #${checks.canon_seq}`}. ${checks.ok ? '' : live ? `It can’t merge until they pass. ${mine ? 'Edit it to fix them, or anyone can suggest a revision.' : 'A suggested revision can fix it.'}` : ''}</div></div>` : ''}
    <h2>${hiddenP ? 'Changes' : plural(p.changes.length, 'change')}</h2>${hiddenP ? `<p>${redactedHtml(p.redacted.note)}</p>` : ''}
    ${p.changes.map((c) => `<div class="change" id="change-${c.index}"><div class="head"><span class="muted small">${c.index + 1}.</span> ${changeHead(c, c.new ? (p.raw[c.index] ? newLabel(p.raw[c.index]) : '') : '')}<span class="credit">by ${esc(names[headBy(c)] ?? p.by.name)}</span></div>
      ${problems.filter((x) => x.change === c.index).map((x) => `<div class="pad err">${x.html}</div>`).join('')}
      ${(c.fields ?? []).length ? `<table><tbody>${byOrder(c.table, c.fields).map((fv) => { const f = fieldOf(c.table, fv.column); const cs = commentsFor(c.index, fv.column); return `<tr><td class="col">${esc(fv.column)}</td>
        <td>${c.new ? `<div class="to">${show(f, fv.after, t)}</div>` : changeHtml(f, fv.before, fv.after, t)}
          ${valueBy(c, fv.column)}
          ${cs.map(commentHtml).join('')}
          ${canWrite() && !old ? `<details><summary>Comment on this</summary><form class="inline-form" data-change="${c.index}" data-col="${esc(fv.column)}"><textarea name="body"></textarea><div><button class="btn">Comment</button></div><div class="err" hidden></div></form></details>` : ''}</td></tr>`; }).join('')}</tbody></table>` : ''}
      ${c.raw && !c.fields ? schemaChange(c.raw, all) : ''}
    </div>`).join('')}
    <h2>Conversation</h2>
    ${p.comments.filter((c) => c.change === null).map(commentHtml).join('') || '<p class="muted">No comments yet.</p>'}
    ${canWrite() ? `<form class="inline-form" data-change="" data-col=""><textarea name="body" placeholder="Comment on the whole proposal"></textarea><div><button class="btn">Comment as ${esc(me.current.name)}</button></div><div class="err" hidden></div></form>` : ''}
    <h2>Revisions</h2>
    <p class="muted small">Open any revision to read it as it was.</p>
    <table><thead><tr><th class="n">Rev</th><th>By</th><th class="hide-narrow">How</th><th>When</th></tr></thead><tbody>
    ${p.revisions.map((r) => `<tr class="click${r.rev === p.viewing_rev ? ' here' : ''}" data-href="#/p/${p.num}${r.rev === p.latest_rev ? '' : `?rev=${r.rev}`}"><td class="n mono"><a href="#/p/${p.num}${r.rev === p.latest_rev ? '' : `?rev=${r.rev}`}">${r.rev}</a></td><td>${esc(r.by.name)}${r.rev === p.viewing_rev ? ' <span class="kind">shown</span>' : ''}</td>
      <td class="hide-narrow">${r.from ? `accepted <a href="#/p/${r.from}">suggestion #${r.from}</a>` : r.rev === 1 ? 'opened' : 'edited'}${p.parent && r.parent_rev ? ` <span class="muted small">on #${p.parent} revision ${r.parent_rev}</span>` : ''}</td><td class="muted">${when(r.at)}</td></tr>`).join('')}
    </tbody></table>`;
  const errEl = document.getElementById('e');
  const panel = document.getElementById('panel');
  const act = async (path, body, form) => {
    try { await api(path, body ?? {}); if (form) clearDraft(form); await route(); }
    catch (x) { showError(form?.querySelector('.err') ?? errEl, x.message); }
  };
  main.querySelectorAll('[data-goto]').forEach((b) => b.addEventListener('click', () => { const el = document.getElementById(b.dataset.goto); if (el) scrollUnderHeader(el); }));
  document.getElementById('accept')?.addEventListener('click', () => act(`proposal/${p.num}/accept`));
  // Merge, reject, decline and withdraw ask on the page, under the buttons, never in a browser popup.
  const ask = (name, html, go) => {
    panel.innerHTML = `<form class="box${name === 'reject' || name === 'decline' ? ' badbox' : ''}" id="askf">${html}<div class="err" hidden></div></form>`;
    const f = panel.querySelector('form');
    keepDrafts(f, name);
    f.querySelector('[data-cancel]').onclick = () => { clearDraft(f); panel.innerHTML = ''; };
    f.onsubmit = (e) => { e.preventDefault(); go(f); };
    restoreDraft(f);
    (f.querySelector('textarea') ?? f.querySelector('[data-go]'))?.focus({ preventScroll: true });
    f.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  };
  const needReason = (f, what) => {
    const reason = f.elements.why.value.trim();
    if (reason.length < 3) { showError(f.querySelector('.err'), `Say why it is ${what}.`); return null; }
    return reason;
  };
  const panels = {
    merge: () => ask('merge', `<h3>Merge #${p.num} into Mosaic?</h3><p class="muted small">This can’t be undone. Every change in it lands at once, as one commit. A note on why is kept with the merge and shows here.</p>
      <textarea name="why" rows="2" placeholder="Why it merges (optional)"></textarea>
      <div class="actions"><button class="btn primary" data-go>Merge</button><button type="button" class="btn" data-cancel>Cancel</button></div>`,
      (f) => { const message = f.elements.why.value.trim(); if (message && message.length < 3) return showError(f.querySelector('.err'), 'A note is at least 3 characters, or leave it empty.'); act(`proposal/${p.num}/merge`, message ? { message } : {}, f); }),
    withdraw: () => ask('withdraw', `<h3>Withdraw #${p.num}?</h3><p class="muted small">It closes, and stays visible with everything said on it. You can’t reopen it, but you can open a new one.</p>
      <div class="actions"><button class="btn" data-go>Withdraw it</button><button type="button" class="btn" data-cancel>Keep it open</button></div>`,
      (f) => act(`proposal/${p.num}/withdraw`, {}, f)),
    reject: () => ask('reject', `<h3>Reject #${p.num}</h3><p class="muted small">Say why. The reason shows on the proposal for good, so write it for the author and anyone who reads it later.</p>
      <textarea name="why" rows="3"></textarea>
      <div class="actions"><button class="btn danger" data-go>Reject #${p.num}</button><button type="button" class="btn" data-cancel>Cancel</button></div>`,
      (f) => { const reason = needReason(f, 'rejected'); if (reason) act(`proposal/${p.num}/reject`, { reason }, f); }),
    decline: () => ask('decline', `<h3>Decline suggestion #${p.num}</h3><p class="muted small">Say why, so ${esc(p.by.name)} knows. #${p.parent} stays as it is, and the reason stays on this suggestion for good.</p>
      <textarea name="why" rows="3"></textarea>
      <div class="actions"><button class="btn danger" data-go>Decline #${p.num}</button><button type="button" class="btn" data-cancel>Cancel</button></div>`,
      (f) => { const reason = needReason(f, 'declined'); if (reason) act(`proposal/${p.num}/decline`, { reason }, f); }),
  };
  for (const k of Object.keys(panels)) document.getElementById(k)?.addEventListener('click', panels[k]);
  // A reason someone was writing comes back with its panel open.
  for (const k of ['reject', 'decline']) {
    if (!document.getElementById(k)) continue;
    const d = (() => { try { return JSON.parse(sessionStorage.getItem(`mosaic.draft:${location.hash.split('?')[0]}:${k}`) ?? 'null'); } catch { return null; } })();
    if (d?.why?.trim()) { panels[k](); break; }
  }
  for (const f of main.querySelectorAll('form.inline-form')) {
    keepDrafts(f, `comment.${f.dataset.change}.${f.dataset.col}`);
    if (restoreDraft(f) && f.elements.body.value.trim()) f.closest('details')?.setAttribute('open', '');
    f.onsubmit = async (e) => {
      e.preventDefault();
      const body = f.elements.body.value.trim();
      if (!body) return showError(f.querySelector('.err'), 'Write a comment first.');
      if (body.length > 4000) return showError(f.querySelector('.err'), `A comment is at most 4,000 characters; this is ${body.length.toLocaleString()}.`);
      const change = f.dataset.change === '' ? undefined : Number(f.dataset.change);
      try { await api(`proposal/${p.num}/comment`, { body, change, column: f.dataset.col || undefined }); clearDraft(f); await route(); }
      catch (x) { showError(f.querySelector('.err'), x.message); }
    };
  }
}

// ---- proposing ---------------------------------------------------------------------------------------------------

// Options for link columns: the rows of the table it points at, plus new rows made in the same proposal.
async function linkOptions(all, f, newRows) {
  const target = all.find((x) => x.id === f.to);
  if (!target) return [];
  const r = await get(`rows?table=${encodeURIComponent(target.name)}&limit=1000`);
  const opts = r.rows.map((x) => ({ value: x.id, label: titleOf(target.spec, x.fields, x.id) }));
  for (const n of newRows.filter((n) => n.table === target.name && n.key)) opts.push({ value: `$${n.key}`, label: `${n.label} (new in this proposal)` });
  return opts.sort((a, b) => a.label.localeCompare(b.label));
}

function inputFor(f, v, opts, name) {
  const val = v == null ? '' : v;
  const range = `${f.min !== undefined ? ` min="${esc(f.min)}"` : ''}${f.max !== undefined ? ` max="${esc(f.max)}"` : ''}`;
  switch (f.datatype) {
    case 'text': return `<textarea name="${name}" rows="${String(val).length > 120 ? 4 : 2}">${esc(val)}</textarea>`;
    case 'enum': return `<select name="${name}"><option value="">—</option>${f.options.map((o) => `<option ${o === val ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>`;
    case 'integer': return `<input type="number" step="1" name="${name}" value="${esc(val)}"${range}>`;
    case 'number': return `<input type="number" step="any" name="${name}" value="${esc(val)}"${range}>`;
    case 'date': return `<input type="date" name="${name}" value="${esc(val)}"${range}>`;
    case 'url': return `<input type="url" name="${name}" value="${esc(val)}">`;
    case 'boolean': return `<select name="${name}"><option value="">—</option><option value="true" ${val === true ? 'selected' : ''}>Yes</option><option value="false" ${val === false ? 'selected' : ''}>No</option></select>`;
    case 'list': return `<textarea name="${name}" rows="3" placeholder="One per line">${esc(Array.isArray(val) ? val.join('\n') : val)}</textarea>`;
    case 'link': return `<select name="${name}"><option value="">—</option>${opts.map((o) => `<option value="${esc(o.value)}" ${o.value === val ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}${val && !opts.some((o) => o.value === val) ? `<option value="${esc(val)}" selected>${esc(val)}</option>` : ''}</select>`;
    case 'links': return `<div class="checks-list">${opts.map((o) => `<label><input type="checkbox" name="${name}" value="${esc(o.value)}" ${Array.isArray(val) && val.includes(o.value) ? 'checked' : ''}> ${esc(o.label)}</label>`).join('') || '<span class="muted small">No rows to link yet.</span>'}</div>`;
    // A file column: pick files to upload; the hidden field holds the sha256 (or a list of them) the form sends.
    case 'file': case 'files': return `<div class="filefield"><input type="file" accept="${FILE_ACCEPT}"${f.datatype === 'files' ? ' multiple' : ''}>
      <input type="hidden" name="${name}" value="${esc(val === '' ? '' : JSON.stringify(val))}"><div class="files-list"></div><span class="muted small" data-uploading hidden></span></div>`;
    default: return `<input type="text" name="${name}" value="${esc(typeof val === 'string' ? val : JSON.stringify(val))}">`;
  }
}

// File columns in a form: upload what is picked, list what is set, and remove one. The value is the hidden field's.
function fileValue(box) { try { return JSON.parse(box.querySelector('input[type=hidden]').value || 'null'); } catch { return null; } }
function drawFileField(box) {
  const v = fileValue(box);
  const list = Array.isArray(v) ? v : typeof v === 'string' ? [v] : [];
  box.querySelector('.files-list').innerHTML = list.map((sha) => `<div class="file-item">${fileLink(sha)} <button type="button" class="linkbtn" data-unfile="${esc(sha)}">Remove</button></div>`).join('');
}
async function drawFileFields(form) {
  const boxes = [...form.querySelectorAll('.filefield')];
  await loadFiles(boxes.flatMap((b) => { const v = fileValue(b); return Array.isArray(v) ? v : v ? [v] : []; }));
  boxes.forEach(drawFileField);
}
function wireFiles(form) {
  const set = (box, v) => {
    box.querySelector('input[type=hidden]').value = v == null || (Array.isArray(v) && !v.length) ? '' : JSON.stringify(v);
    drawFileField(box);
    form.dispatchEvent(new Event('input', { bubbles: true }));
  };
  form.addEventListener('change', async (e) => {
    const input = e.target;
    if (!input.matches?.('.filefield input[type=file]') || !input.files.length) return;
    const box = input.closest('.filefield');
    const ferr = box.closest('[data-part]')?.querySelector('.ferr');
    const note = box.querySelector('[data-uploading]');
    const many = box.querySelector('input[type=file]').multiple;
    if (ferr) { ferr.hidden = true; ferr.textContent = ''; }
    for (const file of [...input.files]) {
      note.textContent = `Uploading ${file.name}…`;
      note.hidden = false;
      try {
        const f = await uploadFile(file);
        const v = fileValue(box);
        set(box, many ? [...new Set([...(Array.isArray(v) ? v : []), f.sha256])] : f.sha256);
      } catch (x) { if (ferr) { ferr.textContent = x.message; ferr.hidden = false; } }
    }
    note.hidden = true;
    input.value = '';
  });
  form.addEventListener('click', (e) => {
    const b = e.target.closest('[data-unfile]');
    if (!b) return;
    e.preventDefault();
    const box = b.closest('.filefield');
    const v = fileValue(box);
    set(box, Array.isArray(v) ? v.filter((x) => x !== b.dataset.unfile) : null);
  });
}

function readInput(form, f, name) {
  if (f.datatype === 'links') return [...form.querySelectorAll(`input[name="${CSS.escape(name)}"]:checked`)].map((x) => x.value);
  const raw = form.elements[name]?.value ?? '';
  if (raw === '') return null;
  switch (f.datatype) {
    case 'file': case 'files': try { return JSON.parse(raw); } catch { return null; }
    case 'integer': case 'number': return Number(raw);
    case 'boolean': return raw === 'true';
    case 'list': return raw.split('\n').map((s) => s.trim()).filter(Boolean);
    default: return raw;
  }
}
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null) || (Array.isArray(a) && !a.length && b == null) || (Array.isArray(b) && !b.length && a == null);
const empty = (v) => v == null || v === '' || (Array.isArray(v) && !v.length);

// Why a value does not fit its column, in plain words, or null. The server checks the same; this says it sooner.
function valueIssue(f, v) {
  if (empty(v)) return null;
  if ((f.datatype === 'integer' || f.datatype === 'number') && !Number.isFinite(v)) return 'must be a number';
  if (f.datatype === 'integer' && !Number.isSafeInteger(v)) return 'must be a whole number';
  if (['integer', 'number', 'date', 'datetime'].includes(f.datatype)) {
    if (f.min !== undefined && f.max !== undefined && (v < f.min || v > f.max)) return `must be between ${f.min} and ${f.max}`;
    if (f.min !== undefined && v < f.min) return `must be ${f.min} or more`;
    if (f.max !== undefined && v > f.max) return `must be ${f.max} or less`;
  }
  if (f.max_length !== undefined) {
    if (typeof v === 'string' && [...v].length > f.max_length) return `can be at most ${f.max_length.toLocaleString()} characters; this is ${[...v].length.toLocaleString()}`;
    if (Array.isArray(v) && v.length > f.max_length) return `can have at most ${f.max_length} items; this has ${v.length}`;
  }
  return null;
}

// One column of a table, as form fields. prefix names its inputs; col fills them in.
const KINDS = [['text', 'Text'], ['integer', 'Whole number'], ['number', 'Number'], ['boolean', 'Yes or no'], ['date', 'Date'], ['datetime', 'Date and time'], ['url', 'Web address'], ['enum', 'Picklist'], ['list', 'List of text'], ['link', 'Link to a row'], ['links', 'Links to rows'], ['file', 'File'], ['files', 'Files']];
function columnForm(prefix, tables, col = {}, all = []) {
  const to = col.to ? all.find((t) => t.id === col.to)?.name ?? col.to : '';
  return `<div class="colrow" data-prefix="${prefix}">
    <div class="two"><label data-part><span class="lab"><b>Column name</b></span><input type="text" name="${prefix}.cn" placeholder="like capital" value="${esc(col.name ?? '')}"><span class="ferr err small" hidden></span></label>
      <label data-part><span class="lab"><b>Kind</b></span><select name="${prefix}.ck">${KINDS.map(([v, l]) => `<option value="${v}" ${col.datatype === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label></div>
    <label data-part><span class="lab"><b>What it means</b> · plain words, so anyone can fill it in right</span><input type="text" name="${prefix}.cd" placeholder="like Its capital city" value="${esc(col.description ?? '')}"><span class="ferr err small" hidden></span></label>
    <label data-part data-for="enum" hidden><span class="lab"><b>Choices</b> · separated by commas</span><input type="text" name="${prefix}.co" placeholder="like country, state, city" value="${esc((col.options ?? []).join(', '))}"><span class="ferr err small" hidden></span></label>
    <label data-part data-for="link" hidden><span class="lab"><b>Points at rows of</b></span><select name="${prefix}.ct"><option value="">Pick a table</option>${tables.map((t) => `<option ${t === to ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select><span class="ferr err small" hidden></span></label>
    <div class="two" data-for="range" hidden><label data-part><span class="lab"><b>Smallest</b> · optional</span><input type="text" name="${prefix}.cmin" value="${esc(col.min ?? '')}"><span class="ferr err small" hidden></span></label>
      <label data-part><span class="lab"><b>Largest</b> · optional</span><input type="text" name="${prefix}.cmax" value="${esc(col.max ?? '')}"><span class="ferr err small" hidden></span></label></div>
    <label data-part data-for="len" hidden><span class="lab"><b>Longest</b> · optional, in characters for text or items for a list</span><input type="number" min="1" step="1" name="${prefix}.cml" value="${esc(col.max_length ?? '')}"><span class="ferr err small" hidden></span></label>
    <label class="check" data-part><input type="checkbox" name="${prefix}.cr" ${col.required ? 'checked' : ''}> Every row must have this</label>
  </div>`;
}
// Show only the parts of each column form its kind uses.
function showColumnParts(root) {
  for (const row of root.querySelectorAll('.colrow')) {
    const k = row.querySelector('select[name$=".ck"]').value;
    row.querySelector('[data-for="enum"]').hidden = k !== 'enum';
    row.querySelector('[data-for="link"]').hidden = !(k === 'link' || k === 'links');
    const range = row.querySelector('[data-for="range"]');
    range.hidden = !['integer', 'number', 'date', 'datetime'].includes(k);
    for (const i of range.querySelectorAll('input')) i.placeholder = k === 'date' || k === 'datetime' ? 'like 1900-01-01' : 'like 0';
    row.querySelector('[data-for="len"]').hidden = !['text', 'list', 'links', 'files'].includes(k);
  }
  for (const box of root.querySelectorAll('.cols')) [...box.querySelectorAll('.colhead b')].forEach((b, j) => { b.textContent = `Column ${j + 1}`; });
}
// Read one column form. Problems go in problems as {el, msg}.
function readColumn(form, prefix, problems, newTable) {
  const el = (k) => form.elements[`${prefix}.${k}`];
  const part = (k) => el(k)?.closest('[data-part]');
  const kind = el('ck').value;
  const col = { name: el('cn').value.trim(), datatype: kind, description: el('cd').value.trim() };
  if (!col.name) problems.push({ el: part('cn'), msg: 'Give the column a name.' });
  if (!col.description) problems.push({ el: part('cd'), msg: 'Say what the column means.' });
  if (el('cr').checked) col.required = true;
  if (kind === 'enum') {
    col.options = el('co').value.split(',').map((x) => x.trim()).filter(Boolean);
    if (!col.options.length) problems.push({ el: part('co'), msg: 'A picklist needs at least one choice.' });
    else if (new Set(col.options).size !== col.options.length) problems.push({ el: part('co'), msg: 'Each choice can be there only once.' });
  }
  if (kind === 'link' || kind === 'links') {
    col.to = el('ct').value === '(this new table)' ? newTable : el('ct').value;
    if (!col.to) problems.push({ el: part('ct'), msg: 'Pick the table it points at.' });
  }
  if (['integer', 'number', 'date', 'datetime'].includes(kind)) {
    const isDate = kind === 'date' || kind === 'datetime';
    for (const [k, key] of [['cmin', 'min'], ['cmax', 'max']]) {
      const raw = el(k).value.trim();
      if (!raw) continue;
      if (isDate) { if (!/^\d{4}-\d{2}-\d{2}/.test(raw) || Number.isNaN(Date.parse(raw))) problems.push({ el: part(k), msg: 'Write a date like 1900-01-01.' }); else col[key] = raw; }
      else if (!Number.isFinite(Number(raw))) problems.push({ el: part(k), msg: 'Write a number.' });
      else col[key] = Number(raw);
    }
    if (col.min !== undefined && col.max !== undefined && col.min > col.max) problems.push({ el: part('cmax'), msg: 'The largest is smaller than the smallest.' });
  }
  if (['text', 'list', 'links', 'files'].includes(kind) && el('cml').value.trim()) {
    const n = Number(el('cml').value);
    if (!Number.isSafeInteger(n) || n < 1) problems.push({ el: part('cml'), msg: 'Write a whole number, 1 or more.' }); else col.max_length = n;
  }
  return col;
}

// Mark the parts of a form that need fixing, each with its reason, and bring the first into view.
async function showProblems(form, problems, summary) {
  for (const x of form.querySelectorAll('.bad')) x.classList.remove('bad');
  for (const x of form.querySelectorAll('.ferr')) { x.hidden = true; x.textContent = ''; }
  if (!problems.length) { await showError(summary, ''); return false; }
  for (const p of problems) {
    if (!p.el) continue;
    p.el.classList.add('bad');
    const fe = p.el.querySelector(':scope > .ferr') ?? p.el.querySelector('.ferr');
    if (fe && !fe.textContent) { fe.textContent = p.msg; fe.hidden = false; }
  }
  const first = problems.find((p) => p.el)?.el;
  summary.textContent = problems.length === 1 ? problems[0].msg : `Fix the ${problems.length} marked parts first.`;
  summary.hidden = false;
  if (first) scrollUnderHeader(first); else summary.scrollIntoView({ behavior: 'smooth', block: 'center' });
  return true;
}

const leaveOut = (i) => `<button type="button" class="btn small-btn" data-toggle-out><span class="when-in">Leave this out</span><span class="when-out">Put it back</span></button>`;

// One editable card per change, with real form fields for every kind of change.
async function editorCards(all, ops) {
  const newRows = [];
  for (const op of ops) if (op.op === 'put' && op.record === undefined) {
    const sp = specOf(all, op.type);
    newRows.push({ table: sp?.name ?? op.type, key: op.key, label: sp ? titleOf(sp, Object.fromEntries(Object.entries(op.fields ?? {})), 'a new row') : 'a new row' });
  }
  const names = all.map((t) => t.name);
  const cards = [];
  for (const [i, op] of ops.entries()) {
    const n = ops.length > 1 ? `<span class="muted">${i + 1}.</span> ` : '';
    if (op.op === 'put') {
      let spec, base = {}, label;
      if (op.record !== undefined && !String(op.record).startsWith('$')) {
        const r = await get(`row/${op.record}${op.base ? `?version=${op.base}` : ''}`);
        spec = specOf(all, r.table); base = r.fields; label = `Edit <a href="#/r/${op.record}">${esc(titleOf(spec, r.fields, op.record))}</a> <span class="kind">${esc(r.table)}</span> <span class="muted small">from version ${r.version}</span>`;
      } else { spec = specOf(all, op.type); label = `New row in <span class="kind">${esc(spec?.name ?? op.type)}</span>`; }
      if (!spec) { cards.push({ i, op, html: `<div class="edit-card"><h3>${n}A change to a table that no longer exists</h3><p class="muted small">It stays in as it is.</p></div>` }); continue; }
      const cur = { ...base };
      for (const [k, v] of Object.entries(op.fields ?? {})) { const f = spec.fields.find((x) => x.name === k || (x.aliases || []).includes(k)); if (f) cur[f.name] = v; }
      let inner = '';
      for (const f of spec.fields) {
        const opts = f.datatype === 'link' || f.datatype === 'links' ? await linkOptions(all, f, newRows) : [];
        const lim = limitWords(f);
        inner += `<label data-part data-card="${i}" data-f="${esc(f.name)}"><span class="lab"><b>${esc(f.name)}</b>${f.required ? ' · required' : ''} · ${esc(f.description)}${lim ? ` <span class="hint">(${esc(lim)})</span>` : ''}</span>${inputFor(f, cur[f.name], opts, `c${i}.${f.name}`)}<span class="ferr err small" hidden></span></label>`;
      }
      cards.push({ i, op, spec, base, isNew: op.record === undefined || String(op.record).startsWith('$'), html: `<div class="edit-card"><h3>${n}${label}</h3><div class="stack" style="display:grid;gap:10px">${inner}</div></div>` });
    } else if (op.op === 'delete' || op.op === 'restore') {
      const [r, links] = await Promise.all([get(`row/${op.record}`).catch(() => null), op.op === 'delete' ? get(`links/${op.record}`).catch(() => []) : []]);
      const spec = r && specOf(all, r.table);
      const name = r ? titleOf(spec, r.fields, op.record) : 'a row';
      const lt = await titlesFor(links.map((l) => l.record));
      const linkNote = links.length ? `<div class="note warn"><b>${plural(links.length, 'row')} ${links.length === 1 ? 'links to' : 'link to'} or ${links.length === 1 ? 'mentions' : 'mention'} ${esc(name)}.</b> This delete can’t merge until ${links.length === 1 ? 'it no longer does' : 'none of them do'}:
        <ul class="plain">${links.map((l) => `<li>${rowLink(l.record, lt)} <span class="muted small">${esc(l.how === 'mention' ? `mentions it in ${l.field}` : `in ${l.field}`)}</span></li>`).join('')}</ul></div>` : '';
      const head = op.op === 'delete' ? `Delete <a href="#/r/${op.record}">${esc(name)}</a>${r ? ` <span class="kind">${esc(r.table)}</span>` : ''}`
        : `Restore <a href="#/r/${op.record}">${esc(name)}</a>${r ? ` <span class="kind">${esc(r.table)}</span>` : ''} to version ${op.version}`;
      cards.push({ i, op, html: `<div class="edit-card" data-left-out="${i}"><div class="card-head"><h3>${n}${head}</h3>${ops.length > 1 ? leaveOut(i) : ''}</div><p class="when-out muted small">Left out of this proposal.</p>${linkNote}</div>` });
    } else if (op.op === 'type_add') {
      const cols = op.fields ?? [];
      const tables = ['(this new table)', ...names];
      cards.push({ i, op, tables, html: `<div class="edit-card" data-type-add="${i}"><h3>${n}New table</h3><div class="stack" style="display:grid;gap:10px">
        <label data-part><span class="lab"><b>Table name</b> · what one row is, plural, like courts</span><input type="text" name="c${i}.tn" value="${esc(op.name ?? '')}"><span class="ferr err small" hidden></span></label>
        <label data-part><span class="lab"><b>What it holds</b> · one row is one of these</span><input type="text" name="c${i}.td" placeholder="like A court that hears cases" value="${esc(op.description ?? '')}"><span class="ferr err small" hidden></span></label>
        <div class="cols">${(cols.length ? cols : [{}]).map((c, j) => `<div class="colcard"><div class="colhead"><b>Column ${j + 1}</b></div>${columnForm(`c${i}.k${j}`, tables, c.to === op.name ? { ...c, to: '(this new table)' } : c, all)}</div>`).join('')}</div>
        <div><button type="button" class="btn" data-addcol="${i}">Add another column</button></div></div></div>` });
    } else if (op.op === 'field_add') {
      cards.push({ i, op, html: `<div class="edit-card"><h3>${n}New column</h3><div class="stack" style="display:grid;gap:10px">
        <label data-part><span class="lab"><b>Add a column to</b></span><select name="c${i}.tt">${names.map((t) => `<option ${specOf(all, op.type)?.name === t ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></label>
        ${columnForm(`c${i}.k0`, names, op, all)}</div></div>` });
    } else if (op.op === 'type_edit' || op.op === 'field_edit') {
      const t = all.find((x) => x.name === op.type || x.id === op.type || (x.spec.aliases || []).includes(op.type));
      const f = op.op === 'field_edit' ? t?.spec.fields.find((x) => x.name === op.field || (x.aliases || []).includes(op.field)) : null;
      if (!t || (op.op === 'field_edit' && !f)) { cards.push({ i, op, html: `<div class="edit-card"><h3>${n}A change to a table or column that no longer exists</h3><p class="muted small">It stays in as it is.</p></div>` }); continue; }
      const was = f ?? t.spec;
      cards.push({ i, op, t, f, html: `<div class="edit-card"><h3>${n}${f ? `Change column ${esc(f.name)} in` : 'Change table'} <span class="kind">${esc(t.name)}</span></h3><div class="stack" style="display:grid;gap:10px">
        <label data-part><span class="lab"><b>Name</b></span><input type="text" name="c${i}.rn" value="${esc(op.name ?? was.name)}"><span class="ferr err small" hidden></span></label>
        <label data-part><span class="lab"><b>What it means</b></span><input type="text" name="c${i}.rd" value="${esc(op.description ?? was.description)}"><span class="ferr err small" hidden></span></label></div></div>` });
    } else cards.push({ i, op, html: `<div class="edit-card"><h3>${n}${esc(OP_WORDS[op.op] ?? 'A change')}</h3><p class="muted small">This kind of change can’t be edited here. It stays in as it is.</p></div>` });
  }
  return cards;
}

// The changes the form now says, and anything that must be fixed first.
function readCards(form, cards) {
  const out = [];
  const problems = [];
  for (const c of cards) {
    const part = (name) => form.elements[name]?.closest('[data-part]') ?? form.querySelector(`[name="${CSS.escape(name)}"]`)?.closest('[data-part]');
    if (c.op.op === 'put' && c.spec) {
      const fields = {};
      for (const f of c.spec.fields) {
        const name = `c${c.i}.${f.name}`;
        const v = readInput(form, f, name);
        const issue = valueIssue(f, v);
        if (issue) problems.push({ el: part(name), msg: `${f.name} ${issue}.` });
        if (!c.isNew) { if (!same(v, c.base[f.name])) fields[f.name] = v; if (f.required && empty(v) && !empty(c.base[f.name])) problems.push({ el: part(name), msg: `${f.name} is required; it can’t be left empty.` }); }
        else { if (!empty(v)) fields[f.name] = v; else if (f.required) problems.push({ el: part(name), msg: `${f.name} is required.` }); }
      }
      const { fields: _old, ...rest } = c.op;
      if (c.isNew || Object.keys(fields).length) out.push({ ...rest, fields });
    } else if (c.op.op === 'delete' || c.op.op === 'restore') {
      if (!form.querySelector(`[data-left-out="${c.i}"]`)?.classList.contains('out')) out.push(c.op);
    } else if (c.op.op === 'type_add') {
      const name = form.elements[`c${c.i}.tn`].value.trim();
      const description = form.elements[`c${c.i}.td`].value.trim();
      if (!name) problems.push({ el: part(`c${c.i}.tn`), msg: 'Give the table a name.' });
      if (!description) problems.push({ el: part(`c${c.i}.td`), msg: 'Say what one row of it is.' });
      const fields = [...form.querySelectorAll(`[data-type-add="${c.i}"] .colrow`)].map((r) => readColumn(form, r.dataset.prefix, problems, name));
      if (!fields.length) problems.push({ el: form.querySelector(`[data-type-add="${c.i}"]`), msg: 'A table needs at least one column.' });
      out.push({ op: 'type_add', name, description, fields });
    } else if (c.op.op === 'field_add') {
      const col = readColumn(form, `c${c.i}.k0`, problems);
      out.push({ op: 'field_add', type: form.elements[`c${c.i}.tt`].value, ...col });
    } else if ((c.op.op === 'type_edit' || c.op.op === 'field_edit') && c.t) {
      const was = c.f ?? c.t.spec;
      const op = { op: c.op.op, type: c.t.name, ...(c.f ? { field: c.f.name } : {}), base: c.op.base ?? c.t.version };
      const nm = form.elements[`c${c.i}.rn`].value.trim();
      const ds = form.elements[`c${c.i}.rd`].value.trim();
      if (!nm) problems.push({ el: part(`c${c.i}.rn`), msg: 'A name can’t be empty.' });
      if (!ds) problems.push({ el: part(`c${c.i}.rd`), msg: 'Say what it means.' });
      if (nm !== was.name) op.name = nm;
      if (ds !== was.description) op.description = ds;
      // Anything else the change set (like a column's kind) is kept as it was.
      for (const k of ['datatype', 'required', 'options', 'to', 'min', 'max', 'max_length']) if (c.op[k] !== undefined) op[k] = c.op[k];
      if (Object.keys(op).length > (c.f ? 4 : 3)) out.push(op);
    } else out.push(c.op);
  }
  return { changes: out, problems };
}

// Wire up a form's column lists: add a column, and show each column's parts for its kind.
function wireColumns(form, all) {
  const refresh = () => showColumnParts(form);
  form.addEventListener('change', (e) => { if (e.target.matches?.('select[name$=".ck"]')) refresh(); });
  form.addEventListener('click', (e) => {
    const b = e.target.closest('[data-addcol]');
    if (!b) return;
    addColumn(form, b.dataset.addcol, all);
    saveDraft(form);
  });
  refresh();
}
function addColumn(form, i, all, j) {
  const box = form.querySelector(`[data-type-add="${i}"] .cols`);
  if (j === undefined) j = Math.max(-1, ...[...box.querySelectorAll('.colrow')].map((r) => Number(r.dataset.prefix.split('.k').pop()))) + 1;
  const tables = ['(this new table)', ...all.map((t) => t.name)];
  box.insertAdjacentHTML('beforeend', `<div class="colcard"><div class="colhead"><b>Column</b> <button type="button" class="linkbtn" data-dropcol>Remove</button></div>${columnForm(`c${i}.k${j}`, tables, {}, all)}</div>`);
  showColumnParts(form);
}
// A draft may have more columns than the form starts with: add them before filling it in.
function growForDraft(form, all) {
  const d = readDraft(form);
  if (!d) return;
  for (const box of form.querySelectorAll('[data-type-add]')) {
    const i = box.dataset.typeAdd;
    const have = new Set([...box.querySelectorAll('.colrow')].map((r) => r.dataset.prefix));
    for (const k of Object.keys(d)) { const m = k.match(new RegExp(`^c${i}\\.k(\\d+)\\.cn$`)); if (m && !have.has(`c${i}.k${m[1]}`)) { addColumn(form, i, all, Number(m[1])); have.add(`c${i}.k${m[1]}`); } }
  }
}

// Which parts someone changed from what the form started with: marked in blue, and counted by the button.
function trackChanges(form) {
  const valueOf = (part) => [...part.querySelectorAll('input, select, textarea')].map((x) => (x.type === 'checkbox' ? x.checked : x.value)).join('\u0000');
  const start = new Map([...form.querySelectorAll('[data-part]')].map((p) => [p, valueOf(p)]));
  const mark = () => {
    let n = 0;
    for (const p of form.querySelectorAll('[data-part]')) {
      const ch = start.has(p) ? start.get(p) !== valueOf(p) : !!valueOf(p).replace(/\u0000|false/g, '');
      p.classList.toggle('changed', ch);
      if (ch) n++;
    }
    for (const x of form.querySelectorAll('[data-left-out]')) if (x.classList.contains('out')) n++;
    const c = form.querySelector('#changedCount');
    if (c) c.textContent = n ? `You changed ${plural(n, 'part')}, marked in blue.` : 'Nothing changed yet.';
  };
  form.addEventListener('input', mark);
  form.addEventListener('change', mark);
  return mark;
}

// The one form for proposing, suggesting and editing: a card per change, a message, then one POST once it all holds.
async function proposeForm({ heading, intro, ops, message, parent, revise, back, note, placeholder, button }) {
  if (!canWrite()) { main.innerHTML = `<h1>${esc(heading)}</h1>${needSignIn()}`; return; }
  const all = await specs(true);
  const cards = await editorCards(all, ops);
  const showCount = parent || revise;
  await loadFiles(cards.flatMap((c) => (c.spec ? fileRefs(c.spec, { ...c.base, ...Object.fromEntries(Object.entries(c.op.fields ?? {})) }) : [])));
  main.innerHTML = `<div class="crumbs">${back}</div><h1>${esc(heading)}</h1><p class="muted">${intro}</p>
    ${note ?? ''}
    <form class="stack" id="f" novalidate>
      ${cards.map((c) => c.html).join('')}
      <label data-msg><span class="lab"><b>Message</b> · ${parent ? 'say what you changed and why' : 'what this changes and why, and where it comes from: paste links to your sources'}. The first line is its title.</span>
        <textarea name="message" rows="4" placeholder="${esc(placeholder ?? '')}">${esc(message ?? '')}</textarea><span class="ferr err small" hidden></span></label>
      ${showCount ? '<div class="muted small" id="changedCount">Nothing changed yet.</div>' : ''}
      <div><button class="btn primary">${esc(button ?? (parent ? `Suggest this revision of #${parent}` : 'Open the proposal'))}</button> <span class="muted small">as ${esc(me.current.name)}</span></div>
      <div class="err" id="e" hidden></div>
    </form>`;
  const form = document.getElementById('f');
  wireColumns(form, all);
  wireFiles(form);
  form.addEventListener('click', (e) => {
    const t = e.target.closest('[data-toggle-out]');
    if (t) { t.closest('[data-left-out]').classList.toggle('out'); form.dispatchEvent(new Event('change', { bubbles: true })); return; }
    const d = e.target.closest('[data-dropcol]');
    if (d) { d.closest('.colcard').remove(); form.dispatchEvent(new Event('change', { bubbles: true })); }
  });
  const mark = trackChanges(form);
  keepDrafts(form, 'main');
  growForDraft(form, all);
  restoreDraft(form);
  showColumnParts(form);
  await drawFileFields(form);
  mark();
  form.onsubmit = async (e) => {
    e.preventDefault();
    const summary = document.getElementById('e');
    const { changes, problems } = readCards(form, cards);
    const msg = form.elements.message.value;
    if (!msg.trim()) problems.push({ el: form.querySelector('[data-msg]'), msg: parent ? 'Say what you changed and why.' : 'Write a message: what this changes and why.' });
    if (await showProblems(form, problems, summary)) return;
    if (!changes.length) return showError(summary, 'Nothing is changed yet.');
    const btn = form.querySelector('button.primary');
    btn.disabled = true;
    try {
      const r = revise ? await api(`proposal/${revise}/revise`, { message: msg, changes }) : await api('proposals', { message: msg, changes, parent: parent ?? undefined });
      clearDraft(form);
      location.hash = `#/p/${r.num}`;
    } catch (x) { btn.disabled = false; showError(summary, x.message); }
  };
}

async function editRowPage(id, del) {
  const r = await get(`row/${id}`);
  const all = await specs(true);
  const spec = specOf(all, r.table);
  const back = `<a href="#/t/${encodeURIComponent(r.table)}">${esc(r.table)}</a> / <a href="#/r/${id}">${esc(titleOf(spec, r.fields, id))}</a>`;
  if (del) return proposeForm({ heading: `Propose deleting ${titleOf(spec, r.fields, id)}`, intro: 'A delete is a new version marked deleted; the row’s history stays, and it can be restored.', ops: [{ op: 'delete', record: id, base: r.version }], message: '', back, button: 'Propose deleting it' });
  return proposeForm({ heading: `Propose an edit to ${titleOf(spec, r.fields, id)}`, intro: 'Change any column. Only the columns you change go in the proposal, and they turn blue as you change them.', ops: [{ op: 'put', record: id, base: r.version, fields: {} }], message: '', back });
}

async function newRowPage(table) {
  const all = await specs(true);
  if (!specOf(all, table)) throw new Error(`No table named “${table}”.`);
  return proposeForm({ heading: `Propose a new row in ${table}`, intro: 'Fill in what you know. Required columns must be filled in.', ops: [{ op: 'put', type: table, fields: {} }], message: '', back: `<a href="#/t/${encodeURIComponent(table)}">${esc(table)}</a>` });
}

// A form that can't be used on this proposal: say why, and link back to it.
function cantPage(heading, why, links) {
  main.innerHTML = `<h1>${esc(heading)}</h1><p class="muted">${esc(why)}</p><div class="actions">${links}</div>`;
}
const backTo = (p) => `<a href="#/p/${p.num}">Back to #${p.num} ${esc(p.title)}</a>`;

async function suggestPage(num) {
  const p = await get(`proposal/${num}`);
  if (p.state !== 'open') return cantPage(`Suggest a revision of #${num}`, `#${num} is ${STATES[p.state]?.toLowerCase() ?? p.state}, so it takes no more suggestions.`, backTo(p));
  return proposeForm({ heading: `Suggest a revision of #${num}`, intro: `Change anything in ${esc(p.by.name)}’s proposal. What you change turns blue. Your suggestion stacks on it; ${esc(p.by.name)} or the admin account can accept it, and then it becomes #${num}’s next revision with your changes credited to you.`, ops: p.raw, message: '', placeholder: 'Say what you changed and why', parent: num, back: `<a href="#/p/${num}">#${num} ${esc(p.title)}</a>` });
}

// The author edits their own open proposal or suggestion: the same form, filled in with its newest revision.
async function editProposalPage(num) {
  const p = await get(`proposal/${num}`);
  if (p.state !== 'open') return cantPage(`Edit #${num}`, `#${num} is ${STATES[p.state]?.toLowerCase() ?? p.state}, so it can’t be edited.`, backTo(p));
  if (me.current && me.current.id !== p.by.person) return cantPage(`Edit #${num}`, `Only ${p.by.name} can edit #${num}. You can suggest a revision instead.`, `<a class="btn" href="#/p/${num}/suggest">Suggest a revision</a> ${backTo(p)}`);
  return proposeForm({ heading: `Edit #${num}`, intro: `Change anything, then save. It becomes revision ${p.latest_rev + 1}; the earlier ones stay readable.`, ops: p.raw, message: p.message, revise: num, back: `<a href="#/p/${num}">#${num} ${esc(p.title)}</a>`, button: `Save as revision ${p.latest_rev + 1}` });
}

// A change's identity across revisions, so the same change can be found in each.
const opKey = (op, i) => op.op === 'put' ? (op.record !== undefined ? `put:${op.record}` : `new:${op.key ?? `#${i}`}`)
  : op.op === 'delete' || op.op === 'restore' ? `${op.op}:${op.record}`
  : op.op === 'type_add' ? `type_add:${op.name}` : op.op === 'field_add' ? `field_add:${op.type}.${op.name}`
  : op.op === 'type_edit' ? `type_edit:${op.type}` : op.op === 'field_edit' ? `field_edit:${op.type}.${op.field}` : `other:${i}`;
const J = (x) => JSON.stringify(x ?? null);

/**
 * A stale suggestion rebuilt on the newest revision of what it stacks on: start from that newest revision, then
 * carry over every difference the suggestion made from the revision it was built on, except where the newest
 * revision changed the same thing too. Those clashes keep the newest revision's version and are listed.
 */
function rebuild(was, now, mine) {
  const index = (ops) => new Map(ops.map((op, i) => [opKey(op, i), op]));
  const W = index(was), N = index(now), S = index(mine);
  const out = now.map((op) => JSON.parse(J(op)));
  const at = (k) => out.findIndex((op, i) => opKey(op, i) === k);
  const clashes = [];
  for (const [k, s] of S) {
    const w = W.get(k), n = N.get(k);
    if (!w) { if (!n) out.push(s); else if (J(n) !== J(s)) clashes.push(k); continue; }
    if (J(w) === J(s)) continue;
    if (!n) { clashes.push(k); continue; }
    if (s.op === 'put' && w.op === 'put' && n.op === 'put') {
      const o = out[at(k)];
      const cols = new Set([...Object.keys(w.fields ?? {}), ...Object.keys(s.fields ?? {})]);
      for (const col of cols) {
        const sv = s.fields?.[col], wv = w.fields?.[col], nv = n.fields?.[col];
        if (J(sv) === J(wv)) continue;
        if (J(nv) === J(wv) || J(nv) === J(sv)) { o.fields ??= {}; if (sv === undefined) delete o.fields[col]; else o.fields[col] = sv; }
        else clashes.push(`${k}.${col}`);
      }
    } else if (J(n) === J(w)) out[at(k)] = JSON.parse(J(s));
    else if (J(n) !== J(s)) clashes.push(k);
  }
  for (const [k, w] of W) if (!S.has(k) && N.has(k) && J(N.get(k)) === J(w)) out.splice(at(k), 1);
  return { ops: out, clashes };
}

async function updateSuggestionPage(num) {
  const s = await get(`proposal/${num}`);
  if (s.state !== 'open') return cantPage(`Bring #${num} up to date`, `#${num} is ${STATES[s.state]?.toLowerCase() ?? s.state}, so there is nothing to bring up to date.`, backTo(s));
  if (s.parent === null) return cantPage(`Bring #${num} up to date`, `#${num} isn’t a suggestion on another proposal, so there is nothing to bring up to date.`, backTo(s));
  if (!s.stale) { location.replace(`#/p/${num}/edit`); return; }
  if (me.current && me.current.id !== s.by.person) return cantPage(`Bring #${num} up to date`, `Only ${s.by.name} can bring #${num} up to date.`, backTo(s));
  const [now, was] = await Promise.all([get(`proposal/${s.parent}`), get(`proposal/${s.parent}?rev=${s.parent_rev}`)]);
  const { ops, clashes } = rebuild(was.raw, now.raw, s.raw);
  const note = `<div class="note">This starts from #${s.parent}’s newest revision (${now.latest_rev}) with your changes from #${num} carried over.${clashes.length ? ` <b>${plural(clashes.length, 'part')} changed in both</b>; #${s.parent}’s newest version of ${clashes.length === 1 ? 'it is' : 'them is'} kept, so check ${clashes.length === 1 ? 'it' : 'them'} and put your change back if it still matters.` : ' Nothing clashed.'}</div>`;
  return proposeForm({ heading: `Bring #${num} up to date`, intro: `#${s.parent} changed since you suggested this. Check it over, then save; it becomes revision ${s.latest_rev + 1} of #${num}, built on #${s.parent}’s revision ${now.latest_rev}.`, ops, message: s.message, revise: num, note, back: `<a href="#/p/${num}">#${num} ${esc(s.title)}</a>`, button: `Save as revision ${s.latest_rev + 1}` });
}

async function proposeTablesPage(mode) {
  if (!canWrite()) { main.innerHTML = `<h1>Propose table changes</h1>${needSignIn()}`; return; }
  const all = await specs(true);
  const names = all.map((t) => t.name);
  mode = ['table', 'column', 'rename'].includes(mode) ? mode : 'table';
  const tab = (m, label) => `<a href="#/propose?mode=${m}" class="${mode === m ? 'on' : ''}">${label}</a>`;
  if (mode !== 'table' && !names.length) {
    main.innerHTML = `<div class="crumbs"><a href="#/proposals">Proposals</a></div><h1>Propose table changes</h1>
      <div class="tabs">${tab('table', 'New table')}${tab('column', 'New column')}${tab('rename', 'Rename or redescribe')}</div>
      <p class="muted">Mosaic has no tables yet, so there is nothing to ${mode === 'column' ? 'add a column to' : 'rename'}. <a href="#/propose?mode=table">Propose the first table</a>.</p>`;
    return;
  }
  let body = '';
  if (mode === 'table') body = `<div data-type-add="0" class="stack" style="display:grid;gap:12px">
      <label data-part><span class="lab"><b>Table name</b> · what one row is, plural, like courts</span><input type="text" name="c0.tn"><span class="ferr err small" hidden></span></label>
      <label data-part><span class="lab"><b>What it holds</b> · one row is one of these</span><input type="text" name="c0.td" placeholder="like A court that hears cases"><span class="ferr err small" hidden></span></label>
      <div class="edit-card"><div class="cols"><div class="colcard"><div class="colhead"><b>Column 1</b></div>${columnForm('c0.k0', ['(this new table)', ...names], {}, all)}</div></div>
      <div style="margin-top:10px"><button type="button" class="btn" data-addcol="0">Add another column</button></div></div></div>`;
  else if (mode === 'column') body = `<label data-part><span class="lab"><b>Add a column to</b></span><select name="c0.tt">${names.map((t) => `<option>${esc(t)}</option>`).join('')}</select></label><div class="edit-card">${columnForm('c0.k0', names, {}, all)}</div>`;
  else body = `<label data-part><span class="lab"><b>Table</b></span><select name="rt">${names.map((t) => `<option>${esc(t)}</option>`).join('')}</select></label>
      <label data-part><span class="lab"><b>What to change</b></span><select name="rc"></select></label>
      <label data-part><span class="lab"><b>Name</b></span><input type="text" name="rn"><span class="ferr err small" hidden></span></label>
      <label data-part><span class="lab"><b>What it means</b></span><input type="text" name="rd"><span class="ferr err small" hidden></span></label>`;
  main.innerHTML = `<div class="crumbs"><a href="#/proposals">Proposals</a></div><h1>Propose table changes</h1>
    <p class="muted">Tables say what kinds of things Mosaic holds. Every table and column must say what it means, and an old name keeps working after a rename.</p>
    <div class="tabs">${tab('table', 'New table')}${tab('column', 'New column')}${tab('rename', 'Rename or redescribe')}</div>
    <form class="stack" id="f" novalidate>${body}
      <label data-msg><span class="lab"><b>Message</b> · why this table or column should exist, with links if you have them. The first line is its title.</span><textarea name="message" rows="3"></textarea><span class="ferr err small" hidden></span></label>
      <div><button class="btn primary">Open the proposal</button> <span class="muted small">as ${esc(me.current.name)}</span></div>
      <div class="err" id="e" hidden></div>
    </form>`;
  const form = document.getElementById('f');
  wireColumns(form, all);
  form.addEventListener('click', (e) => { const d = e.target.closest('[data-dropcol]'); if (d) { d.closest('.colcard').remove(); saveDraft(form); } });
  if (mode === 'rename') {
    const fill = () => {
      const t = all.find((x) => x.name === form.elements.rt.value);
      const keep = form.elements.rc.value;
      form.elements.rc.innerHTML = `<option value="">The table itself</option>${t.spec.fields.map((f) => `<option value="${esc(f.name)}">Column ${esc(f.name)}</option>`).join('')}`;
      if ([...form.elements.rc.options].some((o) => o.value === keep)) form.elements.rc.value = keep;
      const f = t.spec.fields.find((x) => x.name === form.elements.rc.value);
      form.elements.rn.value = f ? f.name : t.name;
      form.elements.rd.value = f ? f.description : t.description;
    };
    form.elements.rt.addEventListener('change', () => { form.elements.rc.value = ''; fill(); });
    form.elements.rc.addEventListener('change', fill);
    fill();
  }
  keepDrafts(form, mode);
  growForDraft(form, all);
  restoreDraft(form);
  showColumnParts(form);
  form.onsubmit = async (e) => {
    e.preventDefault();
    const summary = document.getElementById('e');
    const problems = [];
    let changes = [];
    const part = (n) => form.elements[n]?.closest('[data-part]');
    if (mode === 'table') {
      const name = form.elements['c0.tn'].value.trim();
      const description = form.elements['c0.td'].value.trim();
      if (!name) problems.push({ el: part('c0.tn'), msg: 'Give the table a name.' });
      else if (specOf(all, name)) problems.push({ el: part('c0.tn'), msg: `There is already a table named ${name}.` });
      if (!description) problems.push({ el: part('c0.td'), msg: 'Say what one row of it is.' });
      const fields = [...form.querySelectorAll('.colrow')].map((r) => readColumn(form, r.dataset.prefix, problems, name));
      if (!fields.length) problems.push({ el: form.querySelector('.cols'), msg: 'A table needs at least one column.' });
      changes = [{ op: 'type_add', name, description, fields }];
    } else if (mode === 'column') {
      const col = readColumn(form, 'c0.k0', problems);
      const t = specOf(all, form.elements['c0.tt'].value);
      if (col.name && t?.fields.some((f) => f.name === col.name)) problems.push({ el: part('c0.k0.cn'), msg: `${t.name} already has a column named ${col.name}.` });
      changes = [{ op: 'field_add', type: form.elements['c0.tt'].value, ...col }];
    } else {
      const t = all.find((x) => x.name === form.elements.rt.value);
      const col = form.elements.rc.value;
      const was = col ? t.spec.fields.find((f) => f.name === col) : t;
      // base: the table's version this builds on, so a change made since is caught.
      const op = col ? { op: 'field_edit', type: t.name, field: col, base: t.version } : { op: 'type_edit', type: t.name, base: t.version };
      const nm = form.elements.rn.value.trim(), ds = form.elements.rd.value.trim();
      if (!nm) problems.push({ el: part('rn'), msg: 'A name can’t be empty.' });
      if (!ds) problems.push({ el: part('rd'), msg: 'Say what it means.' });
      if (nm && nm !== was.name) op.name = nm;
      if (ds && ds !== was.description) op.description = ds;
      if (nm && ds && op.name === undefined && op.description === undefined) problems.push({ el: part('rn'), msg: 'Nothing is changed yet: change the name or what it means.' });
      changes = [op];
    }
    if (!form.elements.message.value.trim()) problems.push({ el: form.querySelector('[data-msg]'), msg: 'Write a message: why this should change.' });
    if (await showProblems(form, problems, summary)) return;
    const btn = form.querySelector('button.primary');
    btn.disabled = true;
    try { const r = await api('proposals', { message: form.elements.message.value, changes }); clearDraft(form); location.hash = `#/p/${r.num}`; }
    catch (x) { btn.disabled = false; showError(summary, x.message); }
  };
}

// ---- routing and live updates -------------------------------------------------------------------------------------

let current = '';
let touched = false; // someone typed in, or put the cursor in, a field on this page since it was drawn
let needReload = false; // the page's own code changed while someone was writing
async function route() {
  const [path, query] = location.hash.replace(/^#\/?/, '').split('?');
  current = path ?? '';
  if (current !== 'arbitration') logState = null;
  touched = false;
  hideStaleBar();
  const params = new URLSearchParams(query ?? '');
  const parts = (path || '').split('/').filter(Boolean).map((x) => { try { return decodeURIComponent(x); } catch { return x; } });
  if (parts[0] !== 'signin' && parts[0] !== 'signup' && parts[0] !== 'verify') sessionStorage.setItem('mosaic.back', location.hash || '#/');
  for (const a of document.querySelectorAll('nav a')) a.classList.toggle('on', a.dataset.nav === ({ p: 'proposals', proposals: 'proposals', propose: 'proposals', log: 'log', commit: 'log', arbitration: 'arbitration' }[parts[0]] ?? (parts[0] === undefined || parts[0] === 't' || parts[0] === 'r' ? 'tables' : '')));
  const n = (x) => /^\d+$/.test(x ?? '') ? Number(x) : NaN;
  // ?v= and ?rev= are whole numbers from 1; anything else is a page that can't exist.
  const ver = (k) => { const x = params.get(k); return x === null || x === '' ? undefined : /^\d+$/.test(x) && Number(x) > 0 ? Number(x) : null; };
  if (parts[0] === 'r' && parts[1] && !/^[0-9a-hjkmnp-tv-z]{10}$/.test(parts[1])) return notFound(`there’s no row “${parts[1]}”`);
  if (parts[0] === 'r' && parts.length === 2 && ver('v') === null) return notFound(`a row has no version “${params.get('v')}”`, `<a href="#/r/${parts[1]}">See the row as it is now</a>`);
  if (parts[0] === 'p' && parts.length === 2 && n(parts[1]) && ver('rev') === null) return notFound(`#${parts[1]} has no revision “${params.get('rev')}”`, `<a href="#/p/${parts[1]}">See #${parts[1]} as it is now</a>`);
  try {
    if (parts.length === 0) await home();
    else if (parts[0] === 't' && parts[1] && parts[2] === 'new' && parts.length === 3) await newRowPage(parts[1]);
    else if (parts[0] === 't' && parts[1] && parts.length === 2) await tablePage(parts[1], params.get('q'));
    else if (parts[0] === 'r' && parts[1] && parts[2] === 'edit' && parts.length === 3) await editRowPage(parts[1], false);
    else if (parts[0] === 'r' && parts[1] && parts[2] === 'delete' && parts.length === 3) await editRowPage(parts[1], true);
    else if (parts[0] === 'r' && parts[1] && parts.length === 2) await rowPage(parts[1], ver('v'));
    else if (parts[0] === 'p' && n(parts[1]) && parts[2] === 'suggest' && parts.length === 3) await suggestPage(n(parts[1]));
    else if (parts[0] === 'p' && n(parts[1]) && parts[2] === 'edit' && parts.length === 3) await editProposalPage(n(parts[1]));
    else if (parts[0] === 'p' && n(parts[1]) && parts[2] === 'update' && parts.length === 3) await updateSuggestionPage(n(parts[1]));
    else if (parts[0] === 'p' && n(parts[1]) && parts.length === 2) await proposalPage(n(parts[1]), ver('rev'));
    else if (parts[0] === 'proposals' && parts.length === 1) await proposalsPage(params.get('state') ?? '', params.get('person'));
    else if (parts[0] === 'propose' && parts.length === 1) await proposeTablesPage(params.get('mode'));
    else if ((parts[0] === 'signin' || parts[0] === 'signup') && parts.length === 1) authPage(parts[0], params.get('by'));
    else if (parts[0] === 'verify' && parts.length === 1) await verifyPage();
    else if (parts[0] === 'log' && parts.length === 1) await logPage();
    else if (parts[0] === 'keys' && parts.length === 1) await keysPage();
    else if (parts[0] === 'cli' && parts[1] && parts.length === 2) await cliPage(parts[1]);
    else if (parts[0] === 'account' && parts.length === 1) await accountPage();
    else if (parts[0] === 'people' && parts[1] && parts.length === 2) await personPage(parts[1]);
    else if (parts[0] === 'commit' && n(parts[1]) && parts.length === 2) await commitPage(n(parts[1]));
    else if (parts[0] === 'arbitration' && parts.length === 1) await arbitrationPage(params.get('item'));
    else notFound();
  } catch (e) {
    // Where to go instead of a page that isn't there.
    const next = parts[0] === 'p' && /has no revision/.test(e.message) ? `<a href="#/p/${n(parts[1])}">See #${n(parts[1])} as it is now</a>`
      : parts[0] === 'r' && /has no version/.test(e.message) ? `<a href="#/r/${parts[1]}">See the row as it is now</a>`
      : parts[0] === 'p' || parts[0] === 'proposals' ? '<a href="#/proposals">See all proposals</a>'
      : parts[0] === 'commit' ? '<a href="#/log">See the log</a>' : '';
    if (e.status === 404 || /^(no such|no commit|no row|no proposal|no table)|not found|has no revision|has no version|does not exist/i.test(e.message)) {
      notFound(/has no version/.test(e.message) ? `that row has no version ${ver('v')}` : e.message, next);
    } else {
      // Anything else, a server error or no connection included: say it plainly and offer to try again.
      main.innerHTML = `<h1>Can't show this</h1><p class="muted">${await richText(e.message)}</p><p><button type="button" class="btn" id="retry">Try again</button> ${next || '<a href="#/">Back to Mosaic’s tables</a>'}</p>`;
      document.getElementById('retry').onclick = () => route();
    }
  }
}
// ---- Arbitration's log ---------------------------------------------------------------------------------------------
// Every step the Arbitration agent takes, as it happens, for anyone to read: newest at the bottom, grouped by the
// proposal or flag it was working on, tool calls folded. Read only: nothing on this page reaches the agent.
let logState = null;
const LOG_KIND_WORDS = { text: 'Said', thinking: 'Thinking', tool_call: 'Tool', tool_result: 'Result', decision: 'Decision', system: 'System' };
const clock = (iso) => new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' });
const money = (n) => `$${Number(n).toFixed(n < 1 ? 3 : 2)}`;
const firstWords = (s, n = 110) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

function thingHref(it) {
  if (it.thing_kind === 'version') { const [id, v] = String(it.thing).split('@'); return `#/r/${id}?v=${v}`; }
  if (it.thing_kind === 'proposal' || it.thing_kind === 'comment') return it.proposal ? `#/p/${it.proposal}` : null;
  return null;
}
function logItemHead(name, items) {
  if (!name) return '<b>Arbitration</b> <span class="muted small">not about one proposal or flag</span>';
  const it = items[name];
  if (!it) return `<b>${esc(name)}</b>`;
  if (it.kind === 'proposal') return `<a href="#/p/${it.num}"><b>#${it.num}</b> ${it.redacted ? redactedHtml(it.title) : esc(it.title)}</a> ${stateBadge(it.state)}${it.parent ? ` <span class="kind">on #${it.parent}</span>` : ''}`;
  const href = thingHref(it);
  return `<b>Flag ${it.id}</b> on ${href ? `<a href="${href}">${esc(it.thing)}</a>` : `<span class="mono small">${esc(String(it.thing).slice(0, 16))}${String(it.thing).length > 16 ? '…' : ''}</span>`} <span class="badge b-${it.state === 'open' ? 'open' : it.state === 'redacted' ? 'red' : 'closed'}">${esc(it.state === 'open' ? 'Open' : it.state === 'redacted' ? 'Redacted' : 'Dismissed')}</span>`;
}
function logEntryHtml(e) {
  const meta = `<span class="muted small" title="${esc(e.time)}">${clock(e.time)}</span>`;
  const cut = e.truncated ? ' <span class="muted small">(cut to 20 KB)</span>' : '';
  const cost = e.cost_usd != null && (e.kind === 'decision' || e.kind === 'system') ? ` <span class="muted small">${money(e.cost_usd)} so far</span>` : '';
  if (e.redacted) return `<div class="logentry">${meta} <span class="kind">${LOG_KIND_WORDS[e.kind] ?? esc(e.kind)}</span> ${redactedHtml(e.redacted.note)}</div>`;
  const pre = (s) => `<pre class="logpre">${esc(s)}</pre>`;
  switch (e.kind) {
    case 'tool_call':
      return `<details class="logentry logtool">${'<summary>'}${meta} <span class="kind">Tool</span> <b>${esc(e.tool ?? '')}</b> <span class="muted small">${esc(firstWords(e.input ?? e.text))}</span>${cut}</summary>${e.text ? `<div class="logtext">${linkify(e.text)}</div>` : ''}${e.input ? pre(e.input) : ''}${e.output ? pre(e.output) : ''}</details>`;
    case 'tool_result':
      return `<details class="logentry logtool">${'<summary>'}${meta} <span class="kind">Result</span> <b>${esc(e.tool ?? '')}</b> <span class="muted small">${esc(firstWords(e.output ?? e.text))}</span>${cut}</summary>${e.text ? `<div class="logtext">${linkify(e.text)}</div>` : ''}${e.input ? pre(e.input) : ''}${e.output ? pre(e.output) : ''}</details>`;
    case 'decision':
      return `<div class="logentry logdecision">${meta} <span class="badge b-pass">Decision</span>${cost}${cut}<div class="logtext">${linkify(e.text ?? e.output ?? e.input ?? '')}</div></div>`;
    case 'thinking':
      return `<div class="logentry logthink">${meta} <span class="kind">Thinking</span>${cut}<div class="logtext">${linkify(e.text ?? e.output ?? e.input ?? '')}</div></div>`;
    case 'system':
      return `<div class="logentry logsystem">${meta} <span class="kind">System</span>${cost}${cut} <span class="logtext">${linkify(e.text ?? e.output ?? e.input ?? '')}</span></div>`;
    default:
      return `<div class="logentry">${meta}${cut}<div class="logtext">${linkify(e.text ?? e.output ?? e.input ?? '')}</div></div>`;
  }
}
// Entries in groups: one for each run of steps on the same proposal or flag.
function logGroups(entries, items) {
  const groups = [];
  for (const e of entries) {
    const g = groups[groups.length - 1];
    if (g && g.item === e.item) g.entries.push(e); else groups.push({ item: e.item, entries: [e] });
  }
  return groups.map((g) => `<section class="loggroup" data-item="${esc(g.item ?? '')}"><div class="loghead">${logItemHead(g.item, items)}</div><div class="logbody">${g.entries.map(logEntryHtml).join('')}</div></section>`).join('');
}
function appendLog(box, entries, items) {
  if (!entries.length) return;
  const nearBottom = window.innerHeight + window.scrollY >= document.body.scrollHeight - 200;
  const lastGroup = box.lastElementChild;
  let i = 0;
  if (lastGroup && lastGroup.dataset.item === (entries[0].item ?? '')) {
    const body = lastGroup.querySelector('.logbody');
    while (i < entries.length && (entries[i].item ?? '') === lastGroup.dataset.item) body.insertAdjacentHTML('beforeend', logEntryHtml(entries[i++]));
  }
  box.querySelector('.logempty')?.remove();
  box.insertAdjacentHTML('beforeend', logGroups(entries.slice(i), items));
  if (nearBottom) window.scrollTo({ top: document.body.scrollHeight });
}

async function arbitrationPage(item) {
  const q = item ? `&item=${encodeURIComponent(item)}` : '';
  const [log, items] = await Promise.all([get(`arbitration/log?limit=200${q}`), get('arbitration/items')]);
  const label = (x) => x.kind === 'proposal' ? `#${x.num} ${firstWords(x.title, 60)}` : x.kind === 'flag' ? `Flag ${x.id} on ${firstWords(x.thing, 24)}` : x.item;
  main.innerHTML = `<h1>Arbitration</h1>
    <p class="lede">Arbitration is the agent that reviews every edit proposal and every flag. It comments, suggests changes, merges, rejects or redacts, and always says why. This is everything it does, step by step, as it happens.</p>
    <p class="muted small">Read only: nothing on this page reaches the agent. Its decisions also show on each proposal, and anything a redaction hides stays hidden here.</p>
    <div class="actions"><label class="small">Show <select id="logitem" data-live-ok>
      <option value="">Everything</option>
      ${item && !items.some((x) => x.item === item) ? `<option value="${esc(item)}" selected>${esc(item)}</option>` : ''}
      ${items.map((x) => `<option value="${esc(x.item)}"${x.item === item ? ' selected' : ''}>${esc(label(x))} (${x.entries})</option>`).join('')}
    </select></label>${log.entries.length > 5 ? '<button type="button" class="linkbtn small" id="lognewest">Jump to the newest</button>' : ''}</div>
    ${log.more ? '<p><button type="button" class="btn" id="logolder">Show earlier steps</button></p>' : ''}
    <div id="logbox">${log.entries.length ? logGroups(log.entries, log.items) : `<p class="muted logempty">${item ? 'Nothing logged for this yet.' : 'Nothing logged yet. Steps show here as Arbitration takes them.'}</p>`}</div>`;
  logState = { item: item || '', last: log.last, first: log.first, items: log.items };
  const box = document.getElementById('logbox');
  document.getElementById('logitem').onchange = (e) => { location.hash = `#/arbitration${e.target.value ? `?item=${encodeURIComponent(e.target.value)}` : ''}`; };
  document.getElementById('lognewest')?.addEventListener('click', () => window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' }));
  const older = document.getElementById('logolder');
  if (older) older.onclick = async () => {
    older.disabled = true;
    try {
      const page = await get(`arbitration/log?limit=200&before=${logState.first}${q}`);
      Object.assign(logState.items, page.items);
      const h = document.body.scrollHeight;
      // An earlier page that ends on the same item as the first group shown joins it.
      const firstGroup = box.firstElementChild;
      let entries = page.entries;
      if (firstGroup?.dataset.item !== undefined) {
        let j = entries.length;
        while (j > 0 && (entries[j - 1].item ?? '') === firstGroup.dataset.item) j--;
        firstGroup.querySelector('.logbody').insertAdjacentHTML('afterbegin', entries.slice(j).map(logEntryHtml).join(''));
        entries = entries.slice(0, j);
      }
      box.insertAdjacentHTML('afterbegin', logGroups(entries, logState.items));
      window.scrollBy(0, document.body.scrollHeight - h);
      logState.first = page.first ?? logState.first;
      if (page.more) older.disabled = false; else older.closest('p').remove();
    } catch (x) { older.disabled = false; older.insertAdjacentHTML('afterend', `<span class="err small"> ${esc(x.message)}</span>`); }
  };
}

// Called by the page's own poll while #/arbitration is open: new steps join the bottom.
async function arbitrationTick() {
  if (!logState || current !== 'arbitration') return;
  const box = document.getElementById('logbox');
  if (!box) return;
  const s = logState;
  const page = await get(`arbitration/log?after=${s.last}${s.item ? `&item=${encodeURIComponent(s.item)}` : ''}`);
  if (s !== logState) return;
  Object.assign(s.items, page.items);
  s.last = page.last;
  appendLog(box, page.entries, s.items);
}

// ---- a person's page --------------------------------------------------------------------------------------------

async function personPage(id) {
  const [p, props] = await Promise.all([get(`person/${encodeURIComponent(id)}`), get(`proposals?person=${encodeURIComponent(id)}`)]);
  const self = me.current?.id === p.id;
  const canVouch = canWrite() && !self && p.email_verified !== false && !p.vouched_by.some((x) => x.id === me.current.id);
  const canRevoke = me.current?.admin && p.vouched_by.length > 0;
  const by = p.vouched_by.map((x) => `<a href="#/people/${esc(x.id)}">${esc(x.name)}</a>`).join(', ');
  main.innerHTML = `<div class="person-head">${avatar(p.photo ? p.id : null, p.name, 64)}<div><h1>${esc(p.name)}</h1>
      <div class="muted small">@${esc(p.username)}${p.admin ? ' · admin' : ''}</div></div></div>
    <p>${p.admin ? 'An admin account, vouched from the start.' : by ? `Vouched by ${by}.` : 'Not vouched yet.'}</p>
    ${p.email_verified === false ? `<p class="muted">Hasn’t verified their email yet${p.vouched ? '' : ', so nobody can vouch for them until they do'}.</p>` : ''}
    ${self && p.email_verified === false ? `<div class="box">Verify your email: enter the code we sent you on <a href="#/account">your account page</a>.${p.vouched ? '' : ' Then share this page with someone who knows you, for a vouch.'}</div>`
      : self && !p.vouched ? `<div class="box">To propose, suggest or comment you need a vouch from someone already vouched. Share this page with someone who knows you: <code>${esc(location.href)}</code></div>` : ''}
    <div class="actions">
      ${canVouch ? `<button class="btn primary" id="vouch">Vouch for ${esc(p.name)}</button>` : ''}
      ${canRevoke ? `<button class="btn danger" id="revoke">Take back vouches for ${esc(p.name)}</button>` : ''}
    </div>
    <div class="err" id="e" hidden></div>
    <h2>Proposals</h2>${proposalTable(props, `${esc(p.name)} has no proposals yet.`)}`;
  const err = document.getElementById('e');
  document.getElementById('vouch')?.addEventListener('click', async () => {
    if (!confirm(`Vouch for ${p.name}? Vouch only for people you know are who they say.`)) return;
    try { await api(`vouch/${p.id}`, {}); await personPage(id); } catch (x) { showError(err, x.message); }
  });
  document.getElementById('revoke')?.addEventListener('click', async () => {
    if (!confirm(`Take back every vouch for ${p.name}? Anyone vouched only through them loses their vouch too.`)) return;
    try { await api(`vouch/${p.id}/revoke`, {}); await personPage(id); } catch (x) { showError(err, x.message); }
  });
}

// ---- keys for agents -----------------------------------------------------------------------------------------

async function keysPage(made) {
  if (!me.current) { main.innerHTML = `<h1>Keys for agents</h1>${needSignIn()}`; return; }
  const keys = await get('keys');
  main.innerHTML = `<h1>Keys for agents</h1>
    <p class="muted">A key lets a program or an AI agent act as ${esc(me.current.name)}: it can propose, suggest and comment if you are vouched, and everything it does shows under your name. It can't change your account, make keys or vouch. Revoke one and it stops working at once.</p>
    <p class="small">Agents should use the command line, not keys: <code>curl -fsSL ${esc(location.origin)}/install | sh</code>, then <code>mosaic login</code>.</p>
    <form class="stack" id="kf">
      <label>Name the key <span class="hint">so you know which agent uses it</span><input type="text" name="label" maxlength="60" placeholder="My research agent" required></label>
      <div><button class="btn primary">Make a key</button></div>
      <div class="err" id="ke" hidden></div>
    </form>
    <div id="newkey">${made ? `<div class="box good"><h3>Your new key: ${esc(made.label)}</h3>
        <p class="small">Copy it now. It is shown only this once; Mosaic keeps only a fingerprint of it.</p>
        <p><code class="keytext">${esc(made.key)}</code></p><button class="btn" id="copykey">Copy</button></div>` : ''}</div>
    <h2>Your keys</h2>
    ${keys.length ? `<table><thead><tr><th>Name</th><th>Made</th><th>Last used</th><th></th></tr></thead><tbody>
      ${keys.map((k) => `<tr><td>${esc(k.label)}</td><td>${when(k.created_at)}</td><td>${k.used_at ? when(k.used_at) : '<span class="muted">never</span>'}</td>
        <td>${k.revoked_at ? `<span class="muted small">revoked ${when(k.revoked_at)}</span>` : `<button class="btn" data-revoke="${esc(k.id)}">Revoke</button>`}</td></tr>`).join('')}
    </tbody></table>` : '<p class="muted">No keys yet.</p>'}
    <h2>How an agent uses one</h2>
    <p class="muted small">Send it in a header on every request: <code>Authorization: Bearer mk_...</code>. The same requests the page makes work, for example <code>POST /api/proposals</code> with <code>{"message", "changes"}</code>.</p>`;
  const f = document.getElementById('kf');
  f.onsubmit = async (e) => {
    e.preventDefault();
    try {
      const k = await api('keys', { label: new FormData(f).get('label') });
      await keysPage(k);
    } catch (err) { showError(document.getElementById('ke'), err.message); }
  };
  const copy = document.getElementById('copykey');
  if (copy) copy.onclick = () => navigator.clipboard?.writeText(made.key).then(() => { copy.textContent = 'Copied'; });
  main.onclick = async (e) => {
    const b = e.target.closest('[data-revoke]');
    if (!b || !confirm('Revoke this key? Anything using it stops working.')) return;
    try { await api(`keys/${b.dataset.revoke}/revoke`, {}); await keysPage(); }
    catch (x) { showError(document.getElementById('ke'), x.message); }
  };
}

// ---- signing in the command line ------------------------------------------------------------------------------

// `mosaic login` sends people here with its code. They sign in, check the code matches, and approve or deny.
async function cliPage(code) {
  const title = '<h1>Sign in the command line</h1>';
  if (!me.current) {
    main.innerHTML = `${title}<p class="muted">Sign in to Mosaic first, then approve the code <b>${esc(code.toUpperCase())}</b>.</p>
      <p><a class="btn primary" href="#/signin">Sign in</a> <a href="#/signup">Make an account</a></p>`;
    return;
  }
  const r = await get(`cli/${encodeURIComponent(code)}`);
  const done = {
    approved: `Approved. Go back to the command line: it is signed in now.`,
    used: `Done. The command line is signed in. Its key is under <a href="#/keys">Keys for agents</a>, where you can revoke it.`,
    denied: 'Denied. The command line was not signed in.',
    expired: 'This code expired. Run <code>mosaic login</code> again for a new one.',
  }[r.state];
  if (done) { main.innerHTML = `${title}<p>${done}</p>`; return; }
  main.innerHTML = `<h1>Let a command line act as ${esc(me.current.name)}?</h1>
    <p>Code <b class="mono">${esc(r.code)}</b> from <b>${esc(r.client)}</b>.</p>
    <p class="muted">Approve only if you just ran <code>mosaic login</code> and it shows this same code. It gets a key that acts as you: it can propose, suggest and comment${me.vouched ? '' : ' once you are vouched'}, and everything it does shows under your name. The key is listed under <a href="#/keys">Keys for agents</a>, where you can revoke it.${me.accounts.length > 1 ? ' To approve as another account, switch accounts at the top right.' : ''}</p>
    <div class="actions"><button class="btn primary" id="approve">Approve</button> <button class="btn" id="deny">Deny</button></div>
    <div class="err" id="e" hidden></div>`;
  const decide = async (what) => {
    try { await api(`cli/${encodeURIComponent(r.code)}/${what}`, {}); await cliPage(code); }
    catch (x) { showError(document.getElementById('e'), x.message); }
  };
  document.getElementById('approve').onclick = () => decide('approve');
  document.getElementById('deny').onclick = () => decide('deny');
}

function notFound(why, next) {
  main.innerHTML = `<h1>Not found</h1><p class="muted">${why ? `${esc(plainWords(why).replace(/^./, (c) => c.toUpperCase()).replace(/\.$/, ''))}.` : 'There’s no page at this address.'}</p><p>${next ? `${next} · ` : ''}<a href="#/">Go to Mosaic’s home page</a></p>`;
}

main.addEventListener('click', (e) => {
  const tr = e.target.closest('tr[data-href]');
  if (tr && !e.target.closest('a, button, input, textarea, select, summary')) location.hash = tr.dataset.href;
});

// Back and Forward put you back where you were on the page; a new page starts at the top.
// Each history entry gets a key in history.state, and scroll spots are kept by key.
let entry = 0;
const scrolls = (() => { try { return JSON.parse(sessionStorage.getItem('mosaic.scroll') ?? '{}'); } catch { return {}; } })();
function stampEntry() {
  if (history.state?.key) return false;
  history.replaceState({ key: `${Date.now().toString(36)}-${entry++}` }, '');
  return true;
}
let scrollTimer;
window.addEventListener('scroll', () => {
  clearTimeout(scrollTimer);
  scrollTimer = setTimeout(() => { if (history.state?.key) { scrolls[history.state.key] = window.scrollY; sessionStorage.setItem('mosaic.scroll', JSON.stringify(scrolls)); } }, 120);
}, { passive: true });
window.addEventListener('hashchange', async () => {
  const fresh = stampEntry();
  await route();
  window.scrollTo(0, fresh ? 0 : scrolls[history.state.key] ?? 0);
});

// Typing or focusing a field holds the page still: a live change never wipes what someone is writing.
const isField = (el) => el && el.matches?.('input, textarea, select') && !el.matches('[data-live-ok]');
main.addEventListener('focusin', (e) => { if (isField(e.target)) touched = true; });
main.addEventListener('input', (e) => { if (isField(e.target)) touched = true; });
const FORM_ROUTES = /^(signin|signup|verify|account|propose)$|\/(edit|delete|new|suggest|update)$/;
function heldStill() {
  if (touched || FORM_ROUTES.test(current)) return true;
  if (isField(document.activeElement) && main.contains(document.activeElement)) return true;
  if (document.getElementById('panel')?.children.length) return true;
  if (main.querySelector('details[open] form')) return true;
  return false;
}
const staleBar = document.createElement('div');
staleBar.id = 'stale';
staleBar.hidden = true;
staleBar.innerHTML = '<span>This page changed.</span> <button type="button" class="btn small-btn">Refresh</button>';
document.body.insertBefore(staleBar, main);
staleBar.querySelector('button').addEventListener('click', async () => {
  // Drafts are saved as people type, so redrawing brings back everything they wrote.
  for (const f of main.querySelectorAll('form[data-draft]')) saveDraft(f);
  if (needReload) return location.reload();
  const y = window.scrollY;
  await route();
  window.scrollTo(0, y);
});
function showStaleBar() { staleBar.hidden = false; }
function hideStaleBar() { staleBar.hidden = true; }

// 'preview' (example data, reset before launch) or 'real'. The preview labels show only on the preview.
let mode = 'preview';
function setMode(m) { mode = m === 'real' ? 'real' : 'preview'; document.body.dataset.mode = mode; }
async function poll() {
  try {
    const h = await get('head');
    setMode(h.mode);
    if (me.unknown) { await loadMe(); if (!heldStill()) await route(); }
    // The page updates by itself; the corner only speaks up when it can't reach Mosaic.
    live.hidden = true;
    setHeaderHeight();
    // New page code: reload, unless someone is mid-way through something; then the Refresh bar reloads.
    if (head && h.build !== head.build) { if (!heldStill()) return location.reload(); needReload = true; showStaleBar(); }
    // Arbitration's log takes new steps in by itself, without a redraw that would fold what someone opened.
    if (current === 'arbitration') await arbitrationTick().catch(() => {});
    else if (head && (h.seq !== head.seq || h.activity !== head.activity)) {
      tableSpecs = null;
      if (heldStill()) showStaleBar();
      else {
        const y = window.scrollY;
        await route();
        window.scrollTo(0, y);
      }
    }
    head = h;
  } catch {
    live.hidden = false;
    live.classList.add('off');
    live.textContent = 'Offline, retrying';
  }
}

const setHeaderHeight = () => document.documentElement.style.setProperty('--hdr', `${headerHeight()}px`);
window.addEventListener('resize', setHeaderHeight);
setHeaderHeight();
stampEntry();
Promise.all([firstMe(), get('head').then((h) => setMode(h.mode)).catch(() => {})]).then(route).then(() => { if (history.state?.key && scrolls[history.state.key]) window.scrollTo(0, scrolls[history.state.key]); });
poll();
setInterval(poll, 3000);
