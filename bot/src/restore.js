/**
 * 從 JSON 備份重建資料庫。
 *
 *   npm run restore            資料庫是空的時候才會還原
 *   npm run restore -- --force 先把現有資料庫另存為 .bak，再以備份覆蓋
 *
 * 使用執行檔時：disasterpr-bot.exe restore [--force]
 *
 * 啟用 Git 整合時，會先從遠端倉庫取回備份（備份目錄不存在時）。
 * 請先停止機器人再執行。
 */
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { IS_EXECUTABLE, checkDataDirWritable, loadConfig, loadEnvFile } from './config.js';
import { openDatabase } from './db.js';
import { JsonMirror } from './mirror.js';
import { PackStore } from './store.js';
import { GitSync } from './git.js';

/**
 * @param {PackStore} store
 * @param {JsonMirror} mirror
 * @returns {{guilds: number, packs: number, errors: {file: string, message: string}[]}}
 */
export function restoreFromBackup(store, mirror) {
  const { guilds, errors } = mirror.readAll();
  const result = store.restoreAll(guilds);
  return { ...result, errors };
}

/** 執行還原（命令列） */
export async function runRestore() {
  loadEnvFile();
  const config = loadConfig();
  const force = process.argv.includes('--force');
  checkDataDirWritable(config);

  if (config.git.enabled) {
    const { restoredFromRemote } = await new GitSync({ dir: config.backupDir, ...config.git }).init();
    if (restoredFromRemote) console.log('已從遠端 Git 倉庫取回備份');
  }
  const mirror = new JsonMirror({ dir: config.backupDir, style: config.packFileStyle });
  if (!mirror.hasData()) {
    console.error(`備份目錄中沒有資料：${config.backupDir}`);
    process.exitCode = 1;
    return;
  }

  if (fs.existsSync(config.dbPath)) {
    const existing = new PackStore(openDatabase(config.dbPath));
    const empty = existing.isEmpty();
    existing.db.close();
    if (!empty && !force) {
      console.error('資料庫中已有資料。若確定要以備份覆蓋，請加上 --force（現有資料庫會另存為 .bak 檔）');
      process.exitCode = 1;
      return;
    }
    if (!empty) {
      const backup = `${config.dbPath}.${new Date().toISOString().replace(/[:.]/g, '-')}.bak`;
      fs.copyFileSync(config.dbPath, backup);
      console.log(`已將現有資料庫另存為 ${backup}`);
    }
  }

  const store = new PackStore(openDatabase(config.dbPath));
  const { guilds, packs, errors } = restoreFromBackup(store, mirror);
  store.db.close();
  for (const e of errors) console.warn(`略過無法讀取的檔案 ${e.file}：${e.message}`);
  console.log(`還原完成：${guilds} 個伺服器、${packs} 個卡包`);
}

if (!IS_EXECUTABLE && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runRestore().catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  });
}
