/**
 * 尋找並讀取 Steam 工作坊（Workshop）中訂閱的卡包（只讀取，不會寫入）。
 *
 * 訂閱的卡包由 Steam 下載到「遊戲庫」底下：
 *   <遊戲庫>/steamapps/workshop/content/2976890/<fileId>/pack.json
 * 遊戲庫的位置記錄在 <Steam>/steamapps/libraryfolders.vdf，可能有多個，並且依使用者的下載設定而不同。
 *
 * 尋找 Steam 的方式：
 * - Windows：登錄檔的 SteamPath（以及預設安裝位置）
 * - CrossOver／Wine：設定檔所在容器、所有 CrossOver 容器與 WINEPREFIX 中的 Program Files\Steam；
 *   libraryfolders.vdf 中的 Windows 路徑透過容器的 dosdevices 對應回本機路徑
 * - Linux：原生 Steam（與 Proton 共用遊戲庫）
 *
 * 本模組不依賴 Electron，檔案系統操作可替換，方便測試。
 */
import os from 'node:os';
import path from 'node:path';
import { defaultFs, steamLibraries } from './gamepaths.js';

export const APP_ID = '2976890';
export const PACK_FILE = 'pack.json';
/** pack.json 大小上限，避免誤讀巨大檔案 */
export const MAX_PACK_BYTES = 16 * 1024 * 1024;

const WORKSHOP_CONTENT = ['steamapps', 'workshop', 'content', APP_ID];
const STEAM_IN_PREFIX = [
  ['drive_c', 'Program Files (x86)', 'Steam'],
  ['drive_c', 'Program Files', 'Steam'],
];

/* ------------------------------------------------------------------ */
/* VDF（Valve KeyValues）                                               */
/* ------------------------------------------------------------------ */

/**
 * 解析 Steam 的 VDF 文字格式（libraryfolders.vdf、*.acf）。
 * 回傳巢狀物件；同一層重複的鍵以後者為準。格式錯誤時盡量回傳已解析的部分。
 * @param {string} text
 * @returns {object}
 */
export function parseVdf(text) {
  const tokens = [];
  const src = String(text);
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === '"') {
      let s = '';
      i += 1;
      while (i < src.length && src[i] !== '"') {
        if (src[i] === '\\' && i + 1 < src.length) {
          const n = src[i + 1];
          s += n === 'n' ? '\n' : n === 't' ? '\t' : n;
          i += 2;
        } else {
          s += src[i];
          i += 1;
        }
      }
      tokens.push({ str: s });
      i += 1;
    } else if (c === '{' || c === '}') {
      tokens.push(c);
      i += 1;
    } else if (c === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') i += 1;
    } else if (/\s/.test(c)) {
      i += 1;
    } else {
      // 沒有引號的字（少見）
      let s = '';
      while (i < src.length && !/[\s{}"]/.test(src[i])) s += src[i++];
      tokens.push({ str: s });
    }
  }

  let t = 0;
  const parseObject = () => {
    const obj = {};
    while (t < tokens.length) {
      const key = tokens[t];
      if (key === '}') { t += 1; return obj; }
      if (typeof key !== 'object') { t += 1; continue; }
      const value = tokens[t + 1];
      t += 2;
      if (value === '{') obj[key.str] = parseObject();
      else if (value && typeof value === 'object') obj[key.str] = value.str;
    }
    return obj;
  };
  return parseObject();
}

/** VDF 的鍵不分大小寫 */
export function vdfGet(obj, key) {
  if (!obj || typeof obj !== 'object') return undefined;
  if (key in obj) return obj[key];
  const lower = key.toLowerCase();
  const found = Object.keys(obj).find((k) => k.toLowerCase() === lower);
  return found === undefined ? undefined : obj[found];
}

/**
 * 從 libraryfolders.vdf 取出所有遊戲庫，並標示是否安裝了本遊戲。
 * @returns {{ path: string, hasApp: boolean }[]}
 */
