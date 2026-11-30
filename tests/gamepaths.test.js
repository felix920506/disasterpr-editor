import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {
  ANY,
  candidatePatterns,
  describePatterns,
  expandPattern,
  findSettingsFiles,
  parseLibraryFolders,
} from '../desktop/gamepaths.js';

/** 以路徑清單模擬檔案系統（posix） */
function fakeFs(files, extra = {}) {
  const set = new Set(files);
  return {
    readdir(dir) {
      const prefix = dir.endsWith('/') ? dir : `${dir}/`;
      const names = new Set();
      for (const f of set) {
        if (f.startsWith(prefix)) {
          const rest = f.slice(prefix.length).split('/');
          if (rest.length > 1) names.add(rest[0]);
        }
      }
      if (!names.size) throw new Error('ENOENT');
      return [...names];
    },
    stat: (f) => (set.has(f) ? { size: 10, mtimeMs: extra.mtime?.[f] ?? 1 } : null),
    readText: (f) => extra.text?.[f] ?? null,
    realpath: (p) => extra.links?.[p] ?? p,
  };
}

const TAIL = 'AppData/LocalLow/TamaniDamani/DisasterPRPlus/settings.json';

test('Windows 使用 USERPROFILE 下的 LocalLow', () => {
  const [p] = describePatterns({ platform: 'win32', home: 'C:\\Users\\a', env: { USERPROFILE: 'C:\\Users\\b' } });
  assert.equal(p.path, 'C:\\Users\\b\\AppData\\LocalLow\\TamaniDamani\\DisasterPRPlus\\settings.json');
});

test('macOS 搜尋所有 CrossOver 容器與使用者', () => {
  const home = '/Users/user';
  const file = `${home}/Library/Application Support/CrossOver/Bottles/Steam/drive_c/users/crossover/${TAIL}`;
  const fs = fakeFs([file, `${home}/Library/Application Support/CrossOver/Bottles/Other/drive_c/users/crossover/x.txt`]);
  const found = findSettingsFiles({ platform: 'darwin', home, env: {}, fs, join: path.posix.join });
  assert.deepEqual(found.map((f) => [f.label, f.path]), [['CrossOver', file]]);
});

test('Linux 搜尋 Steam Proton（含 libraryfolders.vdf 中的其他遊戲庫）並依修改時間排序', () => {
  const home = '/home/u';
  const a = `${home}/.local/share/Steam/steamapps/compatdata/123/pfx/drive_c/users/steamuser/${TAIL}`;
  const b = `/mnt/games/steamapps/compatdata/456/pfx/drive_c/users/steamuser/${TAIL}`;
  const vdf = '"libraryfolders"\n{\n "0" { "path" "/home/u/.local/share/Steam" }\n "1" { "path" "/mnt/games" }\n}';
  const fs = fakeFs([a, b], {
    text: { [`${home}/.local/share/Steam/steamapps/libraryfolders.vdf`]: vdf },
    mtime: { [a]: 1, [b]: 5 },
  });
  const found = findSettingsFiles({ platform: 'linux', home, env: {}, fs, join: path.posix.join });
  assert.deepEqual(found.map((f) => f.path), [b, a]);
  assert.ok(found.every((f) => f.label === 'Steam Proton'));
});

test('同一個檔案經由符號連結找到多次時只列一次', () => {
  const home = '/home/u';
  const real = `${home}/.local/share/Steam/steamapps/compatdata/1/pfx/drive_c/users/steamuser/${TAIL}`;
  const link = `${home}/.steam/steam/steamapps/compatdata/1/pfx/drive_c/users/steamuser/${TAIL}`;
  const fs = fakeFs([real, link], { links: { [link]: real } });
  const found = findSettingsFiles({ platform: 'linux', home, env: {}, fs, join: path.posix.join });
  assert.equal(found.length, 1);
});

test('Linux 原生版使用 XDG_CONFIG_HOME', () => {
  const pats = describePatterns({ platform: 'linux', home: '/home/u', env: { XDG_CONFIG_HOME: '/cfg' }, readText: () => null });
  assert.ok(pats.some((p) => p.path === '/cfg/unity3d/TamaniDamani/DisasterPRPlus/settings.json'));
});

test('parseLibraryFolders 讀取路徑並處理跳脫字元', () => {
  assert.deepEqual(parseLibraryFolders('"path"\t\t"D:\\\\SteamLibrary"\n"path" "/a b"'), ['D:\\SteamLibrary', '/a b']);
});

test('expandPattern 在資料夾不存在時回傳空陣列', () => {
  const fs = fakeFs([]);
  assert.deepEqual(expandPattern(['/', 'nope', ANY, 'settings.json'], { ...fs, join: path.posix.join }), []);
});

test('candidatePatterns 在 macOS 包含 CrossOver 萬用字元樣式', () => {
  const pats = candidatePatterns({ platform: 'darwin', home: '/Users/u', env: {} });
  const cx = pats.find((p) => p.label === 'CrossOver');
  assert.equal(cx.parts.filter((x) => x === ANY).length, 2);
});
