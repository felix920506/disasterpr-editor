import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as lib from '../js/library.js';
import { createPack, CardPackError } from '../js/cardpack.js';

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    map,
  };
}

test('新增、選取、移除卡包', () => {
  const l = lib.createLibrary();
  const a = lib.addPack(l, createPack({ label: 'A' }));
  const b = lib.addPack(l, createPack({ label: 'B' }));
  const c = lib.addPack(l, createPack({ label: 'C' }), { activate: false });
  assert.equal(l.activeId, b.id);
  assert.equal(lib.getActiveEntry(l), b);

  const removed = lib.removeEntry(l, b.id);
  assert.equal(removed.index, 1);
  assert.equal(l.activeId, c.id, '移除目前卡包後選取下一個');
  lib.removeEntry(l, c.id);
  assert.equal(l.activeId, a.id, '沒有下一個時選取上一個');

  lib.insertEntry(l, removed.entry, removed.index);
  assert.deepEqual(l.entries.map((e) => e.pack.label), ['A', 'B']);
  lib.removeEntry(l, a.id);
  lib.removeEntry(l, b.id);
  assert.equal(l.activeId, null);
  assert.equal(lib.getActiveEntry(l), null);
});

test('複製卡包為深層複製並放在原卡包之後', () => {
  const l = lib.createLibrary();
  const a = lib.addPack(l, createPack({ label: 'A' }));
  lib.addPack(l, createPack({ label: 'B' }));
  a.pack.answers.push('x');
  const copy = lib.duplicateEntry(l, a.id);
  assert.equal(l.entries[1], copy);
  assert.equal(copy.pack.label, 'A（副本）');
  copy.pack.answers.push('y');
  assert.deepEqual(a.pack.answers, ['x']);
  assert.equal(l.activeId, copy.id);
  assert.throws(() => lib.duplicateEntry(l, 'nope'), CardPackError);
});

test('存入與讀取儲存空間', () => {
  const s = memoryStorage();
  assert.equal(lib.loadLibrary(s), null);
  const l = lib.createLibrary();
  const p = createPack({ label: '測試', createdAt: 1 });
  p.answers.push('答案');
  p.questions.push({ segmentA: 'a', segmentB: 'b', segmentC: '' });
  lib.addPack(l, p, { importedStyle: 'raw' });
  lib.addPack(l, createPack({ label: '第二' }), { activate: false });
  lib.saveLibrary(s, l);

  const { library, skipped } = lib.loadLibrary(s);
  assert.equal(skipped, 0);
  assert.equal(library.activeId, l.activeId);
  assert.deepEqual(library.entries, l.entries);
});

test('讀取時略過損毀的卡包並修正無效的 activeId', () => {
  const text = JSON.stringify({
    version: 1,
    activeId: 'missing',
    entries: [
      { id: 'a', pack: { label: 'ok', answers: [], questions: [] } },
      { id: 'b', pack: { answers: [1] } },
      { id: 'a', pack: { label: 'dup id', answers: [], questions: [] } },
    ],
  });
  const { library, skipped } = lib.parseLibrary(text);
  assert.equal(skipped, 1);
  assert.equal(library.entries.length, 2);
  assert.notEqual(library.entries[1].id, 'a');
  assert.equal(library.activeId, 'a');
  assert.throws(() => lib.parseLibrary('{'), CardPackError);
  assert.throws(() => lib.parseLibrary('{"version":99,"entries":[]}'), /較新版本/);
});

test('儲存空間不足時丟出 CardPackError', () => {
  const s = {
    setItem() {
      const e = new Error('full');
      e.name = 'QuotaExceededError';
      throw e;
    },
  };
  assert.throws(() => lib.saveLibrary(s, lib.createLibrary()), /空間不足/);
});

test('合併卡包項目', () => {
  const l = lib.createLibrary();
  const a = lib.addPack(l, createPack({ label: 'A' }), { importedStyle: 'raw' });
  const x = lib.addPack(l, createPack({ label: 'X' }));
  const b = lib.addPack(l, createPack({ label: 'B' }), { importedStyle: 'raw' });
  a.pack.answers.push('1', '2');
  b.pack.answers.push('2', '3');

  const r = lib.mergeEntries(l, [a.id, b.id], { label: 'AB' });
  assert.deepEqual(l.entries.map((e) => e.pack.label), ['A', 'AB', 'X', 'B']);
  assert.equal(l.activeId, r.entry.id);
  assert.equal(r.entry.importedStyle, 'raw');
  assert.deepEqual(r.entry.pack.answers, ['1', '2', '3']);
  assert.equal(r.stats.duplicateAnswers, 1);

  const r2 = lib.mergeEntries(l, [a.id, x.id], { removeSources: true });
  assert.deepEqual(l.entries.map((e) => e.pack.label), ['A＋X', 'AB', 'B']);
  assert.equal(r2.removed.length, 2);
  assert.equal(r2.entry.importedStyle, null);
  assert.equal(l.activeId, r2.entry.id);
  assert.throws(() => lib.mergeEntries(l, [b.id]), /兩個/);
});
