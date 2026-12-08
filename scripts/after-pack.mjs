// macOS 只會從 .lproj/InfoPlist.strings 讀取本地化的顯示名稱（需搭配 Info.plist 的
// LSHasLocalizedDisplayName，且 Info.plist 的 CFBundleDisplayName 要和 .app 檔名一致），
// 因此在每個語系資料夾寫入 package.json 頂層的中文 productName。
// App 的檔名與路徑仍維持 build.productName（DisasterPR Editor）。
import { readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

export default async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin') return;
  const { productFilename } = context.packager.appInfo;
  const displayName = context.packager.info.metadata.productName;
  if (!displayName) return;
  const resources = path.join(context.appOutDir, `${productFilename}.app`, 'Contents', 'Resources');
  const content = `"CFBundleDisplayName" = ${JSON.stringify(displayName)};\n`;
  for (const entry of await readdir(resources)) {
    if (entry.endsWith('.lproj')) {
      await writeFile(path.join(resources, entry, 'InfoPlist.strings'), content, 'utf8');
    }
  }
}
