/**
 * 桌面版（Electron）主程序。
 *
 * 介面直接沿用網頁版（index.html、css、js、assets），透過 app:// 協定載入，
 * 讓 ES Module 與 Local Storage 都能正常運作。桌面版額外提供：
 * - 經使用者同意後，自動尋找並讀取本機的遊戲設定檔與 Steam 工作坊卡包（搜尋與讀取不會修改任何檔案；
 *   工作坊卡包只讀取，永遠不會寫入）。
 * - 使用者按下「儲存」並在系統對話框確認後，把編輯好的設定檔寫回原檔案或另存新檔；
 *   覆寫前會先備份原檔。
 * - 從 GitHub Releases 檢查是否有新版本（只通知，不會自動下載或安裝）。
 */
import { app, BrowserWindow, dialog, ipcMain, net, protocol, shell } from 'electron';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { findSettingsFiles, describePatterns } from './gamepaths.js';
import { findWorkshopDirs, readWorkshopDir, readWorkshopDirs, describeWorkshopLocations, parseRegQuery } from './workshop.js';
import { checkForUpdate, commitUrl, describeBuild } from '../js/update.js';
import { currentMtime, writeSettingsFile } from './settingsfile.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCHEME = 'app';
const HOST = 'editor';
const START_URL = `${SCHEME}://${HOST}/index.html`;
/** 可以從 app:// 讀取的檔案與資料夾 */
const PUBLIC = ['index.html', 'css', 'js', 'assets'];
/** 設定檔大小上限，避免誤選巨大檔案 */
const MAX_SETTINGS_BYTES = 32 * 1024 * 1024;

