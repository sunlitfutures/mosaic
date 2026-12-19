// Small helpers for words people read.
export const when = (iso: string) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
export const clock = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' });
export const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
export const money = (n: number) => `$${Number(n).toFixed(n < 1 ? 3 : 2)}`;
export const firstWords = (s: unknown, n = 110) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
export const MENTION = /\[\[([0-9a-hjkmnp-tv-z]{10})(?:\|([^\]\n]{1,200}))?\]\]/g;
export const ROW_ID = /^[0-9a-hjkmnp-tv-z]{10}$/;
export const ROW_ID_IN_TEXT = /\b[0-9a-hjkmnp-tv-z]{10}\b/g;
export const SHA = /^[0-9a-f]{64}$/;

// Words people read: no "canon", no op names.
export const OP_WORDS: Record<string, string> = { type_add: 'New table', type_edit: 'Change table', field_add: 'New column', field_edit: 'Change column', field_remove: 'Remove column', field_restore: 'Restore column', type_remove: 'Remove table', type_restore: 'Restore table', put: 'Edit', delete: 'Delete', restore: 'Restore' };
export const plainWords = (s: unknown) => String(s)
  .replace(/\bthe canon\b/gi, 'Mosaic').replace(/\bcanon\b/gi, 'Mosaic')
  .replace(/\b(type_add|type_edit|type_remove|type_restore|field_add|field_edit|field_remove|field_restore)\b/g, (m) => OP_WORDS[m]!.toLowerCase())
  .replace(/"(put|delete|restore)"/g, (_, m) => `"${OP_WORDS[m]!.toLowerCase()}"`);

export const bytesWords = (n: number) => n < 1024 ? plural(n, 'byte') : n < 1024 * 1024 ? `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;
export const initials = (name: unknown) => String(name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
// An edit is kept when it went into Mosaic. Old numbers from before edits went in at once may not have: those were never kept.
export const KEPT_STATES = ['merged', 'accepted'];
export const wasKept = (state: string) => KEPT_STATES.includes(state);
