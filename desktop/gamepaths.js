/**
 * 尋找遊戲設定檔（settings.json）可能的位置。
 *
 * 遊戲是 Unity 製作，設定檔放在 Application.persistentDataPath：
 * - Windows：%USERPROFILE%\AppData\LocalLow\TamaniDamani\DisasterPRPlus
 * - 透過 Wine／Proton／CrossOver 執行時，則在對應容器的 drive_c\users\<使用者>\AppData\LocalLow 底下
 * - 原生 macOS／Linux 版（若有）：~/Library/Application Support/… 與 ~/.config/unity3d/…
 *
 * 本模組不依賴 Electron，檔案系統操作可替換，方便測試。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const COMPANY = 'TamaniDamani';
export const PRODUCT = 'DisasterPRPlus';
export const SETTINGS_FILE = 'settings.json';

/** Windows 使用者資料夾底下的相對路徑 */
const LOCAL_LOW = ['AppData', 'LocalLow', COMPANY, PRODUCT, SETTINGS_FILE];

/** 萬用字元，代表「這一層的任何資料夾」 */
export const ANY = Symbol('any');

export const defaultFs = {
  readdir: (dir) => fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() || d.isSymbolicLink()).map((d) => d.name),
  stat: (file) => {
    try {
      const s = fs.statSync(file);
      return s.isFile() ? { size: s.size, mtimeMs: s.mtimeMs } : null;
    } catch {
      return null;
    }
  },
  readText: (file) => {
    try {
      return fs.readFileSync(file, 'utf8');
    } catch {
      return null;
    }
  },
  realpath: (p) => {
    try {
      return fs.realpathSync(p);
    } catch {
      return p;
    }
  },
};

/**
 * 產生候選路徑樣式。每個樣式是路徑片段陣列，`ANY` 表示任意子資料夾。
 * @returns {{ label: string, parts: (string|symbol)[] }[]}
 */
export function candidatePatterns({ platform = process.platform, home = os.homedir(), env = process.env, readText = defaultFs.readText } = {}) {
  const pj = path[platform === 'win32' ? 'win32' : 'posix'];
  const patterns = [];
  const add = (label, base, ...rest) => patterns.push({ label, parts: [...splitPath(pj, base), ...rest] });

  if (platform === 'win32') {
    const profile = env.USERPROFILE || home;
    add('Windows', profile, ...LOCAL_LOW);
    return patterns;
  }

  if (platform === 'darwin') {
    const support = pj.join(home, 'Library', 'Application Support');
    add('CrossOver', pj.join(support, 'CrossOver', 'Bottles'), ANY, 'drive_c', 'users', ANY, ...LOCAL_LOW);
    add('macOS', support, COMPANY, PRODUCT, SETTINGS_FILE);
  } else {
    // Linux：Steam Proton
    for (const library of steamLibraries({ home, env, readText })) {
      add('Steam Proton', pj.join(library, 'steamapps', 'compatdata'), ANY, 'pfx', 'drive_c', 'users', 'steamuser', ...LOCAL_LOW);
    }
    const config = env.XDG_CONFIG_HOME || pj.join(home, '.config');
    add('Linux', pj.join(config, 'unity3d'), COMPANY, PRODUCT, SETTINGS_FILE);
  }

  const winePrefix = env.WINEPREFIX || pj.join(home, '.wine');
  add('Wine', pj.join(winePrefix, 'drive_c', 'users'), ANY, ...LOCAL_LOW);
  return patterns;
}

/** Linux 上 Steam 可能的安裝位置，以及 libraryfolders.vdf 中列出的其他遊戲庫 */
export function steamLibraries({ home = os.homedir(), env = process.env, readText = defaultFs.readText } = {}) {
  const dataHome = env.XDG_DATA_HOME || path.posix.join(home, '.local', 'share');
  const roots = [
    path.posix.join(dataHome, 'Steam'),
    path.posix.join(home, '.steam', 'steam'),
    path.posix.join(home, '.steam', 'root'),
    path.posix.join(home, '.var', 'app', 'com.valvesoftware.Steam', '.local', 'share', 'Steam'),
    path.posix.join(home, 'snap', 'steam', 'common', '.local', 'share', 'Steam'),
  ];
  const libraries = [...roots];
  for (const root of roots) {
    const vdf = readText(path.posix.join(root, 'steamapps', 'libraryfolders.vdf'));
    if (vdf) libraries.push(...parseLibraryFolders(vdf));
  }
  return [...new Set(libraries)];
}

/** 從 libraryfolders.vdf 取出所有 "path" 欄位 */
export function parseLibraryFolders(vdf) {
  const out = [];
  for (const m of String(vdf).matchAll(/"path"\s+"((?:[^"\\]|\\.)*)"/g)) {
    out.push(m[1].replace(/\\(.)/g, '$1'));
  }
  return out;
}

function splitPath(pj, p) {
  const { root } = pj.parse(p);
  const rest = p.slice(root.length).split(/[\\/]+/).filter(Boolean);
  return root ? [root, ...rest] : rest;
}

/** 依樣式展開萬用字元，回傳實際存在的檔案路徑 */
export function expandPattern(parts, { readdir = defaultFs.readdir, stat = defaultFs.stat, join = path.join } = {}) {
  let current = [''];
  for (const part of parts) {
    const next = [];
    for (const base of current) {
      if (part === ANY) {
        let names = [];
        try {
          names = readdir(base);
        } catch { /* 資料夾不存在或無法讀取 */ }
        for (const name of names) next.push(join(base, name));
      } else {
        next.push(base === '' ? part : join(base, part));
      }
    }
    current = next;
  }
  return current.filter((file) => stat(file));
}

/**
 * 尋找所有存在的設定檔，依修改時間由新到舊排序。
 * @returns {{ path: string, label: string, size: number, mtimeMs: number }[]}
 */
export function findSettingsFiles(options = {}) {
  const fsx = { ...defaultFs, ...options.fs };
  const patterns = candidatePatterns({ ...options, readText: fsx.readText });
  const seen = new Set();
  const found = [];
  for (const { label, parts } of patterns) {
    for (const file of expandPattern(parts, { ...fsx, join: options.join ?? path.join })) {
      const real = fsx.realpath(file);
      if (seen.has(real)) continue;
      seen.add(real);
      const s = fsx.stat(file);
      found.push({ path: file, label, size: s.size, mtimeMs: s.mtimeMs });
    }
  }
  return found.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

/** 給使用者看的搜尋位置說明（未展開萬用字元） */
export function describePatterns(options = {}) {
  const pj = path[(options.platform ?? process.platform) === 'win32' ? 'win32' : 'posix'];
  return candidatePatterns(options).map(({ label, parts }) => ({
    label,
    path: pj.join(...parts.map((p) => (p === ANY ? '*' : p))),
  }));
}
