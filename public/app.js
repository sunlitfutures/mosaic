// The preview page: tables and rows, every version, the log, accounts, and edit proposals with stacked suggestions.
// Plain script, no build step. It reads the API and redraws itself when anything changes.
'use strict';
const main = document.getElementById('main');
const live = document.getElementById('live');
const acct = document.getElementById('acct');
let tableSpecs = null;
let head = null;
let me = { current: null, accounts: [] };

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
async function api(path, body) {
  const r = await fetch(`/api/${path}`, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const out = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(out.error || r.statusText);
  return out;
}
const get = (path) => api(path);
const when = (iso) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const MENTION = /\[\[([0-9a-hjkmnp-tv-z]{10})(?:\|([^\]\n]{1,200}))?\]\]/g;
const linkify = (s) => esc(s).replace(/https?:\/\/[^\s<]+/g, (u) => `<a href="${u}" target="_blank" rel="noopener noreferrer">${u}</a>`);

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
async function titlesFor(ids) { const u = [...new Set(ids)]; return u.length ? get(`titles?ids=${u.join(',')}`) : {}; }
// Names of rows a proposal makes, by their key ($br), so a link to one reads "Brazil (new)".
let newRowNames = {};
const rowLink = (id, t) => id.startsWith('$') ? `${esc(newRowNames[id] ?? id)} <span class="kind">new</span>`
  : `<a href="#/r/${id}">${esc(t?.[id]?.title ?? id)}</a>${t?.[id]?.deleted ? ' <span class="deleted">(deleted)</span>' : ''}`;

