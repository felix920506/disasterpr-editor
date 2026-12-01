/**
 * Slash 指令定義。
 */
import {
  ApplicationCommandType,
  ContextMenuCommandBuilder,
  InteractionContextType,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import { ImportMode } from './store.js';

/** 訊息的右鍵選單（應用程式）指令：把訊息內容新增為答案 */
export const MESSAGE_ANSWER_COMMAND = '新增為答案';

const PACK_HELP = '卡包（單一卡包模式或已設定預設卡包時可省略）';

const styleChoices = [
  { name: '新版遊戲（\\uXXXX，預設）', value: 'escaped' },
  { name: '舊版遊戲（直接輸出文字）', value: 'raw' },
];

const packOption = (description = PACK_HELP, required = false) => (o) =>
  o.setName('pack').setDescription(description).setRequired(required).setAutocomplete(true).setMaxLength(100);

function guildOnly(builder) {
  return builder.setContexts(InteractionContextType.Guild);
}

function itemCommand(kind) {
  const isAnswer = kind === 'answer';
  const noun = isAnswer ? '答案' : '題目';
  const prefix = isAnswer ? 'A' : 'Q';
  const textHelp = isAnswer
    ? '答案內容（新增一個）。要一次新增多個請改選 multiple'
    : '題目內容（新增一個），用 ___（三個底線）表示填答處。要一次新增多個請改選 multiple';

  return guildOnly(new SlashCommandBuilder())
    .setName(kind)
    .setDescription(`管理卡包中的${noun}`)
    .addSubcommand((s) => s
      .setName('add')
      .setDescription(`新增${noun}（選 multiple: True 可開啟對話框一次新增多個）`)
      .addBooleanOption((o) => o
        .setName('multiple')
        .setDescription(`開啟對話框，一次貼上多行、每行一個${noun}（不填 text 時也會開啟）`))
      .addStringOption((o) => o.setName('text').setDescription(textHelp).setMaxLength(1000))
      .addStringOption(packOption()))
    .addSubcommand((s) => s
      .setName('list')
      .setDescription(`列出${noun}`)
      .addStringOption((o) => o.setName('search').setDescription('只顯示包含這段文字的項目').setMaxLength(50))
      .addIntegerOption((o) => o.setName('page').setDescription('頁數').setMinValue(1))
      .addStringOption(packOption()))
    .addSubcommand((s) => s
      .setName('edit')
      .setDescription(`修改${noun}`)
      .addStringOption((o) => o
        .setName('item')
        .setDescription(`要修改的${noun}（輸入文字搜尋，或輸入編號如 ${prefix}3）`)
        .setRequired(true)
        .setAutocomplete(true))
      .addStringOption((o) => o
        .setName('text')
        .setDescription(`新的內容（省略時開啟對話框並帶入目前的內容）${isAnswer ? '' : '，用 ___ 表示填答處'}`)
        .setMaxLength(1000))
      .addStringOption(packOption()))
    .addSubcommand((s) => s
      .setName('remove')
      .setDescription(`刪除${noun}`)
      .addStringOption((o) => o
        .setName('items')
        .setDescription(`要刪除的${noun}編號，可用逗號分隔或範圍，如 ${prefix}3, ${prefix}5, 7-9`)
        .setRequired(true)
        .setAutocomplete(true))
      .addStringOption(packOption()));
}

export const commands = [
  guildOnly(new SlashCommandBuilder())
    .setName('pack')
    .setDescription('管理災難公關卡包')
    .addSubcommand((s) => s.setName('list').setDescription('列出伺服器的所有卡包'))
    .addSubcommand((s) => s
      .setName('info')
      .setDescription('查看卡包資訊與檢查結果')
      .addStringOption(packOption()))
    .addSubcommand((s) => s
      .setName('create')
      .setDescription('建立新的空白卡包')
      .addStringOption((o) => o.setName('name').setDescription('卡包名稱').setRequired(true).setMaxLength(100)))
    .addSubcommand((s) => s
      .setName('rename')
      .setDescription('修改卡包名稱')
      .addStringOption((o) => o.setName('name').setDescription('新的名稱').setRequired(true).setMaxLength(100))
      .addStringOption(packOption()))
    .addSubcommand((s) => s
      .setName('delete')
      .setDescription('刪除卡包（會先請你確認，並附上備份檔）')
      .addStringOption(packOption('要刪除的卡包', true)))
    .addSubcommand((s) => s
      .setName('export')
      .setDescription('匯出卡包，可貼到遊戲中匯入')
      .addStringOption(packOption())
      .addStringOption((o) => o.setName('style').setDescription('輸出格式（預設依伺服器設定）').addChoices(...styleChoices))
      .addBooleanOption((o) => o.setName('public').setDescription('公開顯示在頻道中（預設只有你看得到）')))
    .addSubcommand((s) => s
      .setName('import')
      .setDescription('匯入遊戲匯出的卡包 JSON 或遊戲設定檔 settings.json')
      .addAttachmentOption((o) => o.setName('file').setDescription('卡包 JSON 檔或 settings.json'))
      .addStringOption((o) => o.setName('text').setDescription('或直接貼上遊戲匯出的卡包文字（內容較長時可能被截斷，請存成檔案改用 file）').setMaxLength(6000))
      .addStringOption((o) => o
        .setName('mode')
        .setDescription('匯入方式（預設：多卡包模式建立新卡包，單一卡包模式加入現有卡包）')
        .addChoices(
          { name: '建立新卡包', value: ImportMode.NEW },
          { name: '加入現有卡包（略過重複）', value: ImportMode.APPEND },
          { name: '取代現有卡包的內容', value: ImportMode.REPLACE },
        ))
      .addStringOption(packOption('加入或取代時的目標卡包'))
      .addStringOption((o) => o.setName('name').setDescription('建立新卡包時使用的名稱（預設沿用檔案中的名稱）').setMaxLength(100)))
    .addSubcommand((s) => s
      .setName('merge')
      .setDescription('把一個卡包的題目與答案加入另一個卡包（剔除重複）')
      .addStringOption((o) => o.setName('source').setDescription('來源卡包').setRequired(true).setAutocomplete(true))
      .addStringOption((o) => o.setName('target').setDescription('目標卡包（預設為預設卡包）').setAutocomplete(true))
      .addBooleanOption((o) => o.setName('delete-source').setDescription('合併後刪除來源卡包')))
    .addSubcommand((s) => s
      .setName('history')
      .setDescription('查看最近的修改紀錄')
      .addStringOption((o) => o.setName('pack').setDescription('只看這個卡包（預設顯示全部）').setAutocomplete(true))),

  itemCommand('answer'),
  itemCommand('question'),

  guildOnly(new SlashCommandBuilder())
    .setName('config')
    .setDescription('機器人設定（需要「管理伺服器」權限）')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((s) => s.setName('show').setDescription('查看目前設定與備份狀態'))
    .addSubcommand((s) => s
      .setName('multi-pack')
      .setDescription('是否開放多個卡包')
      .addBooleanOption((o) => o.setName('enabled').setDescription('開啟後可以建立多個卡包').setRequired(true)))
    .addSubcommand((s) => s
      .setName('editor-role')
      .setDescription('限制只有某個身分組可以修改卡包（不選身分組則開放所有成員）')
      .addRoleOption((o) => o.setName('role').setDescription('編輯者身分組')))
    .addSubcommand((s) => s
      .setName('default-pack')
      .setDescription('設定未指定卡包時使用的預設卡包')
      .addStringOption(packOption('預設卡包', true)))
    .addSubcommand((s) => s
      .setName('export-style')
      .setDescription('匯出卡包時預設使用的格式')
      .addStringOption((o) => o.setName('style').setDescription('格式').setRequired(true).addChoices(...styleChoices)))
    .addSubcommand((s) => s.setName('backup').setDescription('立即重新寫出 JSON 備份並同步到 Git')),

  guildOnly(new SlashCommandBuilder())
    .setName('help')
    .setDescription('查看機器人的使用說明與目前伺服器的設定'),

  guildOnly(new ContextMenuCommandBuilder())
    .setName(MESSAGE_ANSWER_COMMAND)
    .setType(ApplicationCommandType.Message),
];

export function commandData() {
  return commands.map((c) => c.toJSON());
}
