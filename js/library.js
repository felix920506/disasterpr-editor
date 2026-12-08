/**
 * 卡包庫：管理多個卡包並存放在瀏覽器 Local Storage（或任何相容的儲存空間）。
 *
 * 本模組不依賴 DOM。儲存空間只需提供 getItem(key) / setItem(key, value)，
 * 因此在 Node.js 中也可以傳入自訂物件使用。
 *
 * 儲存格式（JSON）：
 * {
 *   "version": 1,
 *   "activeId": "…",
 *   "entries": [
 *     { "id": "…", "importedStyle": "escaped" | "raw" | "ascii" | null,
 *       "updatedAt": 1700000000000,
 *       "origin": { "type": "import", "detail": "檔案名稱", "at": 1700000000000, "ref": "…", "edited": false },
 *       "pack": { …遊戲匯出格式的卡包… } }
 *   ]
 * }
 *
 * origin 記錄卡包最早是從哪裡來的（建立時寫入，之後編輯卡包內容不會改變，使用者可以手動修改）。
 * 舊版資料沒有 origin，讀取時視為「未記錄」。
 */
import { fromJSON, toJSON, clonePack, nowTimestamp, mergePacks, CardPackError } from './cardpack.js';

export const LIBRARY_VERSION = 1;
export const DEFAULT_LIBRARY_KEY = 'disasterpr-editor:library';

/* ------------------------------------------------------------------ */
/* 來源記錄                                                            */
/* ------------------------------------------------------------------ */

/** 卡包來源類型 */
export const OriginType = Object.freeze({
  NEW: 'new',
  IMPORT: 'import',
  SETTINGS: 'settings',
  WORKSHOP: 'workshop',
  DUPLICATE: 'duplicate',
  MERGE: 'merge',
  OTHER: 'other',
  UNKNOWN: 'unknown',
});

/** 來源類型的顯示名稱（依此順序列在選單中） */
export const ORIGIN_LABELS = Object.freeze({
  [OriginType.NEW]: '新建立',
  [OriginType.IMPORT]: '手動匯入',
  [OriginType.SETTINGS]: '遊戲設定檔',
  [OriginType.WORKSHOP]: 'Steam 工作坊',
  [OriginType.DUPLICATE]: '複製',
  [OriginType.MERGE]: '合併',
  [OriginType.OTHER]: '其他',
  [OriginType.UNKNOWN]: '未記錄',
});

/** 說明文字長度上限 */
export const ORIGIN_DETAIL_MAX = 500;

/**
 * 建立來源記錄。
 * @param {string} type OriginType
 * @param {string} [detail] 說明，例如檔案名稱、來源卡包名稱
 * @param {{at?: number, ref?: string}} [options] ref：機器可讀的來源識別（例如工作坊物品 ID）
 */
export function createOrigin(type, detail = '', { at = Date.now(), ref } = {}) {
  const origin = { type, detail: String(detail ?? '').slice(0, ORIGIN_DETAIL_MAX), at };
  if (ref !== undefined && ref !== null && ref !== '') origin.ref = String(ref);
  return origin;
}

/** 檢查並正規化來源記錄；格式不正確時回傳「未記錄」 */
export function normalizeOrigin(raw) {
  if (!raw || typeof raw !== 'object' || !Object.hasOwn(ORIGIN_LABELS, raw.type)) {
    return createOrigin(OriginType.UNKNOWN, '', { at: null });
  }
  const origin = createOrigin(raw.type, typeof raw.detail === 'string' ? raw.detail : '', {
    at: typeof raw.at === 'number' && Number.isFinite(raw.at) ? raw.at : null,
    ref: typeof raw.ref === 'string' ? raw.ref : undefined,
  });
  if (raw.edited === true) origin.edited = true;
  return origin;
}

/**
 * 手動修改來源。類型改變時清除 ref（不再指向原本的來源）；記錄時間保留。
 */
