/**
 * 遊戲設定檔（settings.json）處理。
 *
 * 本模組不依賴 DOM。設定檔中的文字卡包存放在 deckShelfData 欄位，
 * 其值是「JSON 字串」，內容為 {"pages":[{"label":"","answers":[],"questions":[]}, …]}，
 * 每個 page 是一個卡包欄位（空欄位為 label 空白且沒有內容）。
 * selectedCustomDeckIndices 記錄遊戲中啟用的欄位索引。
 *
 * 為避免改變遊戲的其他設定（例如 0.0 這類數字格式），輸出時只會替換
 * deckShelfData 與 selectedCustomDeckIndices 兩個欄位的原始文字，其他內容逐字元保留。
 * 圖片卡包（imageDeckShelfData）目前不支援編輯，會原樣保留。
 *
 * Steam 工作坊卡包的啟用狀態記錄在 selectedCommunity*FileIds（工作坊物品 ID 陣列），
 * 目前只讀取、不會修改。
 */
import {
  CardPackError,
  OutputStyle,
  createPack,
  createQuestion,
  detectInputStyle,
  escapeNonAscii,
  nowTimestamp,
} from './cardpack.js';
import { addPack, getEntry, createOrigin, OriginType } from './library.js';

export const DECK_SHELF_KEY = 'deckShelfData';
export const IMAGE_DECK_SHELF_KEY = 'imageDeckShelfData';
export const SELECTED_DECKS_KEY = 'selectedCustomDeckIndices';
/** 啟用的工作坊卡包：整體、文字卡、圖片卡 */
export const COMMUNITY_KEYS = Object.freeze({
  all: 'selectedCommunityFileIds',
  general: 'selectedCommunityGeneralFileIds',
  image: 'selectedCommunityImageFileIds',
});

/* ------------------------------------------------------------------ */
/* JSON 原始文字掃描                                                   */
/* ------------------------------------------------------------------ */

const WS = new Set([' ', '\t', '\n', '\r']);

function skipWs(text, i) {
  while (i < text.length && WS.has(text[i])) i += 1;
  return i;
}

/** 從字串開頭的引號掃到結尾引號之後 */
function scanString(text, i) {
  i += 1;
  while (i < text.length) {
    const c = text[i];
    if (c === '\\') i += 2;
    else if (c === '"') return i + 1;
    else i += 1;
  }
  throw new CardPackError('JSON 字串沒有結尾');
}

/** 掃描一個 JSON 值，回傳結束位置 */
function scanValue(text, i) {
  const c = text[i];
  if (c === '"') return scanString(text, i);
  if (c === '{' || c === '[') {
    let depth = 0;
    while (i < text.length) {
      const ch = text[i];
      if (ch === '"') { i = scanString(text, i); continue; }
      if (ch === '{' || ch === '[') depth += 1;
      else if (ch === '}' || ch === ']') {
        depth -= 1;
        if (depth === 0) return i + 1;
      }
      i += 1;
    }
    throw new CardPackError('JSON 括號沒有對應');
  }
  // 數字、true、false、null
  while (i < text.length && !WS.has(text[i]) && text[i] !== ',' && text[i] !== '}' && text[i] !== ']') i += 1;
  return i;
}

/**
 * 找出 JSON 物件最外層每個欄位值在原始文字中的位置。
 * @param {string} text 必須是合法的 JSON 物件
 * @returns {Map<string, {start: number, end: number}>}
 */
export function scanTopLevelMembers(text) {
  const members = new Map();
  let i = skipWs(text, 0);
  if (text[i] !== '{') throw new CardPackError('設定檔必須是 JSON 物件');
  i = skipWs(text, i + 1);
  if (text[i] === '}') return members;
  for (;;) {
    const keyStart = i;
    i = scanString(text, i);
    const key = JSON.parse(text.slice(keyStart, i));
    i = skipWs(text, i);
    if (text[i] !== ':') throw new CardPackError('JSON 格式錯誤');
    i = skipWs(text, i + 1);
    const start = i;
    i = scanValue(text, i);
    members.set(key, { start, end: i });
    i = skipWs(text, i);
    if (text[i] === ',') { i = skipWs(text, i + 1); continue; }
    if (text[i] === '}') return members;
    throw new CardPackError('JSON 格式錯誤');
  }
}

/**
 * 將 JSON 文字中的 \uXXXX（非 ASCII 字元）還原為原始字元，其他跳脫序列保持不變。
 * 與 escapeNonAscii 互為反向操作。
 */
export function unescapeNonAscii(json) {
  return json.replace(/\\(u[0-9a-fA-F]{4}|[\s\S])/g, (m, body) => {
    if (body.length !== 5) return m;
    const code = parseInt(body.slice(1), 16);
    return code >= 0x7f ? String.fromCharCode(code) : m;
  });
}

