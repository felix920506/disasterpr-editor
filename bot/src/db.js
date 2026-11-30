/**
 * SQLite 資料庫（使用 Node.js 內建的 node:sqlite，不需要額外安裝資料庫伺服器）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const MIGRATIONS = [
  // 1：初始結構
  `
  CREATE TABLE guilds (
    guild_id        TEXT PRIMARY KEY,
    multi_pack      INTEGER NOT NULL DEFAULT 0,
    editor_role_id  TEXT,
    default_pack_id INTEGER,
    export_style    TEXT NOT NULL DEFAULT 'escaped'
  );

  CREATE TABLE packs (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id         TEXT NOT NULL,
    label            TEXT NOT NULL,
    mode             TEXT NOT NULL DEFAULT 'general',
    created_at       INTEGER NOT NULL,
    -- 圖片內容與未知欄位（JSON），匯出時原樣保留
    extra            TEXT NOT NULL DEFAULT '{}',
    next_answer_no   INTEGER NOT NULL DEFAULT 1,
    next_question_no INTEGER NOT NULL DEFAULT 1,
    updated_at       INTEGER NOT NULL,
    updated_by       TEXT
  );
  CREATE UNIQUE INDEX packs_guild_label ON packs(guild_id, label COLLATE NOCASE);

  CREATE TABLE answers (
    pack_id INTEGER NOT NULL REFERENCES packs(id) ON DELETE CASCADE,
    no      INTEGER NOT NULL,
    text    TEXT NOT NULL,
    PRIMARY KEY (pack_id, no)
  );

  CREATE TABLE questions (
    pack_id   INTEGER NOT NULL REFERENCES packs(id) ON DELETE CASCADE,
    no        INTEGER NOT NULL,
    segment_a TEXT NOT NULL,
    segment_b TEXT NOT NULL,
    segment_c TEXT NOT NULL,
    extra     TEXT NOT NULL DEFAULT '{}',
    PRIMARY KEY (pack_id, no)
  );

  CREATE TABLE audit_log (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id   TEXT NOT NULL,
    pack_id    INTEGER,
    pack_label TEXT,
    user_id    TEXT,
    user_name  TEXT,
    action     TEXT NOT NULL,
    detail     TEXT NOT NULL,
    at         INTEGER NOT NULL
  );
  CREATE INDEX audit_log_guild ON audit_log(guild_id, id);
  `,
];

/**
 * 開啟（必要時建立）資料庫並套用結構更新。
 * @param {string} file 資料庫檔案路徑，或 ':memory:'
 */
export function openDatabase(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  if (file !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
  migrate(db);
  return db;
}

function migrate(db) {
  const { user_version: version } = db.prepare('PRAGMA user_version').get();
  for (let v = version; v < MIGRATIONS.length; v += 1) {
    transaction(db, () => {
      db.exec(MIGRATIONS[v]);
      db.exec(`PRAGMA user_version = ${v + 1}`);
    });
  }
}

/**
 * 在交易中執行 fn，發生錯誤時復原。不支援巢狀交易。
 * @template T
 * @param {DatabaseSync} db
 * @param {() => T} fn
 * @returns {T}
 */
export function transaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
