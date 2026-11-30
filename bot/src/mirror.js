/**
 * 卡包 JSON 備份：把資料庫中的每個卡包以遊戲的匯入／匯出格式寫到硬碟，
 * 機器人或資料庫出問題時可以從這些檔案還原（見 restore.js），也可以直接把檔案內容貼到遊戲中匯入。
 *
 * 目錄結構：
 *   <backupDir>/README.md
 *   <backupDir>/guilds/<伺服器 ID>/guild.json         伺服器設定與卡包清單
 *   <backupDir>/guilds/<伺服器 ID>/packs/<卡包 ID>.json  卡包（遊戲格式）
 */
import fs from 'node:fs';
import path from 'node:path';
import { OutputStyle, parsePack, serializePack } from '../../js/cardpack.js';

const README = `# 災難公關卡包備份

此目錄由災難公關卡包 Discord 機器人自動產生，請勿手動修改（機器人會覆寫）。

- \`guilds/<伺服器 ID>/packs/<卡包 ID>.json\`：卡包內容，為遊戲「匯入／匯出」使用的格式，
  可以直接把檔案內容複製到遊戲中匯入，也可以用網頁版卡包編輯器開啟。
- \`guilds/<伺服器 ID>/guild.json\`：伺服器設定與卡包清單。

機器人的資料庫遺失或損毀時，執行 \`npm run restore\` 即可從此目錄重建資料庫。
`;

/** 原子寫入：內容相同時不寫入 */
function writeFileAtomic(file, content) {
  try {
    if (fs.readFileSync(file, 'utf8') === content) return false;
  } catch { /* 檔案不存在 */ }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, content);
  fs.renameSync(tmp, file);
  return true;
}

const isGuildId = (name) => /^\d+$/.test(name);

export class JsonMirror {
  /**
   * @param {{dir: string, style?: 'escaped'|'raw'}} options
   */
  constructor({ dir, style = OutputStyle.ESCAPED }) {
    this.dir = dir;
    this.style = style;
  }

  guildDir(guildId) {
    return path.join(this.dir, 'guilds', String(guildId));
  }

  packFile(guildId, packId) {
    return path.join(this.guildDir(guildId), 'packs', `${packId}.json`);
  }

  ensureReadme() {
    writeFileAtomic(path.join(this.dir, 'README.md'), README);
  }

  /** 寫出單一卡包 */
  writePack(store, guildId, packId) {
    const pack = store.loadPack(packId);
    return writeFileAtomic(this.packFile(guildId, packId), serializePack(pack, { style: this.style }));
  }

  removePack(guildId, packId) {
    fs.rmSync(this.packFile(guildId, packId), { force: true });
  }

  /** 寫出伺服器設定與卡包清單 */
  writeGuild(store, guildId) {
    const settings = store.getGuildSettings(guildId);
    const packs = store.listPacks(guildId);
    const data = {
      guildId: String(guildId),
      settings: {
        multiPack: settings.multiPack,
        editorRoleId: settings.editorRoleId,
        defaultPackId: settings.defaultPackId,
        exportStyle: settings.exportStyle,
      },
      packs: packs.map((p) => ({
        id: p.id,
        label: p.label,
        file: `packs/${p.id}.json`,
        answers: p.answers,
        questions: p.questions,
      })),
    };
    return writeFileAtomic(path.join(this.guildDir(guildId), 'guild.json'), `${JSON.stringify(data, null, 2)}\n`);
  }

  /** 套用 PackStore 的修改事件 */
  apply(store, event) {
    this.ensureReadme();
    if (event.packId !== null) {
      if (event.deleted) this.removePack(event.guildId, event.packId);
      else this.writePack(store, event.guildId, event.packId);
    }
    this.writeGuild(store, event.guildId);
  }

  /**
   * 讓備份目錄與資料庫完全一致：寫出所有卡包，並移除資料庫中已不存在的檔案。
   * @returns {{guilds: number, packs: number, written: number, removed: number}}
   */
  syncAll(store) {
    this.ensureReadme();
    const guildIds = new Set(store.listGuildIds());
    let packs = 0;
    let written = 0;
    let removed = 0;

    for (const guildId of guildIds) {
      const ids = new Set();
      for (const meta of store.listPacks(guildId)) {
        if (this.writePack(store, guildId, meta.id)) written += 1;
        ids.add(`${meta.id}.json`);
        packs += 1;
      }
      if (this.writeGuild(store, guildId)) written += 1;
      const packDir = path.join(this.guildDir(guildId), 'packs');
      for (const name of safeReaddir(packDir)) {
        if (!ids.has(name)) {
          fs.rmSync(path.join(packDir, name), { force: true, recursive: true });
          removed += 1;
        }
      }
    }
    const guildsDir = path.join(this.dir, 'guilds');
    for (const name of safeReaddir(guildsDir)) {
      if (!guildIds.has(name)) {
        fs.rmSync(path.join(guildsDir, name), { force: true, recursive: true });
        removed += 1;
      }
    }
    return { guilds: guildIds.size, packs, written, removed };
  }

  /** 備份目錄中是否有任何卡包或伺服器資料 */
  hasData() {
    return safeReaddir(path.join(this.dir, 'guilds')).some(isGuildId);
  }

  /**
   * 讀取所有備份。無法解析的檔案會列在 errors 中並略過。
   * @returns {{guilds: {guildId: string, settings: object|null, packs: {id: number|null, pack: object}[]}[], errors: {file: string, message: string}[]}}
   */
  readAll() {
    const guilds = [];
    const errors = [];
    for (const guildId of safeReaddir(path.join(this.dir, 'guilds')).filter(isGuildId).sort()) {
      const dir = this.guildDir(guildId);
      let settings = null;
      const guildFile = path.join(dir, 'guild.json');
      if (fs.existsSync(guildFile)) {
        try {
          settings = JSON.parse(fs.readFileSync(guildFile, 'utf8')).settings ?? null;
        } catch (err) {
          errors.push({ file: guildFile, message: err.message });
        }
      }
      const files = safeReaddir(path.join(dir, 'packs'))
        .filter((name) => name.endsWith('.json'))
        .sort((a, b) => (Number.parseInt(a, 10) || Infinity) - (Number.parseInt(b, 10) || Infinity) || a.localeCompare(b));
      const packs = [];
      for (const name of files) {
        const file = path.join(dir, 'packs', name);
        try {
          const { pack } = parsePack(fs.readFileSync(file, 'utf8'));
          const id = /^\d+\.json$/.test(name) ? Number.parseInt(name, 10) : null;
          packs.push({ id, pack });
        } catch (err) {
          errors.push({ file, message: err.message });
        }
      }
      guilds.push({ guildId, settings, packs });
    }
    return { guilds, errors };
  }
}

function safeReaddir(dir) {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}
