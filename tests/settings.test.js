import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as st from '../js/settings.js';
import * as lib from '../js/library.js';
import { createPack } from '../js/cardpack.js';

const page = (label, answers = [], questions = []) => ({ label, answers, questions });
const q = (a, b, c = '') => ({ segmentA: a, segmentB: b, segmentC: c });

/** 產生測試用設定檔（數字格式刻意包含 0.0 以確認原樣保留） */
function makeSettings({ pages, selected = [0], extra = '' } = {}) {
  const shelf = JSON.stringify({ pages });
  const image = JSON.stringify({ pages: [page(''), page('')] });
  return `{"schemaVersion":2,"playerName":"測試玩家","volume":0.0,"ratio":0.699999988079071,` +
    `"deckShelfData":${JSON.stringify(shelf)},"imageDeckShelfData":${JSON.stringify(image)},` +
    `"selectedCustomDeckIndices":${JSON.stringify(selected)}${extra},"last":true}`;
}

const PAGES = [
  page('甲', ['一', '二'], [q('今天的', '要感謝', '。')]),
  page('乙', ['三'], []),
  page(''),
];

test('解析設定檔', () => {
  const doc = st.parseSettings(makeSettings({ pages: PAGES, selected: [0, 5, 'x'] }));
  assert.equal(doc.pages.length, 3);
  assert.deepEqual(doc.selected, [0], '無效的索引會被忽略');
  assert.equal(doc.inputStyle, 'raw');
  assert.equal(doc.imagePageCount, 2);
  assert.equal(doc.imageContentCount, 0);
  assert.ok(st.isEmptyPage(doc.pages[2]));
});

test('拒絕不是設定檔的內容', () => {
  assert.throws(() => st.parseSettings('{"answers":[]}'), /設定檔/);
  assert.throws(() => st.parseSettings('{"deckShelfData":"oops"}'), /損毀/);
  assert.throws(() => st.parseSettings('{"deckShelfData":"{\\"pages\\":[{\\"answers\\":[1]}]}"}'), /answers/);
  assert.throws(() => st.parseSettings('{'), /JSON/);
});

test('未修改時輸出與原檔完全相同，新舊格式可互轉', () => {
  const text = makeSettings({ pages: PAGES });
  const doc = st.parseSettings(text);
  assert.equal(st.buildSettings(doc), text);

  const escaped = st.buildSettings(doc, { style: 'escaped' });
  assert.ok(!/[^\x00-\x7f]/.test(escaped));
  assert.deepEqual(JSON.parse(escaped), JSON.parse(text));
  const doc2 = st.parseSettings(escaped);
  assert.equal(doc2.inputStyle, 'escaped');
  assert.equal(st.buildSettings(doc2), escaped, '預設沿用原格式');
  assert.equal(st.buildSettings(doc2, { style: 'raw' }), text);
});

test('只替換卡包欄位，其他設定逐字元保留', () => {
  const text = makeSettings({ pages: PAGES });
  const doc = st.parseSettings(text);
  const pages = [...doc.pages];
  pages[2] = page('丙', ['四'], [q('a', 'b')]);
  const out = st.buildSettings(doc, { pages, selected: [2, 0, 0] });
  assert.ok(out.includes('"volume":0.0,"ratio":0.699999988079071'));
  const data = JSON.parse(out);
  assert.deepEqual(data.selectedCustomDeckIndices, [0, 2]);
  assert.equal(JSON.parse(data.deckShelfData).pages[2].label, '丙');
  assert.equal(data.imageDeckShelfData, JSON.parse(text).imageDeckShelfData);
  assert.throws(() => st.buildSettings(doc, { pages: [] }), /數量/);
});

test('缺少啟用清單時會補上', () => {
  const text = makeSettings({ pages: PAGES }).replace('"selectedCustomDeckIndices":[0],', '');
  const doc = st.parseSettings(text);
  assert.deepEqual(doc.selected, []);
  const out = st.buildSettings(doc, { selected: [1] });
  assert.deepEqual(JSON.parse(out).selectedCustomDeckIndices, [1]);
});