/* ------------------------------------------------------------------ */
/* 解析                                                                */
/* ------------------------------------------------------------------ */

/** 判斷已解析的 JSON 是否像遊戲設定檔 */
export function looksLikeSettings(data) {
  return Boolean(data) && typeof data === 'object' && !Array.isArray(data) && typeof data[DECK_SHELF_KEY] === 'string';
}

function parseShelf(raw, key) {
  let shelf;
  try {
    shelf = JSON.parse(raw);
  } catch (err) {
    throw new CardPackError(`設定檔的 ${key} 內容損毀：${err.message}`, { cause: err });
  }
  if (!shelf || typeof shelf !== 'object' || !Array.isArray(shelf.pages)) {
    throw new CardPackError(`設定檔的 ${key} 缺少 pages 陣列`);
  }
  return shelf;
}

/** 驗證並正規化設定檔中的一個文字卡包欄位 */
function normalizePage(page, index) {
  const where = `第 ${index + 1} 個卡包欄位`;
  if (!page || typeof page !== 'object' || Array.isArray(page)) throw new CardPackError(`${where}格式不正確`);
  const label = page.label ?? '';
  if (typeof label !== 'string') throw new CardPackError(`${where}的 label 必須是字串`);
  const answers = page.answers ?? [];
  if (!Array.isArray(answers) || answers.some((a) => typeof a !== 'string')) {
    throw new CardPackError(`${where}的 answers 必須是字串陣列`);
  }
  const questions = page.questions ?? [];
  if (!Array.isArray(questions)) throw new CardPackError(`${where}的 questions 必須是陣列`);
  questions.forEach((q, qi) => {
    if (!q || typeof q !== 'object' || typeof q.segmentA !== 'string' || typeof q.segmentB !== 'string' ||
        (q.segmentC !== undefined && typeof q.segmentC !== 'string')) {
      throw new CardPackError(`${where}的第 ${qi + 1} 個題目格式不正確`);
    }
  });
  return page;
}

/**
 * 解析遊戲設定檔文字。
 * @param {string} text
 * @returns {{text: string, data: object, shelf: object, pages: object[], selected: number[], inputStyle: string, imagePageCount: number, imageContentCount: number, community: {all: string[], general: string[], image: string[]}}}
 * @throws {CardPackError}
 */
export function parseSettings(text) {
  if (typeof text !== 'string') throw new CardPackError('輸入必須是文字');
  const clean = text.replace(/^﻿/, '');
  let data;
  try {
    data = JSON.parse(clean);
  } catch (err) {
    throw new CardPackError(`不是有效的 JSON：${err.message}`, { cause: err });
  }
  if (!looksLikeSettings(data)) {
    throw new CardPackError(`找不到 ${DECK_SHELF_KEY} 欄位，看起來不是遊戲設定檔`);
  }
  // 確認可掃描（理論上合法 JSON 一定可以）
  const members = scanTopLevelMembers(clean);

  const shelf = parseShelf(data[DECK_SHELF_KEY], DECK_SHELF_KEY);
  const pages = shelf.pages.map(normalizePage);

  const rawSelected = data[SELECTED_DECKS_KEY] ?? [];
  const selected = Array.isArray(rawSelected)
    ? rawSelected.filter((n) => Number.isInteger(n) && n >= 0 && n < pages.length)
    : [];

  let imagePageCount = 0;
  let imageContentCount = 0;
  if (typeof data[IMAGE_DECK_SHELF_KEY] === 'string') {
    try {
      const imageShelf = JSON.parse(data[IMAGE_DECK_SHELF_KEY]);
      const imagePages = Array.isArray(imageShelf?.pages) ? imageShelf.pages : [];
      imagePageCount = imagePages.length;
      imageContentCount = imagePages.filter((p) => !isEmptyPage(p)).length;
    } catch { /* 圖片卡包不支援，略過 */ }
  }

  return {
    text: clean,
    data,
    shelf,
    pages,
    selected,
    inputStyle: detectInputStyle(clean),
    imagePageCount,
    imageContentCount,
    community: parseCommunitySelection(clean, members),
  };
}

/**
 * 讀取啟用的工作坊卡包 ID。ID 可能超過 JavaScript 的安全整數範圍，因此直接從原始文字取出，以字串表示。
 * @returns {{all: string[], general: string[], image: string[]}}
 */
export function parseCommunitySelection(text, members = scanTopLevelMembers(text)) {
  const out = {};
  for (const [name, key] of Object.entries(COMMUNITY_KEYS)) {
    const span = members.get(key);
    const raw = span ? text.slice(span.start, span.end) : '';
    out[name] = raw.startsWith('[')
      ? [...new Set([...raw.matchAll(/"?(\d+)"?/g)].map((m) => m[1].replace(/^0+(?=\d)/, '')))]
      : [];
  }
  return out;
}

