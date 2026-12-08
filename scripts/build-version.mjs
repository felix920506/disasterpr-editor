/**
 * 印出這次建置的版本號，供 GitHub Actions 填入桌面版與 Discord 機器人：
 *   推送 v* 標籤時：標籤的版本號（v0.1 → 0.1.0）
 *   其他情況：開發版本 0.0.0-dev-<commit>
 *
 *   node scripts/build-version.mjs
 *
 * 使用 GitHub Actions 的 GITHUB_REF_TYPE、GITHUB_REF_NAME，以及 BUILD_COMMIT（預設為 GITHUB_SHA）；
 * 不在 CI 中時改用目前的 Git commit。
 */
import { execFileSync } from 'node:child_process';
import { buildVersion } from '../js/update.js';

function localCommit() {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
}

const { GITHUB_REF_TYPE, GITHUB_REF_NAME, GITHUB_SHA, BUILD_COMMIT } = process.env;
const sha = BUILD_COMMIT || GITHUB_SHA || localCommit();
console.log(buildVersion({ refType: GITHUB_REF_TYPE, refName: GITHUB_REF_NAME, sha }));
