/**
 * Discord 訊息格式與輸入解析的輔助函式。
 */
import { escapeMarkdown } from 'discord.js';
import { ItemKind, UserError, clip, itemRef, kindName } from './store.js';

/** Discord 單則訊息的長度上限 */
export const MESSAGE_LIMIT = 2000;
export const MAX_REFS = 200;

/** 使用者輸入的文字放進訊息前先跳脫 Markdown */
export function md(text, max = 80) {
  return escapeMarkdown(clip(text, max));
}

/** 項目編號的訊息格式 */
export function refCode(kind, no) {
  return `\`${itemRef(kind, no)}\``;
}

/**
 * 解析項目編號列表，例如「A3, 5 7-9」。
 * @param {string} input
 * @param {'answer'|'question'} kind
 * @returns {number[]}
 */
export function parseItemRefs(input, kind) {
  const expected = kind === ItemKind.ANSWER ? 'a' : 'q';
  const tokens = String(input).split(/[\s,，、;；]+/).filter(Boolean);
  if (!tokens.length) throw new UserError(`請輸入${kindName(kind)}編號`);
  const out = [];
  for (const token of tokens) {
    const m = /^([aq])?(\d+)(?:[-~～－]([aq])?(\d+))?$/i.exec(token);
    if (!m) throw new UserError(`無法辨識「${token}」，請輸入編號，例如 ${itemRef(kind, 3)} 或 7-9`);
    for (const prefix of [m[1], m[3]]) {
      if (prefix && prefix.toLowerCase() !== expected) {
        throw new UserError(`「${token}」不是${kindName(kind)}編號（${kindName(kind)}編號以 ${expected.toUpperCase()} 開頭）`);
      }
    }
    const from = Number(m[2]);
    const to = m[4] === undefined ? from : Number(m[4]);
    if (to < from) throw new UserError(`範圍「${token}」不正確`);
    if (out.length + (to - from + 1) > MAX_REFS) throw new UserError(`一次最多只能指定 ${MAX_REFS} 個項目`);
    for (let n = from; n <= to; n += 1) out.push(n);
  }
  return [...new Set(out)];
}

/**
 * 把多行文字組成訊息，超過長度時省略後面的行。
 * @param {string} head 開頭
 * @param {string[]} lines
 * @param {string} [tail] 結尾（一定保留）
 */
export function joinLines(head, lines, tail = '', limit = MESSAGE_LIMIT) {
  const parts = [head];
  let length = head.length + tail.length + 40;
  let shown = 0;
  for (const line of lines) {
    if (length + line.length + 1 > limit) break;
    parts.push(line);
    length += line.length + 1;
    shown += 1;
  }
  if (shown < lines.length) parts.push(`…另外 ${lines.length - shown} 項`);
  if (tail) parts.push(tail);
  return parts.join('\n');
}

/** 卡包的檔案名稱 */
export function packFileName(label) {
  const base = String(label).trim().replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 80) || 'pack';
  return `${base}.json`;
}

/** Discord 時間戳記 */
export function timestamp(ms, style = 'R') {
  return `<t:${Math.floor(ms / 1000)}:${style}>`;
}

export function styleName(style) {
  return style === 'raw' ? '舊版格式' : '新版格式';
}