export function libraryFoldersFromVdf(text) {
  const root = parseVdf(text);
  const folders = vdfGet(root, 'libraryfolders') ?? root;
  const out = [];
  for (const value of Object.values(folders ?? {})) {
    const p = vdfGet(value, 'path');
    if (typeof p !== 'string' || !p) continue;
    const apps = vdfGet(value, 'apps');
    out.push({ path: p, hasApp: Boolean(apps && typeof apps === 'object' && APP_ID in apps) });
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* 路徑                                                                */
/* ------------------------------------------------------------------ */

/**
 * 從容器中某個檔案的路徑取得 Wine 容器根目錄（drive_c 的上一層）。
 * @returns {string|null}
 */
export function winePrefixOf(file) {
  const m = /^(.*?)[\\/]drive_c(?:[\\/]|$)/.exec(String(file));
  return m ? m[1] : null;
}

/**
 * 將 Wine 容器內的 Windows 路徑（例如 D:\SteamLibrary）對應為本機路徑。
 * 透過 <容器>/dosdevices/<磁碟機>: 連結；C: 一律對應到 drive_c。
 * @returns {string|null}
 */
export function wineToHostPath(prefix, winPath) {
  const m = /^([a-zA-Z]):[\\/]*(.*)$/.exec(String(winPath));
  if (!m) return null;
  const drive = m[1].toLowerCase();
  const rest = m[2].split(/[\\/]+/).filter(Boolean);
  const base = drive === 'c' ? path.posix.join(prefix, 'drive_c') : path.posix.join(prefix, 'dosdevices', `${drive}:`);
  return path.posix.join(base, ...rest);
}

/** 從 `reg query` 的輸出取出指定值 */
export function parseRegQuery(output, name) {
  const re = new RegExp(`^\\s*${name}\\s+REG_\\w+\\s+(.+?)\\s*$`, 'im');
  return re.exec(String(output ?? ''))?.[1] ?? null;
}

/**
 * 列出可能有 Steam 遊戲庫的位置。
 * @param {object} options
 * @param {string[]} [options.settingsFiles] 已找到的遊戲設定檔，用來推算所在的 Wine 容器
 * @param {() => string|null} [options.windowsSteamPath] Windows：從登錄檔讀取 Steam 位置
 * @returns {{ label: string, steam: string, prefix: string|null }[]} prefix 為 Wine 容器（原生為 null）
 */
export function steamRoots({
  platform = process.platform,
  home = os.homedir(),
  env = process.env,
  settingsFiles = [],
  windowsSteamPath = () => null,
  fs = {},
} = {}) {
  const fsx = { ...defaultFs, ...fs };
  const roots = [];
  const add = (label, steam, prefix = null) => roots.push({ label, steam, prefix });

  if (platform === 'win32') {
    const pw = path.win32;
    const reg = windowsSteamPath();
    if (reg) add('Windows', pw.normalize(reg));
    for (const pf of [env['ProgramFiles(x86)'], env.ProgramFiles, 'C:\\Program Files (x86)', 'C:\\Program Files']) {
      if (pf) add('Windows', pw.join(pf, 'Steam'));
    }
    return dedupeRoots(roots);
  }

  // Wine 容器：設定檔所在容器優先，其次為所有 CrossOver 容器與 WINEPREFIX
  const prefixes = [];
  for (const f of settingsFiles) {
    const p = winePrefixOf(f);
    if (p) prefixes.push({ label: 'Wine', prefix: p });
  }
  if (platform === 'darwin') {
    const bottles = path.posix.join(home, 'Library', 'Application Support', 'CrossOver', 'Bottles');
    let names = [];
    try {
      names = fsx.readdir(bottles);
    } catch { /* 沒有 CrossOver */ }
    for (const name of names) prefixes.push({ label: 'CrossOver', prefix: path.posix.join(bottles, name) });
  } else {
    for (const lib of steamLibraries({ home, env, readText: fsx.readText })) add('Steam', lib);
  }
  prefixes.push({ label: 'Wine', prefix: env.WINEPREFIX || path.posix.join(home, '.wine') });

  for (const { label, prefix } of prefixes) {
    const name = /[\\/]CrossOver[\\/]Bottles[\\/][^\\/]+$/.test(prefix) ? `CrossOver（${path.posix.basename(prefix)}）` : label;
    for (const parts of STEAM_IN_PREFIX) add(name, path.posix.join(prefix, ...parts), prefix);
  }
  return dedupeRoots(roots);
}

function dedupeRoots(roots) {
  const seen = new Set();
  return roots.filter((r) => {
    const key = r.steam.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * 找出所有存在的工作坊卡包資料夾（.../workshop/content/2976890）。
 * @returns {{ label: string, path: string }[]}
 */
export function findWorkshopDirs(options = {}) {
  const fsx = { ...defaultFs, ...options.fs };
  const platform = options.platform ?? process.platform;
  const pj = path[platform === 'win32' ? 'win32' : 'posix'];
  const found = [];
  const seen = new Set();

  for (const root of steamRoots({ ...options, fs: fsx })) {
    const libraries = [{ path: root.steam, hasApp: false }];
    const vdf = fsx.readText(pj.join(root.steam, 'steamapps', 'libraryfolders.vdf'));
    if (vdf) {
      for (const lib of libraryFoldersFromVdf(vdf)) {
        const local = root.prefix ? wineToHostPath(root.prefix, lib.path) : lib.path;
        if (local) libraries.push({ path: local, hasApp: lib.hasApp });
      }
    }
    // 安裝了本遊戲的遊戲庫排前面
    libraries.sort((a, b) => Number(b.hasApp) - Number(a.hasApp));
    for (const lib of libraries) {
      const dir = pj.join(lib.path, ...WORKSHOP_CONTENT);
      let names;
      try {
        names = fsx.readdir(dir);
      } catch {
        continue;
      }
      if (!Array.isArray(names)) continue;
      const real = fsx.realpath(dir);
      if (seen.has(real)) continue;
      seen.add(real);
      found.push({ label: root.label, path: dir });
    }
  }
  return found;
}

/** 給使用者看的搜尋位置說明 */
export function describeWorkshopLocations({ platform = process.platform, home = os.homedir() } = {}) {
  const tail = ['steamapps', 'workshop', 'content', APP_ID];
  if (platform === 'win32') {
    return [{ label: 'Steam 工作坊', path: path.win32.join('<Steam 遊戲庫>', ...tail) }];
  }
  const out = [];
  if (platform === 'darwin') {
    out.push({
      label: 'Steam 工作坊（CrossOver）',
      path: path.posix.join(home, 'Library', 'Application Support', 'CrossOver', 'Bottles', '*', 'drive_c', 'Program Files (x86)', 'Steam', ...tail),
    });
  } else {
    out.push({ label: 'Steam 工作坊', path: path.posix.join('<Steam 遊戲庫>', ...tail) });
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* 讀取卡包                                                            */
/* ------------------------------------------------------------------ */

/**
 * 讀取一個工作坊卡包資料夾。
 * @returns {{ fileId: string, dir: string, packPath: string, mtimeMs: number, data?: object, error?: string }|null}
 *   資料夾中沒有 pack.json 時回傳 null
 */
export function readWorkshopItem(dir, { fs = {}, join = path.join } = {}) {
  const fsx = { ...defaultFs, ...fs };
  const packPath = join(dir, PACK_FILE);
  const stat = fsx.stat(packPath);
  if (!stat) return null;
  const base = path.basename(dir.replace(/[\\/]+$/, ''));
  const item = { fileId: /^\d+$/.test(base) ? base : '', dir, packPath, mtimeMs: stat.mtimeMs };
  if (stat.size > MAX_PACK_BYTES) return { ...item, error: '檔案太大，不像是卡包' };
  const text = fsx.readText(packPath);
  if (text === null) return { ...item, error: '無法讀取檔案' };
  try {
    const data = JSON.parse(text.replace(/^\uFEFF/, ''));
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('不是 JSON 物件');
    // 資料夾名稱就是 fileId；以原始文字取出 workshopFileId，避免超過安全整數時失去精度
    if (!item.fileId) item.fileId = /"workshopFileId"\s*:\s*"?(\d+)/.exec(text)?.[1] ?? '';
    return { ...item, data };
  } catch (err) {
    return { ...item, error: `pack.json 格式錯誤：${err.message}` };
  }
}

/**
 * 讀取工作坊資料夾中的所有卡包。也接受單一卡包的資料夾（直接含有 pack.json）。
 * @returns {ReturnType<typeof readWorkshopItem>[]}
 */
export function readWorkshopDir(dir, { fs = {}, join = path.join } = {}) {
  const fsx = { ...defaultFs, ...fs };
  const single = readWorkshopItem(dir, { fs: fsx, join });
  if (single) return [single];
  let names = [];
  try {
    names = fsx.readdir(dir);
  } catch {
    return [];
  }
  return names
    .filter((name) => /^\d+$/.test(name))
    .map((name) => readWorkshopItem(join(dir, name), { fs: fsx, join }))
    .filter(Boolean);
}

/**
 * 讀取多個工作坊資料夾，同一個 fileId 出現多次時保留最新的。
 */
export function readWorkshopDirs(dirs, options = {}) {
  const byId = new Map();
  const extra = [];
  for (const dir of dirs) {
    for (const item of readWorkshopDir(dir, options)) {
      if (!item.fileId) { extra.push(item); continue; }
      const prev = byId.get(item.fileId);
      if (!prev || item.mtimeMs > prev.mtimeMs) byId.set(item.fileId, item);
    }
  }
  return [...byId.values(), ...extra];
}
