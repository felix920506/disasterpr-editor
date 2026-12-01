/**
 * 桌面版寫入遊戲設定檔（不依賴 Electron，方便測試）。
 *
 * 寫入前會：
 * 1. 確認內容是遊戲設定檔（JSON，且包含文字卡包欄位），避免把錯誤的內容寫進遊戲資料夾。
 * 2. 若目標檔案已存在，先複製一份到備份資料夾（只保留最新的幾份）。
 * 3. 先寫到同一資料夾的暫存檔再改名取代，避免寫到一半中斷而損毀原檔。
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseSettings } from '../js/settings.js';

/** 預設保留的備份數量 */
export const DEFAULT_KEEP_BACKUPS = 20;

/** 確認文字是可以讀取的遊戲設定檔，否則丟出錯誤 */
export function assertSettingsText(text) {
  if (typeof text !== 'string' || !text.trim()) throw new Error('沒有要寫入的內容');
  try {
    parseSettings(text);
  } catch (err) {
    throw new Error(`內容不是有效的遊戲設定檔：${err.message}`);
  }
}

/** 備份檔名：20261201-174500-123-settings.json（依時間排序） */
export function backupName(file, now = new Date()) {
  const p = (n, w = 2) => String(n).padStart(w, '0');
  const stamp = `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-` +
    `${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}-${p(now.getMilliseconds(), 3)}`;
  return `${stamp}-${path.basename(file)}`;
}

const BACKUP_RE = /^\d{8}-\d{6}-\d{3}-.+$/;

/** 刪除較舊的備份，只保留最新的 keep 份 */
export async function pruneBackups(dir, keep = DEFAULT_KEEP_BACKUPS) {
  let names;
  try {
    names = await fs.readdir(dir);
  } catch {
    return [];
  }
  const old = names.filter((n) => BACKUP_RE.test(n)).sort().reverse().slice(Math.max(0, keep));
  await Promise.all(old.map((n) => fs.rm(path.join(dir, n), { force: true })));
  return old;
}

/** 讀取檔案目前的修改時間；檔案不存在時回傳 null */
export async function currentMtime(file) {
  try {
    const stat = await fs.stat(file);
    return stat.isFile() ? stat.mtimeMs : null;
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

/**
 * 寫入設定檔。
 * @param {string} file 目標路徑（絕對路徑）
 * @param {string} text 新的設定檔內容
 * @param {{ backupDir?: string | null, keep?: number, now?: Date }} [options]
 * @returns {Promise<{ path: string, name: string, mtimeMs: number, backupPath: string | null }>}
 */
export async function writeSettingsFile(file, text, { backupDir = null, keep = DEFAULT_KEEP_BACKUPS, now = new Date() } = {}) {
  if (typeof file !== 'string' || !path.isAbsolute(file)) throw new Error('路徑不正確');
  assertSettingsText(text);

  let backupPath = null;
  const existing = await fs.stat(file).catch((err) => {
    if (err.code === 'ENOENT') return null;
    throw err;
  });
  if (existing && !existing.isFile()) throw new Error('目標不是檔案');
  if (existing && backupDir) {
    await fs.mkdir(backupDir, { recursive: true });
    backupPath = path.join(backupDir, backupName(file, now));
    await fs.copyFile(file, backupPath);
  }

  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${Date.now()}.tmp`);
  try {
    await fs.writeFile(tmp, text, 'utf8');
    await fs.rename(tmp, file);
  } catch (err) {
    await fs.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }

  if (backupDir) await pruneBackups(backupDir, keep);
  const stat = await fs.stat(file);
  return { path: file, name: path.basename(file), mtimeMs: stat.mtimeMs, backupPath };
}
