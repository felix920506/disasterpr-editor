import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as h from '../js/history.js';

test('記錄、復原、重做', () => {
  const hist = h.createHistory('s0', { activeId: 'a', now: 0 });
  assert.equal(h.canUndo(hist), false);
  h.recordState(hist, 's1', { label: '一', afterId: 'a', now: 10 });
  h.recordState(hist, 's2', { label: '二', afterId: 'b', now: 20 });
  assert.equal(hist.states.length, 3);

  let r = h.undo(hist);
  assert.equal(r.state.snapshot, 's1');
  assert.deepEqual(r.activeIds, ['a', 'a'], '復原時優先切換到變更前的卡包');
  assert.equal(h.canRedo(hist), true);

  r = h.redo(hist);
  assert.equal(r.state.snapshot, 's2');
  assert.deepEqual(r.activeIds, ['b']);
  assert.equal(h.redo(hist), null);
});

test('快照相同時不記錄', () => {
  const hist = h.createHistory('s0');
  assert.equal(h.recordState(hist, 's0'), null);
  assert.equal(hist.states.length, 1);
});

test('復原後做新變更會捨棄可重做的記錄', () => {
  const hist = h.createHistory('s0');
  h.recordState(hist, 's1');
  h.recordState(hist, 's2');
  h.undo(hist);
  h.undo(hist);
  h.recordState(hist, 'x');
  assert.deepEqual(hist.states.map((s) => s.snapshot), ['s0', 'x']);
  assert.equal(h.canRedo(hist), false);
});

test('同一欄位的連續輸入合併為一筆', () => {
  const hist = h.createHistory('', { now: 0 });
  h.recordState(hist, 'a', { key: 'f', now: 100 });
  h.recordState(hist, 'ab', { key: 'f', now: 1500 });
  h.recordState(hist, 'abc', { key: 'f', now: 3000 });
  assert.equal(hist.states.length, 2, '間隔在時限內持續合併');
  h.recordState(hist, 'abcd', { key: 'f', now: 6000 });
  assert.equal(hist.states.length, 3, '停頓太久則新增一筆');
  h.recordState(hist, 'abcde', { key: 'g', now: 6100 });
  assert.equal(hist.states.length, 4, '不同欄位不合併');

  h.undo(hist);
  h.redo(hist);
  h.recordState(hist, 'abcdef', { key: 'g', now: 6200 });
  assert.equal(hist.states.length, 5, '復原或重做後不再合併');
});

test('記錄變更前後的卡包', () => {
  const hist = h.createHistory('s0', { activeId: 'a' });
  h.setCurrentActive(hist, 'b');
  const s = h.recordState(hist, 's1', { afterId: 'c' });
  assert.equal(s.beforeId, 'b');
  assert.equal(s.afterId, 'c');
});

test('跳到指定記錄', () => {
  const hist = h.createHistory('s0', { activeId: 'a' });
  h.recordState(hist, 's1', { afterId: 'b' });
  h.setCurrentActive(hist, 'c');
  h.recordState(hist, 's2', { afterId: 'd' });
  let r = h.goTo(hist, 0);
  assert.equal(r.state.snapshot, 's0');
  assert.deepEqual(r.activeIds, ['a', 'a']);
  r = h.goTo(hist, 2);
  assert.equal(r.state.snapshot, 's2');
  assert.deepEqual(r.activeIds, ['d']);
  assert.equal(h.goTo(hist, 2), null);
  assert.equal(h.goTo(hist, 5), null);
});

test('超過筆數或字元數上限時移除最舊的記錄', () => {
  const hist = h.createHistory('0', { limit: 3 });
  for (let i = 1; i <= 5; i++) h.recordState(hist, String(i));
  assert.deepEqual(hist.states.map((s) => s.snapshot), ['3', '4', '5']);
  assert.equal(hist.index, 2);

  const big = h.createHistory('xx', { maxChars: 5 });
  h.recordState(big, 'yy');
  h.recordState(big, 'zz');
  assert.deepEqual(big.states.map((s) => s.snapshot), ['yy', 'zz']);
  h.recordState(big, 'a'.repeat(10));
  assert.equal(big.states.length, 1, '至少保留目前這筆');
});
