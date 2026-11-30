/**
 * 卡包資料存取（SQLite）。
 *
 * 卡包內容的解析、驗證、重複判斷與輸出都使用網頁編輯器的核心業務邏輯（js/cardpack.js）。
 * 每個答案／題目在卡包內有固定編號（A1、Q1…），刪除其他項目時不會改變，方便多人同時編輯。
 *
 * 每次修改成功後會通知 on() 註冊的監聽器（用於寫出 JSON 備份與 Git 同步）。
 */
import {
  CardPackError,
  DEFAULT_MODE,
  PACK_KEYS,
  OutputStyle,
  SEGMENT_KEYS,
  answerKey,
  createPack as createEmptyPack,
  isBlank,
  nowTimestamp,
  questionKey,
  questionToText,
  serializePack,
  validateAnswer,
  validateQuestion,
} from '../../js/cardpack.js';
import { transaction } from './db.js';

export const ItemKind = Object.freeze({ ANSWER: 'answer', QUESTION: 'question' });
export const ImportMode = Object.freeze({ NEW: 'new', APPEND: 'append', REPLACE: 'replace' });

export const DEFAULT_SINGLE_PACK_LABEL = '伺服器卡包';
export const DEFAULT_IMPORT_LABEL = '匯入的卡包';
export const MAX_LABEL_LENGTH = 100;
export const MAX_ITEM_LENGTH = 1000;

/** 要顯示給使用者的錯誤（例如找不到卡包、權限不足） */
export class UserError extends Error {
  constructor(message) {
    super(message);
    this.name = 'UserError';
  }
}

/** 錯誤是否可以直接顯示給使用者 */
export function isUserFacingError(err) {
  return err instanceof UserError || err instanceof CardPackError;
}

/** 項目編號的顯示方式：A12（答案）、Q3（題目） */
export function itemRef(kind, no) {
  return `${kind === ItemKind.ANSWER ? 'A' : 'Q'}${no}`;
}

/** 題目的顯示文字 */
export function questionDisplay(question) {
  return questionToText(question, '＿＿');
}

const KIND_NAMES = { answer: '答案', question: '題目' };
export const kindName = (kind) => KIND_NAMES[kind];

/** 卡包物件拆成資料庫欄位 */
function splitPack(pack) {
  const extra = {};
  for (const key of Object.keys(pack)) {
    if (!['mode', 'label', 'createdAt', 'answers', 'questions'].includes(key)) {
      extra[key] = pack[key];
    }
  }
  return {
    mode: typeof pack.mode === 'string' ? pack.mode : DEFAULT_MODE,
    label: pack.label ?? '',
    createdAt: Number.isFinite(pack.createdAt) ? pack.createdAt : nowTimestamp(),
    extra: JSON.stringify(extra),
    answers: pack.answers ?? [],
    questions: (pack.questions ?? []).map(splitQuestion),
  };
}

function splitQuestion(q) {
  const { segmentA = '', segmentB = '', segmentC = '', ...rest } = q;
  return { segmentA, segmentB, segmentC: segmentC ?? '', extra: JSON.stringify(rest) };
}

function rowToQuestion(row) {
  return {
    ...JSON.parse(row.extra || '{}'),
    segmentA: row.segment_a,
    segmentB: row.segment_b,
    segmentC: row.segment_c,
  };
}

function rowToMeta(row, defaultPackId) {
  return {
    id: row.id,
    guildId: row.guild_id,
    label: row.label,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    updatedBy: row.updated_by,
    answers: row.answer_count ?? 0,
    questions: row.question_count ?? 0,
    isDefault: row.id === defaultPackId,
  };
}

function escapeLike(s) {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}

function normalizeLabelKey(label) {
  return String(label).trim().toLowerCase();
}

/** 驗證並整理使用者輸入的卡包名稱 */
export function cleanLabel(label) {
  const clean = String(label ?? '').trim();
  if (isBlank(clean)) throw new UserError('卡包名稱不能是空的');
  if (clean.length > MAX_LABEL_LENGTH) throw new UserError(`卡包名稱不能超過 ${MAX_LABEL_LENGTH} 個字`);
  return clean;
}

function actorName(actor) {
  return actor ? actor.name : '系統';
}

export class PackStore {
  /**
   * @param {import('node:sqlite').DatabaseSync} db
   */
  constructor(db) {
    this.db = db;
    this.listeners = new Set();
  }

