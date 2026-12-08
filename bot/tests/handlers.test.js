import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MessageFlags, PermissionFlagsBits } from 'discord.js';
import { openDatabase } from '../src/db.js';
import { PackStore } from '../src/store.js';
import { JsonMirror } from '../src/mirror.js';
import { createInteractionHandler, PAGE_SIZE } from '../src/handlers.js';
import { MESSAGE_ANSWER_COMMAND, commandData } from '../src/commands.js';
import { createPack, createQuestion, serializePack } from '../../js/cardpack.js';

const G = '1001';
const ADMIN = { id: '1', name: '管理員', perms: [PermissionFlagsBits.ManageGuild] };
const BOB = { id: '2', name: 'Bob' };
const silent = { error: (e) => { throw e; }, log() {}, warn() {} };

function setup(t, { fetch, commandIds } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'disasterpr-handler-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new PackStore(openDatabase(':memory:'));
  const mirror = new JsonMirror({ dir });
  store.on((e) => mirror.apply(store, e));
  const handle = createInteractionHandler({ store, mirror, logger: silent, fetch, commandIds });
  return { store, mirror, handle };
}

/** 建立假的 Discord 互動物件，只實作機器人用到的部分 */
function fake(type, { user = BOB, roles = [], options = {}, command, sub, focused, customId, fields, message, values } = {}) {
  const out = { replies: [], followUps: [], edits: [], updates: [], modal: null, choices: null };
  const get = (name) => options[name] ?? null;
  const i = {
    type,
    guildId: G,
    user: { id: user.id, username: user.name },
    member: { displayName: user.name, roles },
    memberPermissions: { has: (flag) => (user.perms ?? []).includes(flag) },
    commandName: command,
    customId,
    deferred: false,
    replied: false,
    out,
    inGuild: () => true,
    isAutocomplete: () => type === 'autocomplete',
    isChatInputCommand: () => type === 'command',
    isButton: () => type === 'button',
    isModalSubmit: () => type === 'modal',
    isMessageContextMenuCommand: () => type === 'message-command',
    isStringSelectMenu: () => type === 'select',
    targetMessage: message,
    values,
    isRepliable: () => type !== 'autocomplete',
    options: {
      getSubcommand: () => sub,
      getString: get,
      getBoolean: get,
      getInteger: get,
      getAttachment: get,
      getRole: get,
      getFocused: () => focused,
    },
    fields: { getTextInputValue: (name) => fields[name] },
    async reply(p) { i.replied = true; out.replies.push(p); },
    async deferReply(p) { i.deferred = true; out.deferFlags = p?.flags; },
    async editReply(p) { i.replied = true; out.edits.push(p); },
    async followUp(p) { out.followUps.push(p); },
    async update(p) { i.replied = true; out.updates.push(p); },
    async showModal(m) { out.modal = m.toJSON(); },
    async respond(c) { out.choices = c; },
  };
  return i;
}

const text = (p) => (typeof p === 'string' ? p : p.content ?? '');
const isEphemeral = (p) => typeof p === 'object' && p.flags === MessageFlags.Ephemeral;

async function run(handle, type, opts) {
  const i = fake(type, opts);
  await handle(i);
  return i.out;
}

test('指令定義符合 Discord 限制', () => {
  const data = commandData();
  assert.deepEqual(data.map((c) => c.name), ['pack', 'answer', 'question', 'config', 'help', MESSAGE_ANSWER_COMMAND]);
  assert.equal(data.at(-1).type, 3, '訊息右鍵選單指令');
});

