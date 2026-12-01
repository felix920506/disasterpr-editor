/**
 * 建置單一執行檔（Node.js Single Executable Application）：npm run build:exe
 *
 * 1. 用 esbuild 把機器人（含 discord.js 等套件與 ../js 的核心邏輯）打包成單一 CommonJS 檔案
 * 2. 產生 SEA blob，注入到目前使用的 node 執行檔的副本中
 * 3. 在 dist/<名稱>/ 放入執行檔、.env.example、使用說明與第三方授權
 *
 * 產生的執行檔只能在與建置環境相同的作業系統與 CPU 架構上執行，
 * 因此 Windows 版需要在 Windows 上建置（見 .github/workflows/bot-exe.yml）。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const WORK = path.join(DIST, 'work');
const PLATFORM = { win32: 'windows', darwin: 'macos', linux: 'linux' }[process.platform] ?? process.platform;
const NAME = `disasterpr-bot-${PLATFORM}-${process.arch}`;
const OUT = path.join(DIST, NAME);
const EXE = path.join(OUT, process.platform === 'win32' ? 'disasterpr-bot.exe' : 'disasterpr-bot');
const SEA_FUSE = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2';

function run(cmd, args, options = {}) {
  execFileSync(cmd, args, { stdio: 'inherit', ...options });
}

fs.rmSync(DIST, { recursive: true, force: true });
fs.mkdirSync(WORK, { recursive: true });
fs.mkdirSync(OUT, { recursive: true });

// 1. 打包
const bundle = path.join(WORK, 'disasterpr-bot.cjs');
await build({
  entryPoints: [path.join(ROOT, 'src/index.js')],
  outfile: bundle,
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'cjs',
  // discord.js 的選用加速套件，未安裝時會自動略過
  external: ['zlib-sync', 'bufferutil', 'utf-8-validate'],
  // 版本號由 CI 在建置時以 BOT_VERSION 傳入（見 ../scripts/build-version.mjs）
  define: { __BOT_VERSION__: JSON.stringify(process.env.BOT_VERSION ?? '') },
  logLevel: 'warning',
  // config.js、restore.js 只在非執行檔模式使用 import.meta.url
  logOverride: { 'empty-import-meta': 'silent' },
});

// 2. 產生 SEA blob 並注入
const blob = path.join(WORK, 'sea-prep.blob');
const seaConfig = path.join(WORK, 'sea-config.json');
fs.writeFileSync(seaConfig, JSON.stringify({
  main: bundle,
  output: blob,
  disableExperimentalSEAWarning: true,
  useSnapshot: false,
  useCodeCache: false,
}));
run(process.execPath, ['--experimental-sea-config', seaConfig]);

fs.copyFileSync(process.execPath, EXE);
fs.chmodSync(EXE, 0o755);
if (process.platform === 'darwin') run('codesign', ['--remove-signature', EXE]);
if (process.platform === 'win32') {
  // 移除 node.exe 原本的簽章（注入後簽章會失效）；找不到 signtool 時略過
  try {
    execFileSync('signtool', ['remove', '/s', EXE], { stdio: 'ignore' });
  } catch { /* 選用步驟 */ }
}
const postject = path.join(ROOT, 'node_modules/postject/dist/cli.js');
run(process.execPath, [
  postject, EXE, 'NODE_SEA_BLOB', blob,
  '--sentinel-fuse', SEA_FUSE,
  ...(process.platform === 'darwin' ? ['--macho-segment-name', 'NODE_SEA'] : []),
]);
if (process.platform === 'darwin') run('codesign', ['--sign', '-', EXE]);

// 3. 附帶檔案
fs.copyFileSync(path.join(ROOT, '.env.example'), path.join(OUT, '.env.example'));
fs.copyFileSync(path.join(ROOT, 'packaging/README.txt'), path.join(OUT, 'README.txt'));
fs.writeFileSync(path.join(OUT, 'THIRD_PARTY_NOTICES.txt'), thirdPartyNotices());

fs.rmSync(WORK, { recursive: true, force: true });
console.log(`已建置 ${path.relative(ROOT, EXE)}`);

/** 列出打包進執行檔的套件與授權（含 Node.js 本身） */
function thirdPartyNotices() {
  const sections = [];
  const licenseText = (dir) => {
    const file = fs.readdirSync(dir).find((f) => /^(licen[cs]e|copying)(\.|$)/i.test(f));
    return file ? fs.readFileSync(path.join(dir, file), 'utf8').trim() : null;
  };

  const nodeLicense = path.join(path.dirname(process.execPath), '..', 'LICENSE');
  sections.push(`Node.js ${process.version}\n${fs.existsSync(nodeLicense)
    ? fs.readFileSync(nodeLicense, 'utf8').trim()
    : 'MIT License — https://github.com/nodejs/node/blob/main/LICENSE'}`);

  const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8'));
  const entries = Object.entries(lock.packages)
    .filter(([key, info]) => key.startsWith('node_modules/') && !info.dev && !info.optional)
    .sort(([a], [b]) => a.localeCompare(b));
  for (const [key, info] of entries) {
    const dir = path.join(ROOT, key);
    const name = key.slice(key.lastIndexOf('node_modules/') + 'node_modules/'.length);
    const text = fs.existsSync(dir) ? licenseText(dir) : null;
    sections.push(`${name} ${info.version}（${info.license ?? '未標示授權'}）${text ? `\n\n${text}` : ''}`);
  }
  return `本程式包含以下第三方軟體：\n\n${sections.join(`\n\n${'='.repeat(72)}\n\n`)}\n`;
}
