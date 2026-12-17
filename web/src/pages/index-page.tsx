import { memo, useEffect, useMemo, useState } from 'react';
import { ArrowUpRight, Pause, Play, Search, X } from 'lucide-react';
import { usePage } from '@/app/load';
import { useApp } from '@/app/state';
import { get } from '@/lib/api';
import { plural } from '@/lib/words';
import { specs, titleOf, type TableInfo } from '@/lib/data';
import mark from '@/brand/sunlit.svg';
import './index-page.css';

type Hit = { id: string; table: string; title: string; version: number };
const palette = ['#5c84c8', '#9388b4', '#de7a80', '#ed955e', '#e59525'];
const fallback = ['Mosaic', 'Sunlit Futures', 'Evidence', 'Research', 'Public record'];

// The sky is typeset from public titles, never raw field values or hidden revisions.
const Sunrise = memo(function Sunrise({ words }: { words: string[] }) {
  const [paused, setPaused] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
  const lines = words.length ? words : fallback;
  return (
    <div className="sky">
      <svg
        viewBox="0 0 1440 480"
        preserveAspectRatio="xMidYMid slice"
        aria-hidden="true"
        className={paused ? 'still' : ''}
      >
        <defs>
          <clipPath id="solar">
            <circle cx="720" cy="242" r="148" />
          </clipPath>
        </defs>
        {[0, 1, 2].map((j) => (
          <g className="band" key={j}>
            {Array.from({ length: 16 }, (_, i) => {
              const y = 15 + j * 10 + i * 30;
              const height = Math.round(16 * Math.sin(y / 50) + 4 + Math.max(0, y - 242) * 0.1);
              const color = y <= 246 ? palette[Math.min(4, Math.floor(y / 52))] : ['#cf716e', '#84709e', '#4670ac'][j];
              const text =
                Array.from({ length: 5 }, (_, k) => lines[(k + i + j) % lines.length]!.slice(0, 90)).join('  ·  ') +
                '   /   ';
              return (
                <g key={y}>
                  <path
                    id={'curve' + y}
                    fill="none"
                    d={`M-88 ${y}q135 ${height} 270 0t270 0t270 0t270 0t270 0t270 0`}
                  />
                  <text fontSize="10" letterSpacing=".35" fill={color} opacity={Math.min(1, y / 83, (486 - y) / 144)}>
                    <textPath href={'#curve' + y} startOffset={-(y % 69)}>
                      {text.repeat(Math.ceil(360 / text.length)).slice(0, 360)}
                    </textPath>
                  </text>
                </g>
              );
            })}
          </g>
        ))}
        <g clipPath="url(#solar)">
          {Array.from({ length: 18 }, (_, i) => (
            <text
              key={i}
              x="540"
              y={94 + i * 9}
              fontSize="9.4"
              fontWeight="600"
              className="sunrise-label"
              strokeWidth="3"
              paintOrder="stroke"
            >
              MOSAIC • THE PUBLIC RECORD / SUNLIT FUTURES • MOSAIC • THE PUBLIC RECORD
            </text>
          ))}
        </g>
      </svg>
      <button aria-label={paused ? 'Play the sunrise' : 'Pause the sunrise'} onClick={() => setPaused(!paused)}>
        {paused ? <Play size={15} /> : <Pause size={15} />}
      </button>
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
    <div className="mosaic-index">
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
        </nav>
      </header>
      <main>
        <Sunrise words={art} />
        <div className="catalog">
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
              directory.map((t, i) => (
                <button key={t.id} className="index-table" onClick={() => change('', t.id)}>
                  <span>{t.name}</span>
                  <span aria-hidden="true" className="ticks">
                    <i
                      style={{ width: (100 * (t.rows ?? 0)) / largest + '%', color: palette[(i * 2) % palette.length] }}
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
        </div>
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
