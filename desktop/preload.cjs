/**
 * 桌面版預載腳本：只暴露少數讀取設定檔與工作坊卡包用的函式給網頁介面。
 * 網頁版沒有 window.desktop，介面會自動隱藏桌面版專用功能。
 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktop', {
  /** @returns {Promise<{ platform, version, consent, locations: { label, path }[] }>} */
  info: () => ipcRenderer.invoke('desktop:info'),
  /** 詢問同意後搜尋設定檔 @returns {Promise<{ consent: boolean, files: { path, label, size, mtimeMs }[] }>} */
  findSettings: () => ipcRenderer.invoke('desktop:find'),
  /** 讀取搜尋到的設定檔 @returns {Promise<{ path, name, text, mtimeMs }>} */
  readSettings: (file) => ipcRenderer.invoke('desktop:read', file),
  /** 以系統對話框選擇設定檔 @returns {Promise<{ path, name, text, mtimeMs } | null>} */
  chooseSettings: (defaultPath) => ipcRenderer.invoke('desktop:choose', defaultPath),
  /**
   * 詢問同意後搜尋並讀取 Steam 工作坊卡包（只讀取）
   * @returns {Promise<{ consent: boolean, dirs: { label, path }[], items: { fileId, dir, mtimeMs, data?, error? }[] }>}
   */
  findWorkshop: () => ipcRenderer.invoke('desktop:workshop'),
  /** 以系統對話框選擇工作坊資料夾 @returns {Promise<同 findWorkshop | null>} */
  chooseWorkshop: () => ipcRenderer.invoke('desktop:workshop-choose'),
  /** 在檔案管理員中顯示工作坊卡包 */
  revealWorkshop: (fileId) => ipcRenderer.invoke('desktop:workshop-reveal', fileId),
  /** 取消「記住同意」（也會忘記自行選擇的工作坊資料夾） */
  revokeConsent: () => ipcRenderer.invoke('desktop:revoke'),
  /** 在檔案管理員中顯示設定檔 */
  revealSettings: (file) => ipcRenderer.invoke('desktop:reveal', file),
});
