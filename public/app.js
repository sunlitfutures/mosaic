// The browse page: tables, rows, a row's versions and what changed, what links here, and the log.
// Plain script, no build step. It reads the read-only API and redraws itself when the canon changes.
'use strict';
const main = document.getElementById('main');
const live = document.getElementById('live');
let tableSpecs = null;
let head = null;

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const get = async (path) => {
  const r = await fetch(`/api/${path}`);
  const body = await r.json();
  if (!r.ok) throw new Error(body.error || r.statusText);
  return body;
};
const when = (iso) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const MENTION = /\[\[([0-9a-hjkmnp-tv-z]{10})(?:\|([^\]\n]{1,200}))?\]\]/g;

async function specs(fresh) {
  if (!tableSpecs || fresh) tableSpecs = await get('tables');
  return tableSpecs;
}
const specOf = (all, name) => all.find((t) => t.name === name)?.spec;

// Every row id a set of values points at, by link column or by a mention in text.
function pointers(spec, fields) {
  const ids = new Set();
  for (const f of spec.fields) {
    const v = fields[f.name];
    if (v == null) continue;
    if (f.datatype === 'link') ids.add(v);
    else if (f.datatype === 'links') v.forEach((x) => ids.add(x));
    else if (typeof v === 'string') for (const m of v.matchAll(MENTION)) ids.add(m[1]);
  }
  return [...ids];
}
async function titlesFor(ids) { return ids.length ? get(`titles?ids=${ids.join(',')}`) : {}; }
const rowLink = (id, t) => `<a href="#/r/${id}">${esc(t?.[id]?.title ?? id)}</a>${t?.[id]?.deleted ? ' <span class="deleted">(deleted)</span>' : ''}`;

function show(f, v, t) {
  if (v == null || v === '') return '<span class="muted">—</span>';
  switch (f.datatype) {
    case 'link': return rowLink(v, t);
    case 'links': return v.map((id) => rowLink(id, t)).join(', ');
    case 'list': return v.map(esc).join(', ');
    case 'boolean': return v ? 'Yes' : 'No';
    case 'url': return `<a href="${esc(v)}" rel="noopener noreferrer" target="_blank">${esc(v)}</a>`;
    case 'number': case 'integer': return `<span class="mono">${esc(Math.abs(v) < 10000 ? String(v) : Number(v).toLocaleString())}</span>`;
    case 'text': return esc(v).replace(MENTION, (_, id, words) => `<a href="#/r/${id}">${words ? words : esc(t?.[id]?.title ?? id)}</a>`).replace(/\n/g, '<br>');
    default: return esc(v);
  }
}
const titleOf = (spec, fields, id) => {
  const f = spec.fields.find((f) => f.datatype === 'text' && typeof fields[f.name] === 'string');
  return f ? fields[f.name] : id;
};

// Pages

async function home() {
  const [all, commits] = await Promise.all([specs(true), get('log?limit=8')]);
  main.innerHTML = `
    <h1>Tables</h1>
    <p class="muted">Each table holds one kind of thing. Every column says what it means.</p>
    <table><thead><tr><th>Table</th><th class="hide-narrow">What it holds</th><th class="n">Rows</th><th class="n hide-narrow">Columns</th></tr></thead><tbody>
    ${all.map((t) => `<tr class="click" data-href="#/t/${encodeURIComponent(t.name)}"><td><a href="#/t/${encodeURIComponent(t.name)}">${esc(t.name)}</a></td>
      <td class="hide-narrow muted">${esc(t.description)}</td><td class="n">${t.rows.toLocaleString()}</td><td class="n hide-narrow">${t.spec.fields.length}</td></tr>`).join('')
      || '<tr><td colspan="4" class="muted">No tables yet.</td></tr>'}
    </tbody></table>
    <h2>Latest commits</h2>${commitTable(commits)}
    <p class="small"><a href="#/log">The whole log</a></p>`;
}

function commitTable(commits) {
  if (!commits.length) return '<p class="muted">Nothing yet.</p>';
  return `<table><thead><tr><th class="n">#</th><th>Why</th><th>Who</th><th class="hide-narrow">When</th><th class="n hide-narrow">Changed</th></tr></thead><tbody>
    ${commits.map((c) => `<tr><td class="n mono">${c.seq}</td><td>${esc(c.why)}${c.kind === 'schema' ? ' <span class="kind">tables</span>' : ''}</td><td>${esc(c.by.name)}</td>
      <td class="hide-narrow muted">${when(c.at)}</td><td class="n hide-narrow">${[c.tables && plural(c.tables, 'table'), c.rows && plural(c.rows, 'row')].filter(Boolean).join(', ')}</td></tr>`).join('')}
    </tbody></table>`;
}

async function logPage() {
  const commits = await get('log?limit=200');
  main.innerHTML = `<h1>Log</h1><p class="muted">Every commit, newest first. Each one records the fingerprint of the one before it, so the history can't be quietly changed.</p>
    ${commitTable(commits)}
    <details><summary>Fingerprints</summary><ul class="plain mono small">${commits.map((c) => `<li>#${c.seq} ${esc(c.hash)}</li>`).join('')}</ul></details>`;
}

