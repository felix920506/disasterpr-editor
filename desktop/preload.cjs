/**
 * 桌面版預載腳本：只暴露少數讀取設定檔與檢查更新用的函式給網頁介面。
 * 網頁版沒有 window.desktop，介面會自動隱藏桌面版專用功能。
 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktop', {
  /**
   * @returns {Promise<{ platform, version, consent, locations: { label, path }[],
   *   build: { dev: boolean, version: string|null, commit: string|null, label: string, commitUrl: string|null } }>}
   */
  info: () => ipcRenderer.invoke('desktop:info'),
  /** 詢問同意後搜尋設定檔 @returns {Promise<{ consent: boolean, files: { path, label, size, mtimeMs }[] }>} */
  findSettings: () => ipcRenderer.invoke('desktop:find'),
  /** 讀取搜尋到的設定檔 @returns {Promise<{ path, name, text, mtimeMs }>} */
  readSettings: (file) => ipcRenderer.invoke('desktop:read', file),
  /** 以系統對話框選擇設定檔 @returns {Promise<{ path, name, text, mtimeMs } | null>} */
  chooseSettings: (defaultPath) => ipcRenderer.invoke('desktop:choose', defaultPath),
  /** 取消「記住同意」 */
  revokeConsent: () => ipcRenderer.invoke('desktop:revoke'),
  /**
   * 從 GitHub 檢查是否有新版本
   * @returns {Promise<{ status: 'available'|'latest'|'dev'|'error', current, latest?, tag?, name?, url?, message? }>}
   */
  checkUpdate: () => ipcRenderer.invoke('desktop:check-update'),
  /** 在檔案管理員中顯示設定檔 */
  revealSettings: (file) => ipcRenderer.invoke('desktop:reveal', file),
});
