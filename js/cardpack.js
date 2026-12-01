/**
 * 災難公關卡包核心邏輯
 *
 * 本模組不依賴 DOM，可在瀏覽器或 Node.js（ES Module）中使用。
 * 目前支援：遊戲「匯入／匯出」功能（剪貼簿）使用的單一文字卡包格式。
 * 尚未支援：遊戲存檔格式（可包含多個卡包）、圖片卡包的編輯。
 *
 * 卡包 JSON 結構（以遊戲匯出為準）：
 * {
 *   "mode": "general",
 *   "label": "卡包名稱",
 *   "createdAt": 1700000000,          // Unix 時間（秒）
 *   "answers": ["答案", ...],
 *   "questions": [{ "segmentA": "", "segmentB": "", "segmentC": "" }, ...],
 *   "imageAnswers": [],
 *   "imageQuestions": []
 * }
 *
 * 題目格式：segmentA ＿＿ segmentB ＿＿ segmentC
 *   segmentC（第三段文字）可以留空。
 */

/** 輸出樣式 */
export const OutputStyle = Object.freeze({
  /** 新版遊戲：非 ASCII 字元輸出為 \uXXXX（預設） */
  ESCAPED: 'escaped',
  /** 舊版遊戲：直接輸出原本的 Unicode 字元 */
  RAW: 'raw',
});

/** 偵測到的輸入樣式 */
export const InputStyle = Object.freeze({
  ESCAPED: 'escaped',
  RAW: 'raw',
  /** 內容只有 ASCII，無法判斷新舊版本 */
  ASCII: 'ascii',
});

export const DEFAULT_MODE = 'general';

/** 卡包已知欄位，輸出時依此順序排列（與遊戲匯出一致），其他未知欄位會保留並接在後面 */
export const PACK_KEYS = Object.freeze([
  'mode',
  'label',
  'createdAt',
  'answers',
  'questions',
  'imageAnswers',
  'imageQuestions',
]);

export const SEGMENT_KEYS = Object.freeze(['segmentA', 'segmentB', 'segmentC']);

export const Severity = Object.freeze({ ERROR: 'error', WARNING: 'warning' });

export class CardPackError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = 'CardPackError';
  }
}

/* ------------------------------------------------------------------ */
/* 建立                                                                */
/* ------------------------------------------------------------------ */

/** 目前時間（Unix 秒） */
export function nowTimestamp() {
  return Math.floor(Date.now() / 1000);
}

/**
 * 建立新的空白文字卡包。
 * @param {{label?: string, mode?: string, createdAt?: number}} [init]
 */
export function createPack(init = {}) {
  return {
    mode: init.mode ?? DEFAULT_MODE,
    label: init.label ?? '',
    createdAt: init.createdAt ?? nowTimestamp(),
    answers: [],
    questions: [],
    imageAnswers: [],
    imageQuestions: [],
  };
}

/**
 * 建立題目物件。
 * 可傳入 (a, b, c)、陣列 [a, b, c?] 或 {segmentA, segmentB, segmentC?}。
 */
export function createQuestion(a = '', b = '', c = '') {
  if (Array.isArray(a)) {
    if (a.length < 2 || a.length > 3) {
      throw new CardPackError('題目必須由 2 至 3 段文字構成');
    }
    [a, b, c = ''] = a;
  } else if (a !== null && typeof a === 'object') {
    ({ segmentA: a = '', segmentB: b = '', segmentC: c = '' } = a);
  }
  return { segmentA: String(a), segmentB: String(b), segmentC: String(c ?? '') };
}

/** 深層複製卡包 */
export function clonePack(pack) {
  return structuredClone(pack);
}

/* ------------------------------------------------------------------ */
/* 解析                                                                */
/* ------------------------------------------------------------------ */

/**
 * 偵測 JSON 原始文字使用的字元樣式（新版 \uXXXX 或舊版原始字元）。
 * @param {string} text
 * @returns {'escaped'|'raw'|'ascii'}
 */
