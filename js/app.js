/**
 * 卡包編輯器介面。卡包業務邏輯在 cardpack.js，多卡包管理與儲存在 library.js，本檔只處理畫面與互動。
 */
import {
  OutputStyle,
  InputStyle,
  Severity,
  CardPackError,
  createPack,
  createQuestion,
  parsePack,
  fromJSON,
  serializePack,
  validatePack,
  validateAnswer,
  validateQuestion,
  parseAnswerLines,
  parseQuestionLines,
  timestampToDate,
  mergePacks,
  addItemsToPack,
  answerKey,
  questionKey,
  questionToText,
  DiffOp,
  diffPacks,
  diffHunks,
  formatDiff,
} from './cardpack.js';
import {
  DEFAULT_LIBRARY_KEY,
  createLibrary,
  addPack,
  getActiveEntry,
  getEntry,
  setActive,
  removeEntry,
  duplicateEntry,
  mergeEntries,
  touchEntry,
  loadLibrary,
  saveLibrary,
  OriginType,
  ORIGIN_LABELS,
  ORIGIN_DETAIL_MAX,
  createOrigin,
  normalizeOrigin,
  setOrigin,
  describeOrigin,
  serializeLibrary,
  parseLibrary,
} from './library.js';
import {
  createHistory,
  recordState,
  currentState,
  setCurrentActive,
  canUndo,
  canRedo,
  undo as historyUndo,
  redo as historyRedo,
  goTo as historyGoTo,
} from './history.js';
import {
  looksLikeSettings,
  parseSettings,
  buildSettings,
  linkSettingsToLibrary,
  resolveSlots,
  isEmptyPage,
  assignPacksToSlots,
  AssignMode,
  communityStatus,
  pageContentKey,
  packToPage,
} from './settings.js';
import { workshopInfo, workshopToPack } from './workshop.js';

const STORAGE_LEGACY_DRAFT = 'disasterpr-editor:draft';
const STORAGE_STYLE = 'disasterpr-editor:output-style';
const STORAGE_SETTINGS = 'disasterpr-editor:settings';
const STORAGE_DESKTOP_HINT = 'disasterpr-editor:desktop-hint-dismissed';
const STORAGE_UPDATE_AUTO = 'disasterpr-editor:update-auto-check';
const STORAGE_UPDATE_SKIP = 'disasterpr-editor:update-skipped-version';

const $ = (id) => document.getElementById(id);

const state = {
  library: createLibrary(),
  tab: 'questions',
  /**
   * 開啟中的遊戲設定檔：{ doc, fileName, filePath, mtimeMs, slots: [{ entryId, enabled }] }
   * （filePath、mtimeMs 只有桌面版從電腦讀取或儲存時才有；mtimeMs 用來偵測檔案是否在讀取後被遊戲改過）
   */
  settings: null,
  /** 目前編輯中的卡包 */
  get entry() {
    return ensureActiveEntry();
  },
  get pack() {
    return this.entry.pack;
  },
  /** 此卡包匯入時偵測到的格式 */
  get importedStyle() {
    return this.entry.importedStyle;
  },
};

/** 確保卡包庫至少有一個卡包並已選取 */
function ensureActiveEntry() {
  const lib = state.library;
  let entry = getActiveEntry(lib);
  if (!entry) entry = addPack(lib, createPack(), { origin: createOrigin(OriginType.NEW) });
  lib.activeId = entry.id;
  return entry;
}

/* ------------------------------------------------------------------ */
/* 儲存（Browser Local Storage）                                       */
/* ------------------------------------------------------------------ */

/** Local Storage 包裝：在無法使用（隱私模式、被封鎖）時不會讓頁面壞掉 */
const storage = {
  available: (() => {
    try {
      const k = '__disasterpr-editor-test__';
      localStorage.setItem(k, k);
      localStorage.removeItem(k);
      return true;
    } catch {
      return false;
    }
  })(),
  getItem(key) {
    try { return localStorage.getItem(key); } catch { return null; }
  },
  setItem(key, value) {
    localStorage.setItem(key, value);
  },
  removeItem(key) {
    try { localStorage.removeItem(key); } catch { /* 忽略 */ }
  },
  trySet(key, value) {
    try { localStorage.setItem(key, value); } catch { /* 忽略 */ }
  },
};

let saveTimer = 0;
let saveError = null;
let lastSavedAt = null;

function scheduleSave() {
  clearTimeout(saveTimer);
  setSaveStatus('pending');
  saveTimer = setTimeout(saveNow, 400);
}

function saveNow() {
  clearTimeout(saveTimer);
  commitHistory();
  if (!storage.available) {
    setSaveStatus('unavailable');
    return false;
  }
  try {
    saveLibrary(storage, state.library);
    saveError = null;
    lastSavedAt = new Date();
    setSaveStatus('saved');
    return true;
  } catch (err) {
    saveError = err.message;
    setSaveStatus('error');
    return false;
  }
}

function setSaveStatus(status) {
  const node = $('save-status');
  node.dataset.status = status;
  node.textContent = {
    pending: '儲存中…',
    saved: `已儲存於此瀏覽器（${lastSavedAt?.toLocaleTimeString('zh-TW', { timeStyle: 'short' }) ?? ''}）`,
    error: `⚠ ${saveError}。請先匯出備份！`,
    unavailable: '⚠ 此瀏覽器無法使用 Local Storage（可能是隱私模式），關閉頁面後內容會遺失。',
  }[status];
}

/** 讀取卡包庫；若只有舊版單一草稿，會轉移到卡包庫 */
function loadFromStorage() {
  const messages = [];
  let result = null;
  try {
    result = loadLibrary(storage);
  } catch (err) {
    messages.push(`無法讀取已儲存的卡包：${err.message}`);
    // 保留損毀資料，避免被覆蓋後無法救回
    storage.trySet(`${DEFAULT_LIBRARY_KEY}:corrupt-${Date.now()}`, storage.getItem(DEFAULT_LIBRARY_KEY) ?? '');
  }
  if (result) {
    state.library = result.library;
    if (result.skipped) messages.push(`有 ${result.skipped} 個已儲存的卡包資料損毀，已略過`);
  }

  const legacy = storage.getItem(STORAGE_LEGACY_DRAFT);
  if (legacy) {
    try {
      const { pack } = fromJSON(JSON.parse(legacy));
      if (packHasContent(pack)) {
        addPack(state.library, pack, { origin: createOrigin(OriginType.OTHER, '舊版編輯器暫存的卡包') });
        messages.push('已將舊版編輯器暫存的卡包移到卡包列表');
      }
    } catch { /* 舊草稿損毀，略過 */ }
  }
  ensureActiveEntry();
  if (legacy !== null && saveNow()) storage.removeItem(STORAGE_LEGACY_DRAFT);
  return messages;
}

/* ------------------------------------------------------------------ */
/* 變更歷史（復原／重做）                                              */
/* ------------------------------------------------------------------ */

/** 變更歷史；init() 讀取卡包庫後才建立 */
let history = null;
/** 已修改但還沒記錄到歷史的變更說明 { label, key } */
let pendingChange = null;

/** 卡包庫快照（不含目前選取的卡包，切換卡包不算變更） */
function librarySnapshot() {
  return serializeLibrary({ ...state.library, activeId: null });
}

function resetHistory() {
  pendingChange = null;
  history = createHistory(librarySnapshot(), { activeId: state.entry.id });
  updateHistoryUI();
}

/**
 * 在修改卡包庫「之前」呼叫：先記錄之前尚未記錄的變更，再登記這次變更的說明。
 * key 相同的連續變更（例如在同一個欄位打字）會合併為一筆。
 */
function change(label, key = null) {
  if (!history) return;
  if (!(key && pendingChange?.key === key)) commitHistory();
  pendingChange = { label, key };
}

/** 將目前的卡包庫記錄到變更歷史（內容沒有改變時不會新增） */
function commitHistory() {
  if (!history) return null;
  const pending = pendingChange;
  pendingChange = null;
  const activeId = state.entry.id;
  const record = recordState(history, librarySnapshot(), {
    label: pending?.label ?? '編輯',
    key: pending?.key ?? null,
    afterId: activeId,
  });
  setCurrentActive(history, activeId);
  updateHistoryUI();
  return record;
}

/** 目前記錄的 ID，用於提示中的「復原」按鈕 */
function currentHistoryId() {
  commitHistory();
  return history ? currentState(history).id : null;
}

/** 提示中的「復原」按鈕：只有在之後沒有其他變更時才能直接復原 */
function undoAction(historyId) {
  return {
    label: '復原',
    run() {
      commitHistory();
      if (currentState(history).id === historyId) undoChange();
      else toast('之後已有其他變更，請從「變更歷史」選擇要回到的步驟');
    },
  };
}

/** 記住目前焦點所在的編輯欄位，重新繪製後放回 */
function captureFocus() {
  const node = document.activeElement;
  if (!node || node === document.body) return null;
  if (node.id === 'pack-label') return () => $('pack-label').focus();
  const item = node.closest?.('#question-list .item, #answer-list .item');
  if (!item) return null;
  const listId = item.parentElement.id;
  const { index } = item.dataset;
  const field = node.dataset.field;
  return () => {
    const row = $(listId).querySelector(`.item[data-index="${index}"]`);
    const target = row && (field ? row.querySelector(`input[data-field="${field}"]`) : row.querySelector('input'));
    target?.focus();
  };
}

/** 還原到歷史中的某一筆 */
function applyHistory(result) {
  if (!result) return false;
  const { library } = parseLibrary(result.state.snapshot);
  const previousId = state.entry.id;
  library.activeId = result.activeIds.find((id) => id && getEntry(library, id)) ??
    (getEntry(library, previousId) ? previousId : library.entries[0]?.id ?? null);
  const restoreFocus = library.activeId === previousId ? captureFocus() : null;
  state.library = library;
  ensureActiveEntry();
  setCurrentActive(history, state.entry.id);
  if (state.entry.id !== previousId) resetFilters();
  renderAll();
  scheduleSave();
  if ($('dlg-settings').open) renderSettings();
  restoreFocus?.();
  updateHistoryUI();
  return true;
}

function undoChange() {
  commitHistory();
  const undone = currentState(history);
  if (applyHistory(historyUndo(history))) toast(`已復原：${undone.label}`);
}

function redoChange() {
  commitHistory();
  const result = historyRedo(history);
  if (applyHistory(result)) toast(`已重做：${result.state.label}`);
}

function updateHistoryUI() {
  if (!history) return;
  const mod = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl+';
  const undoBtn = $('btn-undo');
  const redoBtn = $('btn-redo');
  undoBtn.disabled = !canUndo(history);
  redoBtn.disabled = !canRedo(history);
  undoBtn.title = canUndo(history) ? `復原：${currentState(history).label}（${mod}Z）` : '沒有可以復原的變更';
  redoBtn.title = canRedo(history)
    ? `重做：${history.states[history.index + 1].label}（${mod === '⌘' ? '⌘⇧Z' : 'Ctrl+Y'}）`
    : '沒有可以重做的變更';
  if ($('dlg-history').open) renderHistoryList();
}

function formatClock(ms) {
  return new Date(ms).toLocaleTimeString('zh-TW', { timeStyle: 'medium' });
}

function renderHistoryList() {
  const items = history.states.map((s, i) => {
    const status = i === history.index ? 'current' : i > history.index ? 'future' : 'past';
    const btn = el('button', { type: 'button', class: 'history-item', dataset: { index: i } },
      el('span', { class: 'history-label', textContent: s.label }),
      el('span', { class: 'history-time', textContent: formatClock(s.time) }),
    );
    btn.dataset.status = status;
    if (status === 'current') btn.setAttribute('aria-current', 'step');
    return el('li', {}, btn);
  }).reverse();
  $('history-list').replaceChildren(...items);
}

function openHistory() {
  commitHistory();
  renderHistoryList();
  $('dlg-history').showModal();
  $('history-list').querySelector('[aria-current]')?.focus();
}

function jumpToHistory(index) {
  commitHistory();
  const result = historyGoTo(history, index);
  if (applyHistory(result)) toast(`已回到：${result.state.label}`);
}

/** 文字欄位是否直接對應卡包內容（這些欄位的 Ctrl+Z 交給變更歷史處理） */
function isPackField(node) {
  return node.id === 'pack-label' || !!node.closest?.('#question-list, #answer-list');
}

function bindHistoryShortcuts() {
  document.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.isComposing) return;
    const key = e.key.toLowerCase();
    const isUndo = key === 'z' && !e.shiftKey;
    const isRedo = (key === 'z' && e.shiftKey) || (key === 'y' && !e.shiftKey);
    if (!isUndo && !isRedo) return;
    // 對話框中或尚未加入卡包的輸入框（新增欄、搜尋等）使用瀏覽器原本的復原
    if (document.querySelector('dialog[open]')) return;
    const t = e.target;
    if (t.matches?.('input, textarea, select, [contenteditable]') && !isPackField(t)) return;
    e.preventDefault();
    if (isUndo) undoChange(); else redoChange();
  });
}