test('新增答案（自動建立卡包）、列出、修改、刪除', async (t) => {
  const { store, handle } = setup(t);
  let out = await run(handle, 'command', { command: 'answer', sub: 'add', options: { text: '貓咪 @everyone' } });
  assert.ok(!isEphemeral(out.replies[0]), '修改結果公開顯示');
  assert.match(text(out.replies[0]), /\*\*Bob\*\* 在「伺服器卡包」新增了 1 個答案/);
  assert.match(text(out.replies[0]), /`A1` 貓咪/);
  assert.match(text(out.replies[0]), /multiple: True/, '單筆新增時提示一次新增多個的方式');

  out = await run(handle, 'command', { command: 'answer', sub: 'add', options: { text: ' 貓咪 @everyone ' } });
  assert.ok(isEphemeral(out.replies[0]));
  assert.match(text(out.replies[0]), /已有 `A1`/);

  out = await run(handle, 'command', { command: 'question', sub: 'add', options: { text: '沒有填答處' } });
  assert.match(text(out.replies[0]), /❌ 題目必須包含 1 或 2 個填答處/);

  out = await run(handle, 'command', { command: 'question', sub: 'add', options: { text: '今天的___要感謝___。' } });
  assert.match(text(out.replies[0]), /`Q1` 今天的＿＿要感謝＿＿。/);

  out = await run(handle, 'command', { command: 'answer', sub: 'edit', options: { item: 'A1', text: '狗狗' } });
  assert.match(text(out.replies[0]), /修改後：狗狗/);

  out = await run(handle, 'command', { command: 'answer', sub: 'list' });
  assert.ok(isEphemeral(out.replies[0]));
  assert.match(out.replies[0].embeds[0].toJSON().description, /`A1` 狗狗/);

  out = await run(handle, 'command', { command: 'answer', sub: 'remove', options: { items: 'A1, 5' } });
  assert.match(text(out.replies[0]), /刪除了 1 個答案/);
  assert.match(text(out.replies[0]), /找不到：A5/);

  out = await run(handle, 'command', { command: 'answer', sub: 'remove', options: { items: 'Q1' } });
  assert.match(text(out.replies[0]), /不是答案編號/);

  const p = store.resolvePack(G);
  assert.deepEqual(store.loadPack(p.id).answers, []);
  assert.equal(store.history(G)[0].userName, 'Bob');
});

test('對話框：一次新增多行、帶入目前內容修改', async (t) => {
  const { store, handle } = setup(t);
  let out = await run(handle, 'command', { command: 'question', sub: 'add' });
  assert.equal(out.modal.custom_id, 'md:add:q:0', '還沒有卡包時送出後才建立');

  out = await run(handle, 'modal', {
    customId: 'md:add:q:0',
    fields: { content: '今天的___要感謝___。\n\n___是誰的錯？\n關於___和___' },
  });
  const msg = text(out.replies[0]);
  assert.match(msg, /新增了 2 個題目/);
  assert.match(msg, /第 4 行/);

  const pack = store.resolvePack(G);
  out = await run(handle, 'command', { command: 'answer', sub: 'add', options: { multiple: true } });
  assert.equal(out.modal.custom_id, `md:add:a:${pack.id}`, 'multiple 明確開啟對話框');
  assert.match(out.modal.title, /一次新增多個答案/);
  assert.deepEqual(out.replies, [], '只開啟對話框，不直接新增');

  out = await run(handle, 'command', { command: 'answer', sub: 'add', options: { multiple: true, text: '貓咪' } });
  assert.equal(out.modal.components[0].components[0].value, '貓咪', '同時填 text 時帶入對話框');

  out = await run(handle, 'command', { command: 'question', sub: 'edit', options: { item: 'Q2' } });
  assert.equal(out.modal.custom_id, `md:edit:q:${pack.id}:2`);
  assert.equal(out.modal.components[0].components[0].value, '___是誰的錯？');

  out = await run(handle, 'modal', { customId: `md:edit:q:${pack.id}:2`, fields: { content: '___是我的錯！' } });
  assert.match(text(out.replies[0]), /修改後：＿＿是我的錯！/);
});

test('編輯者身分組與管理權限', async (t) => {
  const { handle } = setup(t);
  let out = await run(handle, 'command', { command: 'config', sub: 'editor-role', options: { role: { id: '55' } } });
  assert.match(text(out.replies[0]), /需要「管理伺服器」權限/);

  out = await run(handle, 'command', { user: ADMIN, command: 'config', sub: 'editor-role', options: { role: { id: '55' } } });
  assert.match(text(out.replies[0]), /<@&55>/);

  out = await run(handle, 'command', { command: 'answer', sub: 'add', options: { text: 'x' } });
  assert.match(text(out.replies[0]), /只有 <@&55> 身分組/);
  out = await run(handle, 'command', { roles: ['55'], command: 'answer', sub: 'add', options: { text: 'x' } });
  assert.match(text(out.replies[0]), /新增了 1 個答案/);

  out = await run(handle, 'command', { command: 'answer', sub: 'list' });
  assert.ok(out.replies[0].embeds, '沒有權限的成員仍可查看');
});

