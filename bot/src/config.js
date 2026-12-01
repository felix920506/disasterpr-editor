/**
 * 讀取機器人設定（環境變數，或 bot/.env 檔案）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { isSea } from 'node:sea';
import { fileURLToPath } from 'node:url';
import { OutputStyle } from '../../js/cardpack.js';

/** 是否以單一執行檔（例如 Windows 的 disasterpr-bot.exe）執行 */
export const IS_EXECUTABLE = isSea();

/**
 * 機器人的根目錄：.env 與資料目錄（data）的預設位置。
 * 以執行檔執行時為執行檔所在的資料夾，否則為 bot/ 目錄。
 */
export const BOT_ROOT = IS_EXECUTABLE
  ? path.dirname(process.execPath)
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** 讀取 .env（若存在）。已設定的環境變數優先。 */
export function loadEnvFile(file = path.join(BOT_ROOT, '.env')) {
  try {
    process.loadEnvFile(file);
    return true;
  } catch (err) {
    if (err?.code === 'ENOENT') return false;
    throw err;
  }
}

function bool(value, fallback) {
  if (value === undefined || value === '') return fallback;
  return /^(1|true|yes|on)$/i.test(String(value).trim());
}

function int(value, fallback) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

/**
 * @param {Record<string, string|undefined>} env
 */
export function loadConfig(env = process.env) {
  const dataDir = path.resolve(BOT_ROOT, env.DATA_DIR || 'data');
  const packFileStyle = (env.PACK_FILE_STYLE || OutputStyle.ESCAPED).toLowerCase();
  if (!Object.values(OutputStyle).includes(packFileStyle)) {
    throw new Error(`PACK_FILE_STYLE 必須是 escaped 或 raw，收到「${env.PACK_FILE_STYLE}」`);
  }
  const remote = env.GIT_REMOTE_URL?.trim() || null;

  return {
    token: env.DISCORD_TOKEN?.trim() || null,
    /** 只把指令註冊到這個伺服器（測試用，更新會立即生效）；留空則註冊為全域指令 */
    commandGuildId: env.DISCORD_GUILD_ID?.trim() || null,
    registerCommands: bool(env.REGISTER_COMMANDS, true),
    /** 啟動時與每天從 GitHub 檢查是否有新版本（只記錄在日誌中） */
    updateCheck: bool(env.UPDATE_CHECK, true),
    dataDir,
    dbPath: path.resolve(dataDir, env.DB_FILE || 'bot.db'),
    backupDir: path.resolve(dataDir, env.BACKUP_DIR || 'backup'),
    packFileStyle,
    git: {
      enabled: bool(env.GIT_ENABLED, Boolean(remote)),
      remote,
      branch: env.GIT_BRANCH?.trim() || 'main',
      authorName: env.GIT_AUTHOR_NAME?.trim() || '災難公關卡包機器人',
      authorEmail: env.GIT_AUTHOR_EMAIL?.trim() || 'disasterpr-bot@localhost',
      commitDelayMs: int(env.GIT_COMMIT_DELAY_MS, 15_000),
    },
  };
}

/**
 * 確認資料目錄（與其中已存在的資料庫檔案）可以寫入，否則丟出說明清楚的錯誤。
 * @param {ReturnType<typeof loadConfig>} config
 */
export function checkDataDirWritable(config) {
  const targets = [config.dataDir, config.backupDir, config.dbPath, `${config.dbPath}-wal`, `${config.dbPath}-shm`];
  for (const target of targets) {
    try {
      if (target === config.dataDir || target === config.backupDir) fs.mkdirSync(target, { recursive: true });
      else if (!fs.existsSync(target)) continue;
      fs.accessSync(target, fs.constants.W_OK);
    } catch (err) {
      const uid = process.getuid?.();
      const gid = process.getgid?.();
      const who = uid === undefined ? '' : `（目前以 UID ${uid}、GID ${gid} 執行）`;
      const error = new Error(
        `無法寫入 ${target}${who}：${err.code ?? err.message}。\n` +
        '請確認資料目錄及其中的檔案可以由這個使用者寫入。' +
        '使用 Docker 時，請不要以 user: 或 --user 指定使用者，改用 PUID、PGID 環境變數（見 bot/README.md）。',
      );
      error.code = 'DATA_DIR_NOT_WRITABLE';
      throw error;
    }
  }
}

/** 執行方式，用於說明如何更新：Docker 映像檔、單一執行檔，或直接執行原始碼 */
export const DISTRIBUTION = process.env.BOT_DISTRIBUTION === 'docker' ? 'docker' : IS_EXECUTABLE ? 'exe' : 'source';

/** 隱私權政策 */
export const PRIVACY_URL = 'https://github.com/felix920506/disasterpr-editor/blob/main/PRIVACY.md';

/** 回報問題的網址（GitHub Issues） */
export const ISSUES_URL = 'https://github.com/felix920506/disasterpr-editor/issues/new/choose';
