// Back and Forward put you back where you were on the page; a new page starts at the top.
// Each history entry gets a key in history.state, and scroll spots are kept by key.
let entry = 0;
let fresh = true;
// Between a Back or Forward and the page drawing its data, the page is short and the browser clamps the scroll;
// nothing is saved until the spot is put back, so the clamped one never overwrites it.
let restoring = true;
history.scrollRestoration = 'manual';
const scrolls: Record<string, number> = (() => { try { return JSON.parse(sessionStorage.getItem('mosaic.scroll') ?? '{}'); } catch { return {}; } })();
export function stampEntry() {
  if (history.state?.key) { fresh = false; return; }
  history.replaceState({ key: `${Date.now().toString(36)}-${entry++}` }, '');
  fresh = true;
}
function onHash() { restoring = true; stampEntry(); }
/** After a page's first data shows: its old spot on Back/Forward, else the top. */
export function restoreScroll() {
  const key = history.state?.key;
  requestAnimationFrame(() => { window.scrollTo(0, fresh || !key ? 0 : scrolls[key] ?? 0); restoring = false; });
}
let timer: ReturnType<typeof setTimeout> | undefined;
window.addEventListener('scroll', () => {
  if (restoring) return;
  clearTimeout(timer);
  timer = setTimeout(() => { if (restoring) return; const k = history.state?.key; if (k) { scrolls[k] = window.scrollY; sessionStorage.setItem('mosaic.scroll', JSON.stringify(scrolls)); } }, 120);
}, { passive: true });
window.addEventListener('hashchange', onHash);
stampEntry();
fresh = !scrolls[history.state?.key];