export function setOrigin(entry, { type, detail }) {
  if (!Object.hasOwn(ORIGIN_LABELS, type)) throw new CardPackError(`未知的來源類型：${type}`);
  const prev = normalizeOrigin(entry.origin);
  const origin = createOrigin(type, detail ?? '', {
    at: prev.at ?? Date.now(),
    ref: type === prev.type ? prev.ref : undefined,
  });
  origin.edited = true;
  entry.origin = origin;
  return origin;
}

/** 給使用者看的來源文字 */
export function describeOrigin(origin) {
  const o = normalizeOrigin(origin);
  const label = ORIGIN_LABELS[o.type];
  return o.detail ? `${label}：${o.detail}` : label;
}

/* ------------------------------------------------------------------ */
/* 卡包庫                                                              */
/* ------------------------------------------------------------------ */

/** 產生唯一 ID */
export function generateId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** 建立空的卡包庫 */
export function createLibrary() {
  return { version: LIBRARY_VERSION, activeId: null, entries: [] };
}

/**
 * 建立卡包項目。
 * @param {object} pack 卡包
 * @param {{importedStyle?: string|null, origin?: object}} [options] importedStyle：匯入時偵測到的格式；origin：來源記錄
 */
export function createEntry(pack, { importedStyle = null, origin = createOrigin(OriginType.UNKNOWN, '', { at: null }) } = {}) {
  return { id: generateId(), importedStyle, updatedAt: Date.now(), origin: normalizeOrigin(origin), pack };
}

/** 依 ID 取得項目 */
export function getEntry(library, id) {
  return library.entries.find((e) => e.id === id) ?? null;
}

/** 取得目前選取的項目（若 activeId 無效則回傳第一個） */
export function getActiveEntry(library) {
  return getEntry(library, library.activeId) ?? library.entries[0] ?? null;
}

/** 設定目前選取的項目 */
export function setActive(library, id) {
  if (!getEntry(library, id)) throw new CardPackError('找不到指定的卡包');
  library.activeId = id;
}

/**
 * 新增卡包到卡包庫。
 * @returns {object} 新項目
 */
export function addPack(library, pack, options = {}) {
  const entry = createEntry(pack, options);
  insertEntry(library, entry, options.index ?? library.entries.length);
  if (options.activate ?? true) library.activeId = entry.id;
  return entry;
}

/** 將項目插入指定位置（用於復原刪除） */
export function insertEntry(library, entry, index = library.entries.length) {
  const i = Math.max(0, Math.min(index, library.entries.length));
  library.entries.splice(i, 0, entry);
  return entry;
}

/**
 * 移除項目。若移除的是目前選取的項目，會自動選取相鄰項目。
 * @returns {{entry: object, index: number} | null}
 */
export function removeEntry(library, id) {
  const index = library.entries.findIndex((e) => e.id === id);
  if (index < 0) return null;
  const [entry] = library.entries.splice(index, 1);
  if (library.activeId === id) {
    const next = library.entries[index] ?? library.entries[index - 1] ?? null;
    library.activeId = next?.id ?? null;
  }
  return { entry, index };
}

/**
 * 複製項目，新項目會放在原項目之後並設為選取。
 * @param {string} [suffix] 加在卡包名稱後的文字
 */
export function duplicateEntry(library, id, suffix = '（副本）') {
  const source = getEntry(library, id);
  if (!source) throw new CardPackError('找不到指定的卡包');
  const pack = clonePack(source.pack);
  pack.label = `${pack.label}${suffix}`;
  pack.createdAt = nowTimestamp();
  return addPack(library, pack, {
    importedStyle: source.importedStyle,
    origin: createOrigin(OriginType.DUPLICATE, `「${source.pack.label || '未命名卡包'}」`),
    index: library.entries.indexOf(source) + 1,
  });
}

/**
 * 合併多個卡包為新卡包（剔除重複項目），新卡包放在第一個來源之後並設為選取。
 * @param {string[]} ids 依此順序合併
 * @param {{label?: string, removeSources?: boolean}} [options]
 * @returns {{entry: object, stats: object, removed: {entry: object, index: number}[]}}
 */
