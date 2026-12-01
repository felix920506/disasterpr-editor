/**
 * 災難公關卡包 Discord 機器人進入點。
 *
 *   node src/index.js                 啟動機器人
 *   node src/index.js restore [--force] 從 JSON 備份重建資料庫（同 npm run restore）
 *
 * 單一執行檔（disasterpr-bot.exe）也使用同樣的參數。
 */
import fs from 'node:fs';
import path from 'node:path';
import { Client, Events, GatewayIntentBits } from 'discord.js';
import { BOT_ROOT, DISTRIBUTION, ISSUES_URL, IS_EXECUTABLE, checkDataDirWritable, loadConfig, loadEnvFile } from './config.js';
import { openDatabase } from './db.js';
import { GitSync, redact } from './git.js';
import { createInteractionHandler } from './handlers.js';
import { JsonMirror } from './mirror.js';
import { restoreFromBackup, runRestore } from './restore.js';
import { PackStore } from './store.js';
import { commandData } from './commands.js';
import { devBuildWarning, startUpdateChecks } from './update.js';
import { BUILD } from './version.js';

const time = () => new Date().toISOString();
const logger = {
  log: (...args) => console.log(time(), ...args),
  warn: (...args) => console.warn(time(), ...args),
  error: (...args) => console.error(time(), ...args),
};

async function main() {
  if (process.argv[2] === 'restore') {
    await runRestore();
    return;
  }

  loadEnvFile();
  const config = loadConfig();
  if (!config.token) {
    const envFile = path.join(BOT_ROOT, '.env');
    const example = path.join(BOT_ROOT, '.env.example');
    if (!fs.existsSync(envFile) && fs.existsSync(example)) {
      fs.copyFileSync(example, envFile);
      console.error(`已建立設定檔 ${envFile}，請用文字編輯器（例如記事本）開啟並填入 DISCORD_TOKEN 後重新啟動。`);
    } else {
      console.error(`請在 ${envFile} 或環境變數中設定 DISCORD_TOKEN（可參考 .env.example）`);
    }
    process.exitCode = 1;
    return;
  }

  logger.log(`災難公關卡包機器人 ${BUILD.label}`);
  if (BUILD.dev) logger.warn(devBuildWarning(BUILD, DISTRIBUTION));
  checkDataDirWritable(config);

  // 1. Git（必須在寫入備份之前初始化，才能在新主機上從遠端取回備份）
  let git = null;
  if (config.git.enabled) {
    git = new GitSync({ dir: config.backupDir, ...config.git, logger });
    try {
      const { restoredFromRemote } = await git.init();
      if (restoredFromRemote) logger.log('已從遠端 Git 倉庫取回備份');
      logger.log(`Git 同步已啟用：${config.git.remote ? redact(config.git.remote) : '只在本機提交'}`);
    } catch (err) {
      logger.error(`Git 初始化失敗，本次執行停用 Git 同步：${err.message}`);
      git = null;
    }
  }

  // 2. 資料庫；資料庫是空的而備份有資料時自動還原
  const mirror = new JsonMirror({ dir: config.backupDir, style: config.packFileStyle });
  const store = new PackStore(openDatabase(config.dbPath));
  if (store.isEmpty() && mirror.hasData()) {
    const { guilds, packs, errors } = restoreFromBackup(store, mirror);
    for (const e of errors) logger.warn(`略過無法讀取的備份檔 ${e.file}：${e.message}`);
    logger.log(`資料庫是空的，已從 JSON 備份還原 ${guilds} 個伺服器、${packs} 個卡包`);
  }

  // 3. 確保備份與資料庫一致，之後每次修改都寫出備份
  const stats = mirror.syncAll(store);
  logger.log(`JSON 備份：${config.backupDir}（${stats.packs} 個卡包）`);
  store.on((event) => {
    try {
      mirror.apply(store, event);
    } catch (err) {
      logger.error(`寫出 JSON 備份失敗：${err.message}`);
    }
    git?.schedule(event.actor ? `${event.summary}（${event.actor.name}）` : event.summary);
  });
  if (git) {
    git.schedule('同步卡包備份');
    git.flush().catch(() => {});
  }

  // 4. Discord
  const client = new Client({
    intents: [GatewayIntentBits.Guilds],
    // 卡包內容可能包含 @everyone 等文字，一律不觸發提及
    allowedMentions: { parse: [] },
  });
  // 指令名稱 → ID，用於在說明中顯示可點擊的指令
  const commandIds = new Map();
  let updates = null;
  const handle = createInteractionHandler({ store, mirror, git, logger, commandIds });
  client.on(Events.InteractionCreate, handle);
  client.on(Events.Error, (err) => logger.error(err));
  client.once(Events.ClientReady, async (c) => {
    logger.log(`已登入為 ${c.user.tag}，加入了 ${c.guilds.cache.size} 個伺服器`);
    logger.log(`遇到問題或有建議？請到 ${ISSUES_URL} 回報`);
    // UPDATE_CHECK=false 時不檢查；重新連線時 ClientReady 不會再觸發，但仍避免重複啟動
    // 開發版本沒有可以比較的版本號，不檢查
    if (config.updateCheck && !BUILD.dev && !updates) {
      updates = startUpdateChecks({ version: BUILD.version, distribution: DISTRIBUTION, logger });
    }
    const guildId = config.commandGuildId ?? undefined;
    let registered = null;
    if (config.registerCommands) {
      try {
        registered = await c.application.commands.set(commandData(), guildId);
        logger.log(config.commandGuildId ? `已註冊指令到伺服器 ${config.commandGuildId}` : '已註冊全域指令');
      } catch (err) {
        logger.error(`註冊指令失敗：${err.message}`);
      }
    }
    try {
      registered ??= await c.application.commands.fetch({ guildId });
      for (const command of registered.values()) commandIds.set(command.name, command.id);
    } catch (err) {
      logger.warn(`無法取得指令 ID：${err.message}`);
    }
  });

  let stopping = false;
  const shutdown = async (signal) => {
    if (stopping) return;
    stopping = true;
    logger.log(`收到 ${signal}，正在關閉…`);
    updates?.stop();
    if (git) {
      try {
        await git.flush();
      } catch { /* 已記錄 */ }
    }
    await client.destroy();
    store.db.close();
    process.exit(0);
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  // Windows：關閉主控台視窗
  process.on('SIGHUP', () => shutdown('SIGHUP'));

  await client.login(config.token);
}

/** 在 Windows 上直接點兩下執行檔時，發生錯誤後先暫停，避免視窗立刻關閉而看不到訊息 */
function pauseBeforeExit() {
  if (!IS_EXECUTABLE || process.platform !== 'win32' || !process.stdin.isTTY) return Promise.resolve();
  return new Promise((resolve) => {
    process.stdout.write('\n按 Enter 鍵結束…');
    process.stdin.resume();
    process.stdin.once('data', () => {
      process.stdin.pause();
      resolve();
    });
  });
}

main()
  .catch((err) => {
    logger.error(err.code === 'DATA_DIR_NOT_WRITABLE' ? err.message : err);
    process.exitCode = 1;
  })
  .then(() => (process.exitCode ? pauseBeforeExit() : undefined));
