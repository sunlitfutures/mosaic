// The page's shared state: who is signed in, the dataset's head (polled every 3 s), live redraws, the stale bar,
// and the hash route. Pages read it with useApp().
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { get } from '@/lib/api';
import { forgetSpecs } from '@/lib/data';

export type Account = { id: string; name: string; username: string; admin?: boolean; email?: string; [k: string]: any };
export type Me = { current: Account | null; accounts: Account[]; vouched?: boolean; email_verified?: boolean; unknown?: boolean; [k: string]: any };
export type Head = { build: string; seq: number; hash: string | null; activity: string; mode: 'preview' | 'real' };
export type Route = { hash: string; path: string; parts: string[]; params: URLSearchParams };

type App = {
  me: Me; setMe: (m: Me) => void; reloadMe: () => Promise<void>;
  mode: 'preview' | 'real'; offline: boolean; stale: boolean;
  route: Route; refreshKey: number;
  /** Redraw the page now (after an action), as a live change would. */
  refresh: () => void;
  /** The Refresh button on the stale bar. */
  refreshFromBar: () => void;
  /** Called on every poll while the arbitration page is open, in place of a redraw. */
  onTick: (fn: () => void) => () => void;
  /** A page that holds something open (a panel, a form) keeps the page still while it does. */
  hold: (on: boolean) => void;
};
const Ctx = createContext<App | null>(null);
export const useApp = () => useContext(Ctx)!;
export const canWrite = (me: Me) => Boolean(me.current && me.vouched);

export function parseHash(hash: string): Route {
  const [path, query] = hash.replace(/^#\/?/, '').split('?');
  const parts = (path || '').split('/').filter(Boolean).map((x) => { try { return decodeURIComponent(x); } catch { return x; } });
  return { hash, path: path ?? '', parts, params: new URLSearchParams(query ?? '') };
}

// Pages that are forms: a live change never redraws them; the stale bar offers it instead.
const FORM_ROUTES = /^(signin|signup|verify|account|propose)$|\/(edit|delete|new|suggest|update)$/;
const isField = (el: Element | null) => Boolean(el && el.matches?.('input, textarea, select') && !el.matches('[data-live-ok]'));

export function AppProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me>({ current: null, accounts: [], vouched: false });
  const [ready, setReady] = useState(false);
  const [mode, setMode] = useState<'preview' | 'real'>('preview');
  const [offline, setOffline] = useState(false);
  const [stale, setStale] = useState(false);
  const [route, setRoute] = useState<Route>(() => parseHash(location.hash));
  const [refreshKey, setRefreshKey] = useState(0);
  const head = useRef<Head | null>(null);
  const meRef = useRef(me); meRef.current = me;
  const routeRef = useRef(route); routeRef.current = route;
  const touched = useRef(false);
  const holds = useRef(0);
  const needReload = useRef(false);
  const ticks = useRef(new Set<() => void>());

  const reloadMe = useCallback(async () => { setMe(await get('me')); }, []);

  useEffect(() => {
    const onHash = () => { touched.current = false; setStale(false); setRoute(parseHash(location.hash)); };
    window.addEventListener('hashchange', onHash);
    // Typing or focusing a field holds the page still: a live change never wipes what someone is writing.
    const onField = (e: Event) => { if (isField(e.target as Element) && (e.target as Element).closest('main')) touched.current = true; };
    document.addEventListener('focusin', onField);
    document.addEventListener('input', onField);
    return () => { window.removeEventListener('hashchange', onHash); document.removeEventListener('focusin', onField); document.removeEventListener('input', onField); };
  }, []);

  useEffect(() => {
    const r = route.parts[0];
    if (r !== 'signin' && r !== 'signup' && r !== 'verify') sessionStorage.setItem('mosaic.back', location.hash || '/');
  }, [route]);

  const heldStill = () => {
    if (touched.current || FORM_ROUTES.test(routeRef.current.path)) return true;
    if (isField(document.activeElement) && document.activeElement!.closest('main')) return true;
    return holds.current > 0;
  };
  const redraw = () => { forgetSpecs(); setRefreshKey((k) => k + 1); };

  useEffect(() => {
    // On first load a failed /api/me still draws the page, signed out; the poll says Offline and tries again.
    Promise.all([
      get('me').then(setMe).catch(() => setMe({ current: null, accounts: [], unknown: true })),
      get('head').then((h: Head) => setMode(h.mode === 'real' ? 'real' : 'preview')).catch(() => {}),
    ]).then(() => setReady(true));
    let alive = true;
    const poll = async () => {
      try {
        const h: Head = await get('head');
        if (!alive) return;
        setMode(h.mode === 'real' ? 'real' : 'preview');
        if (meRef.current.unknown) { setMe(await get('me')); if (!heldStill()) redraw(); }
        setOffline(false);
        // New page code: reload, unless someone is mid-way through something; then the Refresh bar reloads.
        if (head.current && h.build !== head.current.build) { if (!heldStill()) return location.reload(); needReload.current = true; setStale(true); }
        if (routeRef.current.parts[0] === 'arbitration') ticks.current.forEach((f) => f());
        else if (head.current && (h.seq !== head.current.seq || h.activity !== head.current.activity)) {
          if (heldStill()) { forgetSpecs(); setStale(true); } else redraw();
        }
        head.current = h;
      } catch { if (alive) setOffline(true); }
    };
    poll();
    const t = setInterval(poll, 3000);
    return () => { alive = false; clearInterval(t); };
  }, []);

  const app: App = {
    me, setMe, reloadMe, mode, offline, stale, route, refreshKey,
    refresh: () => { touched.current = false; setStale(false); redraw(); },
    refreshFromBar: () => {
      if (needReload.current) return location.reload();
      touched.current = false; setStale(false); redraw();
    },
    onTick: (fn) => { ticks.current.add(fn); return () => { ticks.current.delete(fn); }; },
    hold: (on) => { holds.current = Math.max(0, holds.current + (on ? 1 : -1)); },
  };
  if (!ready) return null;
  return <Ctx.Provider value={app}>{children}</Ctx.Provider>;
}

/** Keep the page still while `on` (an open panel or form). */
export function useHold(on: boolean) {
  const { hold } = useApp();
  useEffect(() => { if (!on) return; hold(true); return () => hold(false); }, [on]);
}
export const goBack = () => {
  const back = sessionStorage.getItem('mosaic.back') || '#/';
  location.hash = back === '/' ? '' : back;
};
export const go = (hash: string) => { location.hash = hash; };
