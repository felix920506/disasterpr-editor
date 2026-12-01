/**
 * 機器人的版本。
 *
 * 版本號由 CI 在建置時填入（見 ../../scripts/build-version.mjs）：單一執行檔由 esbuild 的 define 寫入
 * __BOT_VERSION__，Docker 映像檔則設定 BOT_VERSION 環境變數。推送 v* 標籤時為標籤的版本號，
 * 其他建置為開發版本 0.0.0-dev-<commit>。直接以 Node.js 執行原始碼時沒有版本號，視為開發版本。
 */
import { describeBuild } from '../../js/update.js';

/* global __BOT_VERSION__ */
const built = typeof __BOT_VERSION__ === 'string' ? __BOT_VERSION__ : '';

/** @type {{ dev: boolean, version: string|null, commit: string|null, label: string }} */
export const BUILD = describeBuild(built || process.env.BOT_VERSION || '');
