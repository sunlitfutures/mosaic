// Exactly what changed between two texts, for people to read and for counting.
//
// Texts are split into tokens: words, runs of spaces, single punctuation marks, and whole mentions ([[id|words]]),
// so a mention is never cut in half. The shortest edit between the two token lists comes from Myers' diff (the one
// git uses). Then one clean-up makes it read the way a person would describe the change: a tiny unchanged gap (a
// space or a comma) between two changes joins them, so a rewritten sentence shows as one rewrite, not as scattered
// surviving words. Changes are always whole words: a changed word shows as the old word struck and the new word
// added, never as letter pieces.
// Counts are characters people see (a mention counts its words, not its id), and characters, not bytes, so every
// language counts the same.
// Loaded by the page as a plain script and by the tests as a module; it sets globalThis.mosaicDiff.
(() => {
  const MENTION = /^\[\[([0-9a-hjkmnp-tv-z]{10})(?:\|([^\]\n]{1,200}))?\]\]$/;
  const TOKEN = /\[\[[0-9a-hjkmnp-tv-z]{10}(?:\|[^\]\n]{1,200})?\]\]|\s+|[\p{L}\p{N}_'’]+|[^\s\p{L}\p{N}_]/gu;
  const MAX = 6000;

  const tokens = (s) => String(s).match(TOKEN) ?? [];

  /** Characters a person sees: a mention counts its words. */
  function visible(s) {
    return String(s).replace(/\[\[[0-9a-hjkmnp-tv-z]{10}(?:\|([^\]\n]{1,200}))?\]\]/g, (_, w) => w ?? '');
  }
  const count = (s) => [...visible(s)].length;

  /** Myers' shortest edit script between two lists: [op, item] with op '=', '-' or '+'. Null if too big to do here. */
  function myers(a, b) {
    const n = a.length, m = b.length, max = n + m, off = max + 1;
    if (n + m > MAX) return null;
    const v = new Int32Array(2 * max + 3);
    const trace = [];
    for (let d = 0; d <= max; d++) {
      trace.push(v.slice());
      for (let k = -d; k <= d; k += 2) {
        let x = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1;
        let y = x - k;
        while (x < n && y < m && a[x] === b[y]) { x++; y++; }
        v[off + k] = x;
        if (x >= n && y >= m) return back(trace, a, b, off);
      }
      if (trace.length > 2500) return null;
    }
    return null;
  }

  function back(trace, a, b, off) {
    let x = a.length, y = b.length;
    const out = [];
    for (let d = trace.length - 1; d >= 0; d--) {
      const v = trace[d];
      const k = x - y;
      const pk = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? k + 1 : k - 1;
      const px = v[off + pk], py = px - pk;
      while (x > px && y > py) { out.push(['=', a[x - 1]]); x--; y--; }
      if (d > 0) { if (x === px) { out.push(['+', b[y - 1]]); y--; } else { out.push(['-', a[x - 1]]); x--; } }
    }
    return out.reverse();
  }

  /** Join neighbours with the same op into one piece of text. */
  function pieces(ops) {
    const out = [];
    for (const [op, t] of ops) {
      const last = out[out.length - 1];
      if (last && last[0] === op) last[1] += t; else out.push([op, t]);
    }
    return out;
  }

  /** Removals before additions inside each changed stretch, and a tiny unchanged gap between two changes joined in. */
  function tidy(ps) {
    let changed = true;
    while (changed) {
      changed = false;
      for (let i = 1; i < ps.length - 1; i++) {
        const [op, t] = ps[i];
        if (op !== '=' || ps[i - 1][0] === '=' || ps[i + 1][0] === '=') continue;
        if (t.length <= 2 && !/[\p{L}\p{N}]{2}/u.test(t)) { ps.splice(i, 1, ['-', t], ['+', t]); changed = true; }
      }
      // Gather each stretch between unchanged pieces: all removals, then all additions.
      const out = [];
      let del = '', ins = '';
      const flush = () => { if (del) out.push(['-', del]); if (ins) out.push(['+', ins]); del = ''; ins = ''; };
      for (const [op, t] of ps) {
        if (op === '-') del += t; else if (op === '+') ins += t; else { flush(); out.push(['=', t]); }
      }
      flush();
      ps = pieces(out);
    }
    return ps;
  }

  /**
   * What changed from a to b, as pieces [op, text] with op '=', '-' or '+', and how many characters were added and
   * removed. Two values that are not text are one whole value each.
   */
  function diff(a, b) {
    const x = a == null ? '' : typeof a === 'string' ? a : JSON.stringify(a);
    const y = b == null ? '' : typeof b === 'string' ? b : JSON.stringify(b);
    if (x === y) return { pieces: x ? [['=', x]] : [], added: 0, removed: 0 };
    let ps;
    if (typeof a !== 'string' || typeof b !== 'string') ps = [...(x ? [['-', x]] : []), ...(y ? [['+', y]] : [])];
    else {
      const ops = myers(tokens(x), tokens(y));
      ps = ops ? tidy(pieces(ops)) : [['-', x], ['+', y]];
    }
    let added = 0, removed = 0;
    for (const [op, t] of ps) { if (op === '+') added += count(t); else if (op === '-') removed += count(t); }
    return { pieces: ps, added, removed };
  }

  globalThis.mosaicDiff = { diff, count, visible, tokens, MENTION };
})();