export function detectInputStyle(text) {
  // 非跳脫的 \uXXXX（前面的反斜線數量為偶數）
  if (/(?<!\\)(?:\\\\)*\\u[0-9a-fA-F]{4}/.test(text)) return InputStyle.ESCAPED;
  if (/[^\x00-\x7f]/.test(text)) return InputStyle.RAW;
  return InputStyle.ASCII;
}

/* ------------------------------------------------------------------ */
/* 修復被其他軟體改動過的 JSON                                          */
/* ------------------------------------------------------------------ */

/**
 * 部分通訊軟體會把文字表情（例如 `:[`）自動換成表情符號，讓 JSON 無法解析。
 * 在字串以外的位置，合法 JSON 只會出現 `{}[]:,"`、空白、數字與 true/false/null，
 * 所以出現在那裡的表情符號一定是被改動過的，可以安全地換回去。
 *
 * 每個表情符號對應「可能的原始文字」，只列出能出現在 JSON 結構中的組合
 * （例如 `:(` 不可能是合法 JSON，所以不列）。
 */
const FROWN = [':[', ':{'];
const EMOTICON_CANDIDATES = new Map([
  ['\u{1F641}', FROWN], // 🙁
  ['☹', FROWN], // ☹
  ['\u{1F61E}', FROWN], // 😞
  ['\u{1F61F}', FROWN], // 😟
  ['\u{1F626}', FROWN], // 😦
  ['\u{1F615}', FROWN], // 😕
  ['\u{1F63A}', [':3']], // 😺
  ['\u{1F62E}', [':0']], // 😮
  ['\u{1F62F}', [':0']], // 😯
]);
/** 不在對照表中的表情符號，依序嘗試這些原始文字 */
const FALLBACK_CANDIDATES = [':[', ':{', ':3', ':0'];
/** 智慧型引號（字串以外的位置一律視為 `"`） */
const CURLY_QUOTES = new Set(['“', '”', '„', '‟', '″', '＂']);
/** 表情符號後面可能附帶的變化選擇符與膚色 */
const EMOJI_TRAILER = /^[︎️\u{1F3FB}-\u{1F3FF}]$/u;
const PICTOGRAPHIC = /^\p{Extended_Pictographic}$/u;
/** 嘗試組合的上限，避免大量表情符號時耗時過久 */
const MAX_REPAIR_ATTEMPTS = 512;

/**
 * 嘗試修復被其他軟體改動過的 JSON 文字。
 * 只會改動字串以外的位置，卡片內容不會被修改；修復後的文字必須能通過 JSON.parse。
 *
 * @param {string} text
 * @returns {{text: string, data: unknown, fixes: {found: string, replacement: string}[]} | null}
 *   無需修復或無法修復時回傳 null
 */
export function repairMangledJSON(text) {
  if (typeof text !== 'string') return null;
  const chars = [...text];
  /** 固定不變的片段，與 slots 交錯排列：parts[0] slot[0] parts[1] ... */
  const parts = [];
  /** @type {{found: string, candidates: string[]}[]} */
  const slots = [];
  let buf = '';
  let inString = false;
  let curlyString = false; // 字串是否由智慧型引號開頭
  let escaped = false;
  let quoteFixes = 0;

  for (let i = 0; i < chars.length; i++) {
    const c = chars[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (c === '\\') {
        escaped = true;
      } else if (c === '"' || (curlyString && CURLY_QUOTES.has(c))) {
        // 由智慧型引號開頭的字串，結尾也可能是智慧型引號
        inString = false;
        if (c !== '"') {
          buf += '"';
          quoteFixes++;
          continue;
        }
      }
      buf += c;
      continue;
    }
    if (c === '"' || CURLY_QUOTES.has(c)) {
      inString = true;
      curlyString = c !== '"';
      if (curlyString) quoteFixes++;
      buf += '"';
      continue;
    }
    if (PICTOGRAPHIC.test(c)) {
      let found = c;
      while (i + 1 < chars.length && EMOJI_TRAILER.test(chars[i + 1])) found += chars[++i];
      const known = EMOTICON_CANDIDATES.get(c) ?? [];
      const candidates = [...new Set([...known, ...FALLBACK_CANDIDATES])];
      parts.push(buf);
      buf = '';
      slots.push({ found, candidates });
      continue;
    }
    buf += c;
  }
  parts.push(buf);

  if (!slots.length && !quoteFixes) return null;

  // 依序嘗試每個表情符號的可能原文，找出第一個能解析的組合
  let attempts = 0;
  const choice = [];
  const search = (k, acc) => {
    if (k === slots.length) {
      if (++attempts > MAX_REPAIR_ATTEMPTS) return null;
      const candidate = acc + parts[k];
      try {
        return { text: candidate, data: JSON.parse(candidate) };
      } catch {
        return null;
      }
    }
    for (const r of slots[k].candidates) {
      choice[k] = r;
      const found = search(k + 1, acc + parts[k] + r);
      if (found) return found;
      if (attempts > MAX_REPAIR_ATTEMPTS) return null;
    }
    return null;
  };
  const result = search(0, '');
  if (!result) return null;

  const fixes = slots.map((s, k) => ({ found: s.found, replacement: choice[k] }));
  if (quoteFixes) fixes.push({ found: '“”', replacement: '"' });
  return { ...result, fixes };
}