test('多卡包：建立、自動完成、刪除需確認並附上備份', async (t) => {
  const { store, handle } = setup(t);
  await run(handle, 'command', { user: ADMIN, command: 'config', sub: 'multi-pack', options: { enabled: true } });
  await run(handle, 'command', { command: 'pack', sub: 'create', options: { name: '動物' } });
  await run(handle, 'command', { command: 'pack', sub: 'create', options: { name: '食物' } });

  let out = await run(handle, 'command', { command: 'answer', sub: 'add', options: { text: '貓' } });
  assert.match(text(out.replies[0]), /請用 pack 選項指定卡包/);
  const food = store.findPack(G, '食物');
  out = await run(handle, 'command', { command: 'answer', sub: 'add', options: { text: '拉麵', pack: String(food.id) } });
  assert.match(text(out.replies[0]), /在「食物」新增/);

  out = await run(handle, 'autocomplete', { command: 'answer', focused: { name: 'pack', value: '食' } });
  assert.deepEqual(out.choices.map((c) => c.value), [String(food.id)]);
  out = await run(handle, 'autocomplete', {
    command: 'answer', focused: { name: 'items', value: 'A9, 拉' }, options: { pack: '食物' },
  });
  assert.deepEqual(out.choices, [{ name: 'A1 拉麵', value: 'A9, A1' }]);

  out = await run(handle, 'command', { command: 'pack', sub: 'delete', options: { pack: '食物' } });
  assert.ok(isEphemeral(out.replies[0]));
  const confirmId = out.replies[0].components[0].toJSON().components[0].custom_id;

  out = await run(handle, 'button', { user: ADMIN, customId: confirmId });
  assert.match(text(out.replies[0]), /只有執行指令的人可以確認/);
  out = await run(handle, 'button', { customId: confirmId });
  assert.match(text(out.updates[0]), /已刪除/);
  assert.match(text(out.followUps[0]), /刪除了卡包「食物」/);
  const file = out.followUps[0].files[0];
  assert.equal(file.name, '食物.json');
  assert.match(file.attachment.toString(), /\\u62c9\\u9eb5/);
  assert.equal(store.findPack(G, '食物'), null);

  out = await run(handle, 'button', { customId: confirmId });
  assert.match(text(out.updates[0]), /過期/);
});

test('匯入卡包檔案、遊戲設定檔，取代前需確認', async (t) => {
  const src = createPack({ label: '朋友的卡包' });
  src.answers = ['A', 'B'];
  src.questions = [createQuestion('', '是誰？', '')];
  const files = {
    'https://cdn/pack.json': serializePack(src),
    'https://cdn/settings.json': JSON.stringify({
      volume: 1,
      deckShelfData: JSON.stringify({ pages: [
        { label: '欄位一', answers: ['x'], questions: [] },
        { label: '', answers: [], questions: [] },
        { label: '欄位三', answers: ['y'], questions: [] },
      ] }),
    }),
  };
  const fetch = async (url) => ({ ok: true, text: async () => files[url] });
  const { store, handle } = setup(t, { fetch });
  await run(handle, 'command', { user: ADMIN, command: 'config', sub: 'multi-pack', options: { enabled: true } });

  let out = await run(handle, 'command', {
    command: 'pack', sub: 'import', options: { file: { url: 'https://cdn/pack.json', size: 100 } },
  });
  assert.equal(out.deferFlags, MessageFlags.Ephemeral);
  assert.match(text(out.followUps[0]), /匯入了 1 個新卡包：\n• 「朋友的卡包」（2 個答案、1 個題目）/);

  out = await run(handle, 'command', {
    command: 'pack', sub: 'import', options: { file: { url: 'https://cdn/settings.json', size: 100 } },
  });
  assert.match(text(out.followUps[0]), /匯入了 2 個新卡包/);
  assert.deepEqual(store.listPacks(G).map((p) => p.label), ['朋友的卡包', '欄位一', '欄位三']);

  out = await run(handle, 'command', {
    command: 'pack', sub: 'import', options: { text: '{"answers":["C"]}', mode: 'replace', pack: '朋友的卡包' },
  });
  const confirmId = out.edits[0].components[0].toJSON().components[0].custom_id;
  assert.deepEqual(store.loadPack(store.findPack(G, '朋友的卡包').id).answers, ['A', 'B'], '確認前不會修改');
  out = await run(handle, 'button', { customId: confirmId });
  assert.match(text(out.followUps[0]), /取代了「朋友的卡包」/);
  assert.match(out.followUps[0].files[0].attachment.toString(), /"A","B"/);
  assert.deepEqual(store.loadPack(store.findPack(G, '朋友的卡包').id).answers, ['C']);

  out = await run(handle, 'command', { command: 'pack', sub: 'import', options: { text: '不是 JSON' } });
  assert.match(text(out.edits[0]), /❌ 不是有效的 JSON/);
  assert.doesNotMatch(text(out.edits[0]), /file/, '短文字不顯示改用檔案的提示');

  // 長度接近 Discord 上限的無效 JSON，多半是被截斷了
  const truncated = serializePack({ ...src, answers: Array.from({ length: 400 }, (_, n) => `答案${n}`) }).slice(0, 1990);
  out = await run(handle, 'command', { command: 'pack', sub: 'import', options: { text: truncated } });
  assert.match(text(out.edits[0]), /❌ 不是有效的 JSON[\s\S]*`file` 選項上傳/);
});

