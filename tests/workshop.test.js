import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {
  parseVdf,
  libraryFoldersFromVdf,
  winePrefixOf,
  wineToHostPath,
  parseRegQuery,
  steamRoots,
  findWorkshopDirs,
  readWorkshopDir,
  readWorkshopDirs,
  MAX_PACK_BYTES,
} from '../desktop/workshop.js';
import { workshopInfo, workshopToPack } from '../js/workshop.js';
import { parseSettings, parseCommunitySelection, communityStatus } from '../js/settings.js';

/** 以檔案內容對照表模擬檔案系統（posix）；資料夾由檔案路徑推得 */
function fakeFs(files, { size = {}, links = {} } = {}) {
  const paths = Object.keys(files);
  return {
    readdir(dir) {
      const prefix = dir.endsWith('/') ? dir : `${dir}/`;
      const names = new Set();
      for (const f of paths) {
        if (f.startsWith(prefix)) {
          const rest = f.slice(prefix.length).split('/');
          if (rest.length > 1) names.add(rest[0]);
        }
      }
      if (!names.size && !paths.some((f) => f.startsWith(prefix))) throw new Error('ENOENT');
      return [...names];
    },
    stat: (f) => (f in files ? { size: size[f] ?? files[f].length, mtimeMs: 1 } : null),
    readText: (f) => (f in files ? files[f] : null),
    realpath: (p) => links[p] ?? p,
  };
}

const pj = path.posix.join;
const PACK = JSON.stringify({
  workshopFileId: 3794966619,
  title: '測試卡包',
  description: '說明',
  mode: 0,
  tags: ['Memes'],
  generalAnswers: ['答案一', '答案二'],
  generalQuestions: [{ segmentA: '我是', segmentB: '，所以', segmentC: '。' }],
  imageAnswers: [],
  imageQuestions: [],
});

const LIBRARY_VDF = `"libraryfolders"
{
	"0"
	{
		"path"		"C:\\\\Program Files (x86)\\\\Steam"
		"apps"
		{
			"228980"		"1"
		}
	}
	"1"
	{
		"path"		"D:\\\\SteamLibrary"
		"apps"
		{
			"2976890"		"256031186"
		}
	}
}`;

test('parseVdf 解析巢狀結構、跳脫字元與註解', () => {
  const v = parseVdf('// 註解\n"a" { "b" "c\\\\d" "e" { "f" "1" } }');
  assert.deepEqual(v, { a: { b: 'c\\d', e: { f: '1' } } });
});

test('libraryFoldersFromVdf 標示安裝了本遊戲的遊戲庫', () => {
  assert.deepEqual(libraryFoldersFromVdf(LIBRARY_VDF), [
    { path: 'C:\\Program Files (x86)\\Steam', hasApp: false },
    { path: 'D:\\SteamLibrary', hasApp: true },
  ]);
});

test('Wine 路徑對應', () => {
  const prefix = '/Users/u/Library/Application Support/CrossOver/Bottles/Steam';
  assert.equal(winePrefixOf(`${prefix}/drive_c/users/crossover/AppData/x.json`), prefix);
  assert.equal(winePrefixOf('/home/u/settings.json'), null);
  assert.equal(wineToHostPath(prefix, 'C:\\Program Files (x86)\\Steam'), `${prefix}/drive_c/Program Files (x86)/Steam`);
  assert.equal(wineToHostPath(prefix, 'D:\\SteamLibrary'), `${prefix}/dosdevices/d:/SteamLibrary`);
  assert.equal(wineToHostPath(prefix, '/not/windows'), null);
});

test('parseRegQuery 取出登錄值', () => {
  const out = '\r\nHKEY_CURRENT_USER\\Software\\Valve\\Steam\r\n    SteamPath    REG_SZ    c:/program files (x86)/steam\r\n\r\n';
  assert.equal(parseRegQuery(out, 'SteamPath'), 'c:/program files (x86)/steam');
  assert.equal(parseRegQuery('', 'SteamPath'), null);
});

test('Windows 先使用登錄檔中的 Steam 位置', () => {
  const roots = steamRoots({ platform: 'win32', env: {}, windowsSteamPath: () => 'E:/Steam' });
  assert.equal(roots[0].steam, 'E:\\Steam');
  assert.ok(roots.some((r) => r.steam === 'C:\\Program Files (x86)\\Steam'));
});

test('macOS：從 CrossOver 容器的 libraryfolders.vdf 找到其他磁碟機上的工作坊資料夾', () => {
  const home = '/Users/u';
  const prefix = `${home}/Library/Application Support/CrossOver/Bottles/Steam`;
  const steam = `${prefix}/drive_c/Program Files (x86)/Steam`;
  const content = `${prefix}/dosdevices/d:/SteamLibrary/steamapps/workshop/content/2976890`;
  const fs = fakeFs({
    [`${steam}/steamapps/libraryfolders.vdf`]: LIBRARY_VDF,
    [`${content}/111/pack.json`]: PACK,
  });
  const dirs = findWorkshopDirs({ platform: 'darwin', home, env: {}, fs });
  assert.deepEqual(dirs, [{ label: 'CrossOver（Steam）', path: content }]);
});