/** 工作坊卡包在設定檔中的啟用狀態 */
export function communityStatus(doc, fileId) {
  const id = String(fileId);
  const c = doc?.community;
  if (!c) return null;
  return { enabled: c.all.includes(id), general: c.general.includes(id), image: c.image.includes(id) };
}

/* ------------------------------------------------------------------ */
/* 卡包欄位與卡包互轉                                                  */
/* ------------------------------------------------------------------ */

/** 欄位是否為空（沒有名稱也沒有內容） */
export function isEmptyPage(page) {
  return !page || ((page.label ?? '').trim() === '' &&
    !(page.answers?.length) && !(page.questions?.length));
}

/** 空白卡包欄位 */
export function emptyPage() {
  return { label: '', answers: [], questions: [] };
}

/** 將設定檔的卡包欄位轉換為卡包（匯入／匯出格式） */
export function pageToPack(page, { createdAt = nowTimestamp(), mode } = {}) {
  const pack = createPack({ label: page.label ?? '', createdAt, mode });
  pack.answers = [...(page.answers ?? [])];
  pack.questions = (page.questions ?? []).map((q) => createQuestion(q));
  return pack;
}

/** 將卡包轉換為設定檔的卡包欄位（設定檔只存 label、answers、questions） */
export function packToPage(pack) {
  return {
    label: pack.label,
    answers: [...pack.answers],
    questions: pack.questions.map((q) => ({
      segmentA: q.segmentA,
      segmentB: q.segmentB,
      segmentC: q.segmentC ?? '',
    })),
  };
}

/** 卡包欄位的內容比對鍵（用於找出相同內容的卡包） */
export function pageContentKey(page) {
  return JSON.stringify(packToPage({
    label: page.label ?? '',
    answers: page.answers ?? [],
    questions: (page.questions ?? []).map((q) => createQuestion(q)),
  }));
}

/* ------------------------------------------------------------------ */
/* 輸出                                                                */
/* ------------------------------------------------------------------ */

function replaceMember(text, key, rawValue) {
  const members = scanTopLevelMembers(text);
  const span = members.get(key);
  if (span) return text.slice(0, span.start) + rawValue + text.slice(span.end);
  // 欄位不存在時，加在物件結尾
  const end = text.lastIndexOf('}');
  const before = text.slice(0, end).trimEnd();
  const sep = before.endsWith('{') ? '' : ',';
  return `${before}${sep}${JSON.stringify(key)}:${rawValue}${text.slice(end)}`;
}

/**
 * 產生修改後的設定檔文字。只替換文字卡包欄位與啟用清單，其他內容逐字元保留。
 * @param {ReturnType<typeof parseSettings>} doc parseSettings 的結果
 * @param {{pages: object[], selected: number[], style?: 'escaped'|'raw'}} changes
 *   style 未指定時沿用原檔案的格式
 */
export function buildSettings(doc, { pages, selected, style } = {}) {
  const outPages = pages ?? doc.pages;
  if (outPages.length !== doc.pages.length) {
    throw new CardPackError('卡包欄位數量必須與原設定檔相同');
  }
  const shelf = { ...doc.shelf, pages: outPages };
  const indices = [...new Set(selected ?? doc.selected)]
    .filter((n) => Number.isInteger(n) && n >= 0 && n < outPages.length)
    .sort((a, b) => a - b);

  let text = doc.text;
  if (doc.inputStyle === 'escaped') text = unescapeNonAscii(text);
  text = replaceMember(text, DECK_SHELF_KEY, JSON.stringify(JSON.stringify(shelf)));
  text = replaceMember(text, SELECTED_DECKS_KEY, JSON.stringify(indices));

  const targetStyle = style ?? (doc.inputStyle === 'escaped' ? OutputStyle.ESCAPED : OutputStyle.RAW);
  if (targetStyle === OutputStyle.ESCAPED) return escapeNonAscii(text);
  if (targetStyle === OutputStyle.RAW) return text;
  throw new CardPackError(`未知的輸出樣式：${targetStyle}`);
}

/* ------------------------------------------------------------------ */
/* 與卡包庫連結                                                        */
/* ------------------------------------------------------------------ */

/**
 * 將設定檔中有內容的卡包欄位加入卡包庫，並回傳每個欄位對應的卡包項目。
 * 卡包庫中已有相同內容（名稱、題目、答案皆相同）的卡包時會直接沿用，不會重複新增。
 * @param {object} library 卡包庫（library.js）
 * @param {ReturnType<typeof parseSettings>} doc
 * @param {{fileName?: string}} [options] fileName：記錄在新卡包的來源中
 * @returns {{slots: {entryId: string|null, enabled: boolean}[], added: number, reused: number}}
 */