protocol.registerSchemesAsPrivileged([
  { scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

/* ------------------------------------------------------------------ */
/* 讀取設定檔的同意                                                    */
/* ------------------------------------------------------------------ */

const consentFile = () => path.join(app.getPath('userData'), 'consent.json');

async function loadConsent() {
  try {
    return JSON.parse(await fs.readFile(consentFile(), 'utf8')).readGameSettings === true;
  } catch {
    return false;
  }
}

async function saveConsent(value) {
  if (value) {
    await fs.mkdir(path.dirname(consentFile()), { recursive: true });
    await fs.writeFile(consentFile(), JSON.stringify({ readGameSettings: true, at: new Date().toISOString() }));
  } else {
    await fs.rm(consentFile(), { force: true });
  }
}

/** 詢問使用者是否允許搜尋並讀取遊戲設定檔；已記住同意時直接回傳 true */
async function ensureConsent(win) {
  if (await loadConsent()) return true;
  const locations = [...describePatterns(), ...describeWorkshopLocations()].map((x) => `・${x.label}：${x.path}`).join('\n');
  const { response, checkboxChecked } = await dialog.showMessageBox(win, {
    type: 'question',
    title: '讀取遊戲設定檔',
    message: '要允許編輯器搜尋並讀取《災難公關》的設定檔與工作坊卡包嗎？',
    detail:
      '編輯器會在以下位置尋找 settings.json 與 Steam 工作坊訂閱的卡包（pack.json），並讀取其中的卡包資料。' +
      '搜尋與讀取不會修改或上傳任何檔案；工作坊卡包只會讀取。只有在你按下「儲存」並再次確認後，才會寫回設定檔。\n\n' + locations,
    buttons: ['允許', '不允許'],
    defaultId: 0,
    cancelId: 1,
    checkboxLabel: '記住我的選擇，下次不再詢問',
    checkboxChecked: false,
    noLink: true,
  });
  if (response !== 0) return false;
  if (checkboxChecked) await saveConsent(true);
  return true;
}

/* ------------------------------------------------------------------ */
/* Steam 工作坊                                                        */
/* ------------------------------------------------------------------ */

/** 使用者自行選擇的工作坊資料夾（選擇即視為同意讀取，會記住） */
const workshopDirsFile = () => path.join(app.getPath('userData'), 'workshop-dirs.json');

async function loadChosenWorkshopDirs() {
  try {
    const dirs = JSON.parse(await fs.readFile(workshopDirsFile(), 'utf8')).dirs;
    return Array.isArray(dirs) ? dirs.filter((d) => typeof d === 'string' && path.isAbsolute(d)) : [];
  } catch {
    return [];
  }
}

async function saveChosenWorkshopDirs(dirs) {
  await fs.mkdir(path.dirname(workshopDirsFile()), { recursive: true });
  await fs.writeFile(workshopDirsFile(), JSON.stringify({ dirs }));
}

/** Windows：從登錄檔讀取 Steam 的安裝位置 */
function windowsSteamPath() {
  if (process.platform !== 'win32') return null;
  for (const [key, name] of [['HKCU\\Software\\Valve\\Steam', 'SteamPath'], ['HKLM\\SOFTWARE\\WOW6432Node\\Valve\\Steam', 'InstallPath']]) {
    try {
      const out = execFileSync('reg', ['query', key, '/v', name], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
      const value = parseRegQuery(out, name);
      if (value) return value;
    } catch { /* 沒有這個登錄機碼 */ }
  }
  return null;
}

/** 讀取到的工作坊卡包；介面只能透過 fileId 要求在資料夾中顯示這些卡包 */
const workshopItems = new Map();

/** 整理成介面需要的資料（不包含主程序以外用不到的資訊） */
function workshopResult(dirs, items) {
  workshopItems.clear();
  for (const item of items) if (item.fileId) workshopItems.set(item.fileId, item);
  return {
    consent: true,
    dirs,
    items: items.map(({ fileId, dir, mtimeMs, data, error }) => ({ fileId, dir, mtimeMs, data, error })),
  };
}

async function scanWorkshop() {
  const settingsFiles = [...allowedFiles, ...findSettingsFiles().map((f) => f.path)];
  const found = findWorkshopDirs({ settingsFiles, windowsSteamPath });
  const chosen = (await loadChosenWorkshopDirs()).map((p) => ({ label: '自行選擇', path: p }));
  const dirs = [...found, ...chosen.filter((c) => !found.some((f) => f.path === c.path))];
  return workshopResult(dirs, readWorkshopDirs(dirs.map((d) => d.path)));
}

/** 只讀取使用者自行選擇過的資料夾（未同意自動搜尋時） */
async function readChosenWorkshop() {
  const dirs = (await loadChosenWorkshopDirs()).map((p) => ({ label: '自行選擇', path: p }));
  return workshopResult(dirs, readWorkshopDirs(dirs.map((d) => d.path)));
}

/* ------------------------------------------------------------------ */
/* IPC                                                                  */
/* ------------------------------------------------------------------ */

/** 介面只能讀取主程序找到或使用者親自選擇的檔案 */
const allowedFiles = new Set();

async function readSettingsFile(file) {
  const stat = await fs.stat(file);
  if (!stat.isFile()) throw new Error('不是檔案');
  if (stat.size > MAX_SETTINGS_BYTES) throw new Error('檔案太大，不像是遊戲設定檔');
  const text = await fs.readFile(file, 'utf8');
  return { path: file, name: path.basename(file), text, mtimeMs: stat.mtimeMs };
}

function senderWindow(event) {
  return BrowserWindow.fromWebContents(event.sender);
}

/** 覆寫前的備份位置（放在應用程式資料夾，不會弄亂遊戲資料夾） */
const backupDir = () => path.join(app.getPath('userData'), 'backups');

function saveResult(saved) {
  allowedFiles.add(saved.path);
  return { saved: true, ...saved };
}

/** 覆寫原本的設定檔前，以系統對話框再次確認 */
async function confirmOverwrite(win, file, expectedMtimeMs) {
  const mtime = await currentMtime(file);
  const changed = mtime !== null && typeof expectedMtimeMs === 'number' && Math.abs(mtime - expectedMtimeMs) > 1;
  const lines = [file, ''];
  if (mtime === null) lines.push('這個位置目前沒有檔案，將會建立新的設定檔。');
  if (changed) {
    lines.push('⚠️ 這個檔案在編輯器讀取之後被修改過（可能是遊戲寫入的）。儲存會蓋掉那些變更；若要保留，請取消並先「重新讀取」。', '');
  }
  lines.push('請先關閉遊戲：遊戲執行中會覆蓋設定檔，而且不會重新讀取，儲存後要重開遊戲才會生效。');
  if (mtime !== null) lines.push(`原本的檔案會先備份到：${backupDir()}`);
  const { response } = await dialog.showMessageBox(win, {
    type: changed ? 'warning' : 'question',
    title: '儲存設定檔',
    message: '要把編輯結果寫入這個設定檔嗎？',
    detail: lines.join('\n'),
    buttons: ['儲存', '取消'],
    defaultId: changed ? 1 : 0,
    cancelId: 1,
    noLink: true,
  });
  return response === 0;
}

function registerIpc() {
  const trusted = (event) => {
    try {
      // 自訂協定在 Node.js 的 URL 中 origin 為 'null'，因此分別比對協定與主機
      const url = new URL(event.senderFrame?.url ?? '');
      return url.protocol === `${SCHEME}:` && url.host === HOST;
    } catch {
      return false;
    }
  };
  const handle = (channel, fn) => ipcMain.handle(channel, (event, ...args) => {
    if (!trusted(event)) throw new Error('拒絕來自外部頁面的要求');
    return fn(event, ...args);
  });

  handle('desktop:info', async () => ({
    platform: process.platform,
    version: app.getVersion(),
    build: buildInfo(),
    consent: await loadConsent(),
    locations: describePatterns(),
  }));

  // 搜尋設定檔：需要使用者同意
  handle('desktop:find', async (event) => {
    if (!(await ensureConsent(senderWindow(event)))) return { consent: false, files: [] };
    const files = findSettingsFiles();
    for (const f of files) allowedFiles.add(f.path);
    return { consent: true, files };
  });

  handle('desktop:read', async (_event, file) => {
    if (typeof file !== 'string' || !allowedFiles.has(file)) {
      throw new Error('只能讀取搜尋到或自行選擇的設定檔');
    }
    return readSettingsFile(file);
  });

  // 使用者在系統對話框中親自選擇檔案，視為同意讀取該檔案
  handle('desktop:choose', async (event, defaultPath) => {
    // 預設路徑只決定對話框一開始顯示的位置，不會讀取任何檔案
    const def = typeof defaultPath === 'string' && path.isAbsolute(defaultPath) ? defaultPath : findDefaultDir();
    const { canceled, filePaths } = await dialog.showOpenDialog(senderWindow(event), {
      title: '選擇遊戲設定檔',
      defaultPath: def,
      properties: ['openFile', 'showHiddenFiles'],
      filters: [{ name: '遊戲設定檔', extensions: ['json'] }, { name: '所有檔案', extensions: ['*'] }],
    });
    if (canceled || !filePaths[0]) return null;
    allowedFiles.add(filePaths[0]);
    return readSettingsFile(filePaths[0]);
  });

  // 搜尋並讀取 Steam 工作坊卡包：需要使用者同意（與設定檔共用）
  handle('desktop:workshop', async (event) => {
    if (!(await ensureConsent(senderWindow(event)))) return { ...(await readChosenWorkshop()), consent: false };
    return scanWorkshop();
  });

  // 使用者在系統對話框中親自選擇工作坊資料夾，視為同意讀取該資料夾
  handle('desktop:workshop-choose', async (event) => {
    const { canceled, filePaths } = await dialog.showOpenDialog(senderWindow(event), {
      title: '選擇 Steam 工作坊資料夾（workshop/content/2976890）',
      defaultPath: app.getPath('home'),
      properties: ['openDirectory', 'showHiddenFiles'],
    });
    if (canceled || !filePaths[0]) return null;
    const dir = filePaths[0];
    if (!readWorkshopDir(dir).length) throw new Error('這個資料夾中找不到工作坊卡包（pack.json）');
    const chosen = await loadChosenWorkshopDirs();
    if (!chosen.includes(dir)) await saveChosenWorkshopDirs([...chosen, dir]);
    // 已同意時一併搜尋其他位置；未同意時只讀取選擇的資料夾
    return (await loadConsent()) ? scanWorkshop() : readChosenWorkshop();
  });

  handle('desktop:workshop-reveal', async (_event, fileId) => {
    const item = typeof fileId === 'string' ? workshopItems.get(fileId) : null;
    if (item) shell.showItemInFolder(item.packPath);
  });

  handle('desktop:check-update', () => checkUpdate());

  // 寫回原本的設定檔：每次都以系統對話框確認，並先備份原檔
  handle('desktop:save', async (event, file, text, expectedMtimeMs) => {
    if (typeof file !== 'string' || !path.isAbsolute(file) || !/\.json$/i.test(file)) {
      throw new Error('設定檔路徑不正確');
    }
    if (!(await confirmOverwrite(senderWindow(event), file, expectedMtimeMs))) return { saved: false };
    return saveResult(await writeSettingsFile(file, text, { backupDir: backupDir() }));
  });

  // 另存新檔：由使用者在系統對話框選擇位置（覆寫既有檔案時由系統對話框確認，並先備份）
  handle('desktop:save-as', async (event, text, defaultPath) => {
    const def = typeof defaultPath === 'string' && path.isAbsolute(defaultPath)
      ? defaultPath
      : path.join(findDefaultDir(), typeof defaultPath === 'string' && defaultPath ? path.basename(defaultPath) : 'settings.json');
    const { canceled, filePath } = await dialog.showSaveDialog(senderWindow(event), {
      title: '另存設定檔',
      defaultPath: def,
      properties: ['showHiddenFiles', 'showOverwriteConfirmation', 'createDirectory'],
      filters: [{ name: '遊戲設定檔', extensions: ['json'] }, { name: '所有檔案', extensions: ['*'] }],
    });
    if (canceled || !filePath) return { saved: false };
    return saveResult(await writeSettingsFile(filePath, text, { backupDir: backupDir() }));
  });

  handle('desktop:revoke', async () => {
    await saveConsent(false);
    await fs.rm(workshopDirsFile(), { force: true });
    return true;
  });

  handle('desktop:reveal', async (_event, file) => {
    // 只是在檔案管理員中標示檔案，不會開啟或執行
    if (typeof file === 'string' && path.isAbsolute(file) && /\.json$/i.test(file)) shell.showItemInFolder(file);
  });
}

/* ------------------------------------------------------------------ */
/* 檢查更新                                                            */
/* ------------------------------------------------------------------ */

/** 這個平台的安裝檔；最新版本已上傳這個檔案時才通知更新 */
const PLATFORM_ASSET = { win32: /\.exe$/i, darwin: /-mac\.zip$/i, linux: /\.AppImage$/i }[process.platform] ?? null;

/**
 * 這次建置的版本。版本號由 CI 在建置時填入 package.json（見 scripts/build-version.mjs）：
 * 正式版本為標籤的版本號，開發版本為 0.0.0-dev-<commit>。
 * 直接以 electron . 執行時一律視為開發版本。
 */
function buildInfo() {
  const build = describeBuild(app.isPackaged ? app.getVersion() : '');
  return { ...build, commitUrl: build.commit ? commitUrl(build.commit) : null };
}

async function checkUpdate() {
  const build = buildInfo();
  // 開發版本沒有可以比較的版本號，不檢查
  if (build.dev) return { status: 'dev', current: build.label };
  try {
    const result = await checkForUpdate({
      currentVersion: build.version,
      fetch: (url, init) => net.fetch(url, init),
      hasAsset: PLATFORM_ASSET ? (name) => PLATFORM_ASSET.test(name) : null,
      userAgent: `disasterpr-editor-desktop/${app.getVersion()}`,
    });
    return { status: result.available ? 'available' : 'latest', ...result };
  } catch (err) {
    return { status: 'error', current: build.version, message: err?.message ?? String(err) };
  }
}

/** 檔案選擇對話框的預設位置：家目錄（Windows 為 LocalLow） */
function findDefaultDir() {
  if (process.platform === 'win32') {
    return path.join(app.getPath('home'), 'AppData', 'LocalLow');
  }
  return app.getPath('home');
}

/* ------------------------------------------------------------------ */
/* 視窗與協定                                                          */
/* ------------------------------------------------------------------ */

function registerProtocol() {
  protocol.handle(SCHEME, async (request) => {
    const url = new URL(request.url);
    if (url.host !== HOST) return new Response('Not found', { status: 404 });
    const rel = path.posix.normalize(decodeURIComponent(url.pathname)).replace(/^\/+/, '') || 'index.html';
    const top = rel.split('/')[0];
    if (rel.includes('..') || !PUBLIC.includes(top)) return new Response('Not found', { status: 404 });
    const file = path.join(ROOT, ...rel.split('/'));
    try {
      return await net.fetch(pathToFileURL(file).toString());
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 360,
    minHeight: 480,
    title: '災難公關卡包編輯器',
    backgroundColor: '#286679',
    webPreferences: {
      preload: path.join(ROOT, 'desktop', 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });

  // 外部連結用系統瀏覽器開啟，視窗本身只顯示編輯器
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith(`${SCHEME}://${HOST}/`)) {
      event.preventDefault();
      if (/^https?:\/\//.test(url)) shell.openExternal(url);
    }
  });

  win.loadURL(START_URL);
  return win;
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const [win] = BrowserWindow.getAllWindows();
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });

  app.whenReady().then(() => {
    registerProtocol();
    registerIpc();
    createWindow();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