function describeRepair(fixes) {
  const counts = new Map();
  for (const f of fixes) {
    const key = f.found === '“”' ? '智慧型引號 “ ” → "' : `${f.found} → ${f.replacement}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const list = [...counts].map(([k, n]) => (n > 1 ? `${k}（${n} 處）` : k)).join('、');
  return `內容被其他軟體（例如通訊軟體）改動過，已自動修復：${list}`;
}

function typeName(v) {
  if (v === null) return 'null';
  if (Array.isArray(v)) return '陣列';
  return { string: '字串', number: '數字', boolean: '布林值', object: '物件' }[typeof v] ?? typeof v;
}

/**
 * 將遊戲匯出的卡包 JSON 文字解析為卡包物件。
 * 新舊版本（\uXXXX 或原始字元）皆可解析。
 *
 * 若 JSON 無法解析，預設會嘗試修復被其他軟體改動過的內容（見 repairMangledJSON），
 * 修復成功時 repaired 為 true，並在 notices 中說明；可用 `{ repair: false }` 停用。
 *
 * @param {string} text
 * @param {{repair?: boolean}} [options]
 * @returns {{pack: object, inputStyle: string, notices: string[], repaired: boolean}}
 * @throws {CardPackError} 格式錯誤時
 */
export function parsePack(text, { repair = true } = {}) {
  if (typeof text !== 'string') throw new CardPackError('輸入必須是文字');
  let trimmed = text.replace(/^﻿/, '').trim();
  if (!trimmed) throw new CardPackError('輸入內容是空的');

  let data;
  let repairNotice = null;
  try {
    data = JSON.parse(trimmed);
  } catch (err) {
    const fixed = repair ? repairMangledJSON(trimmed) : null;
    if (!fixed) throw new CardPackError(`不是有效的 JSON：${err.message}`, { cause: err });
    trimmed = fixed.text;
    data = fixed.data;
    repairNotice = describeRepair(fixed.fixes);
  }
  const result = fromJSON(data);
  if (repairNotice) result.notices.unshift(repairNotice);
  return { ...result, inputStyle: detectInputStyle(trimmed), repaired: repairNotice !== null };
}

/**
 * 將已解析的 JSON 值轉換為卡包物件並檢查結構。
 * @param {unknown} data
 * @returns {{pack: object, notices: string[]}}
 */
export function fromJSON(data) {
  const notices = [];

  if (Array.isArray(data)) {
    throw new CardPackError(
      '輸入是陣列，看起來不是單一卡包的匯出內容',
    );
  }
  if (data === null || typeof data !== 'object') {
    throw new CardPackError(`卡包必須是 JSON 物件，收到的是${typeName(data)}`);
  }
  if (typeof data.deckShelfData === 'string') {
    throw new CardPackError('這是遊戲設定檔（存檔），請使用「遊戲設定檔」功能開啟');
  }
  if (!('answers' in data) && !('questions' in data)) {
    throw new CardPackError('找不到 answers 或 questions 欄位，看起來不是遊戲匯出的卡包');
  }

  const pack = {};

  // mode
  if (data.mode === undefined) {
    pack.mode = DEFAULT_MODE;
    notices.push(`缺少 mode 欄位，已設為「${DEFAULT_MODE}」`);
  } else if (typeof data.mode !== 'string') {
    throw new CardPackError(`mode 必須是字串，收到的是${typeName(data.mode)}`);
  } else {
    pack.mode = data.mode;
  }

  // label
  if (data.label === undefined) {
    pack.label = '';
    notices.push('缺少 label（卡包名稱）欄位');
  } else if (typeof data.label !== 'string') {
    throw new CardPackError(`label 必須是字串，收到的是${typeName(data.label)}`);
  } else {
    pack.label = data.label;
  }

  // createdAt
  if (data.createdAt === undefined) {
    pack.createdAt = nowTimestamp();
    notices.push('缺少 createdAt 欄位，已設為目前時間');
  } else if (typeof data.createdAt !== 'number' || !Number.isFinite(data.createdAt)) {
    throw new CardPackError(`createdAt 必須是數字，收到的是${typeName(data.createdAt)}`);
  } else {
    pack.createdAt = data.createdAt;
  }

  // answers
  const answers = data.answers ?? [];
  if (!Array.isArray(answers)) {
    throw new CardPackError(`answers 必須是陣列，收到的是${typeName(answers)}`);
  }
  pack.answers = answers.map((a, i) => {
    if (typeof a !== 'string') {
      throw new CardPackError(`第 ${i + 1} 個答案必須是字串，收到的是${typeName(a)}`);
    }
    return a;
  });

  // questions
  const questions = data.questions ?? [];
  if (!Array.isArray(questions)) {
    throw new CardPackError(`questions 必須是陣列，收到的是${typeName(questions)}`);
  }
  pack.questions = questions.map((q, i) => {
    if (q === null || typeof q !== 'object' || Array.isArray(q)) {
      throw new CardPackError(`第 ${i + 1} 個題目必須是物件，收到的是${typeName(q)}`);
    }
    for (const key of SEGMENT_KEYS) {
      const v = q[key];
      if (v === undefined || v === null) {
        if (key === 'segmentC') continue;
        throw new CardPackError(`第 ${i + 1} 個題目缺少 ${key}`);
      }
      if (typeof v !== 'string') {
        throw new CardPackError(`第 ${i + 1} 個題目的 ${key} 必須是字串，收到的是${typeName(v)}`);
      }
    }
    // 保留題目中的未知欄位
    return { ...q, ...createQuestion(q) };
  });

  // 圖片卡包內容：本版不支援編輯，但原樣保留
  for (const key of ['imageAnswers', 'imageQuestions']) {
    const v = data[key] ?? [];
    if (!Array.isArray(v)) {
      throw new CardPackError(`${key} 必須是陣列，收到的是${typeName(v)}`);
    }
    pack[key] = structuredClone(v);
  }
  if (pack.imageAnswers.length || pack.imageQuestions.length) {
    notices.push(
      `此卡包含有圖片內容（${pack.imageAnswers.length} 個圖片答案、${pack.imageQuestions.length} 個圖片題目），目前版本無法編輯，匯出時會原樣保留`,
    );
  }

  // 保留未知欄位
  const unknownKeys = Object.keys(data).filter((k) => !PACK_KEYS.includes(k));
  for (const k of unknownKeys) pack[k] = structuredClone(data[k]);
  if (unknownKeys.length) {
    notices.push(`含有未知欄位（${unknownKeys.join('、')}），匯出時會原樣保留`);
  }

  return { pack, notices };
}

/* ------------------------------------------------------------------ */
/* 輸出                                                                */
/* ------------------------------------------------------------------ */

/**
 * 將 JSON 字串中所有非 ASCII 字元轉為 \uXXXX（小寫十六進位，與遊戲新版一致）。
 * JSON.stringify 產生的字串中，非 ASCII 字元只會出現在字串值內，因此可安全替換。
 * @param {string} json
 */
export function escapeNonAscii(json) {
  return json.replace(
    /[\u007f-￿]/g,
    (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'),
  );
}

/** 依遊戲匯出的欄位順序產生要輸出的純物件 */
export function toJSON(pack) {
  const out = {};
  for (const key of PACK_KEYS) {
    if (key === 'questions') {
      out.questions = (pack.questions ?? []).map((q) => {
        const { segmentA, segmentB, segmentC, ...rest } = q;
        return { segmentA, segmentB, segmentC: segmentC ?? '', ...rest };
      });
    } else if (key === 'answers' || key === 'imageAnswers' || key === 'imageQuestions') {
      out[key] = pack[key] ?? [];
    } else if (pack[key] !== undefined) {
      out[key] = pack[key];
    }
  }
  for (const key of Object.keys(pack)) {
    if (!PACK_KEYS.includes(key)) out[key] = pack[key];
  }
  return out;
}

/**
 * 將卡包輸出為遊戲可匯入的 JSON 文字（單行、無多餘空白）。
 * @param {object} pack
 * @param {{style?: 'escaped'|'raw'}} [options] 預設為新版 \uXXXX 樣式
 */
export function serializePack(pack, { style = OutputStyle.ESCAPED } = {}) {
  const json = JSON.stringify(toJSON(pack));
  if (style === OutputStyle.ESCAPED) return escapeNonAscii(json);
  if (style === OutputStyle.RAW) return json;
  throw new CardPackError(`未知的輸出樣式：${style}`);
}

/* ------------------------------------------------------------------ */
/* 驗證                                                                */
/* ------------------------------------------------------------------ */

/** 字串是否「只有空白」（非空字串但去除空白後為空） */
export function isWhitespaceOnly(s) {
  return typeof s === 'string' && s.length > 0 && s.trim().length === 0;
}

/** 字串是否為空或只有空白 */
export function isBlank(s) {
  return typeof s !== 'string' || s.trim().length === 0;
}

/**
 * 驗證單一答案。
 * @returns {string[]} 錯誤訊息（空陣列表示通過）
 */
export function validateAnswer(answer) {
  if (typeof answer !== 'string') return ['答案必須是字串'];
  if (answer.length === 0) return ['答案不能是空的'];
  if (isWhitespaceOnly(answer)) return ['答案不能只有空格'];
  return [];
}

const SEGMENT_LABELS = { segmentA: '第一段文字', segmentB: '第二段文字', segmentC: '第三段文字' };

/**
 * 驗證單一題目。
 * @returns {{field: string|null, message: string}[]} 錯誤（空陣列表示通過）
 */
export function validateQuestion(question) {
  const errors = [];
  for (const key of SEGMENT_KEYS) {
    const v = question?.[key] ?? (key === 'segmentC' ? '' : undefined);
    if (typeof v !== 'string') {
      errors.push({ field: key, message: `${SEGMENT_LABELS[key]}必須是字串` });
    } else if (isWhitespaceOnly(v)) {
      errors.push({ field: key, message: `${SEGMENT_LABELS[key]}不能只有空格` });
    }
  }
  if (!errors.length && SEGMENT_KEYS.every((k) => (question[k] ?? '') === '')) {
    errors.push({ field: null, message: '題目不能完全沒有文字' });
  }
  return errors;
}

/**
 * 驗證整個卡包。
 * @returns {{severity: 'error'|'warning', kind: 'pack'|'answer'|'question', index: number|null, field: string|null, message: string}[]}
 */
export function validatePack(pack) {
  const issues = [];
  const add = (severity, kind, index, field, message) =>
    issues.push({ severity, kind, index, field, message });

  if (isBlank(pack.label)) {
    add(Severity.ERROR, 'pack', null, 'label', '卡包名稱不能是空的或只有空格');
  }
  if (!pack.answers.length) add(Severity.WARNING, 'pack', null, 'answers', '卡包沒有任何答案');
  if (!pack.questions.length) add(Severity.WARNING, 'pack', null, 'questions', '卡包沒有任何題目');

  const seenAnswers = new Map();
  pack.answers.forEach((a, i) => {
    for (const msg of validateAnswer(a)) add(Severity.ERROR, 'answer', i, null, msg);
    if (!isBlank(a)) {
      const key = answerKey(a);
      if (seenAnswers.has(key)) {
        add(Severity.WARNING, 'answer', i, null, `與第 ${seenAnswers.get(key) + 1} 個答案重複`);
      } else {
        seenAnswers.set(key, i);
      }
    }
  });

  const seenQuestions = new Map();
  pack.questions.forEach((q, i) => {
    for (const e of validateQuestion(q)) add(Severity.ERROR, 'question', i, e.field, e.message);
    const key = questionKey(q);
    if (key !== EMPTY_QUESTION_KEY) {
      if (seenQuestions.has(key)) {
        add(Severity.WARNING, 'question', i, null, `與第 ${seenQuestions.get(key) + 1} 個題目重複`);
      } else {
        seenQuestions.set(key, i);
      }
    }
  });

  return issues;
}

/* ------------------------------------------------------------------ */
/* 重複判斷、合併與複製項目                                            */
/* ------------------------------------------------------------------ */

/** 答案的比對鍵：忽略前後空白 */
export function answerKey(answer) {
  return String(answer).trim();
}

/** 題目的比對鍵：三段文字各自忽略前後空白 */
export function questionKey(question) {
  return SEGMENT_KEYS.map((k) => String(question?.[k] ?? '').trim()).join('\u0000');
}

const EMPTY_QUESTION_KEY = '\u0000\u0000';

/** 圖片項目的比對鍵 */
function imageKey(item) {
  return JSON.stringify(item);
}

/**
 * 依比對鍵移除重複項目，保留第一次出現的項目與原本順序。
 * @template T
 * @param {T[]} items
 * @param {(item: T) => string} keyOf
 * @param {Set<string>} [seen] 已存在的鍵（會被更新）
 * @returns {{items: T[], duplicates: number}}
 */
export function dedupe(items, keyOf, seen = new Set()) {
  const out = [];
  for (const item of items) {
    const key = keyOf(item);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return { items: out, duplicates: items.length - out.length };
}

/**
 * 合併多個卡包為一個新卡包，並剔除重複的答案與題目（包含同一卡包內的重複）。
 * 來源卡包不會被修改。
 * @param {object[]} packs
 * @param {{label?: string, createdAt?: number}} [options]
 * @returns {{pack: object, stats: {answers: number, questions: number, duplicateAnswers: number, duplicateQuestions: number, duplicateImages: number}}}
 */
export function mergePacks(packs, options = {}) {
  if (!packs.length) throw new CardPackError('至少需要選擇一個卡包');
  const pack = createPack({
    label: options.label ?? packs.map((p) => p.label.trim()).filter(Boolean).join('＋'),
    mode: packs[0].mode,
    createdAt: options.createdAt,
  });
  const all = (key) => packs.flatMap((p) => p[key] ?? []);

  const answers = dedupe(all('answers'), answerKey);
  const questions = dedupe(all('questions'), questionKey);
  const imageAnswers = dedupe(all('imageAnswers'), imageKey);
  const imageQuestions = dedupe(all('imageQuestions'), imageKey);

  pack.answers = [...answers.items];
  pack.questions = questions.items.map((q) => structuredClone(q));
  pack.imageAnswers = structuredClone(imageAnswers.items);
  pack.imageQuestions = structuredClone(imageQuestions.items);

  return {
    pack,
    stats: {
      answers: pack.answers.length,
      questions: pack.questions.length,
      duplicateAnswers: answers.duplicates,
      duplicateQuestions: questions.duplicates,
      duplicateImages: imageAnswers.duplicates + imageQuestions.duplicates,
    },
  };
}

/**
 * 將答案與題目加入目標卡包（會修改 target）。預設略過目標卡包中已存在或重複的項目。
 * @param {object} target
 * @param {{answers?: string[], questions?: object[]}} items
 * @param {{skipDuplicates?: boolean}} [options]
 * @returns {{answers: number, questions: number, skippedAnswers: number, skippedQuestions: number}}
 */
export function addItemsToPack(target, { answers = [], questions = [] } = {}, { skipDuplicates = true } = {}) {
  let newAnswers = answers;
  let newQuestions = questions;
  let skippedAnswers = 0;
  let skippedQuestions = 0;
  if (skipDuplicates) {
    const a = dedupe(answers, answerKey, new Set(target.answers.map(answerKey)));
    const q = dedupe(questions, questionKey, new Set(target.questions.map(questionKey)));
    ({ items: newAnswers, duplicates: skippedAnswers } = a);
    ({ items: newQuestions, duplicates: skippedQuestions } = q);
  }
  target.answers.push(...newAnswers);
  target.questions.push(...newQuestions.map((q) => structuredClone(q)));
  return {
    answers: newAnswers.length,
    questions: newQuestions.length,
    skippedAnswers,
    skippedQuestions,
  };
}

/** 卡包是否有錯誤（不含警告） */
export function hasErrors(pack) {
  return validatePack(pack).some((i) => i.severity === Severity.ERROR);
}

/* ------------------------------------------------------------------ */
/* 文字表示                                                            */
/* ------------------------------------------------------------------ */

/** 預設的空格（填答處）表示 */
export const DEFAULT_BLANK = '＿＿＿';

/**
 * 題目在遊戲中的填答處數量：第三段文字留空時只有 1 個，否則 2 個。
 * @param {object} question
 * @returns {1|2}
 */
export function questionBlankCount(question) {
  return (question?.segmentC ?? '') === '' ? 1 : 2;
}

/**
 * 將題目轉換為遊戲中顯示的文字，例如「今天的＿＿＿要感謝＿＿＿。」。
 * 第三段文字留空時只有 1 個填答處，例如「＿＿＿是誰的錯？」。
 * @param {object} question
 * @param {string} [blank]
 */
export function questionToText(question, blank = DEFAULT_BLANK) {
  const head = `${question.segmentA}${blank}${question.segmentB}`;
  return questionBlankCount(question) === 1 ? head : `${head}${blank}${question.segmentC}`;
}

/**
 * 將一行文字解析為題目。填答處以連續 3 個以上的底線（_ 或 ＿）表示。
 * 例：「今天的___要感謝___。」→ {segmentA:'今天的', segmentB:'要感謝', segmentC:'。'}
 *    「___是誰的錯？」  → {segmentA:'', segmentB:'是誰的錯？', segmentC:''}
 * 必須有 1 或 2 個填答處（只有 1 個時，第三段文字留空）。
 * 遊戲在第三段文字留空時只會顯示 1 個填答處，因此 2 個填答處時第二個之後必須有文字，
 * 例如「關於___和___」無法表示，會丟出錯誤。
 * @param {string} line
 * @throws {CardPackError}
 */
export function parseQuestionText(line) {
  const parts = String(line).split(/[_＿]{3,}/);
  if (parts.length < 2 || parts.length > 3) {
    throw new CardPackError('題目必須包含 1 或 2 個填答處（以 ___ 表示）');
  }
  if (parts.length === 3 && parts[2].trim() === '') {
    throw new CardPackError('第二個填答處後面必須有文字（第三段文字留空時，遊戲只會顯示 1 個填答處）');
  }
  return createQuestion(parts);
}

/**
 * 解析多行答案文字（每行一個答案，略過空白行）。
 * @param {string} text
 * @returns {string[]}
 */
export function parseAnswerLines(text) {
  return String(text)
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0);
}

/**
 * 解析多行題目文字（每行一個題目，略過空白行）。
 * @param {string} text
 * @returns {{questions: object[], errors: {line: number, text: string, message: string}[]}}
 */
export function parseQuestionLines(text) {
  const questions = [];
  const errors = [];
  String(text)
    .split(/\r?\n/)
    .forEach((l, i) => {
      if (!l.trim()) return;
      try {
        questions.push(parseQuestionText(l));
      } catch (err) {
        errors.push({ line: i + 1, text: l, message: err.message });
      }
    });
  return { questions, errors };
}

/** 將 Unix 秒轉為 Date */
export function timestampToDate(ts) {
  return new Date(ts * 1000);
}

/** 卡包統計 */
export function packStats(pack) {
  return {
    answers: pack.answers.length,
    questions: pack.questions.length,
    imageAnswers: pack.imageAnswers?.length ?? 0,
    imageQuestions: pack.imageQuestions?.length ?? 0,
  };
}