test('unescapeNonAscii 只還原非 ASCII 字元', () => {
  assert.equal(st.unescapeNonAscii('"\\u6e2c\\u0022\\\\u6e2c"'), '"測\\u0022\\\\u6e2c"');
});

test('卡包欄位與卡包互轉', () => {
  const pack = st.pageToPack(PAGES[0], { createdAt: 1 });
  assert.equal(pack.mode, 'general');
  assert.deepEqual(st.packToPage(pack), PAGES[0]);
  assert.equal(st.pageContentKey({ label: 'x', answers: [], questions: [{ segmentA: 'a', segmentB: 'b' }] }),
    st.pageContentKey(page('x', [], [q('a', 'b')])));
});

test('連結卡包庫並依對應產生欄位', () => {
  const library = lib.createLibrary();
  const existing = lib.addPack(library, st.pageToPack(PAGES[1]));
  const doc = st.parseSettings(makeSettings({ pages: PAGES, selected: [0, 2] }));

  const { slots, added, reused } = st.linkSettingsToLibrary(library, doc);
  assert.equal(added, 1);
  assert.equal(reused, 1);
  assert.equal(slots[1].entryId, existing.id, '相同內容的卡包會沿用');
  assert.equal(slots[2].entryId, null);
  assert.deepEqual(slots.map((s) => s.enabled), [true, false, true]);
  assert.equal(library.activeId, existing.id, '不會切換目前卡包');

  // 修改卡包、刪除卡包、指定新卡包
  lib.getEntry(library, slots[0].entryId).pack.answers.push('新');
  lib.removeEntry(library, existing.id);
  const extra = lib.addPack(library, createPack({ label: '新卡包' }));
  extra.pack.answers.push('x');
  slots[2] = { entryId: extra.id, enabled: true };

  const r = st.resolveSlots(library, doc, slots);
  assert.deepEqual(r.pages[0].answers, ['一', '二', '新']);
  assert.deepEqual(r.pages[1], PAGES[1], '已刪除的卡包保留原內容');
  assert.deepEqual(r.missing, [1]);
  assert.equal(r.pages[2].label, '新卡包');
  assert.deepEqual(r.selected, [0, 2]);

  slots[2] = { entryId: null, enabled: true };
  const r2 = st.resolveSlots(library, doc, slots);
  assert.deepEqual(r2.emptyEnabled, [2]);
  assert.deepEqual(r2.selected, [0]);
});

test('將多個卡包放入設定檔欄位', () => {
  const slots = [
    { entryId: 'x', enabled: true },
    { entryId: null, enabled: true },
    { entryId: 'gone', enabled: false },
    { entryId: null, enabled: false },
  ];
  const r = st.assignPacksToSlots(slots, ['a', 'b', 'a']);
  assert.deepEqual(r.slots, [
    { entryId: 'a', enabled: true },
    { entryId: 'b', enabled: true },
    { entryId: null, enabled: false },
    { entryId: null, enabled: false },
  ]);
  assert.deepEqual(r.placed, [{ entryId: 'a', index: 0 }, { entryId: 'b', index: 1 }]);
  assert.equal(slots[0].entryId, 'x', '不修改傳入的欄位');

  const f = st.assignPacksToSlots(slots, ['x', 'a', 'b', 'c'], { mode: 'fill', enable: false });
  assert.deepEqual(f.slots.map((s) => s.entryId), ['x', 'a', 'gone', 'b']);
  assert.equal(f.slots[1].enabled, false);
  assert.deepEqual(f.skipped, ['x']);
  assert.deepEqual(f.overflow, ['c']);

  const o = st.assignPacksToSlots(slots.slice(0, 1), ['a', 'b']);
  assert.deepEqual(o.overflow, ['b']);
  assert.throws(() => st.assignPacksToSlots(slots, ['a'], { mode: 'nope' }), /放入方式/);
});