function getPreferredStyle() {
  const s = storage.getItem(STORAGE_STYLE);
  return s === OutputStyle.RAW ? OutputStyle.RAW : OutputStyle.ESCAPED;
}

/* ------------------------------------------------------------------ */
/* 小工具                                                              */
/* ------------------------------------------------------------------ */

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') node.className = v;
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else if (k in node) node[k] = v;
    else node.setAttribute(k, v);
  }
  node.append(...children);
  return node;
}

function showError(node, message) {
  node.textContent = message ?? '';
  node.hidden = !message;
}

let toastTimer = 0;
function toast(message, action) {
  const box = $('toast');
  const btn = $('toast-action');
  $('toast-text').textContent = message;
  if (action) {
    btn.textContent = action.label;
    btn.onclick = () => { box.hidden = true; action.run(); };
    btn.hidden = false;
  } else {
    btn.hidden = true;
    btn.onclick = null;
  }
  box.hidden = false;
  clearTimeout(toastTimer);
  // 較長的訊息顯示久一點，讓使用者讀得完
  const duration = Math.max(action ? 6000 : 2500, message.length * 120);
  toastTimer = setTimeout(() => { box.hidden = true; }, duration);
}

function notice(lines) {
  const wrap = $('notices');
  wrap.replaceChildren();
  if (!lines?.length) return;
  const body = lines.length === 1 ? el('span', {}, lines[0]) : el('ul', {}, ...lines.map((l) => el('li', {}, l)));
  const close = el('button', { type: 'button', textContent: '知道了' });
  close.addEventListener('click', () => wrap.replaceChildren());
  wrap.append(el('div', { class: 'notice' }, body, close));
}

function packHasContent(pack = state.pack) {
  return pack.answers.length > 0 || pack.questions.length > 0 || pack.label.trim() !== '';
}

function formatDate(ts) {
  const d = timestampToDate(ts);
  if (Number.isNaN(d.getTime())) return String(ts);
  return d.toLocaleString('zh-TW', { dateStyle: 'medium', timeStyle: 'short' });
}

function safeFilename(name) {
  const cleaned = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').trim();
  return cleaned || '卡包';
}

/* ------------------------------------------------------------------ */
/* 繪製                                                                */
/* ------------------------------------------------------------------ */

function deleteButton(label) {
  return el('button', { type: 'button', class: 'delete', title: label, 'aria-label': label, textContent: '✕' });
}

/** 第三段文字留空時，遊戲只顯示 1 個填答處：淡化第二個填答處標記 */
function syncSecondBlank(container) {
  const c = container.querySelector('input[data-field="segmentC"], input[name="segmentC"]');
  const blank = container.querySelector('.blank-second');
  if (!c || !blank) return;
  const off = c.value === '';
  blank.classList.toggle('off', off);
  blank.title = off ? '第三段文字留空時，遊戲只會顯示 1 個填答處' : '';
}

function questionRow(q, i) {
  const inputs = el('div', { class: 'q-inputs' });
  const labels = ['第一段文字', '第二段文字', '第三段文字（可留空）'];
  ['segmentA', 'segmentB', 'segmentC'].forEach((field, n) => {
    if (n > 0) inputs.append(el('span', { class: n === 2 ? 'blank blank-second' : 'blank', 'aria-hidden': 'true' }));
    inputs.append(el('input', {
      type: 'text',
      value: q[field] ?? '',
      'aria-label': `第 ${i + 1} 題${labels[n]}`,
      dataset: { field },
    }));
  });
  syncSecondBlank(inputs);
  return el('li', { class: 'item', dataset: { index: i } },
    el('span', { class: 'idx', textContent: i + 1 }),
    inputs,
    deleteButton(`刪除第 ${i + 1} 題`),
    el('p', { class: 'msg', hidden: true }),
  );
}

function answerRow(a, i) {
  return el('li', { class: 'item', dataset: { index: i } },
    el('span', { class: 'idx', textContent: i + 1 }),
    el('input', { type: 'text', value: a, 'aria-label': `第 ${i + 1} 個答案` }),
    deleteButton(`刪除第 ${i + 1} 個答案`),
    el('p', { class: 'msg', hidden: true }),
  );
}

function renderQuestions() {
  $('question-list').replaceChildren(...state.pack.questions.map(questionRow));
  $('questions-empty').hidden = state.pack.questions.length > 0;
  applyFilter('questions');
}

function renderAnswers() {
  $('answer-list').replaceChildren(...state.pack.answers.map(answerRow));
  $('answers-empty').hidden = state.pack.answers.length > 0;
  applyFilter('answers');
}

function renderMeta() {
  const { pack } = state;
  $('pack-label').value = pack.label;
  $('pack-mode').textContent = pack.mode;
  $('pack-created').textContent = formatDate(pack.createdAt);
  const origin = describeOrigin(state.entry.origin);
  $('pack-origin').textContent = origin;
  $('pack-origin').title = `${origin}\n按一下修改來源`;
}

/* ------------------------------------------------------------------ */
/* 卡包來源                                                            */
/* ------------------------------------------------------------------ */

function openOrigin() {
  const origin = normalizeOrigin(state.entry.origin);
  const select = $('origin-type');
  select.replaceChildren(...Object.entries(ORIGIN_LABELS).map(([value, label]) => el('option', { value, textContent: label })));
  select.value = origin.type;
  $('origin-detail').value = origin.detail;
  $('origin-detail').maxLength = ORIGIN_DETAIL_MAX;
  const info = [];
  if (origin.at) info.push(`記錄於 ${formatTime(origin.at)}`);
  if (origin.edited) info.push('曾手動修改');
  if (origin.ref && origin.type === OriginType.WORKSHOP) info.push(`連結到工作坊物品 ${origin.ref}（改變類型後會解除連結）`);
  $('origin-info').textContent = info.join('・');
  $('origin-info').hidden = !info.length;
  $('dlg-origin').showModal();
  $('origin-detail').focus();
}

function confirmOrigin() {
  const type = $('origin-type').value;
  const detail = $('origin-detail').value.trim();
  const prev = normalizeOrigin(state.entry.origin);
  if (type !== prev.type || detail !== prev.detail) {
    change('修改卡包來源');
    setOrigin(state.entry, { type, detail });
    touchEntry(state.entry);
    scheduleSave();
    renderMeta();
    toast('已修改卡包來源');
  }
  $('dlg-origin').close();
}

function renderStats() {
  const q = state.pack.questions.length;
  const a = state.pack.answers.length;
  $('stat-questions').textContent = q;
  $('stat-answers').textContent = a;
  $('tab-count-questions').textContent = q;
  $('tab-count-answers').textContent = a;
}

function renderAll() {
  renderMeta();
  renderQuestions();
  renderAnswers();
  refresh({ save: false });
}

/** 內容變更後：更新統計、驗證、卡包列表、暫存 */
function refresh({ save = true } = {}) {
  if (save) touchEntry(state.entry);
  renderStats();
  applyValidation();
  renderPackList();
  if (save) scheduleSave();
}

/* ------------------------------------------------------------------ */
/* 卡包列表                                                            */
/* ------------------------------------------------------------------ */

function packDisplayName(pack) {
  return pack.label.trim() || '（未命名卡包）';
}

function renderPackList() {
  const { library } = state;
  const activeId = state.entry.id;
  $('pack-count').textContent = library.entries.length;
  // 只剩一個空白卡包時，刪除沒有意義
  $('btn-delete').disabled = library.entries.length === 1 && !packHasContent(state.pack);
  const single = library.entries.length < 2;
  $('btn-merge').disabled = single;
  $('btn-diff').disabled = single;
  $('btn-diff').title = single ? '需要至少兩個卡包才能比較' : '比較兩個卡包的差異';
  $('btn-pick').disabled = single;
  $('btn-merge').title = single ? '需要至少兩個卡包才能合併' : '選擇多個卡包合併為一個新卡包';
  $('btn-pick').title = single ? '需要至少兩個卡包' : '從其他卡包勾選題目或答案加入目前卡包';
  $('pack-list').replaceChildren(...library.entries.map((entry) => {
    const { pack } = entry;
    const errors = validatePack(pack).filter((x) => x.severity === Severity.ERROR).length;
    const btn = el('button', {
      type: 'button',
      class: 'pack-item',
      dataset: { id: entry.id },
    },
      el('span', { class: 'pack-name', textContent: packDisplayName(pack) }),
      el('span', { class: 'pack-sub' },
        `${pack.questions.length} 題・${pack.answers.length} 答`,
        ...(errors ? [el('span', { class: 'pack-err', textContent: `${errors} 個錯誤` })] : []),
        ...slotNumbersOf(entry.id).map((n) => el('span', { class: 'tag', textContent: `設定檔欄位 ${n}` })),
      ),
    );
    if (entry.id === activeId) btn.setAttribute('aria-current', 'true');
    return el('li', {}, btn);
  }));
}

function resetFilters() {
  $('filter-questions').value = '';
  $('filter-answers').value = '';
}

/** 切換到指定卡包 */
function switchPack(id) {
  if (id === state.entry.id) return;
  commitHistory();
  setActive(state.library, id);
  setCurrentActive(history, id);
  resetFilters();
  renderAll();
  scheduleSave();
  document.querySelector('.editor').scrollIntoView({ block: 'start', behavior: 'smooth' });
}

function newPack() {
  change('新增卡包');
  addPack(state.library, createPack(), { origin: createOrigin(OriginType.NEW) });
  resetFilters();
  renderAll();
  scheduleSave();
  $('pack-label').focus();
  toast('已新增卡包');
}

function duplicateCurrentPack() {
  change(`複製卡包「${packDisplayName(state.pack)}」`);
  duplicateEntry(state.library, state.entry.id);
  resetFilters();
  renderAll();
  scheduleSave();
  toast(`已複製為「${packDisplayName(state.pack)}」`);
}

function deleteCurrentPack() {
  const { entry } = state;
  const name = packDisplayName(entry.pack);
  const slotNote = slotNumbersOf(entry.id).length
    ? `\n此卡包對應設定檔欄位 ${slotNumbersOf(entry.id).join('、')}，刪除後下載設定檔時，該欄位會保留設定檔原本的內容。`
    : '';
  if ((packHasContent(entry.pack) || slotNote) &&
      !confirm(`確定要刪除卡包「${name}」嗎？\n（刪除後可在提示中按「復原」，建議先匯出備份）${slotNote}`)) return;
  change(`刪除卡包「${name}」`);
  removeEntry(state.library, entry.id);
  ensureActiveEntry();
  resetFilters();
  renderAll();
  scheduleSave();
  toast(`已刪除卡包「${name}」`, undoAction(currentHistoryId()));
}

/* ------------------------------------------------------------------ */
/* 驗證顯示                                                            */
/* ------------------------------------------------------------------ */

function issueLocation(issue) {
  if (issue.kind === 'answer') return `答案 #${issue.index + 1}`;
  if (issue.kind === 'question') return `題目 #${issue.index + 1}`;
  return '卡包';
}

function applyValidation() {
  const issues = validatePack(state.pack);
  const byRow = new Map();
  for (const issue of issues) {
    if (issue.index === null) continue;
    const key = `${issue.kind}:${issue.index}`;
    if (!byRow.has(key)) byRow.set(key, []);
    byRow.get(key).push(issue);
  }

  const lists = [['question', $('question-list')], ['answer', $('answer-list')]];
  for (const [kind, list] of lists) {
    for (const row of list.children) {
      const rowIssues = byRow.get(`${kind}:${row.dataset.index}`) ?? [];
      const errors = rowIssues.filter((x) => x.severity === Severity.ERROR);
      row.classList.toggle('has-error', errors.length > 0);
      row.classList.toggle('has-warning', errors.length === 0 && rowIssues.length > 0);
      const msg = row.querySelector('.msg');
      msg.textContent = rowIssues.map((x) => x.message).join('；');
      msg.hidden = rowIssues.length === 0;
      for (const input of row.querySelectorAll('input')) {
        const bad = errors.some((x) => x.field === null || x.field === (input.dataset.field ?? null));
        input.classList.toggle('invalid', bad);
        input.setAttribute('aria-invalid', String(bad));
      }
    }
  }

  // 卡包名稱
  const labelIssue = issues.find((x) => x.kind === 'pack' && x.field === 'label');
  $('pack-label').classList.toggle('invalid', Boolean(labelIssue));
  showError($('pack-label-error'), labelIssue?.message);

  // 分頁標記
  const errCount = (kind) => issues.filter((x) => x.kind === kind && x.severity === Severity.ERROR).length;
  $('tab-count-questions').classList.toggle('error', errCount('question') > 0);
  $('tab-count-answers').classList.toggle('error', errCount('answer') > 0);

  // 摘要
  const box = $('validation');
  const errors = issues.filter((x) => x.severity === Severity.ERROR);
  const warnings = issues.filter((x) => x.severity === Severity.WARNING);
  box.hidden = issues.length === 0;
  box.classList.toggle('has-errors', errors.length > 0);
  box.classList.toggle('only-warnings', errors.length === 0 && warnings.length > 0);
  const parts = [];
  if (errors.length) parts.push(`${errors.length} 個錯誤`);
  if (warnings.length) parts.push(`${warnings.length} 個提醒`);
  $('validation-title').textContent = errors.length
    ? `${parts.join('、')}（有錯誤時遊戲可能無法匯入）`
    : parts.join('、');
  const ordered = [...errors, ...warnings].slice(0, 100);
  $('validation-list').replaceChildren(...ordered.map((issue) => {
    const text = `${issue.severity === Severity.ERROR ? '錯誤' : '提醒'}｜${issueLocation(issue)}：${issue.message}`;
    if (issue.index === null && issue.field !== 'label') return el('li', {}, text);
    const btn = el('button', { type: 'button', textContent: text });
    btn.addEventListener('click', () => jumpTo(issue));
    return el('li', {}, btn);
  }));
  return issues;
}

