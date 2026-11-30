import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { openDatabase } from '../src/db.js';
import { PackStore, ItemKind } from '../src/store.js';
import { JsonMirror } from '../src/mirror.js';
import { GitSync, redact } from '../src/git.js';
import { restoreFromBackup } from '../src/restore.js';
import { parsePack, serializePack } from '../../js/cardpack.js';

const G = '1001';
const silent = { error() {}, log() {}, warn() {} };

function tmpDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'disasterpr-bot-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function setup(dir) {
  const store = new PackStore(openDatabase(':memory:'));
  const mirror = new JsonMirror({ dir });
  store.on((e) => mirror.apply(store, e));
  return { store, mirror };
}

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

test('每次修改都寫出遊戲格式的 JSON 檔，刪除時移除', (t) => {
  const dir = tmpDir(t);
  const { store, mirror } = setup(dir);
  store.updateGuildSettings(G, { multiPack: true });
  const a = store.createPack(G, '動物');
  store.addItems(G, a.id, ItemKind.ANSWER, ['貓']);
  const file = mirror.packFile(G, a.id);
  const text = fs.readFileSync(file, 'utf8');
  assert.match(text, /\\u8c93/, '預設為新版 \\uXXXX 格式');
  assert.equal(text, serializePack(store.loadPack(a.id)));
  assert.deepEqual(parsePack(text).pack.answers, ['貓']);

  const guild = JSON.parse(fs.readFileSync(path.join(dir, 'guilds', G, 'guild.json'), 'utf8'));
  assert.equal(guild.settings.multiPack, true);
  assert.deepEqual(guild.packs.map((p) => p.label), ['動物']);

  store.deletePack(G, a.id);
  assert.equal(fs.existsSync(file), false);
});

test('syncAll 移除多餘檔案；從備份還原資料庫', (t) => {
  const dir = tmpDir(t);
  const { store, mirror } = setup(dir);
  store.updateGuildSettings(G, { multiPack: true });
  const a = store.createPack(G, 'A');
  const b = store.createPack(G, 'B');
  store.addItems(G, a.id, ItemKind.ANSWER, ['1', '2']);
  store.removeItems(G, a.id, ItemKind.ANSWER, [1]);
  store.updateGuildSettings(G, { defaultPackId: b.id, editorRoleId: '77' });
  fs.writeFileSync(path.join(dir, 'guilds', G, 'packs', '999.json'), '{}');
  fs.mkdirSync(path.join(dir, 'guilds', '42'), { recursive: true });
  const stats = mirror.syncAll(store);
  assert.equal(stats.removed, 2);

  const fresh = new PackStore(openDatabase(':memory:'));
  const result = restoreFromBackup(fresh, mirror);
  assert.deepEqual(result, { guilds: 1, packs: 2, errors: [] });
  assert.deepEqual(fresh.listPacks(G).map((p) => [p.id, p.label]), [[a.id, 'A'], [b.id, 'B']]);
  assert.deepEqual(fresh.loadPack(a.id).answers, ['2']);
  const settings = fresh.getGuildSettings(G);
  assert.equal(settings.defaultPackId, b.id);
  assert.equal(settings.editorRoleId, '77');
  assert.equal(settings.multiPack, true);
});

test('Git：提交、推送；新主機從遠端取回備份', async (t) => {
  const root = tmpDir(t);
  const remote = path.join(root, 'remote.git');
  git(root, 'init', '--bare', '--quiet', remote);
  const opts = { remote, branch: 'main', authorName: 'Bot', authorEmail: 'bot@test', commitDelayMs: 10, logger: silent };

  const dirA = path.join(root, 'a');
  const syncA = new GitSync({ dir: dirA, ...opts });
  assert.deepEqual(await syncA.init(), { restoredFromRemote: false });
  const { store } = setup(dirA);
  store.on((e) => syncA.schedule(e.summary));
  const p = store.resolvePack(G, null, { createIfMissing: true });
  store.addItems(G, p.id, ItemKind.ANSWER, ['貓']);
  assert.deepEqual(await syncA.flush(), { committed: true, pushed: true });
  assert.deepEqual(await syncA.flush(), { committed: false, pushed: false });
  const log = git(remote, 'log', '--format=%s%n%b', 'main');
  assert.match(log, /更新卡包（2 項變更）/);
  assert.match(log, /新增 1 個答案/);

  // 新主機：空目錄，從遠端取回
  const dirB = path.join(root, 'b');
  const syncB = new GitSync({ dir: dirB, ...opts });
  assert.deepEqual(await syncB.init(), { restoredFromRemote: true });
  const fresh = new PackStore(openDatabase(':memory:'));
  restoreFromBackup(fresh, new JsonMirror({ dir: dirB }));
  assert.deepEqual(fresh.loadPack(p.id).answers, ['貓']);

  // 遠端被其他人修改：推送時保留本機內容
  const other = path.join(root, 'other');
  git(root, 'clone', '--quiet', '--branch', 'main', remote, other);
  fs.writeFileSync(path.join(other, 'README.md'), '被改掉了');
  git(other, '-c', 'user.name=x', '-c', 'user.email=x@x', 'commit', '--quiet', '-am', 'edit');
  git(other, 'push', '--quiet', 'origin', 'HEAD:main');
  store.addItems(G, p.id, ItemKind.ANSWER, ['狗']);
  assert.deepEqual(await syncA.flush(), { committed: true, pushed: true });
  assert.notEqual(git(remote, 'show', 'main:README.md'), '被改掉了');
  assert.match(git(remote, 'log', '--format=%s', 'main'), /edit/, '遠端的提交保留在歷史中');
});

test('錯誤訊息不會洩漏網址中的 token', () => {
  assert.equal(redact('fatal: https://user:ghp_secret@github.com/x.git'), 'fatal: https://***@github.com/x.git');
});
