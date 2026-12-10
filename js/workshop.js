/**
 * Steam 工作坊卡包（pack.json）處理。
 *
 * 本模組不依賴 DOM。工作坊卡包由 Steam 管理，編輯器只讀取，
 * 需要修改時先轉換為一般卡包（匯入／匯出格式）再加入「我的卡包」。
 *
 * pack.json 結構（遊戲上傳到工作坊的格式）：
 * {
 *   "workshopFileId": 3794966619,
 *   "title": "卡包名稱",
 *   "description": "說明",
 *   "mode": 0,
 *   "tags": ["Memes", …],
 *   "generalAnswers": ["答案", …],
 *   "generalQuestions": [{ "segmentA": "", "segmentB": "", "segmentC": "" }, …],
 *   "imageAnswers": [],
 *   "imageQuestions": []
 * }
 */
import { CardPackError, DEFAULT_MODE, fromJSON, nowTimestamp } from './cardpack.js';

/** pack.json 中由工作坊使用、轉換為卡包時不需要保留的欄位 */
const WORKSHOP_KEYS = new Set([
  'workshopFileId', 'title', 'description', 'mode', 'tags',
  'generalAnswers', 'generalQuestions', 'imageAnswers', 'imageQuestions',
]);

/** 卡包「類型」：工作坊以數字表示，0 為一般文字卡包 */
function packMode(mode) {
  if (typeof mode === 'string' && mode) return mode;
  return DEFAULT_MODE;
}

/**
 * 取出工作坊卡包的說明資訊（不檢查內容）。
 * @param {object} data pack.json
 * @param {string} [fileId] 資料夾名稱（優先於 pack.json 中的 workshopFileId）
 */
export function workshopInfo(data, fileId = '') {
  const d = data && typeof data === 'object' ? data : {};
  const count = (v) => (Array.isArray(v) ? v.length : 0);
  return {
    fileId: String(fileId || d.workshopFileId || ''),
    title: typeof d.title === 'string' ? d.title : '',
    description: typeof d.description === 'string' ? d.description : '',
    tags: Array.isArray(d.tags) ? d.tags.filter((t) => typeof t === 'string') : [],
    questions: count(d.generalQuestions),
    answers: count(d.generalAnswers),
    imageQuestions: count(d.imageQuestions),
    imageAnswers: count(d.imageAnswers),
  };
}

/**
 * 將工作坊卡包轉換為一般卡包（匯入／匯出格式）。
 * @param {object} data pack.json
 * @param {{createdAt?: number}} [options]
 * @returns {{pack: object, notices: string[]}}
 * @throws {CardPackError}
 */
export function workshopToPack(data, { createdAt = nowTimestamp() } = {}) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new CardPackError('工作坊卡包必須是 JSON 物件');
  }
  if (!('generalAnswers' in data) && !('generalQuestions' in data) &&
      !('imageAnswers' in data) && !('imageQuestions' in data)) {
    throw new CardPackError('找不到 generalAnswers 或 generalQuestions 欄位，看起來不是工作坊卡包');
  }
  if (data.title !== undefined && typeof data.title !== 'string') {
    throw new CardPackError('title 必須是字串');
  }
  const converted = {
    mode: packMode(data.mode),
    label: data.title ?? '',
    createdAt,
    answers: data.generalAnswers ?? [],
    questions: data.generalQuestions ?? [],
    imageAnswers: data.imageAnswers ?? [],
    imageQuestions: data.imageQuestions ?? [],
  };
  // 其他未知欄位照樣保留
  for (const [k, v] of Object.entries(data)) {
    if (!WORKSHOP_KEYS.has(k) && !(k in converted)) converted[k] = v;
  }
  return fromJSON(converted);
}
