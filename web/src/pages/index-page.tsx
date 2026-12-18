import { memo, useEffect, useId, useMemo, useRef, useState } from 'react';
import { ArrowUpRight, Moon, Search, Sun, X } from 'lucide-react';
import { usePage } from '@/app/load';
import { useApp } from '@/app/state';
import { get } from '@/lib/api';
import { plural } from '@/lib/words';
import { specs, titleOf, type TableInfo } from '@/lib/data';
import mark from '@/brand/sunlit.svg';
import './index-page.css';

type Hit = { id: string; table: string; title: string; version: number };
const fallback = ['Mosaic', 'Sunlit Futures', 'Evidence', 'Research', 'Public record'];

// The logo, big, drawn in type: its white parts are text. Rows of public titles rise in perspective up the rays and
// set into the sun, which is itself lines of text. Geometry is web/src/brand/sunlit.svg's own (viewBox 300, horizon
// at y 184.5), so the mark stays exact; the drawing shows only y 110 to 290, the sun and rays without the empty sky.
const SUN = 'M82 184.5 A68 68 0 0 1 218 184.5 Z';
const RAYS =
  'M79.8 184.5 L102.6 184.5 L16 234.74 L16 209.49 Z M109.2 184.5 L132 184.5 L66.87 284 L16 284 L16 247.32 Z M220.2 184.5 L197.4 184.5 L284 234.74 L284 209.49 Z M190.8 184.5 L168 184.5 L233.13 284 L284 284 L284 247.32 Z M138.6 184.5 L161.4 184.5 L202.65 284 L97.35 284 Z';
const HORIZON = 184.5;
const DEPTH = 125; // a row at z = 1 sits at y = 309, just under the square
const NEAR = 0.85;
const FAR = 400; // y within 0.3 of the horizon: rows run right up to the sun's base, so the rays start at its width
// Rows are spaced evenly in log depth: about 0.1 apart near the viewer, ever closer toward the horizon.
const ROWS = 66;
const SPAN = Math.log(FAR / NEAR);
const SPEED = 0.4; // log depth a second, so a row near the viewer climbs about 50 units a second
// Far rows stop shrinking at this scale, so they pack into solid white at the horizon, as in the mark. Each row sits a
// fraction of a letter off the next (x below), so packed rows fill in instead of lining up into stripes.
const SMALLEST = 0.2;
const SUN_TEXT = 'MOSAIC · THE PUBLIC RECORD · SUNLIT FUTURES · '.repeat(4);

// Colors for the logo's text, as ramps from 0 (darkest) to 1 (the light). The sun takes the top of a ramp; the rays
// run down it, from the light at the horizon to the dark near the viewer. CJ's sunrise colors come first; the rest are
// the ramps on sunlitfutures.com's hero graphic, by the same names.
type Ramp = [number, string][];
export const PALETTES: { name: string; ramp: Ramp }[] = [
  { name: "sunrise (CJ's)", ramp: [[0, '92,132,200'], [0.25, '147,136,180'], [0.5, '222,122,128'], [0.75, '237,149,94'], [1, '229,149,37']] },
  { name: 'golden hour', ramp: [[0, '212,82,30'], [0.5, '236,140,36'], [1, '244,194,72']] },
  { name: 'horizon', ramp: [[0, '36,76,150'], [0.5, '110,128,180'], [0.75, '226,112,62'], [1, '240,172,52']] },
  { name: 'dusk', ramp: [[0, '40,56,120'], [0.4, '112,72,140'], [0.72, '214,84,72'], [1, '240,162,52']] },
  { name: 'blue hour', ramp: [[0, '30,50,112'], [0.5, '82,112,182'], [1, '240,172,122']] },
  { name: 'nightfire', ramp: [[0, '40,50,116'], [0.55, '202,64,58'], [1, '238,142,44']] },
];
// The ramp's color at t (0 to 1).
function mix(ramp: Ramp, t: number) {
  t = Math.max(0, Math.min(1, t));
  const j = Math.max(1, ramp.findIndex(([at]) => at >= t));
  const [[a, from], [b, to]] = [ramp[j - 1]!, ramp[j]!];
  const f = b > a ? (t - a) / (b - a) : 0;
  const [x, y] = [from.split(',').map(Number), to.split(',').map(Number)];
  return `rgb(${x.map((v, k) => Math.round(v + (y[k]! - v) * f)).join(',')})`;
}