function jumpTo(issue) {
  if (issue.kind === 'pack') {
    $('pack-label').focus();
    return;
  }
  const kind = issue.kind === 'question' ? 'questions' : 'answers';
  selectTab(kind);
  const filter = $(`filter-${kind}`);
  const list = $(kind === 'questions' ? 'question-list' : 'answer-list');
  let row = list.querySelector(`[data-index="${issue.index}"]`);
  if (row?.hidden) {
    filter.value = '';
    applyFilter(kind);
  }
  row = list.querySelector(`[data-index="${issue.index}"]`);
  if (!row) return;
  row.scrollIntoView({ block: 'center', behavior: 'smooth' });
  const input = row.querySelector(issue.field ? `[data-field="${issue.field}"]` : 'input') ?? row.querySelector('input');
  input?.focus({ preventScroll: true });
  row.classList.remove('flash');
  void row.offsetWidth;
  row.classList.add('flash');
}

/* ------------------------------------------------------------------ */
/* 分頁與搜尋                                                          */
/* ------------------------------------------------------------------ */

function selectTab(tab) {
  state.tab = tab;
  for (const name of ['questions', 'answers']) {
    const active = name === tab;
    $(`tab-${name}`).setAttribute('aria-selected', String(active));
    $(`tab-${name}`).tabIndex = active ? 0 : -1;
    $(`panel-${name}`).hidden = !active;
  }
}

function applyFilter(kind) {
  const term = $(`filter-${kind}`).value.trim().toLowerCase();
  const list = $(kind === 'questions' ? 'question-list' : 'answer-list');
  for (const row of list.children) {
    const text = [...row.querySelectorAll('input')].map((i) => i.value).join('\n').toLowerCase();
    row.hidden = term !== '' && !text.includes(term);
  }
}

/* ------------------------------------------------------------------ */
/* 編輯                                                                */
/* ------------------------------------------------------------------ */

function bindListEditing() {
  $('question-list').addEventListener('input', (e) => {
    const input = e.target.closest('input[data-field]');
    if (!input) return;
    const i = Number(input.closest('.item').dataset.index);
    change(`編輯第 ${i + 1} 題`, `q:${state.entry.id}:${i}:${input.dataset.field}`);
    state.pack.questions[i][input.dataset.field] = input.value;
    syncSecondBlank(input.closest('.q-inputs'));
    refresh();
  });
  $('answer-list').addEventListener('input', (e) => {
    const input = e.target.closest('input');
    if (!input) return;
    const i = Number(input.closest('.item').dataset.index);
    change(`編輯第 ${i + 1} 個答案`, `a:${state.entry.id}:${i}`);
    state.pack.answers[i] = input.value;
    refresh();
  });

  const onDelete = (kind) => (e) => {
    const btn = e.target.closest('.delete');
    if (!btn) return;
    const i = Number(btn.closest('.item').dataset.index);
    const arr = state.pack[kind];
    const label = kind === 'questions' ? `刪除第 ${i + 1} 題` : `刪除答案「${arr[i]}」`;
    change(label);
    arr.splice(i, 1);
    if (kind === 'questions') renderQuestions(); else renderAnswers();
    refresh();
    toast(`已${label}`, undoAction(currentHistoryId()));
  };
  $('question-list').addEventListener('click', onDelete('questions'));
  $('answer-list').addEventListener('click', onDelete('answers'));

  $('pack-label').addEventListener('input', (e) => {
    change('修改卡包名稱', `label:${state.entry.id}`);
    state.pack.label = e.target.value;
    refresh();
  });

  for (const kind of ['questions', 'answers']) {
    $(`filter-${kind}`).addEventListener('input', () => applyFilter(kind));
  }
}

function bindAddForms() {
  const qForm = $('add-question-form');
  syncSecondBlank(qForm);
  qForm.addEventListener('input', () => {
    syncSecondBlank(qForm);
    showError($('add-question-error'), null);
    for (const input of qForm.querySelectorAll('input')) input.classList.remove('invalid');
  });
  qForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const f = qForm.elements;
    const q = createQuestion(f.segmentA.value, f.segmentB.value, f.segmentC.value);
    const errors = validateQuestion(q);
    if (errors.length) {
      showError($('add-question-error'), errors.map((x) => x.message).join('；'));
      for (const err of errors) {
        if (err.field) f[err.field].classList.add('invalid');
        else for (const input of qForm.querySelectorAll('input')) input.classList.add('invalid');
      }
      return;
    }
    change('新增題目');
    state.pack.questions.push(q);
    renderQuestions();
    refresh();
    qForm.reset();
    syncSecondBlank(qForm);
    f.segmentA.focus();
    toast(`已新增第 ${state.pack.questions.length} 題`);
  });

  const aForm = $('add-answer-form');
  aForm.addEventListener('input', () => {
    showError($('add-answer-error'), null);
    aForm.elements.answer.classList.remove('invalid');
  });
  aForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const input = aForm.elements.answer;
    const value = input.value.trim();
    const errors = validateAnswer(input.value.length && !value ? input.value : value);
    if (errors.length) {
      showError($('add-answer-error'), errors.join('；'));
      input.classList.add('invalid');
      return;
    }
    change(`新增答案「${value}」`);
    state.pack.answers.push(value);
    renderAnswers();
    refresh();
    input.value = '';
    input.focus();
    toast(`已新增答案「${value}」`);
  });
}

/* ------------------------------------------------------------------ */
/* 批次新增                                                            */
/* ------------------------------------------------------------------ */

let bulkKind = 'answers';

function openBulk(kind) {
  bulkKind = kind;
  $('dlg-bulk-title').textContent = kind === 'answers' ? '批次新增答案' : '批次新增題目';
  $('bulk-hint').textContent = kind === 'answers'
    ? '每行一個答案，空白行會被略過，前後空白會自動移除。'
    : '每行一個題目，以 ___（3 個以上底線，半形或全形皆可）表示填答處，需有 1 或 2 個；有 2 個時，第二個填答處後面必須有文字。例如：今天的___要感謝___。';
  $('bulk-text').placeholder = kind === 'answers' ? '答案一\n答案二\n答案三' : '今天的___要感謝___。\n___是誰的錯？\n關於___';
  $('bulk-text').value = '';
  showError($('bulk-error'), null);
  $('dlg-bulk').showModal();
  $('bulk-text').focus();
}

function confirmBulk() {
  const text = $('bulk-text').value;
  if (bulkKind === 'answers') {
    const answers = parseAnswerLines(text).map((l) => l.trim());
    if (!answers.length) return showError($('bulk-error'), '沒有可新增的答案');
    change(`批次新增 ${answers.length} 個答案`);
    state.pack.answers.push(...answers);
    renderAnswers();
    toast(`已新增 ${answers.length} 個答案`);
  } else {
    const trimmedLines = text.split(/\r?\n/).map((l) => l.trim()).join('\n');
    const { questions, errors } = parseQuestionLines(trimmedLines);
    const invalid = questions
      .map((q, i) => ({ q, errs: validateQuestion(q), i }))
      .filter((x) => x.errs.length);
    if (errors.length || invalid.length) {
      const msgs = errors.map((x) => `第 ${x.line} 行：${x.message}`);
      if (invalid.length) msgs.push(`有 ${invalid.length} 個題目內容不合法（例如只有空格）`);
      return showError($('bulk-error'), msgs.slice(0, 8).join('\n') + (msgs.length > 8 ? '\n…' : ''));
    }
    if (!questions.length) return showError($('bulk-error'), '沒有可新增的題目');
    change(`批次新增 ${questions.length} 個題目`);
    state.pack.questions.push(...questions);
    renderQuestions();
    toast(`已新增 ${questions.length} 個題目`);
  }
  refresh();
  $('dlg-bulk').close();
}

/* ------------------------------------------------------------------ */
/* 匯入                                                                */
/* ------------------------------------------------------------------ */

const STYLE_NAMES = {
  [InputStyle.ESCAPED]: '新版（\\uXXXX）',
  [InputStyle.RAW]: '舊版（原始字元）',
  [InputStyle.ASCII]: '僅含 ASCII 字元，新舊版本相同',
};

/** 匯入對話框文字框內容的來源檔案名稱（由檔案讀入時記錄，使用者修改內容後清除） */
let importSourceName = null;

function openImport() {
  importSourceName = null;
  $('import-text').value = '';
  showError($('import-error'), null);
  $('dlg-import').showModal();
  $('import-text').focus();
}

async function pasteFromClipboard() {
  try {
    const text = await navigator.clipboard.readText();
    $('import-text').value = text;
    importSourceName = null;
    showError($('import-error'), null);
  } catch {
    showError($('import-error'), '無法讀取剪貼簿，請點選文字框後手動貼上（Ctrl+V 或 ⌘V）。');
    $('import-text').focus();
  }
}

async function readFileToTextarea(file) {
  const text = await file.text().catch(() => null);
  if (text !== null && isSettingsText(text)) {
    $('dlg-import').close();
    loadSettingsText(text, file.name);
    return;
  }
  try {
    $('import-text').value = await file.text();
    importSourceName = file.name;
    showError($('import-error'), null);
  } catch {
    showError($('import-error'), '無法讀取檔案');
  }
}

/** 列表中只有一個未使用過的空白卡包時移除它，避免匯入後留下多餘的空白卡包 */
function dropPristinePlaceholder() {
  const { entries } = state.library;
  if (entries.length === 1 && !packHasContent(entries[0].pack) && !slotNumbersOf(entries[0].id).length) {
    removeEntry(state.library, entries[0].id);
  }
}

/**
 * 匯入的卡包會新增為新的卡包，不會覆蓋現有卡包
 * @param {string} source 來源說明（檔案名稱或「貼上的內容」）
 */
function addImported(result, source) {
  dropPristinePlaceholder();
  addPack(state.library, result.pack, {
    importedStyle: result.inputStyle,
    origin: createOrigin(OriginType.IMPORT, source),
  });
  return `「${packDisplayName(result.pack)}」：${result.pack.questions.length} 個題目、${result.pack.answers.length} 個答案，格式為${STYLE_NAMES[result.inputStyle]}`;
}

function finishImport(messages) {
  resetFilters();
  renderAll();
  saveNow();
  notice(messages);
}

/** 若文字是遊戲設定檔則回傳 true */
function isSettingsText(text) {
  try {
    return looksLikeSettings(JSON.parse(text.replace(/^\uFEFF/, '')));
  } catch {
    return false;
  }
}

function confirmImport() {
  const text = $('import-text').value;
  if (isSettingsText(text)) {
    $('dlg-import').close();
    loadSettingsText(text, 'settings.json');
    return;
  }
  let result;
  try {
    result = parsePack($('import-text').value);
  } catch (err) {
    showError($('import-error'), err instanceof CardPackError ? err.message : `匯入失敗：${err.message}`);
    return;
  }
  change(`匯入卡包「${packDisplayName(result.pack)}」`);
  const summary = addImported(result, importSourceName ?? '貼上的內容');
  $('dlg-import').close();
  finishImport([`已匯入${summary}。`, ...result.notices]);
}

/** 一次匯入多個檔案，每個檔案成為一個卡包 */
async function importFiles(files) {
  const list = [...files];
  if (!list.length) return;
  change(list.length > 1 ? `匯入 ${list.length} 個檔案` : `匯入「${list[0].name}」`);
  const ok = [];
  const failed = [];
  const extra = [];
  for (const file of list) {
    try {
      const text = await file.text();
      if (isSettingsText(text)) {
        if ($('dlg-import').open) $('dlg-import').close();
        loadSettingsText(text, file.name);
        continue;
      }
      const result = parsePack(text);
      ok.push(addImported(result, file.name));
      extra.push(...result.notices.map((n) => `${file.name}：${n}`));
    } catch (err) {
      failed.push(`${file.name}：${err instanceof CardPackError ? err.message : err.message}`);
    }
  }
  if ($('dlg-import').open) $('dlg-import').close();
  if (!ok.length && !failed.length) return;
  if (ok.length) {
    finishImport([
      `已匯入 ${ok.length} 個卡包：`,
      ...ok,
      ...failed.map((f) => `匯入失敗 ${f}`),
      ...extra,
    ]);
  } else {
    notice(failed.map((f) => `匯入失敗 ${f}`));
  }
}