  /**
   * 註冊修改監聽器。事件：{guildId, packId, label, deleted, summary, actor}
   * packId 為 null 表示伺服器設定變更。
   */
  on(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emit(events) {
    for (const event of events) {
      for (const listener of this.listeners) listener(event);
    }
  }

  /** 在交易中執行，成功後送出事件 */
  mutate(fn) {
    const events = [];
    const result = transaction(this.db, () => fn(events));
    this.emit(events);
    return result;
  }

  /* ---------------------------------------------------------------- */
  /* 伺服器設定                                                         */
  /* ---------------------------------------------------------------- */

  getGuildSettings(guildId) {
    const row = this.db.prepare('SELECT * FROM guilds WHERE guild_id = ?').get(guildId);
    return {
      guildId,
      multiPack: Boolean(row?.multi_pack),
      editorRoleId: row?.editor_role_id ?? null,
      defaultPackId: row?.default_pack_id ?? null,
      exportStyle: row?.export_style ?? OutputStyle.ESCAPED,
    };
  }

  /** 列出資料庫中所有伺服器 ID */
  listGuildIds() {
    return this.db
      .prepare('SELECT guild_id FROM guilds UNION SELECT guild_id FROM packs ORDER BY 1')
      .all()
      .map((r) => r.guild_id);
  }

  writeGuildSettings(settings) {
    this.db.prepare(`
      INSERT INTO guilds (guild_id, multi_pack, editor_role_id, default_pack_id, export_style)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (guild_id) DO UPDATE SET
        multi_pack = excluded.multi_pack,
        editor_role_id = excluded.editor_role_id,
        default_pack_id = excluded.default_pack_id,
        export_style = excluded.export_style
    `).run(
      settings.guildId,
      settings.multiPack ? 1 : 0,
      settings.editorRoleId ?? null,
      settings.defaultPackId ?? null,
      settings.exportStyle ?? OutputStyle.ESCAPED,
    );
  }

  /**
   * 修改伺服器設定。
   * @param {string} guildId
   * @param {{multiPack?: boolean, editorRoleId?: string|null, defaultPackId?: number|null, exportStyle?: string}} patch
   */
  updateGuildSettings(guildId, patch, actor = null) {
    return this.mutate((events) => {
      const current = this.getGuildSettings(guildId);
      const next = { ...current, ...patch };
      const packs = this.listPacks(guildId);
      const changes = [];

      if (patch.multiPack !== undefined && patch.multiPack !== current.multiPack) {
        if (!next.multiPack && packs.length > 1) {
          throw new UserError(
            `目前有 ${packs.length} 個卡包，請先用 /pack merge 合併或用 /pack delete 刪除到只剩一個，再切換為單一卡包模式`,
          );
        }
        if (!next.multiPack) next.defaultPackId = packs[0]?.id ?? null;
        changes.push(next.multiPack ? '開放多個卡包' : '改為單一卡包');
      }
      if (patch.defaultPackId !== undefined && patch.defaultPackId !== null) {
        const pack = packs.find((p) => p.id === patch.defaultPackId);
        if (!pack) throw new UserError('找不到指定的卡包');
        changes.push(`預設卡包設為「${pack.label}」`);
      } else if (patch.defaultPackId === null && current.defaultPackId !== null) {
        changes.push('清除預設卡包');
      }
      if (patch.editorRoleId !== undefined && patch.editorRoleId !== current.editorRoleId) {
        changes.push(patch.editorRoleId ? '設定編輯者身分組' : '開放所有成員編輯');
      }
      if (patch.exportStyle !== undefined) {
        if (!Object.values(OutputStyle).includes(patch.exportStyle)) {
          throw new UserError(`未知的輸出格式：${patch.exportStyle}`);
        }
        if (patch.exportStyle !== current.exportStyle) {
          changes.push(`預設匯出格式改為 ${patch.exportStyle === OutputStyle.ESCAPED ? '新版' : '舊版'}`);
        }
      }

      this.writeGuildSettings(next);
      if (changes.length) {
        const summary = `伺服器設定：${changes.join('、')}`;
        this.audit(guildId, null, null, actor, 'config', summary);
        events.push({ guildId, packId: null, label: null, deleted: false, summary, actor });
      }
      return next;
    });
  }

  /* ---------------------------------------------------------------- */
  /* 卡包                                                               */
  /* ---------------------------------------------------------------- */

  /** 列出伺服器的所有卡包（依建立順序） */
  listPacks(guildId) {
    const { defaultPackId } = this.getGuildSettings(guildId);
    return this.db.prepare(`
      SELECT p.*,
        (SELECT COUNT(*) FROM answers a WHERE a.pack_id = p.id) AS answer_count,
        (SELECT COUNT(*) FROM questions q WHERE q.pack_id = p.id) AS question_count
      FROM packs p WHERE p.guild_id = ? ORDER BY p.id
    `).all(guildId).map((row) => rowToMeta(row, defaultPackId));
  }

  /** 取得卡包摘要；卡包不屬於該伺服器時回傳 null */
  getPack(guildId, packId) {
    return this.listPacks(guildId).find((p) => p.id === Number(packId)) ?? null;
  }

  /** 依 ID 或名稱尋找卡包 */
  findPack(guildId, ref) {
    const packs = this.listPacks(guildId);
    const text = String(ref ?? '').trim();
    if (/^\d+$/.test(text)) {
      const byId = packs.find((p) => p.id === Number(text));
      if (byId) return byId;
    }
    const key = normalizeLabelKey(text);
    return packs.find((p) => normalizeLabelKey(p.label) === key) ?? null;
  }

  /**
   * 決定指令要操作的卡包。
   * - 單一卡包模式：一律使用伺服器唯一的卡包（createIfMissing 時自動建立）。
   * - 多卡包模式：使用 ref 指定的卡包；未指定時使用預設卡包，或伺服器唯一的卡包。
   * @param {string} guildId
   * @param {string|null} [ref] 卡包 ID 或名稱
   * @param {{createIfMissing?: boolean, actor?: object}} [options]
   */
  resolvePack(guildId, ref = null, { createIfMissing = false, actor = null } = {}) {
    const settings = this.getGuildSettings(guildId);
    const packs = this.listPacks(guildId);
    let target = null;
    if (ref !== null && ref !== undefined && String(ref).trim() !== '') {
      target = this.findPack(guildId, ref);
      if (!target) throw new UserError(`找不到卡包「${ref}」`);
    }

    if (!settings.multiPack) {
      const main = packs.find((p) => p.id === settings.defaultPackId) ?? packs[0] ?? null;
      if (main) {
        if (target && target.id !== main.id) {
          throw new UserError('本伺服器只使用單一卡包；如需多個卡包，請管理員用 /config multi-pack 開啟');
        }
        return main;
      }
      if (createIfMissing) return this.createPack(guildId, DEFAULT_SINGLE_PACK_LABEL, actor);
      throw new UserError('本伺服器還沒有卡包，新增第一個題目或答案時會自動建立，也可以用 /pack create 建立');
    }

    if (target) return target;
    const fallback = packs.find((p) => p.id === settings.defaultPackId) ??
      (packs.length === 1 ? packs[0] : null);
    if (fallback) return fallback;
    if (!packs.length) throw new UserError('還沒有任何卡包，請先用 /pack create 建立');
    throw new UserError('請用 pack 選項指定卡包（管理員可以用 /config default-pack 設定預設卡包）');
  }

  /** 確認名稱沒有被其他卡包使用 */
  assertLabelAvailable(guildId, label, exceptId = null) {
    const key = normalizeLabelKey(label);
    const clash = this.listPacks(guildId).find(
      (p) => p.id !== exceptId && normalizeLabelKey(p.label) === key,
    );
    if (clash) throw new UserError(`已經有名為「${clash.label}」的卡包`);
  }

  /** 產生不重複的卡包名稱（重複時加上（2）、（3）…） */
  uniqueLabel(guildId, label) {
    const taken = new Set(this.listPacks(guildId).map((p) => normalizeLabelKey(p.label)));
    if (!taken.has(normalizeLabelKey(label))) return label;
    for (let i = 2; ; i += 1) {
      const candidate = `${label}（${i}）`;
      if (!taken.has(normalizeLabelKey(candidate))) return candidate;
    }
  }

  /** 寫入卡包與所有項目（不檢查規則），回傳卡包 ID */
  insertPackRow(guildId, pack, { id = null, actor = null } = {}) {
    const p = splitPack(pack);
    const result = this.db.prepare(`
      INSERT INTO packs (id, guild_id, label, mode, created_at, extra, updated_at, updated_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, guildId, p.label, p.mode, p.createdAt, p.extra, Date.now(), actor?.name ?? null);
    const packId = Number(result.lastInsertRowid);
    this.insertItems(packId, ItemKind.ANSWER, p.answers);
    this.insertItems(packId, ItemKind.QUESTION, p.questions);
    return packId;
  }

  /** 新增項目到卡包末尾（不檢查規則），回傳編號 */
  insertItems(packId, kind, items) {
    if (!items.length) return [];
    const column = kind === ItemKind.ANSWER ? 'next_answer_no' : 'next_question_no';
    const { [column]: start } = this.db.prepare(`SELECT ${column} FROM packs WHERE id = ?`).get(packId);
    const insert = kind === ItemKind.ANSWER
      ? this.db.prepare('INSERT INTO answers (pack_id, no, text) VALUES (?, ?, ?)')
      : this.db.prepare(`
          INSERT INTO questions (pack_id, no, segment_a, segment_b, segment_c, extra)
          VALUES (?, ?, ?, ?, ?, ?)`);
    const nos = items.map((item, i) => {
      const no = start + i;
      if (kind === ItemKind.ANSWER) insert.run(packId, no, item);
      else {
        const q = item.extra === undefined ? splitQuestion(item) : item;
        insert.run(packId, no, q.segmentA, q.segmentB, q.segmentC ?? '', q.extra);
      }
      return no;
    });
    this.db.prepare(`UPDATE packs SET ${column} = ? WHERE id = ?`).run(start + items.length, packId);
    return nos;
  }

  touchPack(packId, actor) {
    this.db.prepare('UPDATE packs SET updated_at = ?, updated_by = ? WHERE id = ?')
      .run(Date.now(), actor?.name ?? null, packId);
  }

  requirePack(guildId, packId) {
    const pack = this.getPack(guildId, packId);
    if (!pack) throw new UserError('找不到指定的卡包，可能已被刪除');
    return pack;
  }

  /** 建立空白卡包 */
  createPack(guildId, label, actor = null) {
    const clean = cleanLabel(label);
    return this.mutate((events) => {
      const settings = this.getGuildSettings(guildId);
      const packs = this.listPacks(guildId);
      if (!settings.multiPack && packs.length) {
        throw new UserError('本伺服器只使用單一卡包；如需多個卡包，請管理員用 /config multi-pack 開啟');
      }
      this.assertLabelAvailable(guildId, clean);
      const id = this.insertPackRow(guildId, createEmptyPack({ label: clean }), { actor });
      if (!settings.multiPack) this.writeGuildSettings({ ...settings, defaultPackId: id });
      const summary = `建立卡包「${clean}」`;
      this.audit(guildId, id, clean, actor, 'create', summary);
      events.push({ guildId, packId: id, label: clean, deleted: false, summary, actor });
      return this.getPack(guildId, id);
    });
  }

  renamePack(guildId, packId, label, actor = null) {
    const clean = cleanLabel(label);
    return this.mutate((events) => {
      const pack = this.requirePack(guildId, packId);
      this.assertLabelAvailable(guildId, clean, pack.id);
      this.db.prepare('UPDATE packs SET label = ? WHERE id = ?').run(clean, pack.id);
      this.touchPack(pack.id, actor);
      const summary = `將卡包「${pack.label}」改名為「${clean}」`;
      this.audit(guildId, pack.id, clean, actor, 'rename', summary);
      events.push({ guildId, packId: pack.id, label: clean, deleted: false, summary, actor });
      return this.getPack(guildId, pack.id);
    });
  }

  /**
   * 刪除卡包。回傳刪除前的卡包內容（遊戲格式物件），可用於備份。
   */
  deletePack(guildId, packId, actor = null) {
    return this.mutate((events) => {
      const meta = this.requirePack(guildId, packId);
      const pack = this.loadPack(meta.id);
      this.db.prepare('DELETE FROM packs WHERE id = ?').run(meta.id);
      const settings = this.getGuildSettings(guildId);
      if (settings.defaultPackId === meta.id) {
        this.writeGuildSettings({ ...settings, defaultPackId: null });
      }
      const summary = `刪除卡包「${meta.label}」（${meta.answers} 個答案、${meta.questions} 個題目）`;
      this.audit(guildId, meta.id, meta.label, actor, 'delete', summary);
      events.push({ guildId, packId: meta.id, label: meta.label, deleted: true, summary, actor });
      return { meta, pack };
    });
  }

  /** 讀取完整卡包（遊戲匯出格式的物件） */
  loadPack(packId) {
    const row = this.db.prepare('SELECT * FROM packs WHERE id = ?').get(packId);
    if (!row) throw new UserError('找不到指定的卡包，可能已被刪除');
    const answers = this.db.prepare('SELECT text FROM answers WHERE pack_id = ? ORDER BY no').all(packId);
    const questions = this.db.prepare('SELECT * FROM questions WHERE pack_id = ? ORDER BY no').all(packId);
    const extra = JSON.parse(row.extra || '{}');
    const pack = {
      mode: row.mode,
      label: row.label,
      createdAt: row.created_at,
      answers: answers.map((a) => a.text),
      questions: questions.map(rowToQuestion),
      imageAnswers: extra.imageAnswers ?? [],
      imageQuestions: extra.imageQuestions ?? [],
    };
    for (const key of Object.keys(extra)) {
      if (!PACK_KEYS.includes(key)) pack[key] = extra[key];
    }
    return pack;
  }

  /** 匯出卡包為遊戲可匯入的 JSON 文字 */
  exportPack(guildId, packId, style = null) {
    const meta = this.requirePack(guildId, packId);
    const pack = this.loadPack(meta.id);
    const outStyle = style ?? this.getGuildSettings(guildId).exportStyle;
    return { meta, pack, json: serializePack(pack, { style: outStyle }), style: outStyle };
  }

  /* ---------------------------------------------------------------- */
  /* 答案與題目                                                         */
  /* ---------------------------------------------------------------- */

  /**
   * 列出項目。
   * @returns {{total: number, items: {no: number, text: string, question?: object}[]}}
   */
  listItems(packId, kind, { query = '', offset = 0, limit = 20 } = {}) {
    const table = kind === ItemKind.ANSWER ? 'answers' : 'questions';
    const haystack = kind === ItemKind.ANSWER
      ? 'text'
      : "segment_a || char(1) || segment_b || char(1) || segment_c";
    const q = String(query ?? '').trim();
    const where = q ? `AND ${haystack} LIKE ? ESCAPE '\\'` : '';
    const params = q ? [packId, `%${escapeLike(q)}%`] : [packId];
    const { total } = this.db
      .prepare(`SELECT COUNT(*) AS total FROM ${table} WHERE pack_id = ? ${where}`)
      .get(...params);
    const rows = this.db
      .prepare(`SELECT * FROM ${table} WHERE pack_id = ? ${where} ORDER BY no LIMIT ? OFFSET ?`)
      .all(...params, limit, offset);
    return { total, items: rows.map((row) => this.rowToItem(kind, row)) };
  }

  rowToItem(kind, row) {
    if (kind === ItemKind.ANSWER) return { no: row.no, text: row.text };
    const question = rowToQuestion(row);
    return { no: row.no, text: questionDisplay(question), question };
  }

  getItem(packId, kind, no) {
    const table = kind === ItemKind.ANSWER ? 'answers' : 'questions';
    const row = this.db.prepare(`SELECT * FROM ${table} WHERE pack_id = ? AND no = ?`).get(packId, no);
    return row ? this.rowToItem(kind, row) : null;
  }

  /** 卡包內所有項目的比對鍵 → 編號 */
  itemKeys(packId, kind, exceptNo = null) {
    const keys = new Map();
    const { items } = this.listItems(packId, kind, { limit: -1 });
    for (const item of items) {
      if (item.no === exceptNo) continue;
      const key = kind === ItemKind.ANSWER ? answerKey(item.text) : questionKey(item.question);
      if (!keys.has(key)) keys.set(key, item.no);
    }
    return keys;
  }

  /**
   * 新增答案或題目。重複（與卡包中現有項目或彼此重複）與不合規則的項目會略過。
   * @param {string} guildId
   * @param {number} packId
   * @param {'answer'|'question'} kind
   * @param {(string|object)[]} items 答案文字，或題目物件 {segmentA, segmentB, segmentC}
   */
  addItems(guildId, packId, kind, items, actor = null) {
    return this.mutate((events) => {
      const meta = this.requirePack(guildId, packId);
      const keys = this.itemKeys(meta.id, kind);
      const pending = new Map(); // 本次新增的項目：比對鍵 → accepted 索引
      const accepted = [];
      const duplicates = [];
      const invalid = [];
      for (const raw of items) {
        const item = kind === ItemKind.ANSWER ? String(raw).trim() : raw;
        const display = kind === ItemKind.ANSWER ? item : questionDisplay(item);
        const error = this.checkItem(kind, item);
        if (error) {
          invalid.push({ text: display, message: error });
          continue;
        }
        const key = kind === ItemKind.ANSWER ? answerKey(item) : questionKey(item);
        if (keys.has(key)) {
          duplicates.push({ text: display, no: keys.get(key) });
        } else if (pending.has(key)) {
          duplicates.push({ text: display, pendingIndex: pending.get(key) });
        } else {
          pending.set(key, accepted.length);
          accepted.push({ item, display });
        }
      }
      const nos = this.insertItems(meta.id, kind, accepted.map((a) => a.item));
      const added = accepted.map((a, i) => ({ no: nos[i], text: a.display }));
      for (const d of duplicates) {
        if ('pendingIndex' in d) {
          d.no = nos[d.pendingIndex];
          delete d.pendingIndex;
        }
      }
      if (added.length) {
        this.touchPack(meta.id, actor);
        const refs = added.map((a) => itemRef(kind, a.no));
        const summary = `在「${meta.label}」新增 ${added.length} 個${kindName(kind)}（${abbreviate(refs)}）`;
        this.audit(guildId, meta.id, meta.label, actor, `${kind}.add`, summary);
        events.push({ guildId, packId: meta.id, label: meta.label, deleted: false, summary, actor });
      }
      return { pack: meta, added, duplicates, invalid };
    });
  }

  /** 檢查單一項目，回傳錯誤訊息或 null */
  checkItem(kind, item) {
    if (kind === ItemKind.ANSWER) {
      const [error] = validateAnswer(item);
      if (error) return error;
      if (item.length > MAX_ITEM_LENGTH) return `答案不能超過 ${MAX_ITEM_LENGTH} 個字`;
      return null;
    }
    const [error] = validateQuestion(item);
    if (error) return error.message;
    const length = SEGMENT_KEYS.reduce((n, k) => n + (item[k] ?? '').length, 0);
    if (length > MAX_ITEM_LENGTH) return `題目不能超過 ${MAX_ITEM_LENGTH} 個字`;
    return null;
  }

  /**
   * 修改單一答案或題目。不能改成與其他項目重複。
   * @returns {{pack: object, before: object, after: object}}
   */
  editItem(guildId, packId, kind, no, value, actor = null) {
    return this.mutate((events) => {
      const meta = this.requirePack(guildId, packId);
      const before = this.getItem(meta.id, kind, no);
      if (!before) throw new UserError(`「${meta.label}」中找不到 ${itemRef(kind, no)}`);
      const item = kind === ItemKind.ANSWER ? String(value).trim() : value;
      const error = this.checkItem(kind, item);
      if (error) throw new UserError(error);
      const key = kind === ItemKind.ANSWER ? answerKey(item) : questionKey(item);
      const clash = this.itemKeys(meta.id, kind, no).get(key);
      if (clash !== undefined) {
        throw new UserError(`與現有的 ${itemRef(kind, clash)} 重複`);
      }
      if (kind === ItemKind.ANSWER) {
        this.db.prepare('UPDATE answers SET text = ? WHERE pack_id = ? AND no = ?').run(item, meta.id, no);
      } else {
        // 保留題目中的未知欄位
        const q = splitQuestion({ ...before.question, ...item });
        this.db.prepare(`
          UPDATE questions SET segment_a = ?, segment_b = ?, segment_c = ?, extra = ?
          WHERE pack_id = ? AND no = ?
        `).run(q.segmentA, q.segmentB, q.segmentC, q.extra, meta.id, no);
      }
      const after = this.getItem(meta.id, kind, no);
      if (after.text === before.text) return { pack: meta, before, after, changed: false };
      this.touchPack(meta.id, actor);
      const summary = `修改「${meta.label}」的 ${itemRef(kind, no)}：${clip(before.text)} → ${clip(after.text)}`;
      this.audit(guildId, meta.id, meta.label, actor, `${kind}.edit`, summary);
      events.push({ guildId, packId: meta.id, label: meta.label, deleted: false, summary, actor });
      return { pack: meta, before, after, changed: true };
    });
  }

  /**
   * 刪除多個答案或題目。
   * @param {number[]} nos
   * @returns {{pack: object, removed: {no: number, text: string}[], missing: number[]}}
   */
  removeItems(guildId, packId, kind, nos, actor = null) {
    return this.mutate((events) => {
      const meta = this.requirePack(guildId, packId);
      const table = kind === ItemKind.ANSWER ? 'answers' : 'questions';
      const removed = [];
      const missing = [];
      for (const no of [...new Set(nos)]) {
        const item = this.getItem(meta.id, kind, no);
        if (!item) {
          missing.push(no);
          continue;
        }
        this.db.prepare(`DELETE FROM ${table} WHERE pack_id = ? AND no = ?`).run(meta.id, no);
        removed.push(item);
      }
      if (removed.length) {
        this.touchPack(meta.id, actor);
        const refs = removed.map((r) => itemRef(kind, r.no));
        const detail = removed.length === 1 ? `：${clip(removed[0].text)}` : '';
        const summary = `刪除「${meta.label}」的 ${removed.length} 個${kindName(kind)}（${abbreviate(refs)}）${detail}`;
        this.audit(guildId, meta.id, meta.label, actor, `${kind}.remove`, summary);
        events.push({ guildId, packId: meta.id, label: meta.label, deleted: false, summary, actor });
      }
      return { pack: meta, removed, missing };
    });
  }

  /* ---------------------------------------------------------------- */
  /* 匯入、合併                                                         */
  /* ---------------------------------------------------------------- */

  /** 將卡包的文字內容加入目標卡包（剔除重複），不送出事件 */
  appendContent(targetId, source) {
    const added = {};
    const skipped = {};
    for (const kind of [ItemKind.ANSWER, ItemKind.QUESTION]) {
      const keys = this.itemKeys(targetId, kind);
      const list = kind === ItemKind.ANSWER ? source.answers : source.questions;
      const fresh = [];
      for (const item of list ?? []) {
        const key = kind === ItemKind.ANSWER ? answerKey(item) : questionKey(item);
        if (keys.has(key)) continue;
        keys.set(key, null);
        fresh.push(kind === ItemKind.ANSWER ? item : structuredClone(item));
      }
      this.insertItems(targetId, kind, fresh);
      added[kind] = fresh.length;
      skipped[kind] = (list?.length ?? 0) - fresh.length;
    }
    return {
      answers: added.answer,
      questions: added.question,
      skippedAnswers: skipped.answer,
      skippedQuestions: skipped.question,
    };
  }

  /**
   * 匯入卡包（已用 cardpack.js 解析過的卡包物件）。
   * - new：每個卡包建立為新卡包（名稱重複時自動加上編號）
   * - append：加入目標卡包，略過重複項目
   * - replace：以匯入的內容取代目標卡包的所有題目與答案（保留卡包名稱）
   * @param {string} guildId
   * @param {object[]} packs
   * @param {{mode?: string, target?: string|null, label?: string|null}} options
   */
  importPacks(guildId, packs, { mode = ImportMode.NEW, target = null, label = null } = {}, actor = null) {
    if (!packs.length) throw new UserError('沒有可匯入的卡包');
    const settings = this.getGuildSettings(guildId);

    if (mode === ImportMode.NEW) {
      const existing = this.listPacks(guildId);
      if (!settings.multiPack && (existing.length || packs.length > 1)) {
        throw new UserError(
          existing.length
            ? '本伺服器只使用單一卡包，請改用「加入現有卡包」或「取代現有卡包」匯入'
            : `檔案中有 ${packs.length} 個卡包，但本伺服器只使用單一卡包；請管理員用 /config multi-pack 開啟多個卡包`,
        );
      }
      if (label && packs.length > 1) throw new UserError('一次匯入多個卡包時不能指定名稱');
      return this.mutate((events) => {
        const created = packs.map((pack) => {
          const base = label ? cleanLabel(label) : (pack.label ?? '').trim() || DEFAULT_IMPORT_LABEL;
          if (label) this.assertLabelAvailable(guildId, base);
          const finalLabel = this.uniqueLabel(guildId, base.slice(0, MAX_LABEL_LENGTH));
          const id = this.insertPackRow(guildId, { ...pack, label: finalLabel }, { actor });
          const meta = this.getPack(guildId, id);
          const summary = `匯入新卡包「${finalLabel}」（${meta.answers} 個答案、${meta.questions} 個題目）`;
          this.audit(guildId, id, finalLabel, actor, 'import', summary);
          events.push({ guildId, packId: id, label: finalLabel, deleted: false, summary, actor });
          return meta;
        });
        if (!settings.multiPack) {
          this.writeGuildSettings({ ...this.getGuildSettings(guildId), defaultPackId: created[0].id });
        }
        return { mode, created };
      });
    }

    if (mode === ImportMode.APPEND) {
      const meta = this.resolvePack(guildId, target, { createIfMissing: true, actor });
      return this.mutate((events) => {
        const stats = { answers: 0, questions: 0, skippedAnswers: 0, skippedQuestions: 0 };
        for (const pack of packs) {
          const s = this.appendContent(meta.id, pack);
          for (const k of Object.keys(stats)) stats[k] += s[k];
        }
        if (stats.answers || stats.questions) {
          this.touchPack(meta.id, actor);
          const summary = `匯入 ${stats.answers} 個答案、${stats.questions} 個題目到「${meta.label}」`;
          this.audit(guildId, meta.id, meta.label, actor, 'import', summary);
          events.push({ guildId, packId: meta.id, label: meta.label, deleted: false, summary, actor });
        }
        return { mode, pack: this.getPack(guildId, meta.id), stats, ignoredImages: countImages(packs) };
      });
    }

    if (mode === ImportMode.REPLACE) {
      if (packs.length !== 1) throw new UserError('取代現有卡包時，檔案中只能有一個卡包');
      const meta = this.resolvePack(guildId, target, { createIfMissing: true, actor });
      return this.mutate((events) => {
        const p = splitPack(packs[0]);
        this.db.prepare('DELETE FROM answers WHERE pack_id = ?').run(meta.id);
        this.db.prepare('DELETE FROM questions WHERE pack_id = ?').run(meta.id);
        this.db.prepare(`
          UPDATE packs SET mode = ?, created_at = ?, extra = ?, next_answer_no = 1, next_question_no = 1
          WHERE id = ?
        `).run(p.mode, p.createdAt, p.extra, meta.id);
        this.insertItems(meta.id, ItemKind.ANSWER, p.answers);
        this.insertItems(meta.id, ItemKind.QUESTION, p.questions);
        this.touchPack(meta.id, actor);
        const after = this.getPack(guildId, meta.id);
        const summary = `以匯入內容取代「${meta.label}」（原有 ${meta.answers} 個答案、${meta.questions} 個題目，現有 ${after.answers} 個答案、${after.questions} 個題目）`;
        this.audit(guildId, meta.id, meta.label, actor, 'import', summary);
        events.push({ guildId, packId: meta.id, label: meta.label, deleted: false, summary, actor });
        return { mode, pack: after, before: meta };
      });
    }

    throw new UserError(`未知的匯入方式：${mode}`);
  }

  /**
   * 將來源卡包的題目與答案加入目標卡包（剔除重複），可選擇刪除來源卡包。
   */
  mergePacks(guildId, sourceId, targetId, { deleteSource = false } = {}, actor = null) {
    return this.mutate((events) => {
      const source = this.requirePack(guildId, sourceId);
      const target = this.requirePack(guildId, targetId);
      if (source.id === target.id) throw new UserError('來源與目標不能是同一個卡包');
      const stats = this.appendContent(target.id, this.loadPack(source.id));
      this.touchPack(target.id, actor);
      const summary = `將「${source.label}」合併到「${target.label}」（新增 ${stats.answers} 個答案、${stats.questions} 個題目）`;
      this.audit(guildId, target.id, target.label, actor, 'merge', summary);
      events.push({ guildId, packId: target.id, label: target.label, deleted: false, summary, actor });
      if (deleteSource) {
        const sourcePack = this.loadPack(source.id);
        this.db.prepare('DELETE FROM packs WHERE id = ?').run(source.id);
        const settings = this.getGuildSettings(guildId);
        if (settings.defaultPackId === source.id) {
          this.writeGuildSettings({ ...settings, defaultPackId: null });
        }
        const del = `合併後刪除卡包「${source.label}」`;
        this.audit(guildId, source.id, source.label, actor, 'delete', del);
        events.push({ guildId, packId: source.id, label: source.label, deleted: true, summary: del, actor });
        return { source, target: this.getPack(guildId, target.id), stats, deletedPack: sourcePack };
      }
      return { source, target: this.getPack(guildId, target.id), stats, deletedPack: null };
    });
  }

  /* ---------------------------------------------------------------- */
  /* 紀錄                                                               */
  /* ---------------------------------------------------------------- */

  audit(guildId, packId, packLabel, actor, action, detail) {
    this.db.prepare(`
      INSERT INTO audit_log (guild_id, pack_id, pack_label, user_id, user_name, action, detail, at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(guildId, packId, packLabel, actor?.id ?? null, actorName(actor), action, detail, Date.now());
  }

  /** 最近的修改紀錄（新到舊） */
  history(guildId, { packId = null, limit = 15 } = {}) {
    const rows = packId === null
      ? this.db.prepare('SELECT * FROM audit_log WHERE guild_id = ? ORDER BY id DESC LIMIT ?').all(guildId, limit)
      : this.db.prepare('SELECT * FROM audit_log WHERE guild_id = ? AND pack_id = ? ORDER BY id DESC LIMIT ?')
        .all(guildId, packId, limit);
    return rows.map((r) => ({
      at: r.at,
      userId: r.user_id,
      userName: r.user_name,
      action: r.action,
      detail: r.detail,
      packId: r.pack_id,
    }));
  }

  /* ---------------------------------------------------------------- */
  /* 備份還原                                                           */
  /* ---------------------------------------------------------------- */

  /** 資料庫是否沒有任何伺服器資料 */
  isEmpty() {
    const { n } = this.db.prepare('SELECT (SELECT COUNT(*) FROM packs) + (SELECT COUNT(*) FROM guilds) AS n').get();
    return n === 0;
  }

  /**
   * 從備份還原（不送出事件）。會先清除資料庫中所有卡包與設定（修改紀錄保留）。
   * @param {{guildId: string, settings: object|null, packs: {id: number|null, pack: object}[]}[]} guilds
   */
  restoreAll(guilds) {
    return transaction(this.db, () => {
      this.db.exec('DELETE FROM answers; DELETE FROM questions; DELETE FROM packs; DELETE FROM guilds;');
      let packCount = 0;
      for (const g of guilds) {
        const idMap = new Map();
        for (const { id, pack } of g.packs) {
          const label = this.uniqueLabel(g.guildId, (pack.label ?? '').trim() || DEFAULT_IMPORT_LABEL);
          const taken = id !== null && this.db.prepare('SELECT 1 FROM packs WHERE id = ?').get(id);
          const newId = this.insertPackRow(g.guildId, { ...pack, label }, { id: taken ? null : id });
          idMap.set(id, newId);
          packCount += 1;
        }
        const s = g.settings ?? {};
        this.writeGuildSettings({
          guildId: g.guildId,
          multiPack: Boolean(s.multiPack) || g.packs.length > 1,
          editorRoleId: s.editorRoleId ?? null,
          defaultPackId: idMap.get(s.defaultPackId) ?? null,
          exportStyle: Object.values(OutputStyle).includes(s.exportStyle) ? s.exportStyle : OutputStyle.ESCAPED,
        });
      }
      return { guilds: guilds.length, packs: packCount };
    });
  }
}

function countImages(packs) {
  return packs.reduce((n, p) => n + (p.imageAnswers?.length ?? 0) + (p.imageQuestions?.length ?? 0), 0);
}

/** 截短過長的文字 */
export function clip(text, max = 60) {
  const s = String(text).replace(/\s+/g, ' ');
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** 列出編號，過多時省略 */
function abbreviate(refs, max = 10) {
  return refs.length > max ? `${refs.slice(0, max).join('、')}…` : refs.join('、');
}
