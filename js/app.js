/**
 * 卡包編輯器介面。所有卡包相關的業務邏輯都在 cardpack.js，本檔只處理畫面與互動。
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
} from './cardpack.js';

const STORAGE_DRAFT = 'disasterpr-editor:draft';
const STORAGE_STYLE = 'disasterpr-editor:output-style';

const $ = (id) => document.getElementById(id);

const state = {
  pack: createPack(),
  /** 最近一次匯入時偵測到的格式 */
  importedStyle: null,
  tab: 'questions',
};

/* ------------------------------------------------------------------ */
/* 儲存                                                                */
/* ------------------------------------------------------------------ */

const storage = {
  get(key) {
    try { return localStorage.getItem(key); } catch { return null; }
  },
  set(key, value) {
    try { localStorage.setItem(key, value); } catch { /* 無法儲存時忽略 */ }
  },
};

let saveTimer = 0;
function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => storage.set(STORAGE_DRAFT, JSON.stringify(state.pack)), 300);
}

function loadDraft() {
  const raw = storage.get(STORAGE_DRAFT);
  if (!raw) return null;
  try {
    return fromJSON(JSON.parse(raw)).pack;
  } catch {
    return null;
  }
}

function getPreferredStyle() {
  const s = storage.get(STORAGE_STYLE);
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
  toastTimer = setTimeout(() => { box.hidden = true; }, action ? 6000 : 2500);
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

function questionRow(q, i) {
  const inputs = el('div', { class: 'q-inputs' });
  const labels = ['第一段文字', '第二段文字', '第三段文字（可留空）'];
  ['segmentA', 'segmentB', 'segmentC'].forEach((field, n) => {
    if (n > 0) inputs.append(el('span', { class: 'blank', 'aria-hidden': 'true' }));
    inputs.append(el('input', {
      type: 'text',
      value: q[field] ?? '',
      'aria-label': `第 ${i + 1} 題${labels[n]}`,
      dataset: { field },
    }));
  });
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

/** 內容變更後：更新統計、驗證、暫存 */
function refresh({ save = true } = {}) {
  renderStats();
  applyValidation();
  if (save) scheduleSave();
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
    state.pack.questions[i][input.dataset.field] = input.value;
    refresh();
  });
  $('answer-list').addEventListener('input', (e) => {
    const input = e.target.closest('input');
    if (!input) return;
    const i = Number(input.closest('.item').dataset.index);
    state.pack.answers[i] = input.value;
    refresh();
  });

  const onDelete = (kind) => (e) => {
    const btn = e.target.closest('.delete');
    if (!btn) return;
    const i = Number(btn.closest('.item').dataset.index);
    const arr = state.pack[kind];
    const [removed] = arr.splice(i, 1);
    if (kind === 'questions') renderQuestions(); else renderAnswers();
    refresh();
    const label = kind === 'questions' ? `已刪除第 ${i + 1} 題` : `已刪除答案「${removed}」`;
    toast(label, {
      label: '復原',
      run() {
        arr.splice(Math.min(i, arr.length), 0, removed);
        if (kind === 'questions') renderQuestions(); else renderAnswers();
        refresh();
      },
    });
  };
  $('question-list').addEventListener('click', onDelete('questions'));
  $('answer-list').addEventListener('click', onDelete('answers'));

  $('pack-label').addEventListener('input', (e) => {
    state.pack.label = e.target.value;
    refresh();
  });

  for (const kind of ['questions', 'answers']) {
    $(`filter-${kind}`).addEventListener('input', () => applyFilter(kind));
  }
}

function bindAddForms() {
  const qForm = $('add-question-form');
  qForm.addEventListener('input', () => {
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
    state.pack.questions.push(q);
    renderQuestions();
    refresh();
    qForm.reset();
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
    : '每行一個題目，以 ___（3 個以上底線，半形或全形皆可）表示填答處，需有 1 或 2 個。例如：今天的___要感謝___。';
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

function openImport() {
  $('import-text').value = '';
  showError($('import-error'), null);
  $('dlg-import').showModal();
  $('import-text').focus();
}

async function pasteFromClipboard() {
  try {
    const text = await navigator.clipboard.readText();
    $('import-text').value = text;
    showError($('import-error'), null);
  } catch {
    showError($('import-error'), '無法讀取剪貼簿，請點選文字框後手動貼上（Ctrl+V 或 ⌘V）。');
    $('import-text').focus();
  }
}

async function importFile(file) {
  if (!file) return;
  try {
    $('import-text').value = await file.text();
    showError($('import-error'), null);
  } catch {
    showError($('import-error'), '無法讀取檔案');
  }
}

function confirmImport() {
  let result;
  try {
    result = parsePack($('import-text').value);
  } catch (err) {
    showError($('import-error'), err instanceof CardPackError ? err.message : `匯入失敗：${err.message}`);
    return;
  }
  if (packHasContent() && !confirm('匯入會取代目前編輯中的卡包，確定要繼續嗎？')) return;

  state.pack = result.pack;
  state.importedStyle = result.inputStyle;
  $('filter-questions').value = '';
  $('filter-answers').value = '';
  renderAll();
  scheduleSave();
  $('dlg-import').close();
  notice([
    `已匯入「${result.pack.label || '（未命名）'}」：${result.pack.questions.length} 個題目、${result.pack.answers.length} 個答案。偵測到的格式：${STYLE_NAMES[result.inputStyle]}。`,
    ...result.notices,
  ]);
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
/* 新卡包                                                              */
/* ------------------------------------------------------------------ */

function newPack() {
  if (packHasContent() && !confirm('建立新卡包會清除目前編輯中的內容，確定要繼續嗎？（建議先匯出備份）')) return;
  state.pack = createPack();
  state.importedStyle = null;
  $('filter-questions').value = '';
  $('filter-answers').value = '';
  notice(null);
  renderAll();
  scheduleSave();
  $('pack-label').focus();
}

/* ------------------------------------------------------------------ */
/* 啟動                                                                */
/* ------------------------------------------------------------------ */

function init() {
  const draft = loadDraft();
  if (draft) {
    state.pack = draft;
    if (packHasContent(draft)) notice(['已還原上次在此瀏覽器中編輯的內容。']);
  }

  $('btn-new').addEventListener('click', newPack);
  $('btn-import').addEventListener('click', openImport);
  $('btn-export').addEventListener('click', openExport);

  $('import-paste').addEventListener('click', pasteFromClipboard);
  $('import-file').addEventListener('change', (e) => {
    importFile(e.target.files[0]);
    e.target.value = '';
  });
  $('import-confirm').addEventListener('click', confirmImport);
  $('import-text').addEventListener('input', () => showError($('import-error'), null));

  for (const radio of document.querySelectorAll('input[name="export-style"]')) {
    radio.addEventListener('change', () => {
      storage.set(STORAGE_STYLE, currentExportStyle());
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
    const file = e.dataTransfer?.files?.[0];
    if (!file) return;
    if (!$('dlg-import').open) openImport();
    importFile(file);
  });

  bindListEditing();
  bindAddForms();
  selectTab('questions');
  renderAll();
}

init();
