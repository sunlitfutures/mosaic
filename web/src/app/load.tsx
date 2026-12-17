// Loading a page's data: once when the page opens, and again (quietly, keeping what shows) on every live change.
// <Loaded> draws the loading line, Not found, or Can't show this with Try again, the way every page did before.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useApp } from './state';
import { ErrorState, NotFound } from '@/components/mosaic/states';
import { restoreScroll } from './scroll';

export type Load<T> = { data?: T; error?: Error & { status?: number }; loading: boolean; reload: () => void };

export function usePage<T>(load: () => Promise<T>, deps: unknown[] = []): Load<T> {
  const { refreshKey } = useApp();
  const [s, setS] = useState<{ data?: T; error?: any }>({});
  const [n, setN] = useState(0);
  const first = useRef(true);
  const depKey = JSON.stringify(deps);
  const lastDeps = useRef(depKey);
  useEffect(() => {
    let alive = true;
    const fresh = lastDeps.current !== depKey;
    lastDeps.current = depKey;
    if (fresh) { setS({}); first.current = true; }
    load().then((data) => { if (alive) setS({ data }); }, (error) => { if (alive) setS((p) => (p.data !== undefined && !first.current ? p : { error })); })
      .finally(() => { if (alive && first.current) { first.current = false; restoreScroll(); } });
    return () => { alive = false; };
  }, [depKey, refreshKey, n]);
  return { data: s.data, error: s.error, loading: s.data === undefined && !s.error, reload: () => setN((x) => x + 1) };
}

const NOT_FOUND = /^(no such|no commit|no row|no proposal|no table)|not found|has no revision|has no version|does not exist/i;

export function Loaded<T>({ state, next, notFoundWords, children }: { state: Load<T>; next?: ReactNode; notFoundWords?: (msg: string) => string; children: (data: T) => ReactNode }) {
  if (state.error) {
    const e = state.error;
    if (e.status === 404 || NOT_FOUND.test(e.message)) return <NotFound why={notFoundWords ? notFoundWords(e.message) : e.message} next={next} />;
    return <ErrorState message={e.message} onRetry={state.reload} next={next} />;
  }
  if (state.data === undefined) return <p className="text-muted-foreground text-sm">Loading…</p>;
  return <>{children(state.data)}</>;
}
