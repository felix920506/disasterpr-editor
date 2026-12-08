/**
 * Discord 互動（slash 指令、訊息右鍵選單、自動完成、按鈕、選單、對話框）處理。
 */
import { randomUUID } from 'node:crypto';
import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  MessageFlags,
  ModalBuilder,
  PermissionFlagsBits,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import {
  CardPackError,
  Severity,
  parseAnswerLines,
  parsePack,
  parseQuestionLines,
  parseQuestionText,
  questionToText,
  serializePack,
  validatePack,
} from '../../js/cardpack.js';
import { isEmptyPage, looksLikeSettings, pageToPack, parseSettings } from '../../js/settings.js';
import {
  ImportMode,
  ItemKind,
  UserError,
  clip,
  isUserFacingError,
  itemRef,
  kindName,
} from './store.js';
import { ISSUES_URL, PRIVACY_URL } from './config.js';
import { redact } from './git.js';
import { MESSAGE_ANSWER_COMMAND } from './commands.js';
import { joinLines, md, packFileName, parseItemRefs, refCode, styleName, timestamp } from './format.js';

export const PAGE_SIZE = 15;
export const MAX_IMPORT_BYTES = 5 * 1024 * 1024;

/** Discord 的訊息長度上限（一般、Nitro）與 slash 指令文字選項上限 */
const DISCORD_TEXT_LIMITS = [2000, 4000, 6000];
const NEAR_LIMIT_MARGIN = 200;

export const PASTE_AS_FILE_HINT =
  '內容較長時，Discord 可能會截斷文字或自動轉成附件。請把內容存成 .json 檔（或 .txt），改用 `file` 選項上傳匯入。';

/** 文字長度是否接近 Discord 的長度上限（很可能被截斷） */
export function nearDiscordLimit(text) {
  const n = String(text).length;
  return DISCORD_TEXT_LIMITS.some((limit) => n >= limit - NEAR_LIMIT_MARGIN && n <= limit);
}
const CONFIRM_TTL_MS = 10 * 60 * 1000;
const COLOR = 0x1e7f7a;
const EPHEMERAL = MessageFlags.Ephemeral;

const KIND_BY_LETTER = { a: ItemKind.ANSWER, q: ItemKind.QUESTION };

/**
 * 取出訊息的文字內容作為答案：提及換成名稱、自訂表情換成 :名稱:，換行與連續空白合併為一個空格。
 * @param {import('discord.js').Message} message
 */
export function messageAnswerText(message) {
  let text = message?.content ?? '';
  try {
    text = message.cleanContent ?? text;
  } catch { /* 頻道資料不完整時使用原始內容 */ }
  return text.replace(/\s+/g, ' ').trim();
}

/** 執行指令的人（用於紀錄） */
export function actorOf(interaction) {
  const m = interaction.member;
  return {
    id: interaction.user.id,
    name: m?.displayName ?? m?.nick ?? interaction.user.globalName ?? interaction.user.username,
  };
}

function canManage(interaction) {
  return Boolean(interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild));
}

function hasRole(member, roleId) {
  const roles = member?.roles;
  if (Array.isArray(roles)) return roles.includes(roleId);
  return Boolean(roles?.cache?.has(roleId));
}

/**
 * @param {{store: import('./store.js').PackStore, mirror: import('./mirror.js').JsonMirror,
 *          git?: import('./git.js').GitSync|null, logger?: Console, fetch?: typeof fetch,
 *          backupStyle?: string, commandIds?: Map<string, string>}} ctx
 */
