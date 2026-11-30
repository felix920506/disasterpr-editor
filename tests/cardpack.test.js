import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as cp from '../js/cardpack.js';

const RAW =
  '{"mode":"general","label":"測試","createdAt":1700000000,"answers":["答案","ABC"],"questions":[{"segmentA":"今天的","segmentB":"要感謝","segmentC":"。"},{"segmentA":"","segmentB":"是誰的錯？","segmentC":""}],"imageAnswers":[],"imageQuestions":[]}';
const ESCAPED =
  '{"mode":"general","label":"\\u6e2c\\u8a66","createdAt":1700000000,"answers":["\\u7b54\\u6848","ABC"],"questions":[{"segmentA":"\\u4eca\\u5929\\u7684","segmentB":"\\u8981\\u611f\\u8b1d","segmentC":"\\u3002"},{"segmentA":"","segmentB":"\\u662f\\u8ab0\\u7684\\u932f\\uff1f","segmentC":""}],"imageAnswers":[],"imageQuestions":[]}';

test('解析新版（\\uXXXX）與舊版（原始字元）得到相同卡包', () => {
  const a = cp.parsePack(ESCAPED);
  const b = cp.parsePack(RAW);
  assert.equal(a.inputStyle, 'escaped');
  assert.equal(b.inputStyle, 'raw');
  assert.deepEqual(a.pack, b.pack);
  assert.equal(a.pack.label, '測試');
  assert.deepEqual(a.pack.questions[1], { segmentA: '', segmentB: '是誰的錯？', segmentC: '' });
});

test('輸出預設為新版樣式，且可逐字元還原', () => {
  const { pack } = cp.parsePack(RAW);
  assert.equal(cp.serializePack(pack), ESCAPED);
  assert.equal(cp.serializePack(pack, { style: 'raw' }), RAW);
});

test('接受 BOM 與前後空白', () => {
  assert.equal(cp.parsePack('﻿  ' + RAW + '\n').pack.label, '測試');
});

test('缺少 segmentC 時視為空字串', () => {
  const { pack } = cp.parsePack('{"label":"x","answers":[],"questions":[{"segmentA":"a","segmentB":"b"}]}');
  assert.equal(pack.questions[0].segmentC, '');
  assert.equal(pack.mode, 'general');
});

test('保留未知欄位與圖片內容', () => {
  const src = '{"mode":"general","label":"x","createdAt":1,"answers":[],"questions":[],"imageAnswers":[{"id":1}],"imageQuestions":[],"extra":true}';
  const { pack, notices } = cp.parsePack(src);
  assert.equal(notices.length, 2);
  assert.equal(cp.serializePack(pack), src);
});

test('拒絕錯誤格式', () => {
  assert.throws(() => cp.parsePack(''), cp.CardPackError);
  assert.throws(() => cp.parsePack('{'), /JSON/);
  assert.throws(() => cp.parsePack('[]'), /陣列/);
  assert.throws(() => cp.parsePack('{"foo":1}'), /answers/);
  assert.throws(() => cp.parsePack('{"deckShelfData":"{}"}'), /設定檔/);
  assert.throws(() => cp.parsePack('{"answers":[1]}'), /第 1 個答案/);
  assert.throws(() => cp.parsePack('{"questions":[{"segmentA":"a"}]}'), /segmentB/);
});

test('驗證：答案與題目不能只有空格', () => {
  assert.deepEqual(cp.validateAnswer('ok'), []);
  assert.equal(cp.validateAnswer('').length, 1);
  assert.equal(cp.validateAnswer('   ').length, 1);
  assert.equal(cp.validateAnswer('　').length, 1);
  assert.deepEqual(cp.validateQuestion(cp.createQuestion('', '是誰的錯？')), []);
  assert.equal(cp.validateQuestion(cp.createQuestion(' ', 'b'))[0].field, 'segmentA');
  assert.equal(cp.validateQuestion(cp.createQuestion('', '', '')).length, 1);
});

