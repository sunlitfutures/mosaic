// Drafts: half-filled forms survive leaving the page, Back, and a refresh. Kept per page (the hash without its query) and name.
import { useEffect, useState } from 'react';

const key = (name: string) => `mosaic.draft:${location.hash.split('?')[0]}:${name}`;
export function readDraft<T>(name: string): T | null { try { return JSON.parse(sessionStorage.getItem(key(name)) ?? 'null'); } catch { return null; } }
export function saveDraft(name: string, v: unknown) { try { sessionStorage.setItem(key(name), JSON.stringify(v)); } catch { /* full */ } }
export function clearDraft(name: string) { sessionStorage.removeItem(key(name)); }

// State that is also a draft: it starts from the saved draft if there is one, and saves itself as it changes.
export function useDraft<T>(name: string, initial: T | (() => T)): [T, (v: T | ((x: T) => T)) => void, () => void] {
  const [v, setV] = useState<T>(() => readDraft<T>(name) ?? (typeof initial === 'function' ? (initial as () => T)() : initial));
  useEffect(() => { saveDraft(name, v); }, [name, v]);
  return [v, setV, () => clearDraft(name)];
}
