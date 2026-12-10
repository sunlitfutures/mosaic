// The page's diff: only what changed, counted in characters people see.
import { test } from 'node:test';
import assert from 'node:assert/strict';
await import('../public/diff.js');
const { diff } = (globalThis as unknown as { mosaicDiff: { diff: (a: unknown, b: unknown) => { pieces: [string, string][]; added: number; removed: number } } }).mosaicDiff;

const show = (d: { pieces: [string, string][] }) => d.pieces.map(([o, t]) => (o === '=' ? t : `${o === '-' ? '[-' : '{+'}${t}${o === '-' ? '-]' : '+}'}`)).join('');

test('an added sentence is only that sentence', () => {
  const a = 'Gives people in California rights over the personal information businesses collect about them. Often compared with [[dcaq2hn8dy|the EU\'s GDPR]].';
  const b = 'Gives people in California rights over the personal information businesses collect about them. It took effect on January 1, 2020. Often compared with [[dcaq2hn8dy|the EU\'s GDPR]].';
  const d = diff(a, b);
  assert.equal(d.added, ' It took effect on January 1, 2020.'.length);
  assert.equal(d.removed, 0);
  assert.equal(show(d), 'Gives people in California rights over the personal information businesses collect about them. {+It took effect on January 1, 2020. +}Often compared with [[dcaq2hn8dy|the EU\'s GDPR]].');
});

test('a typo fix is only the letters that changed', () => {
  const d = diff('They recieve it.', 'They receive it.');
  assert.ok(d.added <= 2 && d.removed <= 2, show(d));
  assert.ok(show(d).startsWith('They rec'), show(d));
});

test('a rewritten phrase reads as one rewrite, not scattered words', () => {
  const d = diff('A federal law to control air pollution.', 'A national statute that limits smog.');
  assert.equal(show(d), 'A {+national statute that limits smog+}[-federal law to control air pollution-]'.replace('{+national statute that limits smog+}[-federal law to control air pollution-]', '[-federal law to control air pollution-]{+national statute that limits smog+}') + '.');
});

test('a mention is never cut, and counts its words, not its id', () => {
  const d = diff('See [[dcaq2hn8dy|the GDPR]].', 'See [[dcaq2hn8dy|the EU\'s GDPR]].');
  assert.deepEqual(d.pieces.filter(([o]) => o !== '=').map(([, t]) => t), ['[[dcaq2hn8dy|the GDPR]]', '[[dcaq2hn8dy|the EU\'s GDPR]]']);
  assert.equal(d.removed, 'the GDPR'.length);
  assert.equal(d.added, 'the EU\'s GDPR'.length);
});

test('characters, not bytes: every language counts the same', () => {
  assert.equal(diff('', '数据保护').added, 4);
  assert.equal(diff('', 'data').added, 4);
});

test('a number or a picklist value is one whole value', () => {
  const d = diff(1955, 1963);
  assert.deepEqual(d.pieces, [['-', '1955'], ['+', '1963']]);
  assert.deepEqual(diff('statute', 'statute').pieces, [['=', 'statute']]);
});