/* ------------------------------------------------------------------ */
/* 匯出                                                                */
/* ------------------------------------------------------------------ */

function currentExportStyle() {
  return document.querySelector('input[name="export-style"]:checked')?.value ?? OutputStyle.ESCAPED;
}

function updateExportText() {
  const style = currentExportStyle();
  $('export-text').value = serializePack(state.pack, { style });
  const hint = $('export-style-hint');
  if (state.importedStyle === InputStyle.RAW && style === OutputStyle.ESCAPED) {
    hint.textContent = '提示：此卡包匯入時是舊版格式。若你的遊戲版本較舊，請改選「舊版」。';
    hint.hidden = false;
  } else {
    hint.hidden = true;
  }
}

function openExport() {
  const issues = validatePack(state.pack);
  const errors = issues.filter((x) => x.severity === Severity.ERROR);
  showError($('export-error'), errors.length
    ? `卡包目前有 ${errors.length} 個錯誤，遊戲可能無法匯入。建議先修正後再匯出。`
    : null);
  const style = getPreferredStyle();
  for (const radio of document.querySelectorAll('input[name="export-style"]')) {
    radio.checked = radio.value === style;
  }
  updateExportText();
  $('dlg-export').showModal();
}

async function copyExport() {
  const text = $('export-text').value;
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = $('export-text');
    ta.focus();
    ta.select();
    if (!document.execCommand?.('copy')) {
      toast('無法自動複製，請手動複製文字框中的內容');
      return;
    }
  }
  toast('已複製到剪貼簿，可以到遊戲中匯入了');
}