test('匯出卡包與分頁', async (t) => {
  const { store, handle } = setup(t);
  const answers = Array.from({ length: PAGE_SIZE + 3 }, (_, n) => `答案${n + 1}`);
  await run(handle, 'modal', { customId: 'md:add:a:0', fields: { content: answers.join('\n') } });
  const pack = store.resolvePack(G);

  let out = await run(handle, 'command', { command: 'pack', sub: 'export', options: { style: 'raw' } });
  assert.ok(isEphemeral(out.replies[0]));
  assert.match(text(out.replies[0]), /```json\n\{"mode":"general","label":"伺服器卡包"/);
  assert.equal(out.replies[0].files[0].name, '伺服器卡包.json');

  out = await run(handle, 'command', { command: 'answer', sub: 'list' });
  const row = out.replies[0].components[0].toJSON();
  assert.equal(row.components[0].disabled, true);
  const next = row.components[1].custom_id;
  assert.equal(next, `pg:a:${pack.id}:2:`);
  out = await run(handle, 'button', { customId: next });
  assert.match(out.updates[0].embeds[0].toJSON().footer.text, /第 2\/2 頁/);
  assert.match(out.updates[0].embeds[0].toJSON().description, /`A18` 答案18/);
});

test('訊息右鍵選單：把訊息內容新增為答案', async (t) => {
  const { handle } = setup(t);
  const msg = (content) => ({ content, cleanContent: content.replace('<@42>', '@阿明'), url: 'https://discord.com/channels/1001/9/8' });
  const fromMessage = (content, opts = {}) => run(handle, 'message-command', {
    command: MESSAGE_ANSWER_COMMAND, message: msg(content), ...opts,
  });

  let out = await fromMessage('  <@42> 的\n  滷肉飯  ');
  assert.ok(!isEphemeral(out.replies[0]));
  assert.match(text(out.replies[0]), /在「伺服器卡包」新增了 1 個答案：\n`A1` @阿明 的 滷肉飯/);
  assert.match(text(out.replies[0]), /-# 來自 https:\/\/discord\.com\/channels\/1001\/9\/8/);

  out = await fromMessage('@阿明 的 滷肉飯');
  assert.match(text(out.replies[0]), /已有 `A1`/);

  out = await fromMessage('');
  assert.match(text(out.replies[0]), /沒有文字內容/);

  // 編輯者身分組限制同樣適用
  await run(handle, 'command', { user: ADMIN, command: 'config', sub: 'editor-role', options: { role: { id: '55' } } });
  out = await fromMessage('臭豆腐');
  assert.match(text(out.replies[0]), /只有 <@&55> 身分組/);
});

test('訊息右鍵選單：多卡包且沒有預設卡包時先選擇卡包', async (t) => {
  const { store, handle } = setup(t);
  const fromMessage = (content) => run(handle, 'message-command', {
    command: MESSAGE_ANSWER_COMMAND, message: { content, url: 'https://discord.com/channels/1001/9/8' },
  });
  await run(handle, 'command', { user: ADMIN, command: 'config', sub: 'multi-pack', options: { enabled: true } });
  let out = await fromMessage('珍珠奶茶');
  assert.match(text(out.replies[0]), /還沒有任何卡包/);

  await run(handle, 'command', { command: 'pack', sub: 'create', options: { name: '飲料' } });
  await run(handle, 'command', { command: 'pack', sub: 'create', options: { name: '食物' } });
  out = await fromMessage('珍珠奶茶');
  assert.ok(isEphemeral(out.replies[0]));
  const menu = out.replies[0].components[0].toJSON().components[0];
  assert.deepEqual(menu.options.map((o) => o.label), ['飲料', '食物']);

  const food = store.findPack(G, '食物');
  out = await run(handle, 'select', { user: ADMIN, customId: menu.custom_id, values: [String(food.id)] });
  assert.match(text(out.replies[0]), /只有執行指令的人/);
  out = await run(handle, 'select', { customId: menu.custom_id, values: [String(food.id)] });
  assert.match(text(out.updates[0]), /已選擇「食物」/);
  assert.match(text(out.followUps[0]), /在「食物」新增了 1 個答案：\n`A1` 珍珠奶茶/);
  assert.deepEqual(store.loadPack(food.id).answers, ['珍珠奶茶']);

  out = await run(handle, 'select', { customId: menu.custom_id, values: [String(food.id)] });
  assert.match(text(out.updates[0]), /過期/);

  // 設定預設卡包後直接加入
  await run(handle, 'command', { user: ADMIN, command: 'config', sub: 'default-pack', options: { pack: '食物' } });
  out = await fromMessage('鹽酥雞');
  assert.match(text(out.replies[0]), /在「食物」新增了 1 個答案/);
});

test('/help 顯示說明與目前伺服器狀態', async (t) => {
  const { handle } = setup(t, { commandIds: new Map([['answer', '111']]) });
  let out = await run(handle, 'command', { command: 'help' });
  assert.ok(isEphemeral(out.replies[0]));
  let embed = out.replies[0].embeds[0].toJSON();
  assert.match(embed.description, /單一卡包/);
  assert.match(embed.description, /所有成員都可以修改/);
  const answers = embed.fields.find((f) => f.name === '答案').value;
  assert.match(answers, /<\/answer add:111>/, '已知 ID 的指令可以點擊');
  assert.match(answers, /新增為答案/);
  assert.match(embed.fields.find((f) => f.name === '題目').value, /`\/question add`/);
  assert.ok(!embed.fields.some((f) => f.name === '管理員設定'), '一般成員看不到管理指令');
  for (const f of embed.fields) assert.ok(f.value.length <= 1024, f.name);
  const report = out.replies[0].components[0].toJSON().components[0];
  assert.equal(report.label, '回報問題');
  assert.match(report.url, /github\.com\/felix920506\/disasterpr-editor\/issues/);
  const privacy = out.replies[0].components[0].toJSON().components[1];
  assert.equal(privacy.label, '隱私權政策');
  assert.match(privacy.url, /github\.com\/felix920506\/disasterpr-editor\/blob\/main\/PRIVACY\.md$/);

  await run(handle, 'command', { user: ADMIN, command: 'config', sub: 'multi-pack', options: { enabled: true } });
  await run(handle, 'command', { user: ADMIN, command: 'config', sub: 'editor-role', options: { role: { id: '55' } } });
  out = await run(handle, 'command', { command: 'help' });
  embed = out.replies[0].embeds[0].toJSON();
  assert.match(embed.description, /多個卡包/);
  assert.match(embed.description, /未設定預設卡包/);
  assert.match(embed.description, /只有 <@&55> 身分組的成員可以修改/);

  out = await run(handle, 'command', { user: ADMIN, command: 'help' });
  embed = out.replies[0].embeds[0].toJSON();
  assert.match(embed.description, /你可以修改卡包/);
  assert.ok(embed.fields.some((f) => f.name === '管理員設定'));
});