export function createInteractionHandler(ctx) {
  const { store, mirror, git = null, logger = console, commandIds = new Map() } = ctx;
  const fetchImpl = ctx.fetch ?? globalThis.fetch;
  const pending = new Map();

  /* -------------------------------------------------------------- */
  /* 共用                                                            */
  /* -------------------------------------------------------------- */

  function requireEditor(i) {
    const { editorRoleId } = store.getGuildSettings(i.guildId);
    if (!editorRoleId || canManage(i) || hasRole(i.member, editorRoleId)) return;
    throw new UserError(`只有 <@&${editorRoleId}> 身分組的成員可以修改卡包`);
  }

  function requireManager(i) {
    if (!canManage(i)) throw new UserError('需要「管理伺服器」權限才能修改設定');
  }

  function packOpt(i, name = 'pack') {
    return i.options.getString(name);
  }

  function packAttachment(pack, style) {
    return new AttachmentBuilder(Buffer.from(serializePack(pack, { style }), 'utf8'), {
      name: packFileName(pack.label),
    });
  }

  function savePending(entry) {
    const now = Date.now();
    for (const [key, value] of pending) if (value.expires < now) pending.delete(key);
    const token = randomUUID().slice(0, 12);
    pending.set(token, { ...entry, expires: now + CONFIRM_TTL_MS });
    return token;
  }

  function confirmRow(token, label) {
    return new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`cf:${token}`).setLabel(label).setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId(`cx:${token}`).setLabel('取消').setStyle(ButtonStyle.Secondary),
    );
  }

  function singleRef(input, kind) {
    const nos = parseItemRefs(input, kind);
    if (nos.length !== 1) throw new UserError(`請只指定一個${kindName(kind)}`);
    return nos[0];
  }

  async function reportError(i, err) {
    const userFacing = isUserFacingError(err);
    if (!userFacing) logger.error(err);
    const content = userFacing ? `❌ ${err.message}` : '❌ 發生未預期的錯誤，請稍後再試';
    try {
      if (i.isAutocomplete?.()) return;
      if (i.deferred && !i.replied) await i.editReply({ content, embeds: [], components: [] });
      else if (i.replied) await i.followUp({ content, flags: EPHEMERAL });
      else await i.reply({ content, flags: EPHEMERAL });
    } catch (replyErr) {
      logger.error(replyErr);
    }
  }

  /* -------------------------------------------------------------- */
  /* /pack                                                           */
  /* -------------------------------------------------------------- */

  const packCommands = {
    async list(i) {
      const settings = store.getGuildSettings(i.guildId);
      const packs = store.listPacks(i.guildId);
      if (!packs.length) {
        await i.reply({
          content: settings.multiPack
            ? '還沒有任何卡包，用 `/pack create` 建立，或用 `/pack import` 匯入。'
            : '還沒有卡包。用 `/answer add` 或 `/question add` 新增內容時會自動建立，也可以用 `/pack import` 匯入。',
          flags: EPHEMERAL,
        });
        return;
      }
      const lines = packs.map((p) => [
        `**${md(p.label)}**${p.isDefault && settings.multiPack ? '　⭐ 預設' : ''}`,
        `-# ID ${p.id} · ${p.answers} 個答案 · ${p.questions} 個題目 · 最後修改 ${timestamp(p.updatedAt)}${p.updatedBy ? `（${md(p.updatedBy, 32)}）` : ''}`,
      ].join('\n'));
      const embed = new EmbedBuilder()
        .setColor(COLOR)
        .setTitle(`卡包列表（${packs.length} 個）`)
        .setDescription(joinLines('', lines, '', 4000).trim())
        .setFooter({ text: settings.multiPack ? '多卡包模式' : '單一卡包模式' });
      await i.reply({ embeds: [embed], flags: EPHEMERAL });
    },

    async info(i) {
      const meta = store.resolvePack(i.guildId, packOpt(i));
      const pack = store.loadPack(meta.id);
      const issues = validatePack(pack);
      const errors = issues.filter((x) => x.severity === Severity.ERROR);
      const warnings = issues.filter((x) => x.severity === Severity.WARNING);
      const describe = (x) => {
        if (x.kind === 'pack') return x.message;
        const kind = x.kind === 'answer' ? ItemKind.ANSWER : ItemKind.QUESTION;
        const no = store.listItems(meta.id, kind, { offset: x.index, limit: 1 }).items[0]?.no;
        return `${itemRef(kind, no ?? x.index + 1)}：${x.message}`;
      };
      const embed = new EmbedBuilder()
        .setColor(COLOR)
        .setTitle(clip(meta.label, 250))
        .addFields(
          { name: '答案', value: `${meta.answers} 個`, inline: true },
          { name: '題目', value: `${meta.questions} 個`, inline: true },
          { name: 'ID', value: String(meta.id), inline: true },
          { name: '最後修改', value: `${timestamp(meta.updatedAt)}${meta.updatedBy ? `　${md(meta.updatedBy, 32)}` : ''}` },
        );
      const images = (pack.imageAnswers?.length ?? 0) + (pack.imageQuestions?.length ?? 0);
      if (images) embed.addFields({ name: '圖片內容', value: `${images} 項（無法編輯，匯出時會原樣保留）` });
      const check = [
        ...errors.map((x) => `❌ ${describe(x)}`),
        ...warnings.map((x) => `⚠️ ${describe(x)}`),
      ];
      embed.addFields({
        name: '檢查結果',
        value: check.length ? joinLines('', check.map((s) => md(s, 120)), '', 1000).trim() : '✅ 沒有問題',
      });
      await i.reply({ embeds: [embed], flags: EPHEMERAL });
    },

    async create(i) {
      requireEditor(i);
      const actor = actorOf(i);
      const meta = store.createPack(i.guildId, i.options.getString('name', true), actor);
      await i.reply(`🆕 **${md(actor.name, 32)}** 建立了卡包「${md(meta.label)}」`);
    },

    async rename(i) {
      requireEditor(i);
      const actor = actorOf(i);
      const before = store.resolvePack(i.guildId, packOpt(i));
      const meta = store.renamePack(i.guildId, before.id, i.options.getString('name', true), actor);
      await i.reply(`✏️ **${md(actor.name, 32)}** 將卡包「${md(before.label)}」改名為「${md(meta.label)}」`);
    },

    async delete(i) {
      requireEditor(i);
      const meta = store.resolvePack(i.guildId, packOpt(i));
      const token = savePending({ action: 'delete', guildId: i.guildId, userId: i.user.id, packId: meta.id });
      await i.reply({
        content: `確定要刪除卡包「${md(meta.label)}」嗎？（${meta.answers} 個答案、${meta.questions} 個題目）\n刪除後會在頻道中附上備份檔，可用 \`/pack import\` 匯入還原。`,
        components: [confirmRow(token, '刪除')],
        flags: EPHEMERAL,
      });
    },

    async export(i) {
      const meta = store.resolvePack(i.guildId, packOpt(i));
      const { pack, json, style } = store.exportPack(i.guildId, meta.id, i.options.getString('style'));
      const head = `📦 「${md(meta.label)}」（${meta.answers} 個答案、${meta.questions} 個題目，${styleName(style)}）`;
      const fits = head.length + json.length + 20 <= 2000 && !json.includes('```');
      await i.reply({
        content: fits ? `${head}\n複製以下文字，到遊戲中匯入：\n\`\`\`json\n${json}\n\`\`\`` : `${head}\n下載附件後，把檔案內容複製到遊戲中匯入。`,
        files: [packAttachment(pack, style)],
        flags: i.options.getBoolean('public') ? undefined : EPHEMERAL,
      });
    },

    async import(i) {
      requireEditor(i);
      await i.deferReply({ flags: EPHEMERAL });
      const text = await readImportText(i);
      const { packs, notices } = parseImportWithHint(text, !!i.options.getString('text'));
      const settings = store.getGuildSettings(i.guildId);
      const existing = store.listPacks(i.guildId);
      const mode = i.options.getString('mode') ??
        (settings.multiPack || !existing.length ? ImportMode.NEW : ImportMode.APPEND);
      const target = packOpt(i);
      const label = i.options.getString('name');

      if (mode === ImportMode.REPLACE) {
        if (packs.length !== 1) throw new UserError('取代現有卡包時，檔案中只能有一個卡包');
        const meta = store.resolvePack(i.guildId, target);
        const token = savePending({
          action: 'replace', guildId: i.guildId, userId: i.user.id, packId: meta.id, packs, notices,
        });
        await i.editReply({
          content: `確定要以匯入的內容（${packs[0].answers.length} 個答案、${packs[0].questions.length} 個題目）取代「${md(meta.label)}」的所有題目與答案嗎？\n目前的 ${meta.answers} 個答案、${meta.questions} 個題目會被刪除，取代前的內容會附在頻道訊息中。`,
          components: [confirmRow(token, '取代')],
        });
        return;
      }

      const result = store.importPacks(i.guildId, packs, { mode, target, label }, actorOf(i));
      await i.editReply('✅ 匯入完成');
      await i.followUp(importMessage(i, result, packs, notices));
    },

    async merge(i) {
      requireEditor(i);
      const source = store.findPack(i.guildId, i.options.getString('source', true));
      if (!source) throw new UserError(`找不到卡包「${i.options.getString('source', true)}」`);
      const target = store.resolvePack(i.guildId, packOpt(i, 'target'));
      const actor = actorOf(i);
      const r = store.mergePacks(i.guildId, source.id, target.id, {
        deleteSource: i.options.getBoolean('delete-source') ?? false,
      }, actor);
      const lines = [
        `🔀 **${md(actor.name, 32)}** 將「${md(source.label)}」合併到「${md(target.label)}」`,
        `新增 ${r.stats.answers} 個答案、${r.stats.questions} 個題目（略過重複的 ${r.stats.skippedAnswers} 個答案、${r.stats.skippedQuestions} 個題目）`,
      ];
      if (r.deletedPack) lines.push(`已刪除來源卡包「${md(source.label)}」，附件為刪除前的備份。`);
      await i.reply({
        content: lines.join('\n'),
        files: r.deletedPack ? [packAttachment(r.deletedPack, store.getGuildSettings(i.guildId).exportStyle)] : [],
      });
    },

    async history(i) {
      const ref = packOpt(i);
      const meta = ref ? store.resolvePack(i.guildId, ref) : null;
      const entries = store.history(i.guildId, { packId: meta?.id ?? null, limit: 20 });
      if (!entries.length) {
        await i.reply({ content: '還沒有任何修改紀錄', flags: EPHEMERAL });
        return;
      }
      const lines = entries.map((e) => `${timestamp(e.at)} **${md(e.userName ?? '系統', 32)}**：${md(e.detail, 150)}`);
      const embed = new EmbedBuilder()
        .setColor(COLOR)
        .setTitle(meta ? `「${clip(meta.label, 200)}」的修改紀錄` : '最近的修改紀錄')
        .setDescription(joinLines('', lines, '', 4000).trim());
      await i.reply({ embeds: [embed], flags: EPHEMERAL });
    },
  };

  async function readImportText(i) {
    const file = i.options.getAttachment('file');
    const text = i.options.getString('text');
    if (file && text) throw new UserError('請只提供檔案（file）或文字（text）其中一種');
    if (text) return text;
    if (!file) throw new UserError('請附上卡包檔案（file），或貼上遊戲匯出的文字（text）');
    if (file.size > MAX_IMPORT_BYTES) throw new UserError('檔案太大（上限 5 MB）');
    let res;
    try {
      res = await fetchImpl(file.url);
    } catch {
      throw new UserError('無法下載附件，請稍後再試');
    }
    if (!res.ok) throw new UserError('無法下載附件，請稍後再試');
    return res.text();
  }

  /** 解析貼上的文字時，若長度接近 Discord 上限，提示改用檔案匯入 */
  function parseImportWithHint(text, pasted) {
    try {
      return parseImport(text);
    } catch (err) {
      if (pasted && err instanceof CardPackError && nearDiscordLimit(text)) {
        throw new CardPackError(`${err.message}\n💡 ${PASTE_AS_FILE_HINT}`, { cause: err });
      }
      throw err;
    }
  }

  /** 解析卡包 JSON 或遊戲設定檔 */
  function parseImport(text) {
    try {
      const { pack, notices } = parsePack(text);
      return { packs: [pack], notices };
    } catch (err) {
      if (!(err instanceof CardPackError)) throw err;
      let data;
      try {
        data = JSON.parse(String(text).replace(/^﻿/, ''));
      } catch {
        throw err;
      }
      if (!looksLikeSettings(data)) throw err;
      const doc = parseSettings(text);
      const packs = doc.pages.filter((p) => !isEmptyPage(p)).map((p) => pageToPack(p));
      if (!packs.length) throw new UserError('遊戲設定檔中沒有任何文字卡包');
      return { packs, notices: [`從遊戲設定檔讀取到 ${packs.length} 個卡包`] };
    }
  }

  function importMessage(i, result, packs, notices) {
    const who = `**${md(actorOf(i).name, 32)}**`;
    const lines = [];
    if (result.mode === ImportMode.NEW) {
      lines.push(`📥 ${who} 匯入了 ${result.created.length} 個新卡包：`);
      for (const p of result.created) lines.push(`• 「${md(p.label)}」（${p.answers} 個答案、${p.questions} 個題目）`);
    } else if (result.mode === ImportMode.APPEND) {
      const s = result.stats;
      lines.push(`📥 ${who} 匯入內容到「${md(result.pack.label)}」：新增 ${s.answers} 個答案、${s.questions} 個題目`);
      if (s.skippedAnswers || s.skippedQuestions) {
        lines.push(`略過已存在的 ${s.skippedAnswers} 個答案、${s.skippedQuestions} 個題目`);
      }
      if (result.ignoredImages) lines.push(`⚠️ 加入現有卡包時不會匯入圖片內容（${result.ignoredImages} 項）`);
    } else {
      lines.push(`📥 ${who} 以匯入內容取代了「${md(result.pack.label)}」：現有 ${result.pack.answers} 個答案、${result.pack.questions} 個題目（原有 ${result.before.answers} 個答案、${result.before.questions} 個題目）`);
    }
    for (const n of notices) lines.push(`-# ${md(n, 200)}`);
    const problems = packs.reduce(
      (n, p) => n + validatePack(p).filter((x) => x.severity === Severity.ERROR).length, 0,
    );
    if (problems) lines.push(`⚠️ 匯入的內容有 ${problems} 個不符合規則的項目，可用 \`/pack info\` 查看`);
    return joinLines(lines[0], lines.slice(1));
  }

  /* -------------------------------------------------------------- */
  /* /answer、/question                                              */
  /* -------------------------------------------------------------- */

  function listView(guildId, packId, kind, page, query) {
    const meta = store.getPack(guildId, packId);
    if (!meta) throw new UserError('找不到指定的卡包，可能已被刪除');
    const { total } = store.listItems(meta.id, kind, { query, limit: 0 });
    const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    const p = Math.min(Math.max(1, page), pages);
    const { items } = store.listItems(meta.id, kind, { query, offset: (p - 1) * PAGE_SIZE, limit: PAGE_SIZE });
    const noun = kindName(kind);
    const lines = items.map((it) => `${refCode(kind, it.no)} ${md(it.text, 200)}`);
    const embed = new EmbedBuilder()
      .setColor(COLOR)
      .setTitle(`「${clip(meta.label, 200)}」的${noun}`)
      .setDescription(lines.length
        ? joinLines('', lines, '', 4000).trim()
        : query ? '找不到符合的項目' : `還沒有任何${noun}，用 \`/${kind} add\` 新增`)
      .setFooter({ text: `共 ${total} 個 · 第 ${p}/${pages} 頁${query ? ` · 搜尋：${clip(query, 50)}` : ''}` });
    const components = [];
    if (pages > 1) {
      const q = clip(query ?? '', 40);
      const id = (n) => `pg:${kind[0]}:${meta.id}:${n}:${q}`;
      components.push(new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(id(p - 1)).setLabel('上一頁').setStyle(ButtonStyle.Secondary).setDisabled(p <= 1),
        new ButtonBuilder().setCustomId(id(p + 1)).setLabel('下一頁').setStyle(ButtonStyle.Secondary).setDisabled(p >= pages),
      ));
    }
    return { embeds: [embed], components };
  }

  /** 新增項目並回覆結果 */
  async function addAndReply(i, packRef, kind, items, parseErrors = [], { source = null, multipleHint = false } = {}) {
    const actor = actorOf(i);
    // 選單等已回應過的互動改用 followUp
    const send = (p) => (i.replied || i.deferred ? i.followUp(p) : i.reply(p));
    const meta = store.resolvePack(i.guildId, packRef, { createIfMissing: true, actor });
    const r = store.addItems(i.guildId, meta.id, kind, items, actor);
    const noun = kindName(kind);
    const lines = [
      ...r.added.map((a) => `${refCode(kind, a.no)} ${md(a.text, 150)}`),
      ...r.duplicates.map((d) => `↩️ 已有 ${refCode(kind, d.no)}，略過：${md(d.text)}`),
      ...r.invalid.map((x) => `⚠️ ${md(x.text || '（空白）')}：${x.message}`),
      ...parseErrors.map((e) => `⚠️ 第 ${e.line} 行「${md(e.text, 40)}」：${e.message}`),
    ];
    if (!r.added.length) {
      await send({ content: joinLines(`沒有新增任何${noun}：`, lines), flags: EPHEMERAL });
      return;
    }
    await send(joinLines(
      `✅ **${md(actor.name, 32)}** 在「${md(r.pack.label)}」新增了 ${r.added.length} 個${noun}：`,
      lines,
      [
        source ? `-# 來自 ${source}` : '',
        multipleHint ? `-# 要一次新增多個，可用 ${cmd(`${kind} add`)} 並選擇 \`multiple: True\`，在對話框中每行輸入一個` : '',
      ].filter(Boolean).join('\n'),
    ));
  }

  /* -------------------------------------------------------------- */
  /* 訊息右鍵選單：新增為答案                                        */
  /* -------------------------------------------------------------- */

  async function answerFromMessage(i) {
    requireEditor(i);
    const message = i.targetMessage;
    const text = messageAnswerText(message);
    if (!text) throw new UserError('這則訊息沒有文字內容可以新增為答案');
    const source = message.url ?? null;

    // 單一卡包、已設定預設卡包、或只有一個卡包時直接新增；有多個卡包且沒有預設卡包時讓操作者選擇
    let packs = [];
    try {
      store.resolvePack(i.guildId);
    } catch (err) {
      if (!(err instanceof UserError)) throw err;
      packs = store.listPacks(i.guildId);
      // 還沒有卡包時交給 addAndReply：單一卡包模式會自動建立，多卡包模式會說明如何建立
    }
    if (packs.length > 1) {
      const token = savePending({ action: 'add-answer', guildId: i.guildId, userId: i.user.id, text, source });
      const menu = new StringSelectMenuBuilder()
        .setCustomId(`ps:${token}`)
        .setPlaceholder('選擇要加入的卡包')
        .addOptions(packs.slice(0, 25).map((p) => ({
          label: clip(p.label, 100),
          description: `${p.answers} 個答案、${p.questions} 個題目`,
          value: String(p.id),
        })));
      await i.reply({
        content: joinLines(`要把這個答案加入哪個卡包？\n> ${md(text, 300)}`, packs.length > 25
          ? ['-# 只列出前 25 個卡包；管理員可以用 /config default-pack 設定預設卡包'] : []),
        components: [new ActionRowBuilder().addComponents(menu)],
        flags: EPHEMERAL,
      });
      return;
    }
    await addAndReply(i, null, ItemKind.ANSWER, [text], [], { source });
  }

  async function onSelect(i) {
    const [type, token] = i.customId.split(':');
    if (type !== 'ps') return;
    const entry = await takePending(i, token);
    if (!entry) return;
    requireEditor(i);
    const meta = store.getPack(i.guildId, Number(i.values[0]));
    if (!meta) throw new UserError('找不到指定的卡包，可能已被刪除');
    await i.update({ content: `已選擇「${md(meta.label)}」。`, components: [] });
    await addAndReply(i, String(meta.id), ItemKind.ANSWER, [entry.text], [], { source: entry.source });
  }

  /** 取出待確認的操作；過期或不是本人時回應並回傳 null */
  async function takePending(i, token) {
    const entry = pending.get(token);
    if (!entry || entry.expires < Date.now() || entry.guildId !== i.guildId) {
      pending.delete(token);
      await i.update({ content: '這個操作已經過期，請重新執行指令。', components: [] });
      return null;
    }
    if (entry.userId !== i.user.id) throw new UserError('只有執行指令的人可以操作');
    pending.delete(token);
    return entry;
  }

  function textModal(customId, title, label, value = '', placeholder = '') {
    const input = new TextInputBuilder()
      .setCustomId('content')
      .setLabel(label)
      .setStyle(TextInputStyle.Paragraph)
      .setRequired(true)
      .setMaxLength(4000);
    if (value) input.setValue(value);
    if (placeholder) input.setPlaceholder(placeholder);
    return new ModalBuilder()
      .setCustomId(customId)
      .setTitle(clip(title, 45))
      .addComponents(new ActionRowBuilder().addComponents(input));
  }

  function itemCommands(kind) {
    const noun = kindName(kind);
    const parseOne = (text) => (kind === ItemKind.ANSWER ? text : parseQuestionText(text.trim()));
    return {
      async add(i) {
        requireEditor(i);
        const text = i.options.getString('text');
        const multiple = i.options.getBoolean('multiple') ?? false;
        const ref = packOpt(i);
        if (text && !multiple) {
          await addAndReply(i, ref, kind, [parseOne(text)], [], { multipleHint: true });
          return;
        }
        let packId = 0; // 0：送出時再決定（單一卡包模式下還沒有卡包時自動建立）
        try {
          packId = store.resolvePack(i.guildId, ref).id;
        } catch (err) {
          if (ref || store.listPacks(i.guildId).length) throw err;
        }
        await i.showModal(textModal(
          `md:add:${kind[0]}:${packId}`,
          `一次新增多個${noun}`,
          kind === ItemKind.ANSWER ? '每行一個答案，可一次貼上多行' : '每行一個題目，用 ___ 表示填答處',
          text ?? '',
          kind === ItemKind.ANSWER ? '貓咪\n一台會飛的車' : '今天的___要感謝___。\n___是誰的錯？',
        ));
      },

      async list(i) {
        const meta = store.resolvePack(i.guildId, packOpt(i));
        const view = listView(i.guildId, meta.id, kind, i.options.getInteger('page') ?? 1, i.options.getString('search') ?? '');
        await i.reply({ ...view, flags: EPHEMERAL });
      },

      async edit(i) {
        requireEditor(i);
        const meta = store.resolvePack(i.guildId, packOpt(i));
        const no = singleRef(i.options.getString('item', true), kind);
        const text = i.options.getString('text');
        if (text) {
          await editAndReply(i, meta.id, kind, no, parseOne(text));
          return;
        }
        const item = store.getItem(meta.id, kind, no);
        if (!item) throw new UserError(`「${meta.label}」中找不到 ${itemRef(kind, no)}`);
        await i.showModal(textModal(
          `md:edit:${kind[0]}:${meta.id}:${no}`,
          `修改${noun} ${itemRef(kind, no)}`,
          kind === ItemKind.ANSWER ? '答案' : '題目（用 ___ 表示填答處）',
          kind === ItemKind.ANSWER ? item.text : questionToText(item.question, '___'),
        ));
      },

      async remove(i) {
        requireEditor(i);
        const actor = actorOf(i);
        const meta = store.resolvePack(i.guildId, packOpt(i));
        const nos = parseItemRefs(i.options.getString('items', true), kind);
        const r = store.removeItems(i.guildId, meta.id, kind, nos, actor);
        const missing = r.missing.length ? `找不到：${r.missing.map((n) => itemRef(kind, n)).join('、')}` : '';
        if (!r.removed.length) throw new UserError(`「${meta.label}」中${missing || `找不到指定的${noun}`}`);
        await i.reply(joinLines(
          `🗑️ **${md(actor.name, 32)}** 從「${md(meta.label)}」刪除了 ${r.removed.length} 個${noun}：`,
          r.removed.map((x) => `~~${itemRef(kind, x.no)}~~ ${md(x.text, 150)}`),
          missing,
        ));
      },
    };
  }

  async function editAndReply(i, packId, kind, no, value) {
    const actor = actorOf(i);
    const r = store.editItem(i.guildId, packId, kind, no, value, actor);
    if (!r.changed) {
      await i.reply({ content: '內容沒有變更', flags: EPHEMERAL });
      return;
    }
    await i.reply([
      `✏️ **${md(actor.name, 32)}** 修改了「${md(r.pack.label)}」的 ${refCode(kind, no)}`,
      `修改前：${md(r.before.text, 300)}`,
      `修改後：${md(r.after.text, 300)}`,
    ].join('\n'));
  }

  /* -------------------------------------------------------------- */
  /* /config                                                         */
  /* -------------------------------------------------------------- */

  const configCommands = {
    async show(i) {
      const s = store.getGuildSettings(i.guildId);
      const def = s.defaultPackId ? store.getPack(i.guildId, s.defaultPackId) : null;
      const backup = [`JSON 備份：\`${mirror.dir}\``];
      if (git) {
        const st = git.status;
        backup.push(git.remote ? `Git 遠端：\`${redact(git.remote)}\`（${git.branch}）` : 'Git：只在本機提交（未設定遠端）');
        if (st.lastCommitAt) backup.push(`最後提交：${timestamp(st.lastCommitAt)}（${st.lastCommit}）`);
        if (st.lastPushAt) backup.push(`最後推送：${timestamp(st.lastPushAt)}`);
        if (st.lastError) backup.push(`⚠️ 最近一次同步失敗（${timestamp(st.lastError.at)}）：${md(st.lastError.message, 300)}`);
      } else {
        backup.push('Git 同步：未啟用');
      }
      const embed = new EmbedBuilder()
        .setColor(COLOR)
        .setTitle('機器人設定')
        .addFields(
          { name: '卡包模式', value: s.multiPack ? '多個卡包' : '單一卡包', inline: true },
          { name: '可以修改卡包的成員', value: s.editorRoleId ? `<@&${s.editorRoleId}>` : '所有成員', inline: true },
          { name: '匯出格式', value: styleName(s.exportStyle), inline: true },
          { name: '預設卡包', value: def ? md(def.label) : '未設定' },
          { name: '備份', value: backup.join('\n') },
        );
      await i.reply({ embeds: [embed], flags: EPHEMERAL });
    },

    async 'multi-pack'(i) {
      const enabled = i.options.getBoolean('enabled', true);
      store.updateGuildSettings(i.guildId, { multiPack: enabled }, actorOf(i));
      await i.reply(enabled
        ? '⚙️ 已開放多個卡包。用 `/pack create` 建立新卡包，用 `/config default-pack` 設定預設卡包。'
        : '⚙️ 已改為單一卡包模式。');
    },

    async 'editor-role'(i) {
      const role = i.options.getRole('role');
      const roleId = role && role.id !== i.guildId ? role.id : null;
      store.updateGuildSettings(i.guildId, { editorRoleId: roleId }, actorOf(i));
      await i.reply(roleId ? `⚙️ 現在只有 <@&${roleId}> 身分組（與管理員）可以修改卡包。` : '⚙️ 現在所有成員都可以修改卡包。');
    },

    async 'default-pack'(i) {
      const ref = i.options.getString('pack', true);
      const meta = store.findPack(i.guildId, ref);
      if (!meta) throw new UserError(`找不到卡包「${ref}」`);
      store.updateGuildSettings(i.guildId, { defaultPackId: meta.id }, actorOf(i));
      await i.reply(`⚙️ 預設卡包已設為「${md(meta.label)}」。`);
    },

    async 'export-style'(i) {
      const style = i.options.getString('style', true);
      store.updateGuildSettings(i.guildId, { exportStyle: style }, actorOf(i));
      await i.reply({ content: `⚙️ 匯出卡包時預設使用${styleName(style)}。`, flags: EPHEMERAL });
    },

    async backup(i) {
      await i.deferReply({ flags: EPHEMERAL });
      const stats = mirror.syncAll(store);
      const lines = [`✅ 已寫出 JSON 備份：${stats.packs} 個卡包（${stats.written} 個檔案有更新、移除 ${stats.removed} 個多餘檔案）`];
      if (git) {
        git.schedule(`手動同步備份（${actorOf(i).name}）`);
        try {
          const r = await git.flush();
          lines.push(r.committed ? `✅ 已提交到 Git（${git.status.lastCommit}）` : 'Git：沒有需要提交的變更');
          if (r.pushed) lines.push(`✅ 已推送到遠端（${git.branch}）`);
        } catch (err) {
          lines.push(`❌ Git 同步失敗：${md(err.message, 1000)}`);
        }
      }
      await i.editReply(lines.join('\n'));
    },
  };

  /* -------------------------------------------------------------- */
  /* /help                                                           */
  /* -------------------------------------------------------------- */

  /** 指令的顯示方式：知道 ID 時用可點擊的指令提及，否則用程式碼格式 */
  function cmd(full) {
    const id = commandIds.get(full.split(' ')[0]);
    return id ? `</${full}:${id}>` : `\`/${full}\``;
  }

  async function help(i) {
    const s = store.getGuildSettings(i.guildId);
    const packs = store.listPacks(i.guildId);
    const def = s.defaultPackId ? packs.find((p) => p.id === s.defaultPackId) : null;
    const canEdit = !s.editorRoleId || canManage(i) || hasRole(i.member, s.editorRoleId);
    const subs = (name, list) => list.map((sub) => cmd(`${name} ${sub}`)).join(' ');

    const status = [
      `卡包模式：**${s.multiPack ? '多個卡包' : '單一卡包'}**（目前有 ${packs.length} 個卡包）`,
      s.multiPack
        ? (def ? `預設卡包：「${md(def.label)}」，指令未指定卡包時使用` : '未設定預設卡包，請在指令的 `pack` 選項選擇卡包')
        : '所有指令都使用同一個卡包，不需要選擇',
      canEdit
        ? (s.editorRoleId ? `✅ 你可以修改卡包（限 <@&${s.editorRoleId}> 身分組）` : '✅ 所有成員都可以修改卡包')
        : `👀 你可以查看與匯出卡包；只有 <@&${s.editorRoleId}> 身分組的成員可以修改`,
    ];

    const embed = new EmbedBuilder()
      .setColor(COLOR)
      .setTitle('災難公關卡包機器人：使用說明')
      .setDescription(status.join('\n'))
      .addFields(
        {
          name: '答案',
          value: [
            `${cmd('answer add')} 新增一個（填 \`text\`），或選 \`multiple: True\` 開啟對話框，一次貼上多行、每行一個`,
            `${cmd('answer list')} 列出與搜尋`,
            `${cmd('answer edit')} 修改　${cmd('answer remove')} 刪除（可一次刪除多個，如 \`A3, A5, 7-9\`）`,
            '對訊息按右鍵（手機版長按）→「應用程式」→「新增為答案」：把訊息文字直接加入卡包',
          ].join('\n'),
        },
        {
          name: '題目',
          value: [
            `${subs('question', ['add', 'list', 'edit', 'remove'])}（\`add\` 同樣可選 \`multiple: True\` 一次新增多個）`,
            '用 `___`（三個底線）表示填答處，每題 1～2 個，例如 `今天的___要感謝___。`',
          ].join('\n'),
        },
        {
          name: '卡包',
          value: [
            `${cmd('pack list')} 列出所有卡包　${cmd('pack info')} 資訊與檢查結果`,
            `${cmd('pack export')} 匯出，可貼到遊戲中匯入　${cmd('pack import')} 匯入卡包 JSON 或 settings.json`,
            '-# 卡包內容較長時，貼上的文字可能被 Discord 截斷，請存成檔案後用 `file` 選項上傳',
            `${subs('pack', ['create', 'rename', 'delete', 'merge'])} 建立、改名、刪除、合併`,
            `${cmd('pack history')} 查看誰改了什麼`,
          ].join('\n'),
        },
        {
          name: '小提示',
          value: [
            '• 每個答案和題目都有固定編號（`A12`、`Q3`），刪除其他項目時不會改變',
            '• 修改、刪除時可以在選項中輸入文字搜尋，從清單中選擇',
            '• 新增時會自動略過卡包中已有的內容',
          ].join('\n'),
        },
      )
      .setFooter({ text: '完整說明：github.com/felix920506/disasterpr-editor/blob/main/bot/README.md' });

    if (canManage(i)) {
      embed.addFields({
        name: '管理員設定',
        value: [
          `${cmd('config show')} 查看設定與備份狀態`,
          `${cmd('config multi-pack')} 開放多個卡包　${cmd('config default-pack')} 預設卡包`,
          `${cmd('config editor-role')} 限制可修改的身分組　${cmd('config export-style')} 匯出格式`,
          `${cmd('config backup')} 立即備份並同步到 Git`,
        ].join('\n'),
      });
    }
    const links = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setLabel('回報問題').setStyle(ButtonStyle.Link).setURL(ISSUES_URL),
      new ButtonBuilder().setLabel('隱私權政策').setStyle(ButtonStyle.Link).setURL(PRIVACY_URL),
    );
    await i.reply({ embeds: [embed], components: [links], flags: EPHEMERAL });
  }

  const commandTable = {
    pack: packCommands,
    answer: itemCommands(ItemKind.ANSWER),
    question: itemCommands(ItemKind.QUESTION),
    config: configCommands,
  };

  /* -------------------------------------------------------------- */
  /* 自動完成                                                        */
  /* -------------------------------------------------------------- */

  function autocompleteChoices(i) {
    const focused = i.options.getFocused(true);
    const query = String(focused.value ?? '').trim();

    if (['pack', 'source', 'target'].includes(focused.name)) {
      const q = query.toLowerCase();
      return store.listPacks(i.guildId)
        .filter((p) => !q || p.label.toLowerCase().includes(q) || String(p.id) === q)
        .slice(0, 25)
        .map((p) => ({
          name: clip(`${p.label}（${p.answers} 個答案、${p.questions} 個題目）${p.isDefault ? ' ⭐' : ''}`, 100),
          value: String(p.id),
        }));
    }

    if (focused.name === 'item' || focused.name === 'items') {
      const kind = i.commandName === 'answer' ? ItemKind.ANSWER : ItemKind.QUESTION;
      let packId;
      try {
        packId = store.resolvePack(i.guildId, i.options.getString('pack')).id;
      } catch {
        return [];
      }
      // items：只搜尋最後一個逗號之後的文字，前面的保留
      let prefix = '';
      let term = query;
      if (focused.name === 'items') {
        const cut = Math.max(query.lastIndexOf(','), query.lastIndexOf('，'));
        prefix = cut >= 0 ? `${query.slice(0, cut + 1).trim()} ` : '';
        term = query.slice(cut + 1).trim();
      }
      const results = [];
      const byNo = /^[aq]?(\d+)$/i.exec(term);
      if (byNo) {
        const item = store.getItem(packId, kind, Number(byNo[1]));
        if (item) results.push(item);
      }
      for (const item of store.listItems(packId, kind, { query: term, limit: 25 }).items) {
        if (!results.some((r) => r.no === item.no)) results.push(item);
      }
      return results.slice(0, 25).map((it) => {
        const value = `${prefix}${itemRef(kind, it.no)}`;
        return { name: clip(`${itemRef(kind, it.no)}　${it.text}`, 100), value: clip(value, 100) };
      });
    }
    return [];
  }

  /* -------------------------------------------------------------- */
  /* 按鈕與對話框                                                    */
  /* -------------------------------------------------------------- */

  async function onButton(i) {
    const [type, ...rest] = i.customId.split(':');
    if (type === 'pg') {
      const [letter, packId, page, ...query] = rest;
      await i.update(listView(i.guildId, Number(packId), KIND_BY_LETTER[letter], Number(page), query.join(':')));
      return;
    }
    if (type !== 'cf' && type !== 'cx') return;
    const token = rest[0];
    const entry = pending.get(token);
    if (!entry || entry.expires < Date.now() || entry.guildId !== i.guildId) {
      pending.delete(token);
      await i.update({ content: '這個確認已經過期，請重新執行指令。', components: [] });
      return;
    }
    if (entry.userId !== i.user.id) throw new UserError('只有執行指令的人可以確認');
    pending.delete(token);
    if (type === 'cx') {
      await i.update({ content: '已取消。', components: [] });
      return;
    }
    requireEditor(i);
    const actor = actorOf(i);
    const style = store.getGuildSettings(i.guildId).exportStyle;

    if (entry.action === 'delete') {
      const { meta, pack } = store.deletePack(i.guildId, entry.packId, actor);
      await i.update({ content: `已刪除「${md(meta.label)}」。`, components: [] });
      await i.followUp({
        content: `🗑️ **${md(actor.name, 32)}** 刪除了卡包「${md(meta.label)}」（${meta.answers} 個答案、${meta.questions} 個題目）。\n附件為刪除前的備份，可用 \`/pack import\` 匯入還原。`,
        files: [packAttachment(pack, style)],
      });
      return;
    }

    if (entry.action === 'replace') {
      const before = store.getPack(i.guildId, entry.packId);
      if (!before) throw new UserError('找不到指定的卡包，可能已被刪除');
      const previous = store.loadPack(before.id);
      const result = store.importPacks(i.guildId, entry.packs, {
        mode: ImportMode.REPLACE, target: String(entry.packId),
      }, actor);
      await i.update({ content: '✅ 匯入完成', components: [] });
      await i.followUp({
        content: `${importMessage(i, result, entry.packs, entry.notices)}\n-# 附件為取代前的內容`,
        files: [packAttachment(previous, style)],
      });
    }
  }

  async function onModal(i) {
    const [type, action, letter, packIdText, noText] = i.customId.split(':');
    if (type !== 'md') return;
    requireEditor(i);
    const kind = KIND_BY_LETTER[letter];
    const content = i.fields.getTextInputValue('content');
    const packId = Number(packIdText);

    if (action === 'add') {
      const ref = packId ? String(packId) : null;
      if (kind === ItemKind.ANSWER) {
        await addAndReply(i, ref, kind, parseAnswerLines(content));
      } else {
        const { questions, errors } = parseQuestionLines(content);
        if (!questions.length && errors.length) {
          throw new UserError(joinLines('沒有可新增的題目：', errors.map((e) => `第 ${e.line} 行：${e.message}`)));
        }
        await addAndReply(i, ref, kind, questions, errors);
      }
      return;
    }
    if (action === 'edit') {
      const text = content.replace(/\r?\n/g, ' ').trim();
      const value = kind === ItemKind.ANSWER ? text : parseQuestionText(text);
      await editAndReply(i, packId, kind, Number(noText), value);
    }
  }

  /* -------------------------------------------------------------- */
  /* 進入點                                                          */
  /* -------------------------------------------------------------- */

  return async function handleInteraction(i) {
    try {
      if (i.isAutocomplete()) {
        let choices = [];
        try {
          if (i.inGuild()) choices = autocompleteChoices(i);
        } catch (err) {
          logger.error(err);
        }
        await i.respond(choices);
        return;
      }
      if (!i.inGuild()) {
        if (i.isRepliable()) await i.reply({ content: '這個機器人只能在伺服器中使用', flags: EPHEMERAL });
        return;
      }
      if (i.isChatInputCommand() && i.commandName === 'help') {
        await help(i);
      } else if (i.isChatInputCommand()) {
        const handler = commandTable[i.commandName]?.[i.options.getSubcommand()];
        if (!handler) throw new UserError('未知的指令');
        if (i.commandName === 'config') requireManager(i);
        await handler(i);
      } else if (i.isMessageContextMenuCommand?.()) {
        if (i.commandName !== MESSAGE_ANSWER_COMMAND) throw new UserError('未知的指令');
        await answerFromMessage(i);
      } else if (i.isButton()) {
        await onButton(i);
      } else if (i.isStringSelectMenu?.()) {
        await onSelect(i);
      } else if (i.isModalSubmit()) {
        await onModal(i);
      }
    } catch (err) {
      await reportError(i, err);
    }
  };
}