export function mergeEntries(library, ids, { label, removeSources = false } = {}) {
  const sources = ids.map((id) => {
    const entry = getEntry(library, id);
    if (!entry) throw new CardPackError('找不到指定的卡包');
    return entry;
  });
  if (sources.length < 2) throw new CardPackError('請至少選擇兩個卡包進行合併');
  const { pack, stats } = mergePacks(sources.map((e) => e.pack), { label });
  const styles = new Set(sources.map((e) => e.importedStyle));
  const firstIndex = Math.min(...sources.map((e) => library.entries.indexOf(e)));
  const entry = addPack(library, pack, {
    importedStyle: styles.size === 1 ? [...styles][0] : null,
    origin: createOrigin(OriginType.MERGE, sources.map((e) => `「${e.pack.label || '未命名卡包'}」`).join('、')),
    index: firstIndex + 1,
  });
  const removed = removeSources
    ? sources.map((s) => removeEntry(library, s.id)).filter(Boolean)
    : [];
  library.activeId = entry.id;
  return { entry, stats, removed };
}

/** 標記項目已修改 */
export function touchEntry(entry) {
  entry.updatedAt = Date.now();
}

/* ------------------------------------------------------------------ */
/* 序列化                                                              */
/* ------------------------------------------------------------------ */

/** 將卡包庫轉為 JSON 文字 */
export function serializeLibrary(library) {
  return JSON.stringify({
    version: LIBRARY_VERSION,
    activeId: library.activeId,
    entries: library.entries.map((e) => ({
      id: e.id,
      importedStyle: e.importedStyle ?? null,
      updatedAt: e.updatedAt,
      origin: normalizeOrigin(e.origin),
      pack: toJSON(e.pack),
    })),
  });
}

/**
 * 解析卡包庫 JSON 文字。無法解析的單一卡包會被略過並計入 skipped。
 * @returns {{library: object, skipped: number}}
 * @throws {CardPackError} 整體格式錯誤時
 */
export function parseLibrary(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch (err) {
    throw new CardPackError(`卡包庫資料損毀：${err.message}`, { cause: err });
  }
  if (!data || typeof data !== 'object' || !Array.isArray(data.entries)) {
    throw new CardPackError('卡包庫資料格式不正確');
  }
  if (typeof data.version === 'number' && data.version > LIBRARY_VERSION) {
    throw new CardPackError('卡包庫資料來自較新版本的編輯器，請更新頁面後再試');
  }

  const library = createLibrary();
  const seen = new Set();
  let skipped = 0;
  for (const raw of data.entries) {
    try {
      const { pack } = fromJSON(raw?.pack);
      let id = typeof raw.id === 'string' && raw.id ? raw.id : generateId();
      if (seen.has(id)) id = generateId();
      seen.add(id);
      library.entries.push({
        id,
        importedStyle: typeof raw.importedStyle === 'string' ? raw.importedStyle : null,
        updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : Date.now(),
        origin: normalizeOrigin(raw.origin),
        pack,
      });
    } catch {
      skipped += 1;
    }
  }
  library.activeId = getEntry(library, data.activeId)?.id ?? library.entries[0]?.id ?? null;
  return { library, skipped };
}

/**
 * 從儲存空間讀取卡包庫。沒有資料時回傳 null。
 * @param {{getItem(key: string): string|null}} storage
 * @returns {{library: object, skipped: number} | null}
 */
export function loadLibrary(storage, key = DEFAULT_LIBRARY_KEY) {
  const text = storage.getItem(key);
  if (text === null || text === undefined) return null;
  return parseLibrary(text);
}

/**
 * 將卡包庫寫入儲存空間。空間不足等錯誤會以 CardPackError 丟出。
 * @param {{setItem(key: string, value: string): void}} storage
 * @returns {number} 寫入的字元數
 */
export function saveLibrary(storage, library, key = DEFAULT_LIBRARY_KEY) {
  const text = serializeLibrary(library);
  try {
    storage.setItem(key, text);
  } catch (err) {
    const quota = err?.name === 'QuotaExceededError' || err?.code === 22;
    throw new CardPackError(
      quota ? '瀏覽器儲存空間不足，無法儲存卡包' : `無法儲存卡包：${err?.message ?? err}`,
      { cause: err },
    );
  }
  return text.length;
}