async function tablePage(name, q) {
  const all = await specs();
  const spec = specOf(all, name) ?? specOf(await specs(true), name);
  if (!spec) throw new Error(`No table named “${name}”.`);
  const data = await get(`rows?table=${encodeURIComponent(name)}&limit=500${q ? `&q=${encodeURIComponent(q)}` : ''}`);
  const shown = spec.fields.slice(0, 4);
  const ids = new Set();
  data.rows.forEach((r) => pointers({ fields: shown }, r.fields).forEach((x) => ids.add(x)));
  const t = await titlesFor([...ids]);
  main.innerHTML = `
    <div class="crumbs"><a href="#/">Tables</a></div>
    <h1>${esc(spec.name)}</h1><p class="muted">${esc(spec.description)}</p>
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

async function rowPage(id, v) {
  const [r, hist, links, all] = await Promise.all([get(`row/${id}${v ? `?version=${v}` : ''}`), get(`history/${id}`), get(`links/${id}`), specs()]);
  const spec = specOf(all, r.table) ?? specOf(await specs(true), r.table);
  const d = r.version > 1 ? await get(`diff/${id}?to=${r.version}`) : null;
  const changed = new Set(d ? d.changes.map((c) => c.column) : []);
  const t = await titlesFor([...new Set([...pointers(spec, r.fields), ...links.map((l) => l.record)])]);
  const old = r.version !== r.latest;
  main.innerHTML = `
    <div class="crumbs"><a href="#/">Tables</a> / <a href="#/t/${encodeURIComponent(r.table)}">${esc(r.table)}</a></div>
    <h1>${esc(titleOf(spec, r.fields, id))}</h1>
    <div class="muted small"><span class="mono">${id}</span> · version ${r.version} of ${r.latest}${r.deleted ? ' · <span class="deleted">deleted</span>' : ''}</div>
    ${old ? `<div class="note">You're reading an older version. <a href="#/r/${id}">See it as it is now</a>.</div>` : ''}
    <dl class="fields">${spec.fields.map((f) => `<dt>${esc(f.name)}</dt><dd class="${changed.has(f.name) ? 'chg' : ''}">${show(f, r.fields[f.name], t)}</dd>`).join('')}</dl>
    ${d && d.changes.length ? `<h2>What version ${r.version} changed</h2>
      <table><thead><tr><th>Column</th><th>Before</th><th>After</th></tr></thead><tbody>
      ${d.changes.map((c) => { const f = spec.fields.find((x) => x.name === c.column) ?? { datatype: 'text' }; return `<tr><td>${esc(c.column)}</td><td class="from">${show(f, c.from, t)}</td><td class="to">${show(f, c.to, t)}</td></tr>`; }).join('')}
      </tbody></table>` : ''}
    <h2>Versions</h2>
    <table><thead><tr><th class="n">v</th><th>Why</th><th>Who</th><th class="hide-narrow">Changed</th><th class="hide-narrow">When</th></tr></thead><tbody>
    ${hist.map((h) => `<tr class="click${h.version === r.version ? ' chg' : ''}" data-href="#/r/${id}?v=${h.version}"><td class="n mono">${h.version}</td><td>${esc(h.why)}${h.op === 'delete' ? ' <span class="deleted">deleted</span>' : ''}</td>
      <td>${esc(h.by.name)}</td><td class="hide-narrow muted">${h.changed.map(esc).join(', ')}</td><td class="hide-narrow muted">${when(h.at)}</td></tr>`).join('')}
    </tbody></table>
    <h2>What links here</h2>
    ${links.length ? `<ul class="plain">${links.map((l) => `<li>${rowLink(l.record, t)} <span class="muted small">${esc(l.how === 'mention' ? `mentions it in ${l.field}` : `${l.field}`)}</span></li>`).join('')}</ul>` : '<p class="muted">Nothing links here yet.</p>'}`;
}

// Routing and live updates

async function route() {
  const [path, query] = location.hash.replace(/^#/, '').split('?');
  const params = new URLSearchParams(query ?? '');
  const parts = (path || '/').split('/').filter(Boolean).map(decodeURIComponent);
  try {
    if (parts[0] === 't' && parts[1]) await tablePage(parts[1], params.get('q'));
    else if (parts[0] === 'r' && parts[1]) await rowPage(parts[1], params.get('v') ? Number(params.get('v')) : undefined);
    else if (parts[0] === 'log') await logPage();
    else await home();
  } catch (e) {
    main.innerHTML = `<h1>Can't show this</h1><p class="muted">${esc(e.message)}</p><p><a href="#/">Back to tables</a></p>`;
  }
}

main.addEventListener('click', (e) => {
  const tr = e.target.closest('tr[data-href]');
  if (tr && !e.target.closest('a')) location.hash = tr.dataset.href;
});
window.addEventListener('hashchange', () => { route(); window.scrollTo(0, 0); });

async function poll() {
  try {
    const h = await get('head');
    live.classList.remove('off');
    live.textContent = h.seq ? `Live · commit ${h.seq}` : 'Live';
    if (head && h.build !== head.build) return location.reload();
    if (head && h.seq !== head.seq) {
      tableSpecs = null;
      const y = window.scrollY;
      await route();
      window.scrollTo(0, y);
      live.classList.add('flash');
      setTimeout(() => live.classList.remove('flash'), 1200);
    }
    head = h;
  } catch {
    live.classList.add('off');
    live.textContent = 'Offline';
  }
}

route();
poll();
setInterval(poll, 3000);