function downloadExport() {
  const blob = new Blob([$('export-text').value], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = el('a', { href: url, download: `${safeFilename(state.pack.label)}.json` });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/* ------------------------------------------------------------------ */
/* 合併卡包                                                            */
/* ------------------------------------------------------------------ */

function checkedMergeIds() {
  return [...$('merge-list').querySelectorAll('input:checked')].map((i) => i.value);
}

function openMerge() {
  const activeId = state.entry.id;
  $('merge-list').replaceChildren(...state.library.entries.map((entry) => el('li', {},
    el('label', {},
      el('input', { type: 'checkbox', value: entry.id, checked: entry.id === activeId }),
      el('span', { textContent: packDisplayName(entry.pack) }),
      el('span', { class: 'sub', textContent: `${entry.pack.questions.length} 題・${entry.pack.answers.length} 答` }),
    ),
  )));
  $('merge-label').value = '';
  $('merge-remove').checked = false;
  showError($('merge-error'), null);
  updateMergePreview();
  $('dlg-merge').showModal();
}

function updateMergePreview() {
  const ids = checkedMergeIds();
  const packs = ids.map((id) => getEntry(state.library, id).pack);
  showError($('merge-error'), null);
  $('merge-confirm').disabled = packs.length < 2;
  if (packs.length < 2) {
    $('merge-label').placeholder = '';
    $('merge-preview').textContent = `已選擇 ${packs.length} 個卡包，請至少選擇兩個。`;
    return;
  }
  const { pack, stats } = mergePacks(packs);
  $('merge-label').placeholder = pack.label || '合併的卡包';
  const dup = stats.duplicateQuestions + stats.duplicateAnswers;
  $('merge-preview').textContent =
    `合併 ${packs.length} 個卡包 → ${stats.questions} 個題目、${stats.answers} 個答案` +
    (dup ? `（剔除 ${stats.duplicateQuestions} 個重複題目、${stats.duplicateAnswers} 個重複答案）` : '（沒有重複項目）') +
    (stats.duplicateImages ? `，另剔除 ${stats.duplicateImages} 個重複的圖片項目` : '');
}

function confirmMerge() {
  const ids = checkedMergeIds();
  if (ids.length < 2) return showError($('merge-error'), '請至少選擇兩個卡包');
  const removeSources = $('merge-remove').checked;
  if (removeSources && !confirm(`合併後會刪除 ${ids.length} 個原本的卡包，確定要繼續嗎？`)) return;
  const label = $('merge-label').value.trim() || $('merge-label').placeholder;
  change(`合併 ${ids.length} 個卡包為「${label}」`);
  const { entry, stats } = mergeEntries(state.library, ids, { label, removeSources });
  $('dlg-merge').close();
  resetFilters();
  renderAll();
  saveNow();
  toast(`已合併為「${packDisplayName(entry.pack)}」：${stats.questions} 題、${stats.answers} 答`,
    undoAction(currentHistoryId()));
}

/* ------------------------------------------------------------------ */
/* 比較卡包（diff）                                                    */
/* ------------------------------------------------------------------ */

const DIFF_CONTEXT = 3;
const DIFF_SIGN = { [DiffOp.SAME]: '', [DiffOp.REMOVED]: '−', [DiffOp.ADDED]: '＋' };
const DIFF_OP_LABEL = { [DiffOp.SAME]: '相同', [DiffOp.REMOVED]: '刪除', [DiffOp.ADDED]: '新增' };

function diffEntries() {
  return [getEntry(state.library, $('diff-a').value), getEntry(state.library, $('diff-b').value)];
}

function diffOptions() {
  return { ignoreOrder: $('diff-ignore-order').checked };
}

function openDiff() {
  const { entries } = state.library;
  if (entries.length < 2) return;
  const options = entries.map((e) => el('option', {
    value: e.id,
    textContent: `${packDisplayName(e.pack)}（${e.pack.questions.length} 題・${e.pack.answers.length} 答）`,
  }));
  $('diff-a').replaceChildren(...options);
  $('diff-b').replaceChildren(...options.map((o) => o.cloneNode(true)));
  const activeId = state.entry.id;
  $('diff-a').value = activeId;
  $('diff-b').value = entries.find((e) => e.id !== activeId).id;
  renderDiff();
  $('dlg-diff').showModal();
}

function swapDiff() {
  const a = $('diff-a').value;
  $('diff-a').value = $('diff-b').value;
  $('diff-b').value = a;
  renderDiff();
}

function diffLine(o, toText) {
  return el('li', { class: `diff-line ${o.op}` },
    el('span', { class: 'no', textContent: o.indexA === null ? '' : o.indexA + 1, title: 'A 中的位置' }),
    el('span', { class: 'no', textContent: o.indexB === null ? '' : o.indexB + 1, title: 'B 中的位置' }),
    el('span', { class: 'sign', textContent: DIFF_SIGN[o.op], title: DIFF_OP_LABEL[o.op] }),
    el('span', { class: 'text', textContent: toText(o.item) }),
  );
}

function diffGap(count) {
  return el('li', { class: 'diff-line gap', textContent: `⋯ ${count} 個相同的項目 ⋯` });
}

/** 依選項產生要顯示的行：完整、只有變更（忽略順序時），或變更前後各 DIFF_CONTEXT 個相同項目 */
function diffSectionLines(d, toText) {
  const full = $('diff-full').checked;
  if (full) return d.ops.map((o) => diffLine(o, toText));
  if (diffOptions().ignoreOrder) {
    const lines = d.ops.filter((o) => o.op !== DiffOp.SAME).map((o) => diffLine(o, toText));
    return d.same ? [...lines, diffGap(d.same)] : lines;
  }
  const lines = [];
  let shown = 0;
  for (const h of diffHunks(d.ops, DIFF_CONTEXT)) {
    const from = d.ops.indexOf(h.ops[0]);
    if (from > shown) lines.push(diffGap(from - shown));
    lines.push(...h.ops.map((o) => diffLine(o, toText)));
    shown = from + h.ops.length;
  }
  if (shown < d.ops.length) lines.push(diffGap(d.ops.length - shown));
  return lines;
}

function renderDiff() {
  const [ea, eb] = diffEntries();
  const result = $('diff-result');
  if (!ea || !eb) return;
  if (ea.id === eb.id) {
    $('diff-summary').textContent = 'A 與 B 是同一個卡包，請選擇兩個不同的卡包。';
    result.replaceChildren();
    $('diff-copy').disabled = true;
    return;
  }
  $('diff-copy').disabled = false;
  const diff = diffPacks(ea.pack, eb.pack, diffOptions());
  const sections = [];

  if (diff.fields.length) {
    const names = { label: '卡包名稱', mode: '類型' };
    sections.push(el('section', { class: 'diff-section' },
      el('h3', { textContent: '卡包資訊' }),
      el('dl', { class: 'diff-fields' }, ...diff.fields.flatMap((f) => [
        el('dt', { textContent: names[f.field] ?? f.field }),
        el('dd', {},
          el('span', { class: 'diff-sign removed', textContent: '− ' }), String(f.a ?? ''),
          el('br'),
          el('span', { class: 'diff-sign added', textContent: '＋ ' }), String(f.b ?? ''),
        ),
      ])),
    ));
  }
  for (const [title, d, toText] of [['題目', diff.questions, questionToText], ['答案', diff.answers, String]]) {
    if (!d.ops.length) continue;
    const changed = d.added + d.removed > 0;
    sections.push(el('section', { class: 'diff-section' },
      el('h3', {},
        title,
        el('span', { class: 'count', textContent: changed ? `−${d.removed} ＋${d.added}・${d.same} 個相同` : `${d.same} 個，完全相同` }),
      ),
      ...(changed || $('diff-full').checked ? [el('ol', { class: 'diff-lines' }, ...diffSectionLines(d, toText))] : []),
    ));
  }
  result.replaceChildren(...sections);

  const q = diff.questions;
  const a = diff.answers;
  if (diff.identical) {
    $('diff-summary').textContent = '兩個卡包的內容相同。';
  } else {
    $('diff-summary').textContent =
      `從 A 到 B：題目 −${q.removed} ＋${q.added}、答案 −${a.removed} ＋${a.added}` +
      (diff.fields.length ? '，卡包資訊不同' : '') +
      (diff.images.added || diff.images.removed ? `，圖片項目 −${diff.images.removed} ＋${diff.images.added}` : '') + '。';
  }
}

async function copyDiff() {
  const [ea, eb] = diffEntries();
  if (!ea || !eb || ea.id === eb.id) return;
  const options = diffOptions();
  const text = formatDiff(diffPacks(ea.pack, eb.pack, options), {
    ...options,
    labelA: packDisplayName(ea.pack),
    labelB: packDisplayName(eb.pack),
    context: DIFF_CONTEXT,
  });
  try {
    await navigator.clipboard.writeText(text);
    toast('已複製差異');
  } catch {
    toast('無法複製到剪貼簿');
  }
}

/* ------------------------------------------------------------------ */
/* 從其他卡包匯入（勾選）                                              */
/* ------------------------------------------------------------------ */

function pickSource() {
  return getEntry(state.library, $('pick-source').value)?.pack ?? null;
}

function openPick() {
  const others = state.library.entries.filter((e) => e.id !== state.entry.id);
  if (!others.length) return;
  $('pick-target').textContent = packDisplayName(state.pack);
  $('pick-source').replaceChildren(...others.map((e) => el('option', {
    value: e.id,
    textContent: `${packDisplayName(e.pack)}（${e.pack.questions.length} 題・${e.pack.answers.length} 答）`,
  })));
  $('pick-filter').value = '';
  renderPickLists();
  $('dlg-pick').showModal();
}

function pickItem(kind, index, text, exists) {
  return el('li', {},
    el('label', { class: exists ? 'exists' : '' },
      el('input', { type: 'checkbox', disabled: exists, dataset: { kind, index } }),
      el('span', { textContent: text }),
      ...(exists ? [el('span', { class: 'tag', textContent: '已存在' })] : []),
    ),
  );
}

function renderPickLists() {
  const source = pickSource();
  const target = state.pack;
  if (!source) return;
  const haveQ = new Set(target.questions.map(questionKey));
  const haveA = new Set(target.answers.map(answerKey));
  $('pick-q-list').replaceChildren(...source.questions.map((q, i) =>
    pickItem('question', i, questionToText(q), haveQ.has(questionKey(q)))));
  $('pick-a-list').replaceChildren(...source.answers.map((a, i) =>
    pickItem('answer', i, a, haveA.has(answerKey(a)))));
  applyPickFilter();
}

function applyPickFilter() {
  const term = $('pick-filter').value.trim().toLowerCase();
  for (const li of [...$('pick-q-list').children, ...$('pick-a-list').children]) {
    li.hidden = term !== '' && !li.textContent.toLowerCase().includes(term);
  }
  updatePickSummary();
}

/** 可勾選（未停用且未被篩選隱藏）的核取方塊 */
function pickBoxes(listId, { visibleOnly = true } = {}) {
  return [...$(listId).querySelectorAll('input')].filter((i) =>
    !i.disabled && (!visibleOnly || !i.closest('li').hidden));
}

function updatePickSummary() {
  for (const [list, all, count] of [['pick-q-list', 'pick-q-all', 'pick-q-count'], ['pick-a-list', 'pick-a-all', 'pick-a-count']]) {
    const boxes = pickBoxes(list);
    const checked = boxes.filter((b) => b.checked).length;
    $(all).checked = boxes.length > 0 && checked === boxes.length;
    $(all).indeterminate = checked > 0 && checked < boxes.length;
    $(all).disabled = boxes.length === 0;
    $(count).textContent = `（${checked}／${boxes.length}）`;
  }
  const q = pickBoxes('pick-q-list', { visibleOnly: false }).filter((b) => b.checked).length;
  const a = pickBoxes('pick-a-list', { visibleOnly: false }).filter((b) => b.checked).length;
  $('pick-summary').textContent = `已勾選 ${q} 個題目、${a} 個答案`;
  $('pick-confirm').disabled = q + a === 0;
}

function confirmPick() {
  const source = pickSource();
  if (!source) return;
  const indexes = (list) => pickBoxes(list, { visibleOnly: false })
    .filter((b) => b.checked)
    .map((b) => Number(b.dataset.index));
  const questions = indexes('pick-q-list').map((i) => source.questions[i]);
  const answers = indexes('pick-a-list').map((i) => source.answers[i]);

  change(`從「${packDisplayName(source)}」匯入項目`);
  const result = addItemsToPack(state.pack, { questions, answers });
  $('dlg-pick').close();
  renderQuestions();
  renderAnswers();
  refresh();
  const skipped = result.skippedQuestions + result.skippedAnswers;
  toast(`已匯入 ${result.questions} 個題目、${result.answers} 個答案${skipped ? `（略過 ${skipped} 個重複項目）` : ''}`,
    undoAction(currentHistoryId()));
}

/* ------------------------------------------------------------------ */
/* 遊戲設定檔                                                          */
/* ------------------------------------------------------------------ */

/** 指定卡包對應到的設定檔欄位編號（從 1 開始） */
function slotNumbersOf(entryId) {
  if (!state.settings) return [];
  return state.settings.slots.flatMap((slot, i) => (slot.entryId === entryId ? [i + 1] : []));
}

function saveSettingsState() {
  if (!storage.available) return;
  try {
    if (!state.settings) {
      storage.removeItem(STORAGE_SETTINGS);
      return;
    }
    const { doc, fileName, filePath, mtimeMs, slots } = state.settings;
    storage.setItem(STORAGE_SETTINGS, JSON.stringify({ version: 1, text: doc.text, fileName, filePath, mtimeMs, slots }));
  } catch (err) {
    saveError = `無法儲存設定檔：${err.message}`;
    setSaveStatus('error');
  }
}

function loadSettingsState() {
  const raw = storage.getItem(STORAGE_SETTINGS);
  if (!raw) return null;
  try {
    const saved = JSON.parse(raw);
    const doc = parseSettings(saved.text);
    const slots = doc.pages.map((_, i) => {
      const s = saved.slots?.[i];
      return { entryId: typeof s?.entryId === 'string' ? s.entryId : null, enabled: Boolean(s?.enabled) };
    });
    const filePath = typeof saved.filePath === 'string' ? saved.filePath : null;
    const mtimeMs = filePath && typeof saved.mtimeMs === 'number' ? saved.mtimeMs : null;
    return { doc, fileName: saved.fileName || 'settings.json', filePath, mtimeMs, slots };
  } catch {
    return null;
  }
}

function openSettings() {
  showError($('settings-load-error'), null);
  $('settings-text').value = '';
  renderSettings();
  if (state.settings) {
    const style = state.settings.doc.inputStyle === InputStyle.ESCAPED ? OutputStyle.ESCAPED : OutputStyle.RAW;
    for (const radio of document.querySelectorAll('input[name="settings-style"]')) radio.checked = radio.value === style;
  }
  if (!$('dlg-settings').open) $('dlg-settings').showModal();
}

/** 讀取設定檔文字，將其中的卡包加入卡包庫 */
function loadSettingsText(text, fileName, { open = true, errorNode = null, filePath = null, mtimeMs = null, confirmMessage = null } = {}) {
  let doc;
  try {
    doc = parseSettings(text);
  } catch (err) {
    const message = err instanceof CardPackError ? err.message : `無法開啟設定檔：${err.message}`;
    if (errorNode) return showError(errorNode, message), false;
    if (!$('dlg-settings').open) openSettings();
    showError($('settings-load-error'), message);
    return false;
  }
  if (state.settings && !confirm(confirmMessage ?? '已經有開啟中的設定檔，要改為開啟新的設定檔嗎？\n（卡包列表中的卡包會保留）')) return false;

  change(`開啟設定檔「${fileName}」`);
  dropPristinePlaceholder();
  const { slots, added, reused } = linkSettingsToLibrary(state.library, doc, { fileName });
  if (!getActiveEntry(state.library) || !getEntry(state.library, state.library.activeId)) {
    state.library.activeId = slots.find((x) => x.entryId)?.entryId ?? null;
  }
  state.settings = { doc, fileName, filePath, mtimeMs: filePath ? mtimeMs : null, slots };
  saveSettingsState();
  resetFilters();
  renderAll();
  saveNow();
  const filled = doc.pages.filter((p) => !isEmptyPage(p)).length;
  const lines = [
    `已開啟設定檔「${fileName}」：共 ${doc.pages.length} 個文字卡包欄位，其中 ${filled} 個有內容。` +
    (added ? `新增 ${added} 個卡包到列表` : '') +
    (added && reused ? '，' : '') +
    (reused ? `${reused} 個與列表中現有的卡包相同，直接沿用` : '') + '。',
  ];
  if (doc.imageContentCount) {
    lines.push(`設定檔中有 ${doc.imageContentCount} 個圖片卡包，目前無法編輯，下載設定檔時會原樣保留。`);
  }
  notice(lines);
  if (open) openSettings();
  return true;
}

function unloadSettings() {
  if (!confirm('確定要關閉設定檔嗎？卡包列表中的卡包會保留，但欄位對應會被清除。')) return;
  state.settings = null;
  saveSettingsState();
  renderAll();
  renderSettings();
}

function slotIssues(slot, index, resolved) {
  const msgs = [];
  if (resolved.missing.includes(index)) {
    msgs.push({ level: 'warning', text: '對應的卡包已從列表刪除，將保留設定檔原本的內容。' });
  }
  if (resolved.emptyEnabled.includes(index)) {
    msgs.push({ level: 'warning', text: '欄位是空的，即使勾選啟用也不會寫入啟用清單。' });
  }
  const entry = slot.entryId ? getEntry(state.library, slot.entryId) : null;
  if (entry) {
    const errors = validatePack(entry.pack).filter((x) => x.severity === Severity.ERROR).length;
    if (errors) msgs.push({ level: 'error', text: `卡包有 ${errors} 個錯誤，遊戲可能無法使用。` });
    const others = slotNumbersOf(entry.id).filter((n) => n !== index + 1);
    if (others.length) msgs.push({ level: 'warning', text: `與欄位 ${others.join('、')} 使用同一個卡包。` });
  }
  return msgs;
}

function renderSettings() {
  const loaded = Boolean(state.settings);
  $('settings-empty').hidden = loaded;
  $('settings-loaded').hidden = !loaded;
  if (!loaded) return renderDesktopSettings();

  const { doc, fileName, filePath, slots } = state.settings;
  const resolved = resolveSlots(state.library, doc, slots);
  $('settings-source').hidden = !(desktop && filePath);
  $('settings-source-path').textContent = filePath ?? '';
  if (desktop) {
    // 桌面版以「儲存」取代下載；沒有來源路徑時（例如貼上或拖放開啟）只能另存新檔
    $('settings-download').hidden = true;
    $('settings-replace-hint').hidden = true;
    $('settings-save-hint').hidden = false;
    $('settings-save').hidden = !filePath;
    $('settings-save-as').hidden = false;
    $('settings-save-as').classList.toggle('primary', !filePath);
  }
  $('settings-info').textContent =
    `設定檔「${fileName}」：${doc.pages.length} 個文字卡包欄位。為每個欄位選擇要放入的卡包，勾選「啟用」的欄位會在遊戲中使用。` +
    (doc.imagePageCount ? `圖片卡包（${doc.imagePageCount} 個欄位）目前無法編輯，會原樣保留。` : '');

  $('slot-list').replaceChildren(...slots.map((slot, i) => {
    const select = el('select', { 'aria-label': `欄位 ${i + 1} 的卡包`, dataset: { slot: i } });
    select.append(el('option', { value: '', textContent: '（空欄位）' }));
    if (resolved.missing.includes(i)) {
      const label = doc.pages[i].label || '未命名';
      select.append(el('option', { value: '__missing__', textContent: `（已刪除，保留原本內容：${label}）` }));
    }
    for (const entry of state.library.entries) {
      select.append(el('option', {
        value: entry.id,
        textContent: `${packDisplayName(entry.pack)}（${entry.pack.questions.length} 題・${entry.pack.answers.length} 答）`,
      }));
    }
    select.value = resolved.missing.includes(i) ? '__missing__' : (slot.entryId ?? '');

    const enabled = el('input', { type: 'checkbox', checked: slot.enabled, dataset: { slotEnable: i } });
    const edit = el('button', {
      type: 'button',
      textContent: '編輯',
      disabled: !slot.entryId || resolved.missing.includes(i),
      dataset: { slotEdit: i },
    });
    const issues = slotIssues(slot, i, resolved);
    const level = issues.some((x) => x.level === 'error') ? 'error' : 'warning';
    return el('li', { class: 'slot' },
      el('span', { class: 'slot-no', textContent: `欄位 ${i + 1}` }),
      select,
      el('label', { class: 'inline-check' }, enabled, '啟用'),
      edit,
      el('p', { class: `msg ${level}`, hidden: issues.length === 0, textContent: issues.map((x) => x.text).join(' ') }),
    );
  }));

  const warn = $('settings-warn');
  const enabledCount = resolved.selected.length + (doc.community?.all.length ?? 0);
  warn.hidden = enabledCount > 0;
  warn.textContent = enabledCount ? '' : '目前沒有任何啟用的文字卡包欄位。';
  renderCommunitySummary(doc);
}

/** 設定檔中啟用的工作坊卡包（目前只顯示，不能在這裡切換） */
function renderCommunitySummary(doc) {
  const ids = doc.community?.all ?? [];
  $('settings-community').hidden = !ids.length && !desktop;
  $('settings-community-open').hidden = !desktop;
  if (!ids.length) {
    $('settings-community-text').textContent = '這個設定檔沒有啟用任何 Steam 工作坊卡包。';
    return;
  }
  const names = ids.map((id) => {
    const item = workshop?.items.find((x) => x.fileId === id);
    return item?.info.title ? `「${item.info.title}」` : `ID ${id}`;
  });
  $('settings-community-text').textContent =
    `已啟用 ${ids.length} 個 Steam 工作坊卡包：${names.join('、')}。工作坊卡包只能讀取，儲存或下載設定檔時啟用狀態會原樣保留。`;
}

function onSlotChange(e) {
  const t = e.target;
  if (!state.settings) return;
  if (t.dataset.slot !== undefined) {
    if (t.value === '__missing__') return;
    const slot = state.settings.slots[Number(t.dataset.slot)];
    slot.entryId = t.value || null;
    if (slot.entryId && !slot.enabled) slot.enabled = true;
  } else if (t.dataset.slotEnable !== undefined) {
    state.settings.slots[Number(t.dataset.slotEnable)].enabled = t.checked;
  } else {
    return;
  }
  saveSettingsState();
  renderSettings();
  renderPackList();
}

function onSlotEdit(e) {
  const btn = e.target.closest('[data-slot-edit]');
  if (!btn || !state.settings) return;
  const slot = state.settings.slots[Number(btn.dataset.slotEdit)];
  if (!slot.entryId || !getEntry(state.library, slot.entryId)) return;
  $('dlg-settings').close();
  if (slot.entryId !== state.entry.id) switchPack(slot.entryId);
}

function settingsOutput() {
  const { doc, slots } = state.settings;
  const { pages, selected } = resolveSlots(state.library, doc, slots);
  const style = document.querySelector('input[name="settings-style"]:checked')?.value;
  return buildSettings(doc, { pages, selected, style });
}

function settingsHasErrors() {
  const { slots } = state.settings;
  return slots.some((slot) => {
    const entry = slot.entryId ? getEntry(state.library, slot.entryId) : null;
    return entry && validatePack(entry.pack).some((x) => x.severity === Severity.ERROR);
  });
}

function confirmSettingsErrors() {
  return !settingsHasErrors() ||
    confirm('有卡包含有錯誤，遊戲可能無法正確讀取設定檔。仍要繼續嗎？');
}

function downloadSettings() {
  if (!state.settings || !confirmSettingsErrors()) return;
  let text;
  try {
    text = settingsOutput();
  } catch (err) {
    toast(`無法產生設定檔：${err.message}`);
    return;
  }
  const blob = new Blob([text], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = el('a', { href: url, download: state.settings.fileName || 'settings.json' });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast('已下載設定檔，請關閉遊戲後再替換原本的設定檔（遊戲執行中會覆蓋設定檔，且要重開遊戲才會讀取新檔）');
}

async function copySettings() {
  if (!state.settings || !confirmSettingsErrors()) return;
  try {
    await navigator.clipboard.writeText(settingsOutput());
    toast('已複製設定檔內容');
  } catch {
    toast('無法複製到剪貼簿，請改用「下載設定檔」');
  }
}

async function loadSettingsFile(file) {
  if (!file) return;
  try {
    loadSettingsText(await file.text(), file.name);
  } catch (err) {
    showError($('settings-load-error'), `無法讀取檔案：${err.message}`);
  }
}

/* ------------------------------------------------------------------ */
/* 匯出多個卡包                                                        */
/* ------------------------------------------------------------------ */

function packErrorCount(pack) {
  return validatePack(pack).filter((x) => x.severity === Severity.ERROR).length;
}

function multiBoxes() {
  return [...$('multi-list').querySelectorAll('input[type="checkbox"]')];
}

function multiEntries() {
  return multiBoxes().filter((b) => b.checked).map((b) => getEntry(state.library, b.value)).filter(Boolean);
}

function multiMode() {
  return document.querySelector('input[name="multi-mode"]:checked')?.value ?? 'merge';
}

function multiStyle() {
  return document.querySelector('input[name="multi-style"]:checked')?.value ?? OutputStyle.ESCAPED;
}

/** 依匯出方式設定預設的輸出格式：合併沿用偏好，設定檔沿用原檔格式 */
function setMultiDefaultStyle() {
  let style = getPreferredStyle();
  if (multiMode() === 'settings' && state.settings) {
    style = state.settings.doc.inputStyle === InputStyle.ESCAPED ? OutputStyle.ESCAPED : OutputStyle.RAW;
  }
  for (const radio of document.querySelectorAll('input[name="multi-style"]')) radio.checked = radio.value === style;
}

function renderMultiList(checkedIds = null) {
  $('multi-list').replaceChildren(...state.library.entries.map((entry) => {
    const errors = packErrorCount(entry.pack);
    const checked = checkedIds ? checkedIds.has(entry.id) : packHasContent(entry.pack);
    return el('li', {},
      el('label', {},
        el('input', { type: 'checkbox', value: entry.id, checked }),
        el('span', { textContent: packDisplayName(entry.pack) }),
        el('span', { class: 'sub' },
          `${entry.pack.questions.length} 題・${entry.pack.answers.length} 答`,
          ...(errors ? [' ・', el('span', { class: 'err', textContent: `${errors} 個錯誤` })] : []),
        ),
      ),
    );
  }));
}

function openMultiExport() {
  renderMultiList();
  $('multi-label').value = '';
  setMultiDefaultStyle();
  updateMulti();
  $('dlg-multi').showModal();
}

/** 合併匯出的結果 */
function multiMergeResult(entries) {
  const { pack, stats } = mergePacks(entries.map((e) => e.pack));
  const placeholder = pack.label || '合併的卡包';
  pack.label = $('multi-label').value.trim() || placeholder;
  return { pack, stats, placeholder };
}

/** 放入設定檔的結果 */
function multiAssignResult(entries) {
  const mode = document.querySelector('input[name="multi-assign"]:checked')?.value ?? AssignMode.REPLACE;
  return assignPacksToSlots(state.settings.slots, entries.map((e) => e.id), {
    mode,
    enable: $('multi-enable').checked,
  });
}

function slotLabel(slot, index) {
  if (!slot.entryId) return null;
  const entry = getEntry(state.library, slot.entryId);
  if (entry) return packDisplayName(entry.pack);
  return `（已刪除，保留原本內容：${state.settings.doc.pages[index]?.label || '未命名'}）`;
}

function updateMulti() {
  const boxes = multiBoxes();
  const entries = multiEntries();
  const all = $('multi-all');
  all.checked = entries.length > 0 && entries.length === boxes.length;
  all.indeterminate = entries.length > 0 && entries.length < boxes.length;
  $('multi-count').textContent = `（已選 ${entries.length} / ${boxes.length}）`;

  const mode = multiMode();
  $('multi-merge').hidden = mode !== 'merge';
  $('multi-settings').hidden = mode !== 'settings';
  showError($('multi-error'), null);

  let ready = entries.length > 0;
  let warning = null;
  const errorPacks = entries.filter((e) => packErrorCount(e.pack) > 0).length;
  if (errorPacks) warning = `有 ${errorPacks} 個勾選的卡包含有錯誤，遊戲可能無法使用。`;

  if (mode === 'merge') {
    $('multi-style-group').hidden = false;
    if (!entries.length) {
      $('multi-merge-preview').textContent = '請至少勾選一個卡包。';
      $('multi-text').value = '';
      $('multi-label').placeholder = '';
    } else {
      const { pack, stats, placeholder } = multiMergeResult(entries);
      $('multi-label').placeholder = placeholder;
      const dup = stats.duplicateQuestions + stats.duplicateAnswers;
      $('multi-merge-preview').textContent =
        `${entries.length} 個卡包 → ${stats.questions} 個題目、${stats.answers} 個答案` +
        (dup ? `（剔除 ${stats.duplicateQuestions} 個重複題目、${stats.duplicateAnswers} 個重複答案）` : '（沒有重複項目）');
      $('multi-text').value = serializePack(pack, { style: multiStyle() });
      if (packErrorCount(pack)) warning = '合併後的卡包含有錯誤，遊戲可能無法匯入。';
    }
  } else {
    const loaded = Boolean(state.settings);
    $('multi-settings-none').hidden = loaded;
    $('multi-settings-loaded').hidden = !loaded;
    $('multi-style-group').hidden = !loaded;
    if (!loaded) {
      ready = false;
    } else {
      const { doc, fileName, slots } = state.settings;
      const r = multiAssignResult(entries);
      $('multi-settings-info').textContent =
        `設定檔「${fileName}」共有 ${doc.pages.length} 個文字卡包欄位。下載或複製時，欄位對應會一併更新到「遊戲設定檔」。` +
        (r.skipped.length ? `已有 ${r.skipped.length} 個勾選的卡包在欄位中，不會重複放入。` : '');
      $('multi-slot-preview').replaceChildren(...r.slots.map((slot, i) => {
        const before = slots[i] ?? { entryId: null, enabled: false };
        const changed = before.entryId !== slot.entryId || before.enabled !== slot.enabled;
        const name = slotLabel(slot, i);
        return el('li', {},
          el('span', { class: 'slot-no', textContent: `欄位 ${i + 1}` }),
          el('span', { class: name ? (changed ? 'changed' : '') : 'empty', textContent: name ?? '（空欄位）' }),
          el('span', { class: 'state', textContent: (slot.enabled && name ? '啟用' : '未啟用') + (changed ? '・變更' : '') }),
        );
      }));
      if (r.overflow.length) {
        ready = false;
        const free = mode === AssignMode.REPLACE ? doc.pages.length : r.placed.length;
        showError($('multi-error'),
          `欄位不足：還有 ${r.overflow.length} 個卡包放不下（可用欄位 ${free} 個）。請減少勾選的卡包` +
          (mode === AssignMode.FILL ? '、改用「依序放入欄位 1 起」' : '') + '，或改用「合併成一個卡包」。');
        warning = null;
      }
    }
  }
  if (warning) showError($('multi-error'), warning);
  $('multi-copy').disabled = !ready;
  $('multi-download').disabled = !ready;
  $('multi-download').textContent = desktop && mode === 'settings'
    ? (state.settings?.filePath ? '儲存設定檔' : '另存設定檔…')
    : '下載檔案';
}

/** 產生匯出內容；放入設定檔時會套用新的欄位對應 */
function multiOutput() {
  const entries = multiEntries();
  if (!entries.length) return null;
  if (multiMode() === 'merge') {
    const { pack } = multiMergeResult(entries);
    return { text: serializePack(pack, { style: multiStyle() }), fileName: `${safeFilename(pack.label)}.json`, kind: 'pack' };
  }
  if (!state.settings) return null;
  const r = multiAssignResult(entries);
  if (r.overflow.length) return null;
  if (entries.some((e) => packErrorCount(e.pack) > 0) &&
      !confirm('有卡包含有錯誤，遊戲可能無法正確讀取設定檔。仍要繼續嗎？')) return null;
  const { pages, selected } = resolveSlots(state.library, state.settings.doc, r.slots);
  const text = buildSettings(state.settings.doc, { pages, selected, style: multiStyle() });
  state.settings.slots = r.slots;
  saveSettingsState();
  renderPackList();
  updateMulti();
  return { text, fileName: state.settings.fileName || 'settings.json', kind: 'settings' };
}

function downloadText(text, fileName) {
  const blob = new Blob([text], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = el('a', { href: url, download: fileName });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function multiRun(action) {
  let out;
  try {
    out = multiOutput();
  } catch (err) {
    showError($('multi-error'), `無法匯出：${err.message}`);
    return null;
  }
  if (out && multiMode() === 'merge') storage.trySet(STORAGE_STYLE, multiStyle());
  return out && action(out);
}

function downloadMulti() {
  multiRun((out) => {
    if (desktop && out.kind === 'settings') {
      desktopSave(out.text, { saveAs: !state.settings?.filePath }).then((ok) => ok && $('dlg-multi').close());
      return;
    }
    downloadText(out.text, out.fileName);
    toast(out.kind === 'settings'
      ? '已下載設定檔，請關閉遊戲後再替換原本的設定檔（遊戲執行中會覆蓋設定檔，且要重開遊戲才會讀取新檔）'
      : `已下載「${out.fileName}」`);
  });
}

function copyMulti() {
  multiRun(async (out) => {
    try {
      await navigator.clipboard.writeText(out.text);
      toast(out.kind === 'settings' ? '已複製設定檔內容' : '已複製到剪貼簿，可以到遊戲中匯入了');
    } catch {
      toast('無法複製到剪貼簿，請改用「下載檔案」');
    }
  });
}

async function loadMultiSettingsFile(file) {
  if (!file) return;
  try {
    const ok = loadSettingsText(await file.text(), file.name, { open: false, errorNode: $('multi-error') });
    if (ok) {
      setMultiDefaultStyle();
      // 設定檔中的卡包剛加入列表，重新繪製勾選清單並保留原本的勾選
      const checked = new Set(multiEntries().map((e) => e.id));
      renderMultiList(checked);
      updateMulti();
    }
  } catch (err) {
    showError($('multi-error'), `無法讀取檔案：${err.message}`);
  }
}

/* ------------------------------------------------------------------ */
/* 桌面版：經使用者同意後從電腦中讀取設定檔                            */
/* ------------------------------------------------------------------ */

/** 桌面版（Electron）由 preload 提供；網頁版為 undefined */
const desktop = window.desktop ?? null;
let desktopConsent = false;

function formatTime(ms) {
  return new Date(ms).toLocaleString('zh-TW', { hour12: false });
}

async function renderDesktopSettings() {
  if (!desktop) return;
  $('desktop-settings').hidden = false;
  try {
    desktopConsent = (await desktop.info()).consent;
  } catch { /* 忽略 */ }
  $('desktop-revoke').hidden = !desktopConsent;
}

async function desktopLoad(read, { confirmMessage } = {}) {
  // 已開啟設定檔時（重新讀取、開啟其他設定檔），錯誤改用提示訊息顯示
  const errorNode = state.settings ? null : $('desktop-error');
  const fail = (message) => (errorNode ? showError(errorNode, message) : toast(message), false);
  if (errorNode) showError(errorNode, null);
  let file;
  try {
    file = await read();
  } catch (err) {
    return fail(`無法讀取設定檔：${cleanIpcError(err)}`);
  }
  if (!file) return false;
  $('desktop-found').hidden = true;
  return loadSettingsText(file.text, file.name, { filePath: file.path, mtimeMs: file.mtimeMs, errorNode, confirmMessage });
}

/** Electron 會在錯誤訊息前加上 "Error invoking remote method …: Error: " */
function cleanIpcError(err) {
  return String(err?.message ?? err).replace(/^Error invoking remote method '[^']*': (?:Error: )?/, '');
}

async function desktopFind() {
  const errorNode = $('desktop-error');
  const list = $('desktop-found');
  showError(errorNode, null);
  list.hidden = true;
  let result;
  try {
    result = await desktop.findSettings();
  } catch (err) {
    showError(errorNode, `搜尋設定檔時發生錯誤：${cleanIpcError(err)}`);
    return;
  }
  renderDesktopSettings();
  if (!result.consent) {
    showError(errorNode, '你沒有允許讀取，因此沒有讀取任何檔案。也可以按「自行選擇檔案…」或使用下方的開啟／貼上方式。');
    return;
  }
  const { files } = result;
  if (!files.length) {
    showError(errorNode, '找不到遊戲的設定檔。請確認遊戲至少啟動過一次，或按「自行選擇檔案…」手動指定。');
    return;
  }
  if (files.length === 1) {
    await desktopLoad(() => desktop.readSettings(files[0].path));
    return;
  }
  list.replaceChildren(
    el('li', { class: 'hint' }, `找到 ${files.length} 個設定檔（由新到舊），請選擇要讀取哪一個：`),
    ...files.map((f) => {
      const btn = el('button', { type: 'button', textContent: '讀取' });
      btn.addEventListener('click', () => desktopLoad(() => desktop.readSettings(f.path)));
      return el('li', {},
        el('span', { class: 'found-text' },
          el('strong', {}, f.label), `・修改於 ${formatTime(f.mtimeMs)}`, el('br'), el('code', {}, f.path)),
        btn);
    }),
  );
  list.hidden = false;
}

async function desktopReload() {
  const { filePath } = state.settings ?? {};
  if (!filePath) return;
  // 主程序只允許讀取本次執行中搜尋到或選擇的檔案；重新啟動後需要重新搜尋（會依設定詢問同意），
  // 找不到時再請使用者自行選擇
  const ok = await desktopLoad(async () => {
    try {
      return await desktop.readSettings(filePath);
    } catch { /* 尚未取得讀取許可 */ }
    const found = await desktop.findSettings();
    if (found.files.some((f) => f.path === filePath)) return desktop.readSettings(filePath);
    if (found.consent) toast('原本的位置找不到設定檔，請自行選擇檔案');
    return desktop.chooseSettings(filePath);
  }, { confirmMessage: '要重新讀取設定檔嗎？\n欄位對應會改為檔案目前的內容（卡包列表中的卡包會保留）。' });
  if (ok) toast('已重新讀取設定檔');
}

/* ------------------------------------------------------------------ */
/* 桌面版：Steam 工作坊卡包（只讀）                                    */
/* ------------------------------------------------------------------ */

/** 讀取到的工作坊卡包：{ consent, dirs: [{ label, path }], items: [{ fileId, dir, mtimeMs, data, error, info }] } */
let workshop = null;

function setWorkshop(result) {
  workshop = {
    consent: Boolean(result.consent),
    dirs: result.dirs ?? [],
    items: (result.items ?? [])
      .map((item) => ({ ...item, info: workshopInfo(item.data, item.fileId) }))
      .sort((a, b) => (a.info.title || a.fileId).localeCompare(b.info.title || b.fileId, 'zh-Hant')),
  };
}

async function workshopLoad(request) {
  const errorNode = $('workshop-error');
  showError(errorNode, null);
  $('workshop-status').textContent = '搜尋中…';
  for (const id of ['workshop-refresh', 'workshop-choose']) $(id).disabled = true;
  try {
    const result = await request();
    if (result) setWorkshop(result);
  } catch (err) {
    showError(errorNode, `讀取工作坊卡包時發生錯誤：${cleanIpcError(err)}`);
  } finally {
    for (const id of ['workshop-refresh', 'workshop-choose']) $(id).disabled = false;
  }
  renderDesktopSettings();
  renderWorkshop();
  if ($('dlg-settings').open && state.settings) renderSettings();
}

function openWorkshop() {
  if ($('dlg-settings').open) $('dlg-settings').close();
  renderWorkshop();
  if (!$('dlg-workshop').open) $('dlg-workshop').showModal();
  if (!workshop) workshopLoad(() => desktop.findWorkshop());
}

/** 我的卡包中從這個工作坊卡包複製來的卡包（依來源記錄），或內容相同（名稱、題目、答案皆相同）的卡包 */
function findWorkshopCopy(item, pack) {
  const byOrigin = state.library.entries.find((e) => e.origin?.type === OriginType.WORKSHOP && e.origin.ref === item.fileId);
  if (byOrigin) return byOrigin;
  const key = pageContentKey(packToPage(pack));
  return state.library.entries.find((e) => pageContentKey(packToPage(e.pack)) === key) ?? null;
}

function workshopStatusText() {
  const { items, dirs, consent } = workshop;
  if (!dirs.length) {
    return consent
      ? '找不到 Steam 工作坊資料夾。請確認已在 Steam 訂閱卡包並啟動過遊戲，或按「自行選擇資料夾…」手動指定（位於 Steam 遊戲庫的 steamapps/workshop/content/2976890）。'
      : '你沒有允許讀取，因此沒有搜尋任何資料夾。也可以按「自行選擇資料夾…」手動指定工作坊資料夾。';
  }
  if (!items.length) return '找到工作坊資料夾，但其中沒有卡包。';
  let text = `共 ${items.length} 個工作坊卡包。`;
  if (state.settings) {
    const enabled = items.filter((x) => communityStatus(state.settings.doc, x.fileId)?.enabled).length;
    text += `其中 ${enabled} 個在目前開啟的設定檔「${state.settings.fileName}」中啟用。`;
    const missing = state.settings.doc.community.all.filter((id) => !items.some((x) => x.fileId === id));
    if (missing.length) text += `設定檔中另有 ${missing.length} 個啟用的卡包沒有在電腦中找到（ID ${missing.join('、')}），可能已取消訂閱或尚未下載。`;
  } else {
    text += '開啟遊戲設定檔後可以看到哪些卡包已在遊戲中啟用。';
  }
  return text;
}

function workshopItemNode(item) {
  const { info } = item;
  const title = el('p', { class: 'workshop-title' }, info.title || '（未命名）');
  const status = state.settings ? communityStatus(state.settings.doc, item.fileId) : null;
  if (status) {
    title.append(el('span', { class: `tag${status.enabled ? ' on' : ''}`, textContent: status.enabled ? '已啟用' : '未啟用' }));
  }

  let converted = null;
  let convertError = item.error ?? null;
  if (!convertError) {
    try {
      converted = workshopToPack(item.data);
    } catch (err) {
      convertError = err.message;
    }
  }

  const parts = [`${info.questions} 題・${info.answers} 答`];
  if (info.imageQuestions || info.imageAnswers) parts.push(`圖片 ${info.imageQuestions} 題・${info.imageAnswers} 答（無法編輯）`);
  if (item.fileId) parts.push(`ID ${item.fileId}`);
  if (item.mtimeMs) parts.push(`更新於 ${formatTime(item.mtimeMs)}`);
  const meta = el('p', { class: 'workshop-meta' }, parts.join('・'));
  if (info.tags.length) meta.append(el('br'), `標籤：${info.tags.join('、')}`);
  if (convertError) meta.append(el('br'), el('span', { class: 'err', textContent: `無法讀取：${convertError}` }));

  const copy = converted ? findWorkshopCopy(item, converted.pack) : null;
  const actions = el('div', { class: 'workshop-actions' },
    el('button', {
      type: 'button',
      class: copy ? '' : 'primary',
      textContent: copy ? '開啟已複製的卡包' : '複製到我的卡包',
      disabled: !converted,
      dataset: { workshopCopy: item.fileId },
    }),
    el('button', { type: 'button', textContent: '在資料夾中顯示', disabled: !item.fileId, dataset: { workshopReveal: item.fileId } }),
  );

  const li = el('li', { class: 'workshop-item' }, title, meta, actions);
  if (info.description) li.append(el('details', {}, el('summary', {}, '說明'), el('p', { textContent: info.description })));
  return li;
}

function renderWorkshop() {
  const list = $('workshop-list');
  if (!workshop) {
    list.replaceChildren();
    $('workshop-dirs').hidden = true;
    $('workshop-status').textContent = '';
    return;
  }
  $('workshop-status').textContent = workshopStatusText();
  list.replaceChildren(...workshop.items.map(workshopItemNode));
  $('workshop-dirs').hidden = !workshop.dirs.length;
  $('workshop-dir-list').replaceChildren(...workshop.dirs.map((d) =>
    el('li', {}, `${d.label}：`, el('code', {}, d.path))));
}

function onWorkshopClick(e) {
  const copyBtn = e.target.closest('[data-workshop-copy]');
  const revealBtn = e.target.closest('[data-workshop-reveal]');
  if (revealBtn) {
    desktop.revealWorkshop(revealBtn.dataset.workshopReveal);
    return;
  }
  if (!copyBtn || !workshop) return;
  const item = workshop.items.find((x) => x.fileId === copyBtn.dataset.workshopCopy);
  if (!item) return;
  let result;
  try {
    result = workshopToPack(item.data);
  } catch (err) {
    toast(`無法複製：${err.message}`);
    return;
  }
  const existing = findWorkshopCopy(item, result.pack);
  if (existing) {
    $('dlg-workshop').close();
    switchPack(existing.id);
    return;
  }
  openWorkshopCopy(item, result);
}

/** Steam 工作坊頁面網址（fileId 只接受數字，避免組出其他網址） */
function workshopPageUrl(fileId) {
  return /^\d+$/.test(fileId ?? '') ? `https://steamcommunity.com/sharedfiles/filedetails/?id=${fileId}` : null;
}

/** 等待確認的工作坊卡包複製 */
let pendingWorkshopCopy = null;

function openWorkshopCopy(item, result) {
  pendingWorkshopCopy = { item, result };
  const { pack } = result;
  $('workshop-copy-summary').textContent =
    `將工作坊卡包「${item.info.title || '未命名'}」（${pack.questions.length} 個題目、${pack.answers.length} 個答案）複製到我的卡包。`;
  const link = $('workshop-copy-link');
  const url = workshopPageUrl(item.fileId);
  link.parentElement.hidden = !url;
  link.href = url ?? '#';
  $('dlg-workshop-copy').showModal();
}

function confirmWorkshopCopy() {
  const pending = pendingWorkshopCopy;
  pendingWorkshopCopy = null;
  $('dlg-workshop-copy').close();
  if (!pending) return;
  const { item, result } = pending;
  $('dlg-workshop').close();
  change(`複製工作坊卡包「${item.info.title || '未命名'}」`);
  dropPristinePlaceholder();
  const detail = `「${item.info.title || '未命名'}」` + (item.fileId ? `（ID ${item.fileId}）` : '');
  addPack(state.library, result.pack, { origin: createOrigin(OriginType.WORKSHOP, detail, { ref: item.fileId }) });
  resetFilters();
  renderAll();
  saveNow();
  const lines = [`已將工作坊卡包「${packDisplayName(result.pack)}」複製到我的卡包：${result.pack.questions.length} 個題目、${result.pack.answers.length} 個答案。修改這份副本不會影響工作坊中的原卡包。`];
  if (result.pack.imageAnswers.length || result.pack.imageQuestions.length) {
    lines.push('此卡包含有圖片內容，目前無法編輯，匯出時會原樣保留。');
  }
  notice(lines);
}

/**
 * 桌面版：把設定檔內容寫回原檔案（saveAs 為 true 或沒有來源路徑時另存新檔）。
 * 主程序會以系統對話框確認、偵測檔案是否被遊戲改過，並在覆寫前備份原檔。
 * @returns {Promise<boolean>} 是否已儲存
 */
async function desktopSave(text, { saveAs = false } = {}) {
  if (!desktop || !state.settings) return false;
  const { filePath, fileName, mtimeMs } = state.settings;
  let result;
  try {
    result = saveAs || !filePath
      ? await desktop.saveSettingsAs(text, filePath ?? fileName)
      : await desktop.saveSettings(filePath, text, mtimeMs);
  } catch (err) {
    toast(`無法儲存設定檔：${cleanIpcError(err)}`);
    return false;
  }
  if (!result?.saved) return false;
  // 儲存後以寫入的內容作為新的基準，之後的輸出與「重新讀取」都以這個檔案為準
  try {
    state.settings.doc = parseSettings(text);
  } catch { /* 內容由 buildSettings 產生，主程序也驗證過，理論上不會失敗 */ }
  Object.assign(state.settings, { filePath: result.path, fileName: result.name, mtimeMs: result.mtimeMs });
  saveSettingsState();
  if ($('dlg-settings').open) renderSettings();
  const message = `已儲存到「${result.name}」` + (result.backupPath ? '，原本的檔案已備份' : '') +
    '。遊戲要重新啟動才會讀取新的設定檔';
  toast(message, result.backupPath
    ? { label: '顯示備份', run: () => desktop.revealSettings(result.backupPath) }
    : undefined);
  return true;
}

function saveSettingsToDisk(saveAs) {
  if (!state.settings || !confirmSettingsErrors()) return;
  let text;
  try {
    text = settingsOutput();
  } catch (err) {
    toast(`無法產生設定檔：${err.message}`);
    return;
  }
  desktopSave(text, { saveAs });
}

/** 網頁版在電腦上開啟時判斷為桌面用戶（排除手機、平板，包含回報為 Mac 的 iPad） */
function isDesktopBrowser() {
  const uaData = navigator.userAgentData;
  if (uaData?.platform) return !uaData.mobile && ['Windows', 'macOS', 'Linux'].includes(uaData.platform);
  const ua = navigator.userAgent;
  if (/Android|iPhone|iPad|iPod|Mobile|Tablet|CrOS/i.test(ua)) return false;
  if (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1) return false;
  return /Windows|Macintosh|Linux/.test(ua);
}

/** 網頁版：提示電腦使用者有桌面版 */
function initDesktopHint() {
  if (desktop || storage.getItem(STORAGE_DESKTOP_HINT) || !isDesktopBrowser()) return;
  $('desktop-hint').hidden = false;
  $('desktop-hint-close').addEventListener('click', () => {
    $('desktop-hint').hidden = true;
    storage.trySet(STORAGE_DESKTOP_HINT, '1');
  });
}

/* ------------------------------------------------------------------ */
/* 桌面版：檢查更新                                                    */
/* ------------------------------------------------------------------ */

/** 預設啟動時自動檢查，使用者可以在「檢查更新」對話框中關閉 */
function updateAutoCheck() {
  return storage.getItem(STORAGE_UPDATE_AUTO) !== 'off';
}

function releaseLink(result, text = '下載新版本') {
  return el('a', { href: result.url, target: '_blank', rel: 'noopener', textContent: text });
}

function showUpdateNotice(result) {
  $('update-notice-text').replaceChildren(
    `有新版本 ${result.latest} 可以下載（目前為 ${result.current}）。`, releaseLink(result));
  $('update-notice').hidden = false;
  $('update-notice').dataset.version = result.latest;
}

/** 啟動時檢查；有新版本且沒有被略過時顯示通知，失敗時不打擾使用者 */
async function autoCheckUpdate() {
  if (!updateAutoCheck()) return;
  let result;
  try {
    result = await desktop.checkUpdate();
  } catch {
    return;
  }
  if (result?.status === 'available' && storage.getItem(STORAGE_UPDATE_SKIP) !== result.latest) {
    showUpdateNotice(result);
  }
}

async function manualCheckUpdate() {
  const status = $('update-status');
  const btn = $('update-check');
  status.replaceChildren('正在檢查…');
  btn.disabled = true;
  let result;
  try {
    result = await desktop.checkUpdate();
  } catch (err) {
    result = { status: 'error', message: cleanIpcError(err) };
  } finally {
    btn.disabled = false;
  }
  const current = result.current ? `目前版本：${result.current}。` : '';
  switch (result.status) {
    case 'available':
      status.replaceChildren(`${current}有新版本 ${result.latest}！`, releaseLink(result));
      // 使用者主動檢查時，即使之前略過這個版本也再次顯示
      storage.removeItem(STORAGE_UPDATE_SKIP);
      showUpdateNotice(result);
      break;
    case 'latest':
      status.replaceChildren(`${current}已經是最新版本。`);
      break;
    case 'dev':
      status.replaceChildren(`${current}開發版本不檢查更新，正式版本請到「所有版本」下載。`);
      break;
    default:
      status.replaceChildren(`${current}無法檢查更新：${result.message ?? '未知的錯誤'}`);
  }
}

/** 每次啟動時提示正在使用開發版本（不是從 v* 標籤建置的版本） */
async function showDevNotice() {
  let build;
  try {
    build = (await desktop.info()).build;
  } catch {
    return;
  }
  if (!build?.dev) return;
  const commit = build.commit
    ? ['（commit ', el('a', { href: build.commitUrl, target: '_blank', rel: 'noopener', textContent: build.commit }), '）']
    : [];
  $('dev-notice-text').replaceChildren(
    '你正在使用開發版本', ...commit, '，可能不穩定。正式版本請到 ',
    el('a', { href: 'https://github.com/felix920506/disasterpr-editor/releases/latest', target: '_blank', rel: 'noopener', textContent: 'GitHub Releases' }),
    ' 下載。');
  $('dev-notice').hidden = false;
}

function initUpdate() {
  $('btn-update').hidden = false;
  $('btn-update').addEventListener('click', () => {
    $('update-auto').checked = updateAutoCheck();
    $('dlg-update').showModal();
    manualCheckUpdate();
  });
  $('update-check').addEventListener('click', manualCheckUpdate);
  $('update-auto').addEventListener('change', (e) => {
    if (e.target.checked) storage.removeItem(STORAGE_UPDATE_AUTO);
    else storage.trySet(STORAGE_UPDATE_AUTO, 'off');
  });
  $('dev-notice-close').addEventListener('click', () => { $('dev-notice').hidden = true; });
  showDevNotice();
  $('update-notice-close').addEventListener('click', () => { $('update-notice').hidden = true; });
  $('update-notice-skip').addEventListener('click', () => {
    storage.trySet(STORAGE_UPDATE_SKIP, $('update-notice').dataset.version ?? '');
    $('update-notice').hidden = true;
    toast('有更新的版本時會再通知你');
  });
  autoCheckUpdate();
}

function initDesktop() {
  initDesktopHint();
  if (!desktop) return;
  document.documentElement.dataset.desktop = 'true';
  initUpdate();
  $('desktop-find').addEventListener('click', desktopFind);
  $('desktop-choose').addEventListener('click', () => desktopLoad(() => desktop.chooseSettings()));
  $('desktop-revoke').addEventListener('click', async () => {
    await desktop.revokeConsent();
    workshop = null;
    toast('已取消記住的同意，下次搜尋時會再次詢問');
    renderDesktopSettings();
  });
  $('settings-reload').addEventListener('click', desktopReload);
  $('btn-workshop').hidden = false;
  $('btn-workshop').addEventListener('click', openWorkshop);
  $('settings-community-open').addEventListener('click', openWorkshop);
  $('workshop-list').addEventListener('click', onWorkshopClick);
  $('workshop-copy-confirm').addEventListener('click', confirmWorkshopCopy);
  $('dlg-workshop-copy').addEventListener('close', () => { pendingWorkshopCopy = null; });
  $('workshop-refresh').addEventListener('click', () => workshopLoad(() => desktop.findWorkshop()));
  $('workshop-choose').addEventListener('click', () => workshopLoad(() => desktop.chooseWorkshop()));
  $('settings-save').addEventListener('click', () => saveSettingsToDisk(false));
  $('settings-save-as').addEventListener('click', () => saveSettingsToDisk(true));
  $('settings-reveal').addEventListener('click', () => {
    if (state.settings?.filePath) desktop.revealSettings(state.settings.filePath);
  });
}

/* ------------------------------------------------------------------ */
/* 啟動                                                                */
/* ------------------------------------------------------------------ */

function init() {
  const messages = loadFromStorage();
  state.settings = loadSettingsState();
  if (messages.length) notice(messages);

  $('btn-new').addEventListener('click', newPack);
  $('btn-duplicate').addEventListener('click', duplicateCurrentPack);
  $('btn-delete').addEventListener('click', deleteCurrentPack);
  $('pack-origin').addEventListener('click', openOrigin);
  $('origin-confirm').addEventListener('click', confirmOrigin);

  $('btn-merge').addEventListener('click', openMerge);
  $('merge-list').addEventListener('change', updateMergePreview);
  $('merge-confirm').addEventListener('click', confirmMerge);

  $('btn-diff').addEventListener('click', openDiff);
  for (const id of ['diff-a', 'diff-b', 'diff-ignore-order', 'diff-full']) {
    $(id).addEventListener('change', renderDiff);
  }
  $('diff-swap').addEventListener('click', swapDiff);
  $('diff-copy').addEventListener('click', copyDiff);

  $('btn-settings').addEventListener('click', openSettings);
  for (const id of ['settings-file', 'settings-file-2']) {
    $(id).addEventListener('change', (e) => {
      loadSettingsFile(e.target.files[0]);
      e.target.value = '';
    });
  }
  $('settings-load-text').addEventListener('click', () => {
    const text = $('settings-text').value;
    if (!text.trim()) return showError($('settings-load-error'), '請先貼上設定檔內容');
    loadSettingsText(text, 'settings.json');
  });
  $('settings-text').addEventListener('input', () => showError($('settings-load-error'), null));
  $('slot-list').addEventListener('change', onSlotChange);
  $('slot-list').addEventListener('click', onSlotEdit);
  $('settings-unload').addEventListener('click', unloadSettings);
  $('settings-download').addEventListener('click', downloadSettings);
  $('settings-copy').addEventListener('click', copySettings);

  $('btn-pick').addEventListener('click', openPick);
  $('pick-source').addEventListener('change', renderPickLists);
  $('pick-filter').addEventListener('input', applyPickFilter);
  for (const list of ['pick-q-list', 'pick-a-list']) {
    $(list).addEventListener('change', updatePickSummary);
  }
  for (const [all, list] of [['pick-q-all', 'pick-q-list'], ['pick-a-all', 'pick-a-list']]) {
    $(all).addEventListener('change', (e) => {
      for (const box of pickBoxes(list)) box.checked = e.target.checked;
      updatePickSummary();
    });
  }
  $('pick-confirm').addEventListener('click', confirmPick);
  $('pack-list').addEventListener('click', (e) => {
    const btn = e.target.closest('.pack-item');
    if (btn) switchPack(btn.dataset.id);
  });
  $('btn-import').addEventListener('click', openImport);
  $('btn-export').addEventListener('click', openExport);
  $('btn-export-multi').addEventListener('click', openMultiExport);
  $('multi-list').addEventListener('change', updateMulti);
  $('multi-all').addEventListener('change', (e) => {
    for (const box of multiBoxes()) box.checked = e.target.checked;
    updateMulti();
  });
  for (const name of ['multi-mode', 'multi-assign']) {
    for (const radio of document.querySelectorAll(`input[name="${name}"]`)) {
      radio.addEventListener('change', () => {
        if (name === 'multi-mode') setMultiDefaultStyle();
        updateMulti();
      });
    }
  }
  for (const radio of document.querySelectorAll('input[name="multi-style"]')) radio.addEventListener('change', updateMulti);
  $('multi-enable').addEventListener('change', updateMulti);
  $('multi-label').addEventListener('input', updateMulti);
  $('multi-settings-file').addEventListener('change', (e) => {
    loadMultiSettingsFile(e.target.files[0]);
    e.target.value = '';
  });
  $('multi-copy').addEventListener('click', copyMulti);
  $('multi-download').addEventListener('click', downloadMulti);

  $('import-paste').addEventListener('click', pasteFromClipboard);
  $('import-file').addEventListener('change', (e) => {
    const { files } = e.target;
    if (files.length === 1) readFileToTextarea(files[0]);
    else importFiles(files);
    e.target.value = '';
  });
  $('import-confirm').addEventListener('click', confirmImport);
  $('import-text').addEventListener('input', () => {
    importSourceName = null;
    showError($('import-error'), null);
  });

  for (const radio of document.querySelectorAll('input[name="export-style"]')) {
    radio.addEventListener('change', () => {
      storage.trySet(STORAGE_STYLE, currentExportStyle());
      updateExportText();
    });
  }
  $('export-copy').addEventListener('click', copyExport);
  $('export-download').addEventListener('click', downloadExport);

  $('bulk-questions').addEventListener('click', () => openBulk('questions'));
  $('bulk-answers').addEventListener('click', () => openBulk('answers'));
  $('bulk-confirm').addEventListener('click', confirmBulk);

  for (const name of ['questions', 'answers']) {
    $(`tab-${name}`).addEventListener('click', () => selectTab(name));
  }
  document.querySelector('.tabs').addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const next = state.tab === 'questions' ? 'answers' : 'questions';
    selectTab(next);
    $(`tab-${next}`).focus();
  });

  // 拖放檔案匯入
  document.addEventListener('dragover', (e) => e.preventDefault());
  document.addEventListener('drop', (e) => {
    e.preventDefault();
    const files = e.dataTransfer?.files;
    if (files?.length) importFiles(files);
  });

  // 其他分頁修改了卡包庫時重新載入，避免互相覆蓋
  window.addEventListener('storage', (e) => {
    if (e.key === STORAGE_SETTINGS) {
      state.settings = loadSettingsState();
      renderPackList();
      if ($('dlg-settings').open) renderSettings();
      return;
    }
    if (e.key !== DEFAULT_LIBRARY_KEY || e.newValue === null) return;
    clearTimeout(saveTimer);
    try {
      const result = loadLibrary(storage);
      if (!result) return;
      const activeId = state.entry.id;
      state.library = result.library;
      if (getEntry(state.library, activeId)) state.library.activeId = activeId;
      ensureActiveEntry();
      resetHistory();
      renderAll();
      lastSavedAt = new Date();
      setSaveStatus('saved');
      toast('已同步其他分頁的修改');
    } catch { /* 忽略無法解析的資料 */ }
  });

  // 關閉頁面前立即寫入尚未儲存的修改
  window.addEventListener('pagehide', () => {
    if ($('save-status').dataset.status === 'pending') saveNow();
  });

  resetHistory();
  $('btn-undo').addEventListener('click', undoChange);
  $('btn-redo').addEventListener('click', redoChange);
  $('btn-history').addEventListener('click', openHistory);
  $('history-list').addEventListener('click', (e) => {
    const btn = e.target.closest('.history-item');
    if (btn) jumpToHistory(Number(btn.dataset.index));
  });
  bindHistoryShortcuts();

  initDesktop();
  bindListEditing();
  bindAddForms();
  selectTab('questions');
  renderAll();
  saveNow();
}

init();
