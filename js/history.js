/**
 * 變更歷史（復原／重做）。
 *
 * 本模組不依賴 DOM。歷史記錄的是整個卡包庫的快照（字串），每次變更新增一筆；
 * 復原、重做只是在快照之間移動，因此任何操作都能用同一套方式復原。
 *
 * 每筆記錄：
 * {
 *   id,          // 遞增編號
 *   label,       // 顯示用的說明，例如「新增答案」
 *   key,         // 連續輸入時用來合併同一個欄位的變更（可為 null）
 *   time,        // 最後一次更新的時間（毫秒）
 *   snapshot,    // 卡包庫快照
 *   beforeId,    // 變更前正在編輯的卡包（復原這筆時優先切換到此卡包）
 *   afterId,     // 變更後正在編輯的卡包（重做這筆時優先切換到此卡包）
 * }
 */

export const DEFAULT_HISTORY_LIMIT = 100;
/** 所有快照的總字元數上限，避免大型卡包庫佔用過多記憶體 */
export const DEFAULT_HISTORY_MAX_CHARS = 40_000_000;
/** 同一欄位在這段時間內的連續輸入會合併成一筆 */
export const DEFAULT_COALESCE_MS = 2000;

/**
 * 建立變更歷史。
 * @param {string} snapshot 初始快照
 * @param {{activeId?: string|null, label?: string, limit?: number, maxChars?: number, now?: number}} [options]
 */
export function createHistory(snapshot, {
  activeId = null,
  label = '開啟編輯器',
  limit = DEFAULT_HISTORY_LIMIT,
  maxChars = DEFAULT_HISTORY_MAX_CHARS,
  now = Date.now(),
} = {}) {
  return {
    limit,
    maxChars,
    nextId: 2,
    index: 0,
    /** 最近一筆是否還能合併後續的連續輸入（復原、重做後就不再合併） */
    open: false,
    states: [{ id: 1, label, key: null, time: now, snapshot, beforeId: activeId, afterId: activeId }],
  };
}

/** 目前所在的記錄 */
export function currentState(history) {
  return history.states[history.index];
}

export function canUndo(history) {
  return history.index > 0;
}

export function canRedo(history) {
  return history.index < history.states.length - 1;
}

/**
 * 記錄新的快照。快照與目前相同時不會新增記錄。
 * 若 key 與最近一筆相同且在合併時間內，會更新最近一筆而不是新增。
 * 變更前正在編輯的卡包取自目前記錄的 afterId（切換卡包時以 setCurrentActive 更新）。
 * @param {{label?: string, key?: string|null, afterId?: string|null, now?: number, coalesceMs?: number}} [options]
 * @returns {object|null} 新增或更新的記錄；沒有變更時為 null
 */
export function recordState(history, snapshot, {
  label = '編輯',
  key = null,
  afterId = null,
  now = Date.now(),
  coalesceMs = DEFAULT_COALESCE_MS,
} = {}) {
  const cur = currentState(history);
  if (snapshot === cur.snapshot) return null;
  // 在復原後做了新的變更：捨棄原本可以重做的記錄
  history.states.length = history.index + 1;

  if (key && history.open && history.index > 0 && cur.key === key && now - cur.time <= coalesceMs) {
    Object.assign(cur, { snapshot, time: now, label, afterId });
    trim(history);
    return cur;
  }
  const state = { id: history.nextId++, label, key, time: now, snapshot, beforeId: cur.afterId, afterId };
  history.states.push(state);
  history.index = history.states.length - 1;
  history.open = true;
  trim(history);
  return state;
}

/** 依筆數與總字元數上限移除最舊的記錄（至少保留目前這筆） */
function trim(history) {
  const total = () => history.states.reduce((n, s) => n + s.snapshot.length, 0);
  while (history.states.length > 1 && history.index > 0 &&
         (history.states.length > history.limit || total() > history.maxChars)) {
    history.states.shift();
    history.index -= 1;
  }
}

/**
 * 移動到指定位置的記錄。
 * @returns {{state: object, activeIds: (string|null)[]} | null}
 *   state：要還原的記錄；activeIds：還原後依序嘗試選取的卡包 ID
 */
export function goTo(history, index) {
  if (index < 0 || index >= history.states.length || index === history.index) return null;
  const from = history.index;
  const target = history.states[index];
  // 往回：切換到被復原的那筆變更發生前所編輯的卡包；往前：切換到最後一筆重做變更後的卡包
  const activeIds = index < from
    ? [history.states[index + 1].beforeId, target.afterId]
    : [target.afterId];
  history.index = index;
  history.open = false;
  return { state: target, activeIds };
}

/** 復原一步 */
export function undo(history) {
  return canUndo(history) ? goTo(history, history.index - 1) : null;
}

/** 重做一步 */
export function redo(history) {
  return canRedo(history) ? goTo(history, history.index + 1) : null;
}

/** 更新目前記錄中正在編輯的卡包（切換卡包不算變更，但下一筆變更要知道是從哪個卡包開始的） */
export function setCurrentActive(history, activeId) {
  currentState(history).afterId = activeId;
}
