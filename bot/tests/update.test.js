import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startUpdateChecks, updateInstructions } from '../src/update.js';

function collectLogger() {
  const lines = [];
  return { lines, log: (...a) => lines.push(a.join(' ')), warn: (...a) => lines.push(a.join(' ')), error: () => {} };
}

const fetchRelease = (tag, assets = []) => async () => ({
  ok: true,
  status: 200,
  json: async () => ({ tag_name: tag, html_url: `https://github.com/felix920506/disasterpr-editor/releases/tag/${tag}`, assets: assets.map((name) => ({ name })) }),
});

test('有新版本時記錄在日誌中，同一個版本只記錄一次', async () => {
  const logger = collectLogger();
  const updates = startUpdateChecks({ version: '0.1.3', distribution: 'docker', logger, fetch: fetchRelease('v0.2') });
  await updates.first;
  await updates.check();
  updates.stop();
  assert.equal(logger.lines.filter((l) => l.includes('有新版本 0.2.0')).length, 1);
  assert.ok(logger.lines.some((l) => l.includes('docker compose pull')));
});

test('已是最新版本時不記錄', async () => {
  const logger = collectLogger();
  const updates = startUpdateChecks({ version: '0.2.0', distribution: 'source', logger, fetch: fetchRelease('v0.2') });
  await updates.first;
  updates.stop();
  assert.deepEqual(logger.lines, []);
});

test('檢查失敗時只記錄警告', async () => {
  const logger = collectLogger();
  const fetch = async () => { throw new Error('網路錯誤'); };
  const updates = startUpdateChecks({ version: '0.1.0', distribution: 'exe', logger, fetch });
  await updates.first;
  updates.stop();
  assert.match(logger.lines[0], /檢查更新失敗：網路錯誤/);
});

test('執行檔版本只在 Release 已有執行檔時通知', async () => {
  const logger = collectLogger();
  const platform = process.platform === 'win32' ? 'windows' : process.platform;
  const updates = startUpdateChecks({ version: '0.1.0', distribution: 'exe', logger, fetch: fetchRelease('v0.2', ['app.dmg']) });
  await updates.first;
  updates.stop();
  assert.deepEqual(logger.lines, []);
  const ready = startUpdateChecks({
    version: '0.1.0', distribution: 'exe', logger, fetch: fetchRelease('v0.2', [`disasterpr-bot-${platform}-x64.zip`]),
  });
  await ready.first;
  ready.stop();
  assert.ok(logger.lines.some((l) => l.includes('disasterpr-bot.exe')));
});

test('更新說明', () => {
  assert.match(updateInstructions('docker'), /docker compose pull/);
  assert.match(updateInstructions('exe'), /disasterpr-bot\.exe/);
  assert.match(updateInstructions('source'), /git pull/);
});

test('開發版本提示', async () => {
  const { devBuildWarning } = await import('../src/update.js');
  const docker = devBuildWarning({ commit: '1a2b3c4' }, 'docker');
  assert.match(docker, /開發版本（commit 1a2b3c4：https:\/\/github\.com\/felix920506\/disasterpr-editor\/commit\/1a2b3c4）/);
  assert.match(docker, /latest/);
  assert.doesNotMatch(devBuildWarning({ commit: null }, 'source'), /commit/);
});