function show(f, v, t) {
  if (v == null || v === '') return '<span class="muted">—</span>';
  switch (f.datatype) {
    case 'link': return typeof v === 'string' && (/^[0-9a-hjkmnp-tv-z]{10}$/.test(v) || v.startsWith('$')) ? rowLink(v, t) : `<span class="err">${esc(JSON.stringify(v))}</span>`;
    case 'links': return Array.isArray(v) ? v.map((id) => rowLink(String(id), t)).join(', ') : esc(JSON.stringify(v));
    case 'list': return Array.isArray(v) ? v.map(esc).join(', ') : esc(JSON.stringify(v));
    case 'boolean': return v ? 'Yes' : 'No';
    case 'url': return `<a href="${esc(v)}" rel="noopener noreferrer" target="_blank">${esc(v)}</a>`;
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
const stateBadge = (s) => `<span class="badge b-${s}">${{ open: 'Open', merged: 'Merged', accepted: 'Accepted', rejected: 'Rejected', withdrawn: 'Withdrawn' }[s] || esc(s)}</span>`;
const checksBadge = (c) => c == null ? '' : c.ok ? '<span class="badge b-pass">Checks pass</span>' : `<span class="badge b-fail">Checks fail${c.problems > 1 ? ` (${c.problems})` : ''}</span>`;
const needSignIn = () => `<div class="box">To propose, suggest or comment, <a href="#/signin">sign in</a> or <a href="#/signup">make an account</a>.</div>`;

// ---- accounts --------------------------------------------------------------------------------------------------

async function loadMe() { me = await get('me'); drawAcct(); }
function drawAcct() {
  if (!me.current) { acct.innerHTML = `<a class="btn" href="#/signin">Sign in</a>`; return; }
  acct.innerHTML = `<button class="who" id="who">${esc(me.current.name)}${me.current.admin ? ' · admin' : ''} ▾</button>
    <div class="menu" id="menu" hidden>
      ${me.accounts.map((a) => `<button data-switch="${a.id}" class="${a.id === me.current.id ? 'cur' : ''}">${esc(a.name)} <span class="muted small">@${esc(a.username)}${a.admin ? ' · admin' : ''}</span></button>`).join('')}
      <hr><a href="#/signin">Add another account</a><a href="#/proposals?person=${me.current.id}">My proposals</a>
      <button id="signout">Sign out of ${esc(me.current.name)}</button>
    </div>`;
  const menu = document.getElementById('menu');
  document.getElementById('who').onclick = (e) => { e.stopPropagation(); menu.hidden = !menu.hidden; };
  menu.onclick = async (e) => {
    const b = e.target.closest('[data-switch]');
    if (b) { me = await api('switch', { account: b.dataset.switch }); drawAcct(); route(); }
    if (e.target.id === 'signout') { me = await api('signout', {}); drawAcct(); route(); }
  };
}
document.addEventListener('click', () => { const m = document.getElementById('menu'); if (m) m.hidden = true; });

function authPage(kind) {
  const up = kind === 'signup';
  main.innerHTML = `<h1>${up ? 'Make an account' : 'Sign in'}</h1>
    <p class="muted">${up ? 'Your real name shows with everything you propose. This preview uses a password; real Mosaic will sign you in with an emailed code.' : `Signing in adds an account to this browser. You can switch between accounts from the top right.`}</p>
    <form class="stack" id="f">
      <label>Username<input type="text" name="username" autocomplete="username" required></label>
      ${up ? '<label>Your real name<input type="text" name="name" autocomplete="name" required></label>' : ''}
      <label>Password${up ? ' <span class="hint">at least 8 characters</span>' : ''}<input type="password" name="password" autocomplete="${up ? 'new-password' : 'current-password'}" required></label>
      <div><button class="btn primary">${up ? 'Make the account' : 'Sign in'}</button> <span class="err" id="e"></span></div>
    </form>
    <p class="small">${up ? 'Have one? <a href="#/signin">Sign in</a>' : 'New here? <a href="#/signup">Make an account</a>'}</p>`;
  const f = document.getElementById('f');
  f.onsubmit = async (e) => {
    e.preventDefault();
    const d = Object.fromEntries(new FormData(f));
    try { me = await api(kind, d); drawAcct(); location.hash = '#/proposals'; }
    catch (err) { document.getElementById('e').textContent = err.message; }
  };
}

// ---- tables, rows and the log ------------------------------------------------------------------------------------

const guideSeen = () => localStorage.getItem('mosaic.guide') === '1';
async function home() {
  const [all, commits, props] = await Promise.all([specs(true), get('log?limit=6'), get('proposals?state=open')]);
  main.innerHTML = `
    ${guideSeen() ? '' : '<div class="box guide-banner"><b>New here?</b> The <a href="#/guide">guide</a> shows everything in about two minutes, using the example data. <button class="linkbtn" id="hideGuide">Hide</button></div>'}
    <h1>Tables</h1>
    <p class="muted">Each table holds one kind of thing. Every column says what it means. Nothing changes here except through an edit proposal.</p>
    <table><thead><tr><th>Table</th><th class="hide-narrow">What it holds</th><th class="n">Rows</th></tr></thead><tbody>
    ${all.map((t) => `<tr class="click" data-href="#/t/${encodeURIComponent(t.name)}"><td><a href="#/t/${encodeURIComponent(t.name)}">${esc(t.name)}</a></td>
      <td class="hide-narrow muted">${esc(t.description)}</td><td class="n">${t.rows.toLocaleString()}</td></tr>`).join('') || '<tr><td colspan="3" class="muted">No tables yet.</td></tr>'}
    </tbody></table>
    <h2>Open proposals</h2>${proposalTable(props.slice(0, 6))}
    <p class="small"><a href="#/proposals">All proposals</a> · <a href="#/propose">Propose table changes</a></p>
    <h2>Latest commits</h2>${commitTable(commits)}
    <p class="small"><a href="#/log">The whole log</a></p>`;
  document.getElementById('hideGuide')?.addEventListener('click', () => { localStorage.setItem('mosaic.guide', '1'); home(); });
}

function commitTable(commits) {
  if (!commits.length) return '<p class="muted">Nothing yet.</p>';
  return `<table><thead><tr><th class="n">#</th><th>Why</th><th>Who</th><th class="hide-narrow">When</th></tr></thead><tbody>
    ${commits.map((c) => `<tr><td class="n mono">${c.seq}</td><td>${esc(c.why.split('\n')[0])}${c.kind === 'schema' ? ' <span class="kind">tables</span>' : ''}</td><td>${esc(c.by.name)}</td>
      <td class="hide-narrow muted">${when(c.at)}</td></tr>`).join('')}
    </tbody></table>`;
}

async function logPage() {
  const commits = await get('log?limit=200');
  main.innerHTML = `<h1>Log</h1><p class="muted">Every commit, newest first. Each is the merge of one edit proposal, and records the fingerprint of the commit before it, so the history can't be quietly changed.</p>
    ${commitTable(commits)}
    <details><summary>Fingerprints</summary><ul class="plain mono small">${commits.map((c) => `<li>#${c.seq} ${esc(c.hash)}</li>`).join('')}</ul></details>`;
}

async function tablePage(name, q) {
  const all = await specs();
  const spec = specOf(all, name) ?? specOf(await specs(true), name);
  if (!spec) throw new Error(`No table named “${name}”.`);
  const data = await get(`rows?table=${encodeURIComponent(name)}&limit=500${q ? `&q=${encodeURIComponent(q)}` : ''}`);
  const shown = spec.fields.slice(0, 4);
  const t = await titlesFor(data.rows.flatMap((r) => pointers({ fields: shown }, r.fields)));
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
    ${data.rows.map((r) => `<tr class="click" data-href="#/r/${r.id}">${shown.map((f, i) => `<td>${i === 0 ? `<a href="#/r/${r.id}">${show(f, r.fields[f.name], t)}</a>` : show(f, r.fields[f.name], t)}</td>`).join('')}
      <td class="n hide-narrow mono">v${r.version}</td></tr>`).join('') || `<tr><td colspan="${shown.length + 1}" class="muted">${q ? 'Nothing matches.' : 'No rows yet.'}</td></tr>`}
    </tbody></table>`;
  const box = document.getElementById('q');
  let timer;
  box.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { location.hash = `#/t/${encodeURIComponent(name)}${box.value ? `?q=${encodeURIComponent(box.value)}` : ''}`; }, 250); });
  if (q) { box.focus(); box.setSelectionRange(box.value.length, box.value.length); }
}

// How much each column changed in one version: "summary +35 −0".
// Only text is counted in characters; a link, number, date or picklist value is one whole value.
function versionCounts(d, h, spec) {
  if (!d) return h.changed.map(esc).join(', ');
  return d.changes.map((c) => {
    const f = spec.fields.find((x) => x.name === c.column);
    return f && f.datatype !== 'text' ? esc(c.column) : `${esc(c.column)} ${counts(mosaicDiff.diff(c.from, c.to))}`;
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
  const seg = {}, val = {}, people = {};
  const person = (w) => (people[w] ??= { person: w, name: names[w] ?? w, chars: 0, values: 0, versions: [] });
  for (const h of [...hist].reverse()) {
    if (h.version > upto) break;
    const dd = perVersion[hist.indexOf(h)];
    if (!dd) continue;
    const values = Object.fromEntries(dd.changes.map((c) => [c.column, c.to]));
    for (const c of dd.changes) {
      const f = spec.fields.find((x) => x.name === c.column);
      if (!f) continue;
      const who = colAuthor(h, c.column, values);
      const d = mosaicDiff.diff(c.from, c.to);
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
  return { seg, val, list };
}

// The row's columns; with an author chosen, what they wrote is highlighted.
function fieldsHtml(spec, fields, changed, t, who, blame) {
  return spec.fields.map((f) => {
    let body = show(f, fields[f.name], t);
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
  const t = await titlesFor([...pointers(spec, r.fields), ...links.map((l) => l.record), ...changedIds(d), ...perVersion.flatMap(changedIds)]);
  const blame = await rowAuthors(id, spec, hist, perVersion, r.version);
  const old = r.version !== r.latest;
  main.innerHTML = `
    <div class="crumbs"><a href="#/">Tables</a> / <a href="#/t/${encodeURIComponent(r.table)}">${esc(r.table)}</a></div>
    <h1>${esc(titleOf(spec, r.fields, id))}</h1>
    <div class="muted small"><span class="mono">${id}</span> · version ${r.version} of ${r.latest}${r.deleted ? ' · <span class="deleted">deleted</span>' : ''}</div>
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
    ${hist.map((h, i) => { const dd = perVersion[i]; const by = (h.authors ?? [h.by]).map((a) => esc(a.name)).join(', '); return `<div class="ver${h.version === r.version ? ' here' : ''}">
      <div class="vhead"><a href="#/r/${id}${h.version === r.latest ? '' : `?v=${h.version}`}"><b>Version ${h.version}</b></a>${h.version === r.latest ? ' <span class="kind">now</span>' : ''}${h.version === 1 ? ' <span class="muted small">created</span>' : ''} <span class="muted small">${when(h.at)} · ${by}</span></div>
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
    if (a) document.getElementById('fields').scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
}

// ---- proposals -----------------------------------------------------------------------------------------------

function proposalTable(list) {
  if (!list.length) return '<p class="muted">None.</p>';
  return `<table><thead><tr><th class="n">#</th><th>Proposal</th><th class="hide-narrow">By</th><th>State</th></tr></thead><tbody>
    ${list.map((p) => `<tr class="click" data-href="#/p/${p.num}"><td class="n mono">${p.num}</td>
      <td><a href="#/p/${p.num}">${esc(p.title)}</a>${p.parent ? ` <span class="kind">on #${p.parent}</span>` : ''}${p.suggestions ? ` <span class="muted small">${plural(p.suggestions, 'suggestion')}</span>` : ''}
        <div class="muted small">${plural(p.changes, 'change')}${p.revisions > 1 ? ` · revision ${p.revisions}` : ''} · ${when(p.at)}</div></td>
      <td class="hide-narrow">${esc(p.by.name)}</td><td>${stateBadge(p.state)} ${p.state === 'open' ? checksBadge(p.checks) : ''}</td></tr>`).join('')}
    </tbody></table>`;
}

async function proposalsPage(state, person) {
  const qs = new URLSearchParams();
  if (state) qs.set('state', state);
  if (person) qs.set('person', person);
  const list = await get(`proposals?${qs}`);
  const tab = (s, label) => `<a href="#/proposals${s ? `?state=${s}` : ''}${person ? `${s ? '&' : '?'}person=${person}` : ''}" class="${(state || '') === s ? 'on' : ''}">${label}</a>`;
  main.innerHTML = `<h1>${person ? (person === me.current?.id ? 'My proposals' : 'Proposals by one person') : 'Edit proposals'}</h1>
    <p class="muted">Every change starts here, and stays here whatever happens to it. <a href="#/guide">How proposals work</a></p>
    <div class="tabs">${tab('open', 'Open')}${tab('merged', 'Merged')}${tab('accepted', 'Accepted')}${tab('rejected', 'Rejected')}${tab('withdrawn', 'Withdrawn')}${tab('', 'All')}</div>
    ${me.current ? '<div class="actions"><a class="btn" href="#/propose">Propose table changes</a><span class="muted small">To change a row, open it and choose Propose an edit.</span></div>' : needSignIn()}
    ${proposalTable(list)}`;
}

function treeHtml(family, here) {
  const kids = (n) => family.filter((x) => x.parent === n);
  const node = (x) => `<li><span class="${x.num === here ? 'here' : ''}"><a href="#/p/${x.num}">#${x.num}</a> ${esc(x.title)}</span> ${stateBadge(x.state)} ${x.state === 'open' && x.ok != null ? checksBadge({ ok: x.ok, problems: 1 }) : ''} <span class="muted small">${esc(x.by.name)}</span>
    ${kids(x.num).length ? `<ul>${kids(x.num).map(node).join('')}</ul>` : ''}</li>`;
  const root = family.find((x) => x.parent === null) ?? family[0];
  return `<ul class="tree">${node(root)}</ul>`;
}

const KIND_WORDS = { text: 'text', integer: 'whole number', number: 'number', boolean: 'yes or no', date: 'date', datetime: 'date and time', url: 'web address', enum: 'picklist', list: 'list of text', link: 'link', links: 'links' };
const kindWords = (f, all) => `${KIND_WORDS[f.datatype] ?? f.datatype}${f.to ? ` to ${esc(all.find((t) => t.id === f.to)?.name ?? f.to)}` : ''}`;
// A table change, in words: a new table and its columns, a new column, or what a rename or new description changes.
function schemaChange(op, all) {
  const cols = (fields) => `<table><thead><tr><th>Column</th><th>Kind</th><th>What it means</th></tr></thead><tbody>${fields.map((f) => `<tr><td>${esc(f.name ?? '')}${f.required ? ' <span class="muted small">required</span>' : ''}</td>
    <td><span class="kind">${kindWords(f, all)}</span></td><td class="muted">${esc(f.description ?? '')}${f.options ? `<div class="small">${f.options.map(esc).join(' · ')}</div>` : ''}</td></tr>`).join('')}</tbody></table>`;
  if (op.op === 'type_add') return `<div class="pad">${esc(op.description ?? '')}</div>${cols(op.fields ?? [])}`;
  if (op.op === 'field_add') return cols([op]);
  const t = specOf(all, op.type);
  const was = op.op === 'field_edit' ? t?.fields.find((f) => f.name === op.field || (f.aliases || []).includes(op.field)) : t;
  const rows = [];
  if (op.name !== undefined) rows.push(['name', was?.name ?? op.field ?? op.type, op.name]);
  if (op.description !== undefined) rows.push(['what it means', was?.description ?? '', op.description]);
  for (const k of ['datatype', 'required', 'options', 'to']) if (op[k] !== undefined) rows.push([k, was?.[k] ?? '', op[k]]);
  return `<table><tbody>${rows.map(([k, a, b]) => `<tr><td class="col">${esc(k)}</td><td><div class="from">${esc(typeof a === 'string' ? a : JSON.stringify(a))}</div><div class="to">${esc(typeof b === 'string' ? b : JSON.stringify(b))}</div></td></tr>`).join('')}</tbody></table>`;
}

function changeHead(c, label) {
  if (c.op === 'put' && c.new) return `<b>New row</b>${label ? ` ${esc(label)}` : ''} in <span class="kind">${esc(c.table ?? '?')}</span>`;
  if (c.op === 'put') return `<b>Edit</b> <a href="#/r/${c.record}">${esc(c.title)}</a> <span class="kind">${esc(c.table)}</span> <span class="muted small">from version ${c.base ?? '?'}</span>`;
  if (c.op === 'delete') return `<b>Delete</b> <a href="#/r/${c.record}">${esc(c.title ?? c.record)}</a> <span class="kind">${esc(c.table ?? '')}</span>`;
  if (c.op === 'restore') return `<b>Restore</b> <a href="#/r/${c.record}">${esc(c.title ?? c.record)}</a> to version ${c.version}`;
  const what = { type_add: 'New table', field_add: 'New column in', type_edit: 'Change table', field_edit: `Change column ${esc(c.raw?.field ?? '')} in` }[c.op] ?? c.op;
  return `<b>${what}</b> <span class="kind">${esc(c.table ?? '')}</span>`;
}

async function proposalPage(num) {
  const [p, all] = await Promise.all([get(`proposal/${num}`), specs(true)]);
  const names = {};
  for (const x of [...p.revisions.map((r) => r.by), p.by, ...p.family.map((f) => f.by)]) names[x.person] = x.name;
  const byOrder = (table, fields) => { const sp = specOf(all, table); const at = (n) => { const i = sp ? sp.fields.findIndex((f) => f.name === n || (f.aliases || []).includes(n)) : -1; return i < 0 ? 999 : i; }; return [...fields].sort((a, b) => at(a.column) - at(b.column)); };
  const fieldOf = (table, col) => specOf(all, table)?.fields.find((f) => f.name === col) ?? { datatype: 'text' };
  const ids = [];
  for (const c of p.changes) for (const fv of c.fields ?? []) { const f = fieldOf(c.table, fv.column); ids.push(...pointers({ fields: [f] }, { [f.name ?? fv.column]: fv.before }), ...pointers({ fields: [f] }, { [f.name ?? fv.column]: fv.after })); }
  const t = await titlesFor(ids);
  newRowNames = {};
  const newLabel = (op) => { const sp = specOf(all, op.type); return sp ? titleOf(sp, op.fields ?? {}, '') : ''; };
  for (const op of p.raw) if (op.op === 'put' && op.record === undefined && op.key) newRowNames[`$${op.key}`] = newLabel(op) || op.key;
  // A name shows on a value only when someone other than the change's author wrote it.
  const headBy = (c) => p.credit[String(c.index)] ?? p.by.person;
  const valueBy = (c, col) => { const w = p.credit[`${c.index}.${col}`]; return w && w !== headBy(c) ? `<div class="credit">by ${esc(names[w] ?? w)}</div>` : ''; };
  const mine = me.current && me.current.id === p.by.person;
  const admin = me.current?.admin;
  const parent = p.family.find((x) => x.num === p.parent);
  const isOpen = p.state === 'open';
  const commentsFor = (i, col) => p.comments.filter((c) => c.change === i && c.column === col);
  const commentHtml = (c) => `<div class="comment"><div class="who">${esc(c.by.name)} · ${when(c.at)}${c.rev !== p.rev ? ` · on revision ${c.rev}` : ''}</div><div class="msg">${linkify(c.body)}</div></div>`;
  const canMerge = admin && isOpen && p.parent === null;
  const canAccept = isOpen && p.parent !== null && parent?.state === 'open' && !p.stale && me.current && (admin || me.current.id === parent?.by.person);
  main.innerHTML = `
    <div class="crumbs"><a href="#/proposals">Proposals</a>${p.parent ? ` / <a href="#/p/${p.parent}">#${p.parent}</a>` : ''}</div>
    <h1>${esc(p.title)} <span class="muted">#${p.num}</span></h1>
    <div>${stateBadge(p.state)} ${isOpen ? checksBadge(p.checks && { ok: p.checks.ok, problems: p.checks.problems.length }) : ''}
      <span class="muted small">${esc(p.by.name)} proposed this ${when(p.revisions[0].at)}${p.rev > 1 ? ` · revision ${p.rev}` : ''}</span></div>
    ${p.parent ? `<div class="note">A suggested revision of <a href="#/p/${p.parent}">#${p.parent}</a>, built on its revision ${p.parent_rev}.
      ${p.parent_state && p.parent_state !== 'open' ? ` #${p.parent} is ${esc(p.parent_state)}, so this can't go into it.` : p.stale ? ` #${p.parent} has a newer revision since; this needs a revision on top of it before it can be accepted.` : ` If accepted, it becomes #${p.parent}'s next revision.`}</div>` : ''}
    ${p.outcome ? `<div class="box ${p.outcome.kind === 'rejected' ? 'badbox' : 'good'}"><h3>${{ merged: `Merged into the canon by ${esc(p.outcome.by.name)} as commit #${p.outcome.commit}`, accepted: `Accepted into #${p.parent} as its revision ${p.outcome.into_rev}, by ${esc(p.outcome.by.name)}`, rejected: `Rejected by ${esc(p.outcome.by.name)}`, withdrawn: `Withdrawn by ${esc(p.outcome.by.name)}` }[p.outcome.kind]}</h3>
      ${p.outcome.reason ? `<div class="msg">${linkify(p.outcome.reason)}</div>` : ''}<div class="muted small">${when(p.outcome.at)}</div></div>` : ''}
    <div class="actions">
      ${canMerge ? `<button class="btn primary" id="merge" ${p.checks?.ok ? '' : 'disabled'}>Merge into the canon</button>${p.checks?.ok ? '' : '<span class="muted small">Can’t merge while checks fail.</span>'}` : ''}
      ${canAccept ? `<button class="btn primary" id="accept">Accept into #${p.parent}</button>` : ''}
      ${isOpen && me.current ? `<a class="btn" href="#/p/${p.num}/suggest" title="Change anything in it. Your version stacks on this one until it is accepted.">Suggest a revision</a>` : ''}
      ${isOpen && admin ? `<button class="btn danger" id="reject">Reject…</button>` : ''}
      ${isOpen && mine ? `<button class="btn" id="withdraw">Withdraw</button>` : ''}
      <span class="err" id="e"></span>
    </div>
    <div id="panel"></div>
    ${!me.current && isOpen ? needSignIn() : ''}
    ${p.family.length > 1 ? `<h2>Stack</h2><div class="box">${treeHtml(p.family, p.num)}</div>` : ''}
    <h2>Message</h2><div class="box msg">${linkify(p.message)}</div>
    ${p.checks ? `<div class="box ${p.checks.ok ? 'good' : 'badbox'}"><h3>${p.checks.ok ? 'Checks pass' : 'Checks fail'}</h3>
      ${p.checks.problems.map((x) => `<div class="err">${esc(x.message)}</div>`).join('')}
      <div class="muted small">Run on revision ${p.checks.rev} against the canon at commit #${p.checks.canon_seq}${p.checks.current ? ', as it stands now' : ''}. ${p.checks.ok ? '' : isOpen ? 'It can’t merge until they pass. A revision can fix it.' : ''}</div></div>` : ''}
    <h2>${plural(p.changes.length, 'change')}</h2>
    ${p.changes.map((c) => `<div class="change"><div class="head">${changeHead(c, c.new ? (p.raw[c.index] ? newLabel(p.raw[c.index]) : '') : '')}<span class="credit">by ${esc(names[headBy(c)] ?? p.by.name)}</span></div>
      ${(c.fields ?? []).length ? `<table><tbody>${byOrder(c.table, c.fields).map((fv) => { const f = fieldOf(c.table, fv.column); const cs = commentsFor(c.index, fv.column); return `<tr><td class="col">${esc(fv.column)}</td>
        <td>${c.new ? `<div class="to">${show(f, fv.after, t)}</div>` : changeHtml(f, fv.before, fv.after, t)}
          ${valueBy(c, fv.column)}
          ${cs.map(commentHtml).join('')}
          ${me.current ? `<details><summary>Comment on this</summary><form class="inline-form" data-change="${c.index}" data-col="${esc(fv.column)}"><textarea name="body" required></textarea><div><button class="btn">Comment</button></div></form></details>` : ''}</td></tr>`; }).join('')}</tbody></table>` : ''}
      ${c.raw && !c.fields ? schemaChange(c.raw, all) : ''}
    </div>`).join('')}
    <h2>Conversation</h2>
    ${p.comments.filter((c) => c.change === null).map(commentHtml).join('') || '<p class="muted">No comments yet.</p>'}
    ${me.current ? `<form class="inline-form" data-change="" data-col=""><textarea name="body" placeholder="Comment on the whole proposal" required></textarea><div><button class="btn">Comment as ${esc(me.current.name)}</button></div></form>` : ''}
    <h2>Revisions</h2>
    <table><thead><tr><th class="n">Rev</th><th>By</th><th class="hide-narrow">From</th><th>When</th></tr></thead><tbody>
    ${p.revisions.map((r) => `<tr><td class="n mono">${r.rev}</td><td>${esc(r.by.name)}</td><td class="hide-narrow">${r.from ? `<a href="#/p/${r.from}">suggestion #${r.from}</a>` : 'opened'}</td><td class="muted">${when(r.at)}</td></tr>`).join('')}
    </tbody></table>`;
  const err = (m) => { document.getElementById('e').textContent = m; };
  const act = async (path, body) => { try { await api(path, body ?? {}); await route(); } catch (x) { err(x.message); } };
  document.getElementById('merge')?.addEventListener('click', () => act(`proposal/${p.num}/merge`));
  document.getElementById('accept')?.addEventListener('click', () => act(`proposal/${p.num}/accept`));
  // Reject and withdraw ask on the page, under the buttons, never in a browser popup.
  const panel = document.getElementById('panel');
  const ask = (html, go) => {
    panel.innerHTML = html;
    panel.querySelector('[data-cancel]').onclick = () => { panel.innerHTML = ''; };
    panel.querySelector('[data-go]').onclick = go;
    panel.querySelector('textarea')?.focus();
  };
  document.getElementById('withdraw')?.addEventListener('click', () => ask(
    `<div class="box"><h3>Withdraw #${p.num}?</h3><p class="muted small">It closes, and stays visible with everything said on it. You can’t reopen it, but you can open a new one.</p>
     <div class="actions"><button class="btn" data-go>Withdraw it</button><button class="btn" data-cancel>Keep it open</button></div></div>`,
    () => act(`proposal/${p.num}/withdraw`)));
  document.getElementById('reject')?.addEventListener('click', () => ask(
    `<div class="box badbox"><h3>Reject #${p.num}</h3><p class="muted small">Say why. The reason shows on the proposal for good, so write it for the author and anyone who reads it later.</p>
     <textarea id="why" rows="3"></textarea>
     <div class="actions"><button class="btn danger" data-go>Reject #${p.num}</button><button class="btn" data-cancel>Cancel</button></div></div>`,
    () => { const reason = document.getElementById('why').value.trim(); if (reason.length < 3) return err('Say why it is rejected.'); act(`proposal/${p.num}/reject`, { reason }); }));
  for (const f of main.querySelectorAll('form.inline-form')) {
    f.onsubmit = async (e) => {
      e.preventDefault();
      const body = new FormData(f).get('body');
      const change = f.dataset.change === '' ? undefined : Number(f.dataset.change);
      try { await api(`proposal/${p.num}/comment`, { body, change, column: f.dataset.col || undefined }); await route(); } catch (x) { err(x.message); }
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
  switch (f.datatype) {
    case 'text': return `<textarea name="${name}" rows="${String(val).length > 120 ? 4 : 2}">${esc(val)}</textarea>`;
    case 'enum': return `<select name="${name}"><option value="">—</option>${f.options.map((o) => `<option ${o === val ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>`;
    case 'integer': return `<input type="number" step="1" name="${name}" value="${esc(val)}">`;
    case 'number': return `<input type="number" step="any" name="${name}" value="${esc(val)}">`;
    case 'date': return `<input type="date" name="${name}" value="${esc(val)}">`;
    case 'url': return `<input type="url" name="${name}" value="${esc(val)}">`;
    case 'boolean': return `<select name="${name}"><option value="">—</option><option value="true" ${val === true ? 'selected' : ''}>Yes</option><option value="false" ${val === false ? 'selected' : ''}>No</option></select>`;
    case 'list': return `<textarea name="${name}" rows="3" placeholder="One per line">${esc(Array.isArray(val) ? val.join('\n') : val)}</textarea>`;
    case 'link': return `<select name="${name}"><option value="">—</option>${opts.map((o) => `<option value="${esc(o.value)}" ${o.value === val ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}${val && !opts.some((o) => o.value === val) ? `<option value="${esc(val)}" selected>${esc(val)}</option>` : ''}</select>`;
    case 'links': return `<div class="checks-list">${opts.map((o) => `<label><input type="checkbox" name="${name}" value="${esc(o.value)}" ${Array.isArray(val) && val.includes(o.value) ? 'checked' : ''}> ${esc(o.label)}</label>`).join('') || '<span class="muted small">No rows to link yet.</span>'}</div>`;
    default: return `<input type="text" name="${name}" value="${esc(typeof val === 'string' ? val : JSON.stringify(val))}">`;
  }
}

function readInput(form, f, name) {
  if (f.datatype === 'links') return [...form.querySelectorAll(`input[name="${CSS.escape(name)}"]:checked`)].map((x) => x.value);
  const raw = form.elements[name]?.value ?? '';
  if (raw === '') return null;
  switch (f.datatype) {
    case 'integer': case 'number': return Number(raw);
    case 'boolean': return raw === 'true';
    case 'list': return raw.split('\n').map((s) => s.trim()).filter(Boolean);
    default: return raw;
  }
}
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null) || (Array.isArray(a) && !a.length && b == null) || (Array.isArray(b) && !b.length && a == null);

// One editable card per change: a put shows every column; a delete can be kept or dropped; anything else stays as is.
async function editorCards(all, ops) {
  const newRows = [];
  for (const op of ops) if (op.op === 'put' && op.record === undefined) {
    const sp = specOf(all, op.type);
    newRows.push({ table: sp?.name ?? op.type, key: op.key, label: sp ? titleOf(sp, Object.fromEntries(Object.entries(op.fields ?? {})), op.key ?? 'new row') : 'new row' });
  }
  const cards = [];
  for (const [i, op] of ops.entries()) {
    if (op.op === 'put') {
      let spec, base = {}, label;
      if (op.record !== undefined && !String(op.record).startsWith('$')) {
        const r = await get(`row/${op.record}?version=${op.base}`);
        spec = specOf(all, r.table); base = r.fields; label = `Edit ${titleOf(spec, r.fields, op.record)} (${r.table}, from version ${op.base})`;
      } else { spec = specOf(all, op.type); label = `New row in ${spec?.name ?? op.type}${op.key ? ` (key ${op.key})` : ''}`; }
      if (!spec) { cards.push({ i, op, html: `<div class="edit-card"><h3>Change ${i + 1}</h3><pre class="mono small">${esc(JSON.stringify(op, null, 2))}</pre></div>` }); continue; }
      const cur = { ...base };
      for (const [k, v] of Object.entries(op.fields ?? {})) { const f = spec.fields.find((x) => x.name === k || (x.aliases || []).includes(k)); if (f) cur[f.name] = v; }
      let inner = '';
      for (const f of spec.fields) {
        const opts = f.datatype === 'link' || f.datatype === 'links' ? await linkOptions(all, f, newRows) : [];
        inner += `<label data-card="${i}" data-f="${esc(f.name)}"><span class="lab"><b>${esc(f.name)}</b>${f.required ? ' · required' : ''} · ${esc(f.description)}</span>${inputFor(f, cur[f.name], opts, `c${i}.${f.name}`)}</label>`;
      }
      cards.push({ i, op, spec, base, orig: { ...cur }, html: `<div class="edit-card"><h3>${esc(label)}</h3><div class="stack" style="display:grid;gap:10px">${inner}</div></div>` });
    } else if (op.op === 'delete') {
      cards.push({ i, op, html: `<div class="edit-card"><h3>Delete ${esc(op.record)}</h3><label><input type="checkbox" name="c${i}.keep" checked> Keep this delete in the proposal</label></div>` });
    } else cards.push({ i, op, html: `<div class="edit-card"><h3>Change ${i + 1}: ${esc(op.op)}</h3><pre class="mono small" style="white-space:pre-wrap">${esc(JSON.stringify(op, null, 2))}</pre></div>` });
  }
  return cards;
}

function readCards(form, cards) {
  const out = [];
  for (const c of cards) {
    if (c.op.op === 'put' && c.spec) {
      const fields = {};
      for (const f of c.spec.fields) {
        const v = readInput(form, f, `c${c.i}.${f.name}`);
        if (c.op.record !== undefined && !String(c.op.record).startsWith('$')) { if (!same(v, c.base[f.name])) fields[f.name] = v; }
        else if (v !== null && !(Array.isArray(v) && !v.length)) fields[f.name] = v;
      }
      const { fields: _old, ...rest } = c.op;
      out.push({ ...rest, fields });
    } else if (c.op.op === 'delete') { if (form.elements[`c${c.i}.keep`]?.checked) out.push(c.op); }
    else out.push(c.op);
  }
  return out;
}

async function proposeForm({ heading, intro, ops, message, parent, back }) {
  if (!me.current) { main.innerHTML = `<h1>${esc(heading)}</h1>${needSignIn()}`; return; }
  const all = await specs(true);
  const cards = await editorCards(all, ops);
  main.innerHTML = `<div class="crumbs">${back}</div><h1>${esc(heading)}</h1><p class="muted">${intro}</p>
    <form class="stack" id="f">
      ${cards.map((c) => c.html).join('')}
      <label>Message <span class="hint">What this changes and why, and where it comes from: paste links to your sources. The first line is its title.</span>
        <textarea name="message" rows="4" required>${esc(message ?? '')}</textarea></label>
      <details><summary>Edit the changes as JSON instead</summary>
        <label class="small">Used instead of the form above when you change it.<textarea name="json" rows="10" class="mono">${esc(JSON.stringify(ops, null, 2))}</textarea></label></details>
      <div><button class="btn primary">${parent ? `Suggest this revision of #${parent}` : 'Open the proposal'}</button> <span class="muted small">as ${esc(me.current.name)}</span> <span class="err" id="e"></span></div>
    </form>`;
  const form = document.getElementById('f');
  const json0 = form.elements.json.value;
  const mark = () => {
    for (const c of cards) if (c.spec) for (const f of c.spec.fields) {
      const el = form.querySelector(`label[data-card="${c.i}"][data-f="${CSS.escape(f.name)}"]`);
      if (el) el.classList.toggle('changed', !same(readInput(form, f, `c${c.i}.${f.name}`), c.orig[f.name]));
    }
  };
  form.addEventListener('input', mark);
  form.addEventListener('change', mark);
  form.onsubmit = async (e) => {
    e.preventDefault();
    const err = (m) => { document.getElementById('e').textContent = m; };
    let changes;
    try { changes = form.elements.json.value !== json0 ? JSON.parse(form.elements.json.value) : readCards(form, cards); } catch { return err('That JSON does not read.'); }
    if (changes.some((c) => c.op === 'put' && c.record !== undefined && c.fields && !Object.keys(c.fields).length)) changes = changes.filter((c) => !(c.op === 'put' && c.record !== undefined && !Object.keys(c.fields).length));
    if (!changes.length) return err('Nothing is changed yet.');
    try {
      const r = await api('proposals', { message: form.elements.message.value, changes, parent: parent ?? undefined });
      location.hash = `#/p/${r.num}`;
    } catch (x) { err(x.message); }
  };
}

async function editRowPage(id, del) {
  const r = await get(`row/${id}`);
  const all = await specs(true);
  const spec = specOf(all, r.table);
  const back = `<a href="#/t/${encodeURIComponent(r.table)}">${esc(r.table)}</a> / <a href="#/r/${id}">${esc(titleOf(spec, r.fields, id))}</a>`;
  if (del) return proposeForm({ heading: `Propose deleting ${titleOf(spec, r.fields, id)}`, intro: 'A delete is a new version marked deleted; the row’s history stays, and it can be restored. A row that something links to or mentions can’t be deleted.', ops: [{ op: 'delete', record: id, base: r.version }], message: '', back });
  return proposeForm({ heading: `Propose an edit to ${titleOf(spec, r.fields, id)}`, intro: `Change any column. Only the columns you change go in the proposal, and they turn blue as you change them.`, ops: [{ op: 'put', record: id, base: r.version, fields: {} }], message: '', back });
}

async function newRowPage(table) {
  return proposeForm({ heading: `Propose a new row in ${table}`, intro: 'Fill in what you know. Required columns must be there for the checks to pass.', ops: [{ op: 'put', type: table, fields: {} }], message: '', back: `<a href="#/t/${encodeURIComponent(table)}">${esc(table)}</a>` });
}

async function suggestPage(num) {
  const p = await get(`proposal/${num}`);
  return proposeForm({ heading: `Suggest a revision of #${num}`, intro: `Change anything in ${esc(p.by.name)}’s proposal. Your suggestion stacks on it; ${esc(p.by.name)} or the admin account can accept it, and then it becomes #${num}’s next revision with your changes credited to you.`, ops: p.raw, message: p.message, parent: num, back: `<a href="#/p/${num}">#${num}</a>` });
}

const KINDS = [['text', 'Text'], ['integer', 'Whole number'], ['number', 'Number'], ['boolean', 'Yes or no'], ['date', 'Date'], ['datetime', 'Date and time'], ['url', 'Web address'], ['enum', 'Picklist'], ['list', 'List of text'], ['link', 'Link to a row'], ['links', 'Links to rows']];

function columnForm(n, tables) {
  return `<div class="edit-card colrow" data-n="${n}">
    <div class="two"><label><span class="lab"><b>Column name</b></span><input type="text" name="cn${n}" placeholder="like capital"></label>
      <label><span class="lab"><b>Kind</b></span><select name="ck${n}">${KINDS.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select></label></div>
    <label><span class="lab"><b>What it means</b> · plain words, so anyone can fill it in right</span><input type="text" name="cd${n}" placeholder="like Its capital city"></label>
    <label data-for="enum" hidden><span class="lab"><b>Choices</b> · separated by commas</span><input type="text" name="co${n}" placeholder="like country, state, city"></label>
    <label data-for="link" hidden><span class="lab"><b>Points at rows of</b></span><select name="ct${n}">${tables.map((t) => `<option>${esc(t)}</option>`).join('')}</select></label>
    <label class="check"><input type="checkbox" name="cr${n}"> Every row must have this</label>
  </div>`;
}

function readColumn(form, n) {
  const kind = form.elements[`ck${n}`].value;
  const col = { name: form.elements[`cn${n}`].value.trim(), datatype: kind, description: form.elements[`cd${n}`].value.trim() };
  if (form.elements[`cr${n}`].checked) col.required = true;
  if (kind === 'enum') col.options = form.elements[`co${n}`].value.split(',').map((x) => x.trim()).filter(Boolean);
  if (kind === 'link' || kind === 'links') col.to = form.elements[`ct${n}`].value;
  return col;
}

async function proposeTablesPage(mode) {
  if (!me.current) { main.innerHTML = `<h1>Propose table changes</h1>${needSignIn()}`; return; }
  const all = await specs(true);
  const names = all.map((t) => t.name);
  mode = mode || 'table';
  const tab = (m, label) => `<a href="#/propose?mode=${m}" class="${mode === m ? 'on' : ''}">${label}</a>`;
  let body = '';
  if (mode === 'table') body = `<label><span class="lab"><b>Table name</b> · what one row is, plural, like courts</span><input type="text" name="tn"></label>
      <label><span class="lab"><b>What it holds</b> · one row is one of these</span><input type="text" name="td" placeholder="like A court that hears cases"></label>
      <div id="cols">${columnForm(0, ['(this new table)', ...names])}</div>
      <div><button type="button" class="btn" id="addcol">Add another column</button></div>`;
  else if (mode === 'column') body = `<label><span class="lab"><b>Add a column to</b></span><select name="tt">${names.map((t) => `<option>${esc(t)}</option>`).join('')}</select></label>${columnForm(0, names)}`;
  else body = `<label><span class="lab"><b>Table</b></span><select name="rt">${names.map((t) => `<option>${esc(t)}</option>`).join('')}</select></label>
      <label><span class="lab"><b>What to change</b></span><select name="rc"></select></label>
      <label><span class="lab"><b>Name</b></span><input type="text" name="rn"></label>
      <label><span class="lab"><b>What it means</b></span><input type="text" name="rd"></label>`;
  main.innerHTML = `<div class="crumbs"><a href="#/proposals">Proposals</a></div><h1>Propose table changes</h1>
    <p class="muted">Tables say what kinds of things Mosaic holds. Every table and column must say what it means, and an old name keeps working after a rename.</p>
    <div class="tabs">${tab('table', 'New table')}${tab('column', 'New column')}${tab('rename', 'Rename or redescribe')}</div>
    <form class="stack" id="f">${body}
      <label><span class="lab"><b>Message</b> · why this table or column should exist, with links if you have them. The first line is its title.</span><textarea name="message" rows="3" required></textarea></label>
      <div><button class="btn primary">Open the proposal</button> <span class="muted small">as ${esc(me.current.name)}</span> <span class="err" id="e"></span></div>
    </form>`;
  const form = document.getElementById('f');
  const err = (m) => { document.getElementById('e').textContent = m; };
  const showOpts = () => { for (const row of form.querySelectorAll('.colrow')) { const k = row.querySelector('select[name^="ck"]').value; row.querySelector('[data-for="enum"]').hidden = k !== 'enum'; row.querySelector('[data-for="link"]').hidden = !(k === 'link' || k === 'links'); } };
  form.addEventListener('change', showOpts);
  let n = 1;
  document.getElementById('addcol')?.addEventListener('click', () => { document.getElementById('cols').insertAdjacentHTML('beforeend', columnForm(n++, ['(this new table)', ...names])); showOpts(); });
  showOpts();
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
    form.elements.rt.onchange = () => { form.elements.rc.value = ''; fill(); };
    form.elements.rc.onchange = fill;
    fill();
  }
  form.onsubmit = async (e) => {
    e.preventDefault();
    let changes;
    if (mode === 'table') {
      const name = form.elements.tn.value.trim();
      const fields = [...form.querySelectorAll('.colrow')].map((r) => readColumn(form, r.dataset.n)).filter((c) => c.name);
      for (const c of fields) if (c.to === '(this new table)') c.to = name;
      changes = [{ op: 'type_add', name, description: form.elements.td.value.trim(), fields }];
    } else if (mode === 'column') {
      changes = [{ op: 'field_add', type: form.elements.tt.value, ...readColumn(form, 0) }];
    } else {
      const t = all.find((x) => x.name === form.elements.rt.value);
      const col = form.elements.rc.value;
      const was = col ? t.spec.fields.find((f) => f.name === col) : t;
      const op = col ? { op: 'field_edit', type: t.name, field: col } : { op: 'type_edit', type: t.name };
      if (form.elements.rn.value.trim() !== was.name) op.name = form.elements.rn.value.trim();
      if (form.elements.rd.value.trim() !== was.description) op.description = form.elements.rd.value.trim();
      if (!op.name && !op.description) return err('Nothing is changed yet.');
      changes = [op];
    }
    try { const r = await api('proposals', { message: form.elements.message.value, changes }); location.hash = `#/p/${r.num}`; } catch (x) { err(x.message); }
  };
}

// ---- the guide ----------------------------------------------------------------------------------------------------

async function guidePage() {
  localStorage.setItem('mosaic.guide', '1');
  const laws = await get('rows?table=laws&limit=100').catch(() => ({ rows: [] }));
  const find = (name) => laws.rows.find((r) => r.fields.name === name)?.id;
  const ccpa = find('California Consumer Privacy Act');
  const gdpr = find('General Data Protection Regulation');
  const step = (n, title, text, links) => `<div class="step"><div class="num">${n}</div><div><h3>${title}</h3><p>${text}</p>${links ? `<p class="small">${links}</p>` : ''}</div></div>`;
  main.innerHTML = `<h1>How Mosaic works</h1>
    <p class="muted">Mosaic is a shared record of facts, kept in tables. Anyone can propose a change, nothing changes until it is merged, and nothing is ever erased. This preview has example data to try it on.</p>
    ${step(1, 'Tables hold the facts', 'Each table holds one kind of thing, and every column says what it means, so everyone fills it in the same way. A column can be text, a number, a date, a picklist, or a link to a row in another table.', '<a href="#/t/laws">Open the laws table</a> and its list of columns.')}
    ${step(2, 'Every version is kept', 'A change never overwrites a row. It adds a version that says who made it, when, and why, and you can read any row as it was.', ccpa ? `<a href="#/r/${ccpa}">The California Consumer Privacy Act</a> has three versions. Scroll to Versions.` : '')}
    ${step(3, 'Rows link to rows', 'A law points at the place it applies in, and text can mention other rows. Every row shows what links to it.', gdpr ? `<a href="#/r/${gdpr}">The GDPR</a>: see What links here at the bottom.` : '')}
    ${step(4, 'Every change is an edit proposal', 'A proposal is a set of changes with a message saying what, why, and where it comes from. Checks run on what it would leave behind and show pass or fail with the reason.', '<a href="#/p/5">#5 adds the Digital Services Act</a> and passes.')}
    ${step(5, 'Anyone can suggest a fix', 'A failing proposal stays visible with its reason. Anyone can suggest a revision, which stacks on it. Its author or the admin account accepts it, and each value keeps the name of whoever wrote it.', '<a href="#/p/6">#6</a> fails because Brazil isn’t a row yet; <a href="#/p/7">#7</a> is stacked on it and fixes that.')}
    ${step(6, 'Out of date, column by column', 'If someone else changes the same column first, a proposal goes out of date and needs a revision. Changes to other columns carry forward on their own.', '<a href="#/p/9">#9</a> went out of date when #10 changed the same summary first.')}
    ${step(7, 'Only the admin account merges', 'It can’t merge while checks fail, and a merge lands the whole proposal or nothing. It can also reject, with a reason that stays on the proposal.', '<a href="#/p/8">#8</a> was rejected; read why.')}
    ${step(8, 'Your turn', 'Make an account, open any row and choose Propose an edit. Then add a second account from the top right, switch to it, and suggest a revision on your first proposal. Switch back and accept it.', me.current ? `You’re signed in as ${esc(me.current.name)}.` : '<a href="#/signup">Make an account</a>')}
    ${step(9, 'The log can’t be rewritten', 'Every merge is one commit, and each commit carries the fingerprint of the one before it, so changing old history would break every fingerprint after it.', '<a href="#/log">Open the log</a>')}`;
}

// ---- routing and live updates -------------------------------------------------------------------------------------

const FORM_ROUTES = /^(signin|signup|propose)|\/(edit|delete|new|suggest)$/;
let current = '';
async function route() {
  const [path, query] = location.hash.replace(/^#\/?/, '').split('?');
  current = path ?? '';
  const params = new URLSearchParams(query ?? '');
  const parts = (path || '').split('/').filter(Boolean).map(decodeURIComponent);
  for (const a of document.querySelectorAll('nav a')) a.classList.toggle('on', a.dataset.nav === ({ p: 'proposals', proposals: 'proposals', log: 'log', guide: 'guide' }[parts[0]] ?? 'tables'));
  try {
    if (parts[0] === 't' && parts[1] && parts[2] === 'new') await newRowPage(parts[1]);
    else if (parts[0] === 't' && parts[1]) await tablePage(parts[1], params.get('q'));
    else if (parts[0] === 'r' && parts[1] && parts[2] === 'edit') await editRowPage(parts[1], false);
    else if (parts[0] === 'r' && parts[1] && parts[2] === 'delete') await editRowPage(parts[1], true);
    else if (parts[0] === 'r' && parts[1]) await rowPage(parts[1], params.get('v') ? Number(params.get('v')) : undefined);
    else if (parts[0] === 'p' && parts[1] && parts[2] === 'suggest') await suggestPage(Number(parts[1]));
    else if (parts[0] === 'p' && parts[1]) await proposalPage(Number(parts[1]));
    else if (parts[0] === 'proposals') await proposalsPage(params.get('state') ?? 'open', params.get('person'));
    else if (parts[0] === 'propose') await proposeTablesPage(params.get('mode'));
    else if (parts[0] === 'guide') await guidePage();
    else if (parts[0] === 'signin' || parts[0] === 'signup') authPage(parts[0]);
    else if (parts[0] === 'log') await logPage();
    else await home();
  } catch (e) {
    main.innerHTML = `<h1>Can't show this</h1><p class="muted">${esc(e.message)}</p><p><a href="#/">Back to tables</a></p>`;
  }
}

main.addEventListener('click', (e) => {
  const tr = e.target.closest('tr[data-href]');
  if (tr && !e.target.closest('a, button, input, textarea, select, summary')) location.hash = tr.dataset.href;
});
window.addEventListener('hashchange', () => { route(); window.scrollTo(0, 0); });

async function poll() {
  try {
    const h = await get('head');
    live.classList.remove('off');
    live.textContent = h.seq ? `Live · commit ${h.seq}` : 'Live';
    if (head && h.build !== head.build) return location.reload();
    if (head && (h.seq !== head.seq || h.activity !== head.activity)) {
      tableSpecs = null;
      const typing = [...main.querySelectorAll('textarea, input[type=text]')].some((x) => x.value.trim() && x.closest('.inline-form'));
      if (!FORM_ROUTES.test(current) && !typing && !main.querySelector('details[open] .inline-form')) {
        const y = window.scrollY;
        await route();
        window.scrollTo(0, y);
      }
      live.classList.add('flash');
      setTimeout(() => live.classList.remove('flash'), 1200);
    }
    head = h;
  } catch {
    live.classList.add('off');
    live.textContent = 'Offline';
  }
}

loadMe().then(route);
poll();
setInterval(poll, 3000);
