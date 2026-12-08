import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  assertSettingsText,
  backupName,
  currentMtime,
  pruneBackups,
  writeSettingsFile,
} from '../desktop/settingsfile.js';

const shelf = JSON.stringify({ pages: [{ label: '甲', answers: ['一'], questions: [] }] });
const SETTINGS = `{"volume":0.0,"deckShelfData":${JSON.stringify(shelf)},"selectedCustomDeckIndices":[0]}`;
const SETTINGS_2 = SETTINGS.replace('0.0', '1.0');

async function tmpDir() {
  return fs.mkdtemp(path.join(os.tmpdir(), 'disasterpr-save-'));
}

test('只接受有效的遊戲設定檔內容', () => {
  assert.doesNotThrow(() => assertSettingsText(SETTINGS));
  assert.throws(() => assertSettingsText(''), /沒有要寫入/);
  assert.throws(() => assertSettingsText('not json'), /不是有效的遊戲設定檔/);
  assert.throws(() => assertSettingsText('{"a":1}'), /不是有效的遊戲設定檔/);
});

test('備份檔名依時間排序', () => {
  const a = backupName('/x/settings.json', new Date(2026, 0, 2, 3, 4, 5, 6));
  assert.equal(a, '20260102-030405-006-settings.json');
  const b = backupName('/x/settings.json', new Date(2026, 10, 2, 3, 4, 5, 6));
  assert.ok(a < b);
});

test('覆寫前先備份，寫入新內容', async () => {
  const dir = await tmpDir();
  const file = path.join(dir, 'game', 'settings.json');
  const backups = path.join(dir, 'backups');
  await fs.mkdir(path.dirname(file));
  await fs.writeFile(file, SETTINGS);

  const result = await writeSettingsFile(file, SETTINGS_2, { backupDir: backups });
  assert.equal(result.path, file);
  assert.equal(result.name, 'settings.json');
  assert.equal(await fs.readFile(file, 'utf8'), SETTINGS_2);
  assert.equal(await fs.readFile(result.backupPath, 'utf8'), SETTINGS);
  assert.equal(result.mtimeMs, await currentMtime(file));
  // 不留下暫存檔
  assert.deepEqual(await fs.readdir(path.dirname(file)), ['settings.json']);
});

test('新檔案不需要備份', async () => {
  const dir = await tmpDir();
  const file = path.join(dir, 'new.json');
  const result = await writeSettingsFile(file, SETTINGS, { backupDir: path.join(dir, 'backups') });
  assert.equal(result.backupPath, null);
  assert.equal(await fs.readFile(file, 'utf8'), SETTINGS);
  assert.equal(await currentMtime(path.join(dir, 'missing.json')), null);
});

test('內容無效時不會動到原檔', async () => {
  const dir = await tmpDir();
  const file = path.join(dir, 'settings.json');
  await fs.writeFile(file, SETTINGS);
  await assert.rejects(writeSettingsFile(file, '{"oops":true}', { backupDir: path.join(dir, 'b') }), /不是有效/);
  assert.equal(await fs.readFile(file, 'utf8'), SETTINGS);
  await assert.rejects(writeSettingsFile('relative.json', SETTINGS), /路徑不正確/);
});

test('只保留最新的備份', async () => {
  const dir = await tmpDir();
  const names = [1, 2, 3, 4].map((d) => backupName('settings.json', new Date(2026, 0, d)));
  for (const n of [...names, 'other.txt']) await fs.writeFile(path.join(dir, n), '');
  const removed = await pruneBackups(dir, 2);
  assert.deepEqual(removed.sort(), names.slice(0, 2));
  assert.deepEqual((await fs.readdir(dir)).sort(), [...names.slice(2), 'other.txt'].sort());
});
