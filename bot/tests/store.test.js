import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/db.js';
import { PackStore, ImportMode, ItemKind, UserError, DEFAULT_SINGLE_PACK_LABEL } from '../src/store.js';
import { createPack, createQuestion, parsePack, parseQuestionText } from '../../js/cardpack.js';

const G = '1001';
const alice = { id: '1', name: 'Alice' };

function makeStore() {
  const store = new PackStore(openDatabase(':memory:'));
  const events = [];
  store.on((e) => events.push(e));
  return { store, events };
}

function multi(store) {
  store.updateGuildSettings(G, { multiPack: true });
}

test('單一卡包模式：第一次新增時自動建立卡包，不能建立第二個', () => {
  const { store, events } = makeStore();
  assert.throws(() => store.resolvePack(G), UserError);
  const pack = store.resolvePack(G, null, { createIfMissing: true, actor: alice });
  assert.equal(pack.label, DEFAULT_SINGLE_PACK_LABEL);
  assert.equal(store.getGuildSettings(G).defaultPackId, pack.id);
  assert.throws(() => store.createPack(G, '第二個'), /單一卡包/);
  assert.equal(store.resolvePack(G).id, pack.id);
  assert.equal(events.at(-1).summary, `建立卡包「${DEFAULT_SINGLE_PACK_LABEL}」`);
});

test('多卡包模式：依名稱或 ID 選擇卡包，未指定時用預設或唯一的卡包', () => {
  const { store } = makeStore();
  multi(store);
  const a = store.createPack(G, '動物');
  assert.equal(store.resolvePack(G).id, a.id, '只有一個卡包時直接使用');
  const b = store.createPack(G, '食物');
  assert.throws(() => store.resolvePack(G), /指定卡包/);
  assert.equal(store.resolvePack(G, '食物').id, b.id);
  assert.equal(store.resolvePack(G, String(b.id)).id, b.id);
  assert.throws(() => store.resolvePack(G, '不存在'), /找不到/);
  store.updateGuildSettings(G, { defaultPackId: a.id });
  assert.equal(store.resolvePack(G).id, a.id);
  assert.throws(() => store.createPack(G, ' 動物 '), /已經有/);
  assert.throws(() => store.createPack(G, '   '), /不能是空的/);
  assert.throws(() => store.updateGuildSettings(G, { multiPack: false }), /合併/);
  store.deletePack(G, b.id);
  store.updateGuildSettings(G, { multiPack: false });
  assert.equal(store.getGuildSettings(G).defaultPackId, a.id);
});

test('不同伺服器的卡包互相隔離', () => {
  const { store } = makeStore();
  const p = store.resolvePack(G, null, { createIfMissing: true });
  assert.equal(store.getPack('2002', p.id), null);
  assert.throws(() => store.addItems('2002', p.id, ItemKind.ANSWER, ['x']), /找不到/);
});

test('新增、修改、刪除項目：編號固定、略過重複與不合規則的項目', () => {
  const { store, events } = makeStore();
  const p = store.resolvePack(G, null, { createIfMissing: true });
  const r = store.addItems(G, p.id, ItemKind.ANSWER, ['貓', ' 狗 ', '貓', '   ', '魚'], alice);
  assert.deepEqual(r.added.map((a) => [a.no, a.text]), [[1, '貓'], [2, '狗'], [3, '魚']]);
  assert.deepEqual(r.duplicates, [{ text: '貓', no: 1 }]);
  assert.equal(r.invalid.length, 1);

  const dup = store.addItems(G, p.id, ItemKind.ANSWER, ['狗']);
  assert.deepEqual(dup.duplicates, [{ text: '狗', no: 2 }]);
  assert.equal(dup.added.length, 0);

  store.removeItems(G, p.id, ItemKind.ANSWER, [2, 99], alice);
  const added = store.addItems(G, p.id, ItemKind.ANSWER, ['鳥']).added;
  assert.equal(added[0].no, 4, '刪除後編號不重複使用');

  assert.throws(() => store.editItem(G, p.id, ItemKind.ANSWER, 3, '貓'), /與現有的 A1 重複/);
  const edit = store.editItem(G, p.id, ItemKind.ANSWER, 3, '金魚', alice);
  assert.equal(edit.after.text, '金魚');
  assert.throws(() => store.editItem(G, p.id, ItemKind.ANSWER, 2, '狗'), /找不到 A2/);

  const q = store.addItems(G, p.id, ItemKind.QUESTION, [
    parseQuestionText('今天的___要感謝___。'),
    parseQuestionText('___是誰的錯？'),
  ]);
  assert.deepEqual(q.added.map((a) => a.text), ['今天的＿＿要感謝＿＿。', '＿＿是誰的錯？']);
  store.editItem(G, p.id, ItemKind.QUESTION, 2, parseQuestionText('___是我的錯！'));

  const pack = store.loadPack(p.id);
  assert.deepEqual(pack.answers, ['貓', '金魚', '鳥']);
  assert.deepEqual(pack.questions[1], createQuestion('', '是我的錯！', ''));
  assert.equal(store.listItems(p.id, ItemKind.ANSWER, { query: '魚' }).total, 1);
  assert.equal(store.history(G).length, events.length);
  assert.match(store.history(G)[0].detail, /Q2/);
});