test('驗證整個卡包：名稱、重複', () => {
  const pack = cp.createPack();
  pack.answers.push('蘋果', '香蕉', ' 蘋果');
  const issues = cp.validatePack(pack);
  assert.ok(issues.some((i) => i.field === 'label' && i.severity === 'error'));
  assert.ok(issues.some((i) => i.kind === 'answer' && i.index === 2 && i.severity === 'warning'));
});

test('文字題目解析', () => {
  assert.deepEqual(cp.parseQuestionText('今天的___要感謝___。'), { segmentA: '今天的', segmentB: '要感謝', segmentC: '。' });
  assert.deepEqual(cp.parseQuestionText('＿＿＿是誰的錯？'), { segmentA: '', segmentB: '是誰的錯？', segmentC: '' });
  assert.throws(() => cp.parseQuestionText('沒有空格'));
  assert.throws(() => cp.parseQuestionText('a___b___c___d'));
  assert.throws(() => cp.parseQuestionText('關於___和___'), /第二個填答處後面必須有文字/);
  assert.equal(cp.questionBlankCount({ segmentA: '', segmentB: 'x', segmentC: '' }), 1);
  assert.equal(cp.questionBlankCount({ segmentA: '', segmentB: 'x', segmentC: '。' }), 2);
  assert.equal(cp.questionToText(cp.parseQuestionText('___是誰的錯？'), '_'), '_是誰的錯？');
  const r = cp.parseQuestionLines('a___b\n\n壞掉\n___x___y');
  assert.equal(r.questions.length, 2);
  assert.equal(r.errors[0].line, 3);
  assert.equal(cp.questionToText(r.questions[1], '_'), '_x_y');
});

test('跳脫輸出：emoji 以代理對表示', () => {
  assert.equal(cp.escapeNonAscii('"😀"'), '"\\ud83d\\ude00"');
  assert.equal(JSON.parse(cp.escapeNonAscii(JSON.stringify('😀a'))), '😀a');
});

test('合併卡包並剔除重複項目', () => {
  const a = cp.createPack({ label: '甲' });
  a.answers.push('一', '二', '一');
  a.questions.push(cp.createQuestion('a', 'b'), cp.createQuestion('x', 'y', 'z'));
  a.imageAnswers.push({ id: 1 });
  const b = cp.createPack({ label: '乙' });
  b.answers.push(' 二 ', '三');
  b.questions.push(cp.createQuestion('a ', 'b'), cp.createQuestion('c', 'd'));
  b.imageAnswers.push({ id: 1 }, { id: 2 });
  const before = JSON.stringify([a, b]);

  const { pack, stats } = cp.mergePacks([a, b]);
  assert.equal(pack.label, '甲＋乙');
  assert.deepEqual(pack.answers, ['一', '二', '三']);
  assert.deepEqual(pack.questions.map((q) => q.segmentA), ['a', 'x', 'c']);
  assert.deepEqual(pack.imageAnswers, [{ id: 1 }, { id: 2 }]);
  assert.deepEqual(stats, { answers: 3, questions: 3, duplicateAnswers: 2, duplicateQuestions: 1, duplicateImages: 1 });
  assert.equal(JSON.stringify([a, b]), before, '來源卡包不應被修改');
  pack.questions[0].segmentA = 'changed';
  assert.equal(a.questions[0].segmentA, 'a', '題目應為複本');
  assert.equal(cp.mergePacks([a, b], { label: '自訂' }).pack.label, '自訂');
  assert.throws(() => cp.mergePacks([]), cp.CardPackError);
});

test('將項目加入卡包時略過已存在的項目', () => {
  const t = cp.createPack();
  t.answers.push('一');
  t.questions.push(cp.createQuestion('a', 'b'));
  const r = cp.addItemsToPack(t, {
    answers: ['一 ', '二', '二'],
    questions: [cp.createQuestion('a', 'b', ''), cp.createQuestion('c', 'd')],
  });
  assert.deepEqual(r, { answers: 1, questions: 1, skippedAnswers: 2, skippedQuestions: 1 });
  assert.deepEqual(t.answers, ['一', '二']);
  const r2 = cp.addItemsToPack(t, { answers: ['一'] }, { skipDuplicates: false });
  assert.equal(r2.answers, 1);
  assert.equal(t.answers.length, 3);
});
