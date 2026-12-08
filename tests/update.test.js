import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkForUpdate, compareVersions, normalizeVersion, parseVersion, RELEASES_URL } from '../js/update.js';

test('解析與標準化版本號', () => {
  assert.equal(normalizeVersion('v0.1'), '0.1.0');
  assert.equal(normalizeVersion('0.1.3'), '0.1.3');
  assert.equal(normalizeVersion('v1.2.0-beta.1'), '1.2.0-beta.1');
  assert.equal(normalizeVersion(''), null);
  assert.equal(normalizeVersion('latest-dev'), null);
  assert.equal(parseVersion(null), null);
});

test('比較版本號', () => {
  assert.equal(compareVersions('v0.1.3', '0.1.2'), 1);
  assert.equal(compareVersions('v0.1', '0.1.0'), 0);
  assert.equal(compareVersions('0.1.10', '0.1.9'), 1);
  assert.equal(compareVersions('0.2', '0.10'), -1);
  assert.equal(compareVersions('1.0.0-beta', '1.0.0'), -1);
  assert.equal(compareVersions('1.0.0', '1.0.0-beta'), 1);
  assert.throws(() => compareVersions('abc', '1.0.0'));
});

function fakeFetch(release, { status = 200 } = {}) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init });
    return { ok: status >= 200 && status < 300, status, json: async () => release };
  };
  fn.calls = calls;
  return fn;
}

const release = (tag, assets = [], extra = {}) => ({
  tag_name: tag,
  name: `${tag} 說明`,
  html_url: `${RELEASES_URL}/tag/${tag}`,
  published_at: '2026-12-01T00:00:00Z',
  assets: assets.map((name) => ({ name })),
  ...extra,
});

test('有新版本', async () => {
  const fetch = fakeFetch(release('v0.2'));
  const r = await checkForUpdate({ currentVersion: '0.1.3', fetch });
  assert.equal(r.available, true);
  assert.equal(r.latest, '0.2.0');
  assert.equal(r.current, '0.1.3');
  assert.equal(r.url, `${RELEASES_URL}/tag/v0.2`);
  assert.match(fetch.calls[0].url, /api\.github\.com\/repos\/felix920506\/disasterpr-editor\/releases\/latest$/);
  assert.ok(fetch.calls[0].init.headers['User-Agent']);
});

test('已是最新版本', async () => {
  const r = await checkForUpdate({ currentVersion: 'v0.1.3', fetch: fakeFetch(release('v0.1.3')) });
  assert.equal(r.available, false);
  const older = await checkForUpdate({ currentVersion: '0.2.0', fetch: fakeFetch(release('v0.1.3')) });
  assert.equal(older.available, false);
});

test('最新版本還沒有這個平台的檔案時不通知', async () => {
  const hasAsset = (name) => name.endsWith('.AppImage');
  const missing = await checkForUpdate({ currentVersion: '0.1.0', hasAsset, fetch: fakeFetch(release('v0.2', ['a.exe'])) });
  assert.equal(missing.available, false);
  const ready = await checkForUpdate({ currentVersion: '0.1.0', hasAsset, fetch: fakeFetch(release('v0.2', ['a.exe', 'b.AppImage'])) });
  assert.equal(ready.available, true);
});

test('不接受其他網站的連結', async () => {
  const r = await checkForUpdate({
    currentVersion: '0.1.0',
    fetch: fakeFetch(release('v0.2', [], { html_url: 'https://evil.example/' })),
  });
  assert.equal(r.url, `${RELEASES_URL}/tag/v0.2`);
});

test('錯誤處理', async () => {
  await assert.rejects(checkForUpdate({ currentVersion: '0.1.0', fetch: fakeFetch({}, { status: 404 }) }), /404/);
  await assert.rejects(checkForUpdate({ currentVersion: '0.1.0', fetch: fakeFetch(release('nightly')) }), /無法辨識/);
  await assert.rejects(checkForUpdate({ currentVersion: 'dev', fetch: fakeFetch(release('v0.2')) }), /開發版本/);
});

test('建置版本號：標籤為正式版本，其他為開發版本', async () => {
  const { buildVersion, devVersion } = await import('../js/update.js');
  assert.equal(buildVersion({ refType: 'tag', refName: 'v0.1', sha: 'abcdef0123' }), '0.1.0');
  assert.equal(buildVersion({ refType: 'tag', refName: 'v1.2.3-beta.1', sha: 'abcdef0123' }), '1.2.3-beta.1');
  assert.equal(buildVersion({ refType: 'branch', refName: 'main', sha: '1A2B3C4D5E' }), '0.0.0-dev-1a2b3c4');
  assert.equal(buildVersion({ refType: 'tag', refName: 'nightly', sha: '1a2b3c4d5e' }), '0.0.0-dev-1a2b3c4');
  assert.equal(buildVersion({}), '0.0.0-dev');
  assert.equal(devVersion('not-a-sha'), '0.0.0-dev');
});

test('說明建置版本', async () => {
  const { describeBuild } = await import('../js/update.js');
  assert.deepEqual(describeBuild('0.1.3'), { dev: false, version: '0.1.3', commit: null, label: '0.1.3' });
  assert.deepEqual(describeBuild('v0.1'), { dev: false, version: '0.1.0', commit: null, label: '0.1.0' });
  const dev = describeBuild('0.0.0-dev-1a2b3c4');
  assert.equal(dev.dev, true);
  assert.equal(dev.commit, '1a2b3c4');
  assert.equal(dev.label, '開發版本（1a2b3c4）');
  assert.equal(describeBuild('0.0.0-dev').dev, true);
  assert.equal(describeBuild('0.0.0-dev').commit, null);
  assert.equal(describeBuild('').dev, true);
  assert.equal(describeBuild(null).dev, true);
  // 正式的預先發布版本不是開發版本
  assert.equal(describeBuild('1.0.0-beta.1').dev, false);
});

test('開發版本不檢查更新', async () => {
  await assert.rejects(checkForUpdate({ currentVersion: '0.0.0-dev-1a2b3c4', fetch: fakeFetch(release('v0.2')) }), /開發版本/);
});