export function linkSettingsToLibrary(library, doc, { fileName = 'settings.json' } = {}) {
  const existing = new Map();
  for (const entry of library.entries) {
    const key = pageContentKey(packToPage(entry.pack));
    if (!existing.has(key)) existing.set(key, entry);
  }
  let added = 0;
  let reused = 0;
  const slots = doc.pages.map((page, i) => {
    const enabled = doc.selected.includes(i);
    if (isEmptyPage(page)) return { entryId: null, enabled };
    const key = pageContentKey(page);
    let entry = existing.get(key);
    if (entry) {
      reused += 1;
    } else {
      entry = addPack(library, pageToPack(page), {
        activate: false,
        origin: createOrigin(OriginType.SETTINGS, `${fileName}・欄位 ${i + 1}`),
      });
      existing.set(key, entry);
      added += 1;
    }
    return { entryId: entry.id, enabled };
  });
  return { slots, added, reused };
}

/**
 * 依欄位對應產生設定檔的卡包欄位與啟用清單。
 * - 對應的卡包存在：使用卡包目前的內容
 * - 對應的卡包已被刪除：保留設定檔原本的內容（列在 missing）
 * - 沒有對應：空欄位
 * 空欄位即使勾選啟用也不會列入啟用清單（列在 emptyEnabled）。
 * @returns {{pages: object[], selected: number[], missing: number[], emptyEnabled: number[]}}
 */
export function resolveSlots(library, doc, slots) {
  const missing = [];
  const emptyEnabled = [];
  const selected = [];
  const pages = doc.pages.map((original, i) => {
    const slot = slots[i] ?? { entryId: null, enabled: false };
    let page;
    if (slot.entryId === null) {
      page = emptyPage();
    } else {
      const entry = getEntry(library, slot.entryId);
      if (entry) {
        page = packToPage(entry.pack);
      } else {
        missing.push(i);
        page = original;
      }
    }
    if (slot.enabled) {
      if (isEmptyPage(page)) emptyEnabled.push(i);
      else selected.push(i);
    }
    return page;
  });
  return { pages, selected, missing, emptyEnabled };
}

/** 將多個卡包放入設定檔欄位的方式 */
export const AssignMode = Object.freeze({
  /** 依序放入欄位 1 起，其餘欄位清空 */
  REPLACE: 'replace',
  /** 只放入空欄位，保留現有欄位；已在欄位中的卡包會略過 */
  FILL: 'fill',
});

/**
 * 將多個卡包依序放入設定檔欄位（不修改傳入的 slots）。
 * @param {{entryId: string|null, enabled: boolean}[]} slots 目前的欄位對應
 * @param {string[]} entryIds 要放入的卡包項目 ID（依此順序）
 * @param {{mode?: 'replace'|'fill', enable?: boolean}} [options] enable：是否啟用放入的欄位
 * @returns {{
 *   slots: {entryId: string|null, enabled: boolean}[],
 *   placed: {entryId: string, index: number}[],
 *   skipped: string[],
 *   overflow: string[],
 * }} skipped：FILL 模式下已在欄位中而略過的卡包；overflow：欄位不足而放不下的卡包
 */
export function assignPacksToSlots(slots, entryIds, { mode = AssignMode.REPLACE, enable = true } = {}) {
  const ids = [...new Set(entryIds)];
  const placed = [];
  const skipped = [];
  const overflow = [];
  let result;

  if (mode === AssignMode.REPLACE) {
    result = slots.map(() => ({ entryId: null, enabled: false }));
    ids.forEach((entryId, i) => {
      if (i >= result.length) {
        overflow.push(entryId);
        return;
      }
      result[i] = { entryId, enabled: enable };
      placed.push({ entryId, index: i });
    });
  } else if (mode === AssignMode.FILL) {
    result = slots.map((s) => ({ entryId: s.entryId ?? null, enabled: Boolean(s.enabled) }));
    const present = new Set(result.map((s) => s.entryId).filter(Boolean));
    let next = 0;
    for (const entryId of ids) {
      if (present.has(entryId)) {
        skipped.push(entryId);
        continue;
      }
      while (next < result.length && result[next].entryId !== null) next += 1;
      if (next >= result.length) {
        overflow.push(entryId);
        continue;
      }
      result[next] = { entryId, enabled: enable };
      placed.push({ entryId, index: next });
      next += 1;
    }
  } else {
    throw new CardPackError(`未知的放入方式：${mode}`);
  }
  return { slots: result, placed, skipped, overflow };
}
