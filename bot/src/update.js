/**
 * 定期從 GitHub Releases 檢查是否有新版本，有的話記錄在日誌中（不會自動更新）。
 */
import { RELEASES_URL, checkForUpdate, commitUrl } from '../../js/update.js';

export const UPDATE_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** 依執行方式說明如何更新 */
export function updateInstructions(distribution) {
  switch (distribution) {
    case 'docker':
      return '更新方式：docker compose pull && docker compose up -d';
    case 'exe':
      return '更新方式：下載新的 zip，用其中的 disasterpr-bot.exe 取代舊的（請保留 data 資料夾與 .env）';
    default:
      return '更新方式：git pull 後在 bot/ 目錄執行 npm install，再重新啟動';
  }
}

/**
 * 啟動時提示正在使用開發版本（不是從 v* 標籤建置的版本）
 * @param {{ commit: string|null }} build
 * @param {'docker'|'exe'|'source'} distribution
 */
export function devBuildWarning(build, distribution) {
  const commit = build.commit ? `（commit ${build.commit}：${commitUrl(build.commit)}）` : '';
  const stable = {
    docker: '正式版本請改用 latest 或版本號標籤的映像檔',
    exe: `正式版本請到 ${RELEASES_URL}/latest 下載`,
    source: `正式版本請使用 Docker 映像檔或到 ${RELEASES_URL}/latest 下載`,
  }[distribution] ?? `正式版本請到 ${RELEASES_URL}/latest 下載`;
  return `你正在使用開發版本${commit}，可能不穩定，也不會檢查更新。${stable}。`;
}

/**
 * 啟動時檢查一次，之後每天檢查一次。
 * @param {object} options
 * @param {string|null} options.version 目前版本；未知時不檢查
 * @param {'docker'|'exe'|'source'} options.distribution
 * @param {{ log, warn }} options.logger
 * @param {typeof fetch} [options.fetch]
 * @param {number} [options.intervalMs]
 * @returns {{ first: Promise<void>, check(): Promise<void>, stop(): void }} first 為啟動時那一次檢查
 */
export function startUpdateChecks({ version, distribution, logger, fetch, intervalMs = UPDATE_INTERVAL_MS }) {
  let notified = null;
  const hasAsset = distribution === 'exe'
    ? (name) => name.startsWith(`disasterpr-bot-${process.platform === 'win32' ? 'windows' : process.platform}-`)
    : null;

  async function check() {
    try {
      const result = await checkForUpdate({
        currentVersion: version,
        fetch,
        hasAsset,
        userAgent: `disasterpr-discord-bot/${version}`,
      });
      if (!result.available || notified === result.latest) return;
      notified = result.latest;
      logger.warn(`有新版本 ${result.latest} 可以更新（目前為 ${result.current}）：${result.url}`);
      logger.warn(updateInstructions(distribution));
    } catch (err) {
      logger.warn(`檢查更新失敗：${err.message}`);
    }
  }

  const first = check();
  const timer = setInterval(check, intervalMs);
  timer.unref?.();
  return {
    first,
    check,
    stop: () => clearInterval(timer),
  };
}
