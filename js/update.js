/**
 * 從 GitHub Releases 檢查是否有新版本。桌面版（主程序）與 Discord 機器人共用。
 *
 * 只會向 GitHub API 查詢最新發布的版本號，不會傳送任何使用者資料，也不會自動下載或安裝。
 */

export const REPO = 'felix920506/disasterpr-editor';
export const RELEASES_URL = `https://github.com/${REPO}/releases`;
export const LATEST_RELEASE_API = `https://api.github.com/repos/${REPO}/releases/latest`;

/**
 * 解析版本號，例如 `v0.1`、`0.1.3`、`v1.2.0-beta.1`。缺少的部分視為 0。
 * @returns {{ numbers: number[], prerelease: string } | null}
 */
export function parseVersion(text) {
  const m = /^\s*v?(\d+(?:\.\d+)*)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?\s*$/.exec(String(text ?? ''));
  if (!m) return null;
  const numbers = m[1].split('.').map(Number);
  while (numbers.length < 3) numbers.push(0);
  return { numbers, prerelease: m[2] ?? '' };
}

/** 標準化為 `x.y.z`（例如標籤 `v0.1` → `0.1.0`），無法解析時回傳 null */
export function normalizeVersion(text) {
  const v = parseVersion(text);
  if (!v) return null;
  return v.numbers.join('.') + (v.prerelease ? `-${v.prerelease}` : '');
}

/* ------------------------------------------------------------------ */
/* 建置版本                                                            */
/* ------------------------------------------------------------------ */

/**
 * 版本號由 CI 在建置時填入（scripts/build-version.mjs）：
 * - 從 `v*` 標籤建置的正式版本：標籤的版本號，例如 `v0.1` → `0.1.0`
 * - 其他建置（開發版本）：`0.0.0-dev-<commit>`，例如 `0.0.0-dev-1a2b3c4`
 * 沒有經過 CI 建置時（本機開發）沒有版本號，或為 package.json 中的 `0.0.0-dev`。
 */
const DEV_PRERELEASE = /^dev(?:-([0-9a-f]{7,40}))?$/i;

/** 開發版本的版本號（符合 SemVer，electron-builder 可以使用） */
export function devVersion(commit) {
  const sha = String(commit ?? '').trim().slice(0, 7).toLowerCase();
  return /^[0-9a-f]{7}$/.test(sha) ? `0.0.0-dev-${sha}` : '0.0.0-dev';
}

/**
 * 依 GitHub Actions 的環境決定建置的版本號：推送 `v*` 標籤時為標籤的版本號，否則為開發版本。
 * @param {{ refType?: string, refName?: string, sha?: string }} ref
 */
export function buildVersion({ refType, refName, sha } = {}) {
  if (refType === 'tag' && /^v\d/.test(refName ?? '')) {
    const version = normalizeVersion(refName);
    if (version) return version;
  }
  return devVersion(sha);
}

/**
 * 說明建置版本。沒有版本號、無法辨識或為 `0.0.0-dev[-<commit>]` 時視為開發版本。
 * @returns {{ dev: boolean, version: string|null, commit: string|null, label: string }}
 */
export function describeBuild(version) {
  const v = parseVersion(version);
  const dev = v ? DEV_PRERELEASE.exec(v.prerelease) : [];
  if (!v || dev) {
    const commit = dev?.[1]?.toLowerCase() ?? null;
    return { dev: true, version: v ? normalizeVersion(version) : null, commit, label: commit ? `開發版本（${commit}）` : '開發版本' };
  }
  const normalized = normalizeVersion(version);
  return { dev: false, version: normalized, commit: null, label: normalized };
}

/** 開發版本對應的 commit 頁面 */
export function commitUrl(commit) {
  return `https://github.com/${REPO}/commit/${encodeURIComponent(commit)}`;
}

/**
 * 比較兩個版本號：a 較新回傳正數，較舊回傳負數，相同回傳 0。
 * 預先發布版本（例如 `1.0.0-beta`）比正式版本（`1.0.0`）舊。無法解析時丟出錯誤。
 */
export function compareVersions(a, b) {
  const va = parseVersion(a);
  const vb = parseVersion(b);
  if (!va || !vb) throw new Error(`無法比較版本號「${a}」與「${b}」`);
  const len = Math.max(va.numbers.length, vb.numbers.length);
  for (let i = 0; i < len; i++) {
    const d = (va.numbers[i] ?? 0) - (vb.numbers[i] ?? 0);
    if (d) return Math.sign(d);
  }
  if (va.prerelease === vb.prerelease) return 0;
  if (!va.prerelease) return 1;
  if (!vb.prerelease) return -1;
  return va.prerelease < vb.prerelease ? -1 : 1;
}

/**
 * 查詢最新發布的版本並與目前版本比較。
 *
 * @param {object} options
 * @param {string} options.currentVersion 目前的版本號
 * @param {typeof fetch} [options.fetch] 要使用的 fetch（Electron 主程序可傳入 net.fetch）
 * @param {(name: string) => boolean} [options.hasAsset] 只在最新版本包含符合的檔案時才算有更新
 *   （各平台的檔案可能在 Release 建立後才陸續上傳完成）
 * @param {string} [options.userAgent]
 * @param {number} [options.timeoutMs]
 * @returns {Promise<{ available: boolean, current: string, latest: string, tag: string, name: string, url: string, publishedAt: string|null }>}
 */
export async function checkForUpdate({
  currentVersion,
  fetch: doFetch = globalThis.fetch,
  hasAsset = null,
  userAgent = 'disasterpr-editor-update-check',
  timeoutMs = 15_000,
}) {
  if (describeBuild(currentVersion).dev) throw new Error('開發版本不檢查更新');
  const res = await doFetch(LATEST_RELEASE_API, {
    headers: {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': userAgent,
      // Electron 預設會送出系統語言；改為固定值，避免透露使用者的語言設定
      'Accept-Language': '*',
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`GitHub 回應 HTTP ${res.status}`);
  const release = await res.json();
  const tag = String(release?.tag_name ?? '');
  if (!parseVersion(tag)) throw new Error(`最新版本的標籤「${tag}」無法辨識`);
  const assets = Array.isArray(release.assets) ? release.assets.map((a) => String(a?.name ?? '')) : [];
  const newer = compareVersions(tag, currentVersion) > 0;
  const ready = !hasAsset || assets.some((name) => hasAsset(name));
  return {
    available: newer && ready && !release.draft && !release.prerelease,
    current: normalizeVersion(currentVersion),
    latest: normalizeVersion(tag),
    tag,
    name: String(release.name || tag),
    url: safeReleaseUrl(release.html_url, tag),
    publishedAt: release.published_at ?? null,
  };
}

/** 只接受本專案在 GitHub 上的網址，避免開啟意外的連結 */
function safeReleaseUrl(url, tag) {
  if (typeof url === 'string' && url.startsWith(`${RELEASES_URL}/`)) return url;
  return `${RELEASES_URL}/tag/${encodeURIComponent(tag)}`;
}