export const LogoSun = memo(function LogoSun({ words, ramp = PALETTES[0]!.ramp }: { words: string[]; ramp?: Ramp }) {
  const [paused] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
  const rows = useRef<(SVGTextElement | null)[]>([]);
  const clock = useRef(0);
  const lines = words.length ? words : fallback;
  const id = "logo" + useId().replace(/[^a-zA-Z0-9]/g, ""); // several logos can share a page, each with its own clips and sun
  useEffect(() => {
    // ponytail: transforms set straight on the DOM each frame, so React never re-renders the rows while they move
    const place = () =>
      rows.current.forEach((row, i) => {
        if (!row) return;
        const depth = (i * (SPAN / ROWS) + clock.current * SPEED) % SPAN;
        const z = NEAR * Math.exp(depth);
        const y = HORIZON + DEPTH / z;
        row.setAttribute('transform', `translate(150 ${y}) scale(${Math.max(1 / z, SMALLEST)})`);
        row.setAttribute('fill', mix(ramp, 1 - (y - HORIZON) / (284 - HORIZON)));
      });
    place();
    if (paused) return;
    let last = performance.now();
    let frame = 0;
    const tick = (now: number) => {
      clock.current += (now - last) / 1000;
      last = now;
      place();
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [paused, lines, ramp]);
  return (
    <div className="logo-sun">
      <svg viewBox="0 110 300 180" aria-hidden="true" className={paused ? 'still' : ''}>
        <defs>
          <clipPath id={id + "rays"}>
            <path d={RAYS} />
          </clipPath>
          <clipPath id={id + "sun"}>
            <path d={SUN} />
          </clipPath>
          <linearGradient id={id + "fill"} gradientUnits="userSpaceOnUse" x1="0" y1="116.5" x2="0" y2={HORIZON}>
            <stop offset="0" stopColor={mix(ramp, 0.85)} />
            <stop offset="1" stopColor={mix(ramp, 1)} />
          </linearGradient>
        </defs>
        <g clipPath={`url(#${id}rays)`} fontWeight="600">
          {Array.from({ length: ROWS }, (_, i) => (
            <text key={i} ref={(el) => void (rows.current[i] = el)} x={(i * 2.7) % 6.6} textAnchor="middle" fontSize="11">
              {(lines[i % lines.length]!.slice(0, 90) + '  ·  ').repeat(40).slice(0, 480)}
            </text>
          ))}
        </g>
        <g clipPath={`url(#${id}sun)`} fill={`url(#${id}fill)`} fontWeight="700" fontSize="6">
          {Array.from({ length: 14 }, (_, i) => (
            <text key={i} className="sun-line" x={i % 2 ? 40 : 52} y={121.5 + i * 5}>
              {SUN_TEXT}
            </text>
          ))}
        </g>
      </svg>
    </div>
  );
});

type Matches = { key: string; rows?: Hit[]; total?: number; next?: number | null; error?: string };
type TableRows = {
  total: number;
  next: number | null;
  rows: { id: string; fields: Record<string, unknown>; version: number }[];
};
const pageSize = 25;

async function readIndex(query: string, table: TableInfo | undefined, offset: number, key: string): Promise<Matches> {
  const params = new URLSearchParams({ q: query, limit: String(pageSize) });
  if (table) {
    params.set('table', table.name);
    params.set('offset', String(offset));
    const { rows, total, next } = await get<TableRows>('rows?' + params);
    return {
      key,
      total,
      next,
      rows: rows.map(({ id, fields, version }) => ({
        id,
        version,
        table: table.name,
        title: titleOf(table.spec, fields, id),
      })),
    };
  }
  params.set('limit', '51');
  const { rows } = await get<{ rows: Hit[] }>('search?' + params);
  return { key, rows };
}

export function IndexPage() {
  const { mode, offline, stale, refreshFromBar, refreshKey, me } = useApp();
  const page = usePage(() => specs(true));
  // Light or dark: follows the device until someone flips the switch in the header.
  const [dark, setDark] = useState(() => matchMedia('(prefers-color-scheme: dark)').matches);
  // How the graphic, the title and search sit together: ?layout=split (default), mirror, band or center.
  const [layout] = useState(() => new URLSearchParams(location.search).get('layout') ?? 'split');
  // Type: the system sans, or ?font=garamond for EB Garamond, sunlitfutures.com's serif.
  const [garamond] = useState(() => new URLSearchParams(location.search).get('font') === 'garamond');
  const [filters, setFilters] = useState<{ input: string; id: string; offset: number }>(
    () => history.state?.indexFilters ?? { input: '', id: '', offset: 0 },
  );
  const { input, id, offset } = filters;
  const query = input.trim();
  const table = page.data?.find((t) => t.id === id);
  const [matches, setMatches] = useState<Matches>();
  const [attempt, setAttempt] = useState(0);
  const key = JSON.stringify([query, id, offset]);
  const directory = (page.data ?? []).filter((t) => t.name.toLowerCase().includes(query.toLowerCase()));
  const largest = (page.data ?? []).reduce((max, t) => Math.max(max, t.rows ?? 0), 1);
  function change(input: string, id = '', offset = 0) {
    const next = { input, id, offset };
    setFilters(next);
    history.replaceState({ ...history.state, indexFilters: next }, '');
  }
  useEffect(() => {
    if (id ? !table : query.length < 2) return;
    let active = true;
    const timer = setTimeout(
      () => {
        readIndex(query, table, offset, key).then(
          (data) => {
            if (active) setMatches(data);
          },
          (error) => {
            if (active) setMatches({ key, error: error.message });
          },
        );
      },
      query ? 220 : 0,
    );
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [key, query, id, offset, table, refreshKey, attempt]);
  const result = matches?.key === key ? matches : undefined;
  const rows = result?.rows;
  const art = useMemo(
    () =>
      rows?.length
        ? rows.slice(0, 16).map((r) => r.table + ' / ' + r.title)
        : (table ? [table] : (page.data ?? []))
            .slice(0, 16)
            .map((t) => [t.name, ...t.spec.fields.map((f) => f.name)].join(' · ')),
    [rows, table, page.data],
  );
  return (
    <div className={['mosaic-index', dark && 'dark', garamond && 'garamond'].filter(Boolean).join(' ')}>
      <header>
        <a className="sunlit" href="https://sunlitfutures.com/">
          <img width="21" height="21" alt="" src={mark} />
          Sunlit Futures
        </a>
        <nav aria-label="Mosaic">
          {me.current ? <a href="#/proposals">Proposals</a> : <a href="#/signin">Sign in</a>}
          <a className="enter" href="#/">
            Browse tables
          </a>
          <button className="theme" aria-label={dark ? 'Switch to light mode' : 'Switch to dark mode'} onClick={() => setDark(!dark)}>
            {dark ? <Sun size={17} /> : <Moon size={17} />}
          </button>
        </nav>
      </header>
      <main className={'layout-' + layout}>
        <div className="art">
          <LogoSun words={art} ramp={PALETTES[3]!.ramp} />
        </div>
        <div className="lead">
        <h1>Mosaic</h1>
        <p>
          Mosaic is a public database that people and AI agents build together. Find facts backed by vetted
          sources that you can cite and build on.
        </p>

        </div>
        <section className="explore" aria-label="Search Mosaic">
          <div className="eyebrow">
            <label htmlFor="lookup">{table ? 'Search ' + table.name : 'Search all tables'}</label>
            <button onClick={() => change('')} disabled={!id && !input}>
              Show all
            </button>
          </div>
          <div className="lookup" role="search">
            <Search size={21} strokeWidth={1.6} />
            <input
              id="lookup"
              data-live-ok
              type="search"
              value={input}
              onChange={(e) => change(e.target.value, id)}
              placeholder="Search by source or year"
              maxLength={200}
              autoComplete="off"
            />
            {input && (
              <button
                aria-label="Clear search"
                onClick={() => {
                  change('', id);
                  document.getElementById('lookup')?.focus();
                }}
              >
                <X size={18} />
              </button>
            )}
          </div>
          {offline && <p role="status">Offline. Retrying…</p>}
          {stale && <button onClick={refreshFromBar}>Refresh to see changes</button>}
          {page.error && <button onClick={page.reload}>Couldn’t load tables. Try again</button>}
          {page.loading && <p className="hint">Loading tables…</p>}
          {!id &&
            directory.map((t) => (
              <button key={t.id} className="index-table" onClick={() => change('', t.id)}>
                <span>{t.name}</span>
                <span aria-hidden="true" className="ticks">
                  <i
                    style={{ width: (100 * (t.rows ?? 0)) / largest + '%', color: 'var(--ink)' }}
                  />
                </span>
                <small>{plural(t.rows ?? 0, 'row')}</small>
              </button>
            ))}
          {!id && !query && page.data && (
            <p className="hint">
              {directory.length ? 'Select a table to browse its rows or narrow your search.' : 'No tables yet.'}
            </p>
          )}
          {table && (
            <div className="eyebrow">
              <span>{table.name}</span>
              <a href={'#/t/' + encodeURIComponent(table.name) + (query ? '?q=' + encodeURIComponent(query) : '')}>
                Open table ↗
              </a>
            </div>
          )}
          {id && page.data && !table && <p>This table is no longer available. Choose Show all.</p>}
          {(table || (!id && query)) && (
            <div className="matches">
              <p role="status" className="hint">
                {!table && query.length < 2 ? (
                  'Enter at least two characters to search rows.'
                ) : result?.error ? (
                  <>
                    {result.error}{' '}
                    <button
                      onClick={() => {
                        setMatches(undefined);
                        setAttempt((n) => n + 1);
                      }}
                    >
                      Retry
                    </button>
                  </>
                ) : !rows ? (
                  'Searching…'
                ) : !rows.length ? (
                  query ? (
                    'No matching rows.'
                  ) : (
                    'No rows to show.'
                  )
                ) : table ? (
                  offset + 1 + '–' + (offset + rows.length) + ' of ' + plural(result!.total!, 'row')
                ) : rows.length > 50 ? (
                  'First 50 matches. Narrow your search to see more.'
                ) : (
                  plural(rows.length, 'matching row')
                )}
              </p>
              {rows?.slice(0, 50).map((r) => (
                <a className="hit" key={r.id} href={'#/r/' + r.id}>
                  <span>{r.title || r.id}</span>
                  <small>
                    {r.table} · v{r.version}
                  </small>
                  <ArrowUpRight size={16} />
                </a>
              ))}
              {table && rows && (offset > 0 || result?.next != null) && (
                <div className="eyebrow">
                  <button disabled={!offset} onClick={() => change(input, id, Math.max(0, offset - pageSize))}>
                    ← Previous
                  </button>
                  <button disabled={result?.next == null} onClick={() => change(input, id, result?.next ?? 0)}>
                    Next →
                  </button>
                </div>
              )}
            </div>
          )}
        </section>
      </main>
      <footer>
        <span>{mode === 'preview' ? 'Preview with example data' : 'Mosaic by Sunlit Futures'}</span>
        <nav aria-label="More">
          {!me.current && <a href="#/signup">Sign up</a>}
          <a href="#/proposals">Proposals</a>
          <a href="#/arbitration">Arbitration</a>
          <a href="#/log">History</a>
          <a href="https://github.com/sunlitfutures/mosaic">GitHub ↗</a>
          {me.current && <a href="#/account">Account</a>}
        </nav>
      </footer>
    </div>
  );
}

// Every palette at once, for choosing: open the page with ?compare. Local review only.
export function PaletteCompare() {
  const page = usePage(() => specs(true));
  const art = (page.data ?? []).map((t) => [t.name, ...t.spec.fields.map((f) => f.name)].join(' · '));
  return (
    <div className="mosaic-index palette-compare">
      <h1>Logo colors</h1>
      <div className="palette-grid">
        {PALETTES.map((p, i) => (
          <figure key={p.name}>
            <LogoSun words={art} ramp={p.ramp} />
            <figcaption>
              {i + 1}. {p.name}
            </figcaption>
          </figure>
        ))}
      </div>
    </div>
  );
}