test('從設定檔所在的 Wine 容器尋找 Steam', () => {
  const prefix = '/home/u/games/wine';
  const content = `${prefix}/drive_c/Program Files (x86)/Steam/steamapps/workshop/content/2976890`;
  const fs = fakeFs({ [`${content}/5/pack.json`]: PACK });
  const dirs = findWorkshopDirs({
    platform: 'linux', home: '/home/u', env: {}, fs,
    settingsFiles: [`${prefix}/drive_c/users/u/AppData/LocalLow/TamaniDamani/DisasterPRPlus/settings.json`],
  });
  assert.deepEqual(dirs.map((d) => d.path), [content]);
});

test('Linux：原生 Steam 遊戲庫（Proton 共用）', () => {
  const content = '/mnt/games/steamapps/workshop/content/2976890';
  const fs = fakeFs({
    '/home/u/.local/share/Steam/steamapps/libraryfolders.vdf': '"libraryfolders" { "1" { "path" "/mnt/games" } }',
    [`${content}/5/pack.json`]: PACK,
  });
  const dirs = findWorkshopDirs({ platform: 'linux', home: '/home/u', env: {}, fs });
  assert.deepEqual(dirs.map((d) => d.path), [content]);
});

test('readWorkshopDir 讀取每個卡包，略過非數字資料夾並回報錯誤', () => {
  const dir = '/w/2976890';
  const fs = fakeFs({
    [`${dir}/111/pack.json`]: PACK,
    [`${dir}/222/pack.json`]: '{壞掉',
    [`${dir}/333/pack.json`]: 'x',
    [`${dir}/temp/pack.json`]: PACK,
    [`${dir}/444/other.txt`]: '',
  }, { size: { [`${dir}/333/pack.json`]: MAX_PACK_BYTES + 1 } });
  const items = readWorkshopDir(dir, { fs, join: pj });
  assert.deepEqual(items.map((i) => i.fileId).sort(), ['111', '222', '333']);
  assert.equal(items.find((i) => i.fileId === '111').data.title, '測試卡包');
  assert.match(items.find((i) => i.fileId === '222').error, /格式錯誤/);
  assert.match(items.find((i) => i.fileId === '333').error, /太大/);
});

test('readWorkshopDir 也接受單一卡包的資料夾', () => {
  const fs = fakeFs({ '/x/my-pack/pack.json': PACK });
  const [item] = readWorkshopDir('/x/my-pack', { fs, join: pj });
  assert.equal(item.fileId, '3794966619');
});

test('readWorkshopDirs 合併多個資料夾中相同 ID 的卡包', () => {
  const fs = fakeFs({ '/a/1/pack.json': PACK, '/b/1/pack.json': PACK, '/b/2/pack.json': PACK });
  assert.deepEqual(readWorkshopDirs(['/a', '/b'], { fs, join: pj }).map((i) => i.fileId), ['1', '2']);
});

test('workshopToPack 轉換為一般卡包格式', () => {
  const { pack } = workshopToPack(JSON.parse(PACK), { createdAt: 100 });
  assert.deepEqual(pack, {
    mode: 'general',
    label: '測試卡包',
    createdAt: 100,
    answers: ['答案一', '答案二'],
    questions: [{ segmentA: '我是', segmentB: '，所以', segmentC: '。' }],
    imageAnswers: [],
    imageQuestions: [],
  });
  assert.throws(() => workshopToPack({ title: 'x' }), /不是工作坊卡包/);
  assert.throws(() => workshopToPack({ generalAnswers: [1] }), /答案必須是字串/);
});

test('workshopInfo 統計數量並以資料夾名稱為 ID', () => {
  const info = workshopInfo(JSON.parse(PACK), '999');
  assert.equal(info.fileId, '999');
  assert.equal(info.questions, 1);
  assert.equal(info.answers, 2);
  assert.deepEqual(info.tags, ['Memes']);
});

test('設定檔中的工作坊啟用清單以字串讀取，不失去精度', () => {
  const text = '{"deckShelfData":"{\\"pages\\":[]}","selectedCommunityFileIds":[3794966619, 18446744073709551615],' +
    '"selectedCommunityGeneralFileIds":[3794966619],"selectedCommunityImageFileIds":[]}';
  const doc = parseSettings(text);
  assert.deepEqual(doc.community, {
    all: ['3794966619', '18446744073709551615'],
    general: ['3794966619'],
    image: [],
  });
  assert.deepEqual(communityStatus(doc, '3794966619'), { enabled: true, general: true, image: false });
  assert.deepEqual(communityStatus(doc, '1'), { enabled: false, general: false, image: false });
  assert.deepEqual(parseCommunitySelection('{"x":1}'), { all: [], general: [], image: [] });
});