test('匯入：新卡包、加入（剔除重複）、取代；匯出保留圖片與未知欄位', () => {
  const { store } = makeStore();
  multi(store);
  const src = createPack({ label: '匯入', createdAt: 123 });
  src.answers = ['A', 'B'];
  src.questions = [createQuestion('x', 'y', 'z')];
  src.imageAnswers = [{ img: 1 }];
  src.extraField = 'keep';
  const { pack } = parsePack(JSON.stringify(src));

  const created = store.importPacks(G, [pack], { mode: ImportMode.NEW }).created[0];
  assert.equal(created.label, '匯入');
  const again = store.importPacks(G, [pack], { mode: ImportMode.NEW }).created[0];
  assert.equal(again.label, '匯入（2）', '名稱重複時自動加上編號');

  const { json } = store.exportPack(G, created.id, 'raw');
  assert.deepEqual(JSON.parse(json), JSON.parse(JSON.stringify({ ...src })));

  const more = { ...pack, answers: ['B', 'C'], questions: [] };
  const appended = store.importPacks(G, [more], { mode: ImportMode.APPEND, target: '匯入' });
  assert.deepEqual(appended.stats, { answers: 1, questions: 0, skippedAnswers: 1, skippedQuestions: 0 });

  const replaced = store.importPacks(G, [{ ...pack, answers: ['Z'] }], { mode: ImportMode.REPLACE, target: '匯入' });
  assert.equal(replaced.pack.label, '匯入', '取代時保留卡包名稱');
  assert.deepEqual(store.loadPack(created.id).answers, ['Z']);
  assert.equal(store.listItems(created.id, ItemKind.ANSWER).items[0].no, 1);
});

test('單一卡包模式不能匯入成新卡包（已有卡包時）', () => {
  const { store } = makeStore();
  const p = createPack({ label: 'X' });
  store.importPacks(G, [p], { mode: ImportMode.NEW });
  assert.throws(() => store.importPacks(G, [p], { mode: ImportMode.NEW }), /單一卡包/);
  store.importPacks(G, [{ ...p, answers: ['a'] }], { mode: ImportMode.APPEND });
  assert.deepEqual(store.loadPack(store.resolvePack(G).id).answers, ['a']);
});

test('合併卡包並刪除來源', () => {
  const { store, events } = makeStore();
  multi(store);
  const a = store.createPack(G, 'A');
  const b = store.createPack(G, 'B');
  store.addItems(G, a.id, ItemKind.ANSWER, ['1', '2']);
  store.addItems(G, b.id, ItemKind.ANSWER, ['2', '3']);
  const r = store.mergePacks(G, b.id, a.id, { deleteSource: true });
  assert.equal(r.stats.answers, 1);
  assert.deepEqual(store.loadPack(a.id).answers, ['1', '2', '3']);
  assert.equal(store.getPack(G, b.id), null);
  assert.equal(events.at(-1).deleted, true);
});

test('失敗的操作不會留下部分修改', () => {
  const { store, events } = makeStore();
  multi(store);
  const a = store.createPack(G, 'A');
  const before = events.length;
  assert.throws(() => store.renamePack(G, a.id, ''));
  assert.throws(() => store.mergePacks(G, a.id, a.id));
  assert.equal(events.length, before);
});
