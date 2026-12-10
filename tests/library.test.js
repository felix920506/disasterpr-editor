import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as lib from '../js/library.js';

const {
  createLibrary, addPack, duplicateEntry, mergeEntries, getEntry, parseLibrary, serializeLibrary,
  createOrigin, normalizeOrigin, setOrigin, describeOrigin, OriginType,
} = lib;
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

test('來源記錄：建立、複製、合併與序列化', () => {
  const lib = createLibrary();
  const a = addPack(lib, createPack({ label: 'A' }), { origin: createOrigin(OriginType.IMPORT, 'a.json') });
  const b = addPack(lib, createPack({ label: 'B' }), { origin: createOrigin(OriginType.WORKSHOP, '「B」', { ref: '123' }) });
  const plain = addPack(lib, createPack({ label: 'C' }));
  assert.equal(plain.origin.type, OriginType.UNKNOWN);
  assert.equal(describeOrigin(a.origin), '手動匯入：a.json');

  const dup = duplicateEntry(lib, a.id);
  assert.equal(dup.origin.type, OriginType.DUPLICATE);
  assert.equal(dup.origin.detail, '「A」');
  const { entry: merged } = mergeEntries(lib, [a.id, b.id]);
  assert.equal(merged.origin.type, OriginType.MERGE);
  assert.equal(merged.origin.detail, '「A」、「B」');

  const { library } = parseLibrary(serializeLibrary(lib));
  assert.deepEqual(getEntry(library, b.id).origin, b.origin);
  assert.equal(getEntry(library, b.id).origin.ref, '123');
});

test('來源記錄：舊資料視為未記錄，可手動修改', () => {
  const text = JSON.stringify({ version: 1, entries: [{ id: 'x', pack: createPack({ label: 'X' }) }, { id: 'y', origin: { type: '亂寫' }, pack: createPack() }] });
  const { library } = parseLibrary(text);
  for (const e of library.entries) assert.equal(e.origin.type, OriginType.UNKNOWN);
  assert.equal(describeOrigin(library.entries[0].origin), '未記錄');

  const entry = getEntry(library, 'x');
  setOrigin(entry, { type: OriginType.OTHER, detail: '朋友給的' });
  assert.equal(entry.origin.edited, true);
  assert.equal(describeOrigin(entry.origin), '其他：朋友給的');
  assert.throws(() => setOrigin(entry, { type: 'nope' }), /未知的來源類型/);

  // 類型不變時保留 ref，改變類型時清除
  entry.origin = createOrigin(OriginType.WORKSHOP, '「W」', { ref: '9', at: 5 });
  setOrigin(entry, { type: OriginType.WORKSHOP, detail: '改說明' });
  assert.equal(entry.origin.ref, '9');
  assert.equal(entry.origin.at, 5);
  setOrigin(entry, { type: OriginType.IMPORT, detail: '' });
  assert.equal(entry.origin.ref, undefined);
  assert.equal(normalizeOrigin(entry.origin).detail, '');
});

test('序列化後再解析的卡包庫，再次序列化結果相同（變更歷史依此比較快照）', () => {
  const l = lib.createLibrary();
  lib.addPack(l, createPack({ label: 'A', answers: ['一', ' 二 '], questions: [{ segmentA: 'x', segmentB: '', segmentC: '' }] }));
  const b = lib.addPack(l, createPack({ label: 'B' }), { importedStyle: 'raw', origin: createOrigin(OriginType.WORKSHOP, '「W」', { ref: '9' }) });
  setOrigin(b, { type: OriginType.WORKSHOP, detail: '改過' });
  b.pack.extra = { keep: true };
  const text = lib.serializeLibrary({ ...l, activeId: null });
  const again = lib.serializeLibrary({ ...lib.parseLibrary(text).library, activeId: null });
  assert.equal(again, text);
});
