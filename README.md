<img src="assets/icon.svg" width="64" height="64" alt="">

# 災難公關卡包編輯器

在瀏覽器中編輯《災難公關》遊戲的自訂卡包，純靜態網頁，可直接部署到 GitHub Pages。

另有 [Discord 機器人](bot/README.md)，讓 Discord 伺服器的成員共同維護卡包，使用相同的核心邏輯。

> [!IMPORTANT]
> 本專案為第三方製作，和遊戲作者、發行商無任何關係

本專案不收集任何遙測資料，卡包只儲存在你自己的裝置上。網頁版、桌面版與 Discord 機器人如何處理資料，請見[隱私權政策](PRIVACY.md)。

## 目前支援範圍

| 項目 | 狀態 |
| --- | --- |
| 文字卡包（答案、題目） | ✅ 支援 |
| 遊戲「匯入／匯出」格式（剪貼簿，單一卡包） | ✅ 支援 |
| 同時編輯多個卡包，分別匯入／匯出 | ✅ 支援 |
| 儲存在瀏覽器 Local Storage | ✅ 支援（自動儲存） |
| 合併多個卡包（剔除重複項目）、複製卡包 | ✅ 支援 |
| 從其他卡包勾選匯入部分或全部題目／答案 | ✅ 支援 |
| 比較兩個卡包的差異（類似 `diff`） | ✅ 支援 |
| 復原／重做、變更歷史 | ✅ 支援 |
| 一次匯出多個卡包（合併成一個卡包，或放入遊戲設定檔） | ✅ 支援 |
| 新版輸出（非 ASCII 字元轉為 `\uXXXX`） | ✅ 支援（預設） |
| 舊版輸出（直接輸出 Unicode 字元） | ✅ 支援 |
| 自動修復被通訊軟體改動的卡包（例如 `:[` 被換成 🙁、引號被換成 “ ”） | ✅ 支援 |
| 圖片卡包 | ⏳ 尚未支援（匯入時會原樣保留圖片內容，但無法編輯） |
| 遊戲設定檔 `settings.json`（文字卡包欄位） | ✅ 支援 |
| 桌面版：經同意後自動尋找並讀取本機的遊戲設定檔 | ✅ 支援（Windows／macOS／Linux） |
| 桌面版：直接儲存回設定檔或另存新檔（覆寫前自動備份） | ✅ 支援 |
| 桌面版：讀取 Steam 工作坊訂閱的卡包並顯示啟用狀態 | ✅ 支援（只讀，可複製到我的卡包） |

匯入時新舊兩種格式都可以讀取，並會顯示偵測到的格式；匯出時可選擇新版或舊版，選擇會記在瀏覽器中。

## 各平台測試狀態

| 平台 | 狀態 |
| --- | --- |
| 桌面版：macOS | ✅ 已在實機測試 |
| 桌面版：Windows | ⚠️ 尚未在實機測試 |
| 桌面版：Linux（AppImage） | ⚠️ 尚未在實機測試 |
| Discord 機器人：Docker（Linux） | ✅ 已在實機測試 |
| Discord 機器人：Windows 執行檔 | ✅ 已在實機測試 |

遇到問題時歡迎[回報](https://github.com/felix920506/disasterpr-editor/issues)。

## 卡包規則

- **答案**：一個字串，不能是空的，也不能只有空格。
- **題目**：`第一段文字 ＿＿ 第二段文字 ＿＿ 第三段文字`，對應 JSON 中的 `segmentA`、`segmentB`、`segmentC`。
  - 第三段文字可以留空；留空時遊戲只會顯示 1 個填答處（`第一段文字 ＿＿ 第二段文字`）。
  - 因此無法表示「第二個填答處後面沒有文字」的題目，例如 `關於＿＿和＿＿`。
  - 每段文字都不能「只有空格」；整個題目不能完全沒有文字。
- **卡包名稱**（`label`）不能是空的。
- 重複的答案或題目會顯示為「提醒」，不會阻擋匯出。

## 使用方式

1. 在遊戲中匯出卡包（會複製到剪貼簿），在編輯器按「匯入卡包」貼上。也可以開啟檔案或直接把檔案拖進頁面；一次選多個檔案時，每個檔案各自成為一個卡包。匯入的卡包一律新增到「我的卡包」列表，不會覆蓋現有卡包。
2. 編輯題目與答案。可使用「批次新增」一次貼上多行：
   - 答案：每行一個。
   - 題目：每行一個，用 `___`（3 個以上的半形或全形底線）表示填答處，例如 `今天的___要感謝___。`、`___是誰的錯？`。
3. 在左側「我的卡包」列表切換要編輯的卡包，可新增、複製、刪除（刪除後可在提示中按「復原」）。
   - **合併**：按列表上方的「合併」，勾選兩個以上的卡包，會建立一個新卡包並剔除重複的題目與答案（比對時忽略前後空白）。可選擇合併後刪除原卡包。
   - **複製卡包**：以目前卡包的內容建立一個新卡包。
   - **比較**：按列表上方的「比較」，選擇 A（舊）與 B（新）兩個卡包，類似 `diff` 指令列出從 A 變成 B 時刪除（−）與新增（＋）的題目與答案，以及卡包名稱等資訊的差異（比對時忽略前後空白，不比較建立時間）。
     - 預設「忽略順序」，只比較兩個卡包各有哪些項目（遊戲中卡片會洗牌，順序通常不重要），列出刪除與新增的項目。
     - 取消「忽略順序」時依順序比較，只顯示有變更的地方與前後各 3 個相同項目。
     - 可勾選「顯示所有相同的項目」看完整內容。
     - 「複製為 diff 文字」會把差異以類似 `diff -u` 的文字格式複製到剪貼簿，方便貼到聊天或 issue 中。
   - **從其他卡包匯入**：選擇來源卡包，勾選要加入目前卡包的題目或答案（可全選、搜尋）；目前卡包已有的項目會標示「已存在」並略過。
4. **復原／重做**：左側列表下方的「↶ 復原」、「↷ 重做」可復原或重做對卡包的任何修改（編輯、新增、刪除、匯入、合併等），也可以用快速鍵 `Ctrl+Z`／`Ctrl+Y`（macOS 為 `⌘Z`／`⌘⇧Z`）。
   - 按「變更歷史」可列出每一步修改與時間，點選任一步驟即可回到當時的狀態。
   - 在同一個欄位連續打字會合併為一步；復原時會自動切換到被修改的卡包。
   - 游標在新增欄、搜尋欄或對話框中時，快速鍵維持瀏覽器原本的文字復原。
   - 變更歷史只存在目前的分頁（最多 100 步），重新整理、關閉頁面或其他分頁同步修改後會清除。設定檔欄位的對應不在變更歷史中。
5. 按「匯出此卡包」，選擇格式後複製到剪貼簿，再到遊戲中匯入。
6. 按「匯出多個卡包」，勾選要匯出的卡包（依列表順序），再選擇匯出方式：
   - **合併成一個卡包**：剔除重複的題目與答案後輸出單一卡包，可複製到剪貼簿或下載。不會在「我的卡包」新增卡包。
   - **放入遊戲設定檔**：需要先開啟 `settings.json`（可直接在對話框中開啟）。可選擇「依序放入欄位 1 起，其餘欄位清空」或「只放入空欄位，保留現有欄位」，並決定是否啟用放入的欄位。對話框會預覽每個欄位的結果；欄位不夠時會提示，不會輸出。下載或複製時，新的欄位對應會一併套用到「遊戲設定檔」。

### 遊戲設定檔

按頂端的「遊戲設定檔」開啟遊戲的 `settings.json`（也可以在「匯入卡包」中開啟或拖放，會自動辨識）。

- 設定檔中有內容的文字卡包欄位會加入「我的卡包」；列表中已有完全相同的卡包時會直接沿用。列表上會標示「設定檔欄位 N」。
- 在設定檔對話框中，為每個欄位選擇要放入的卡包（或設為空欄位），並勾選「啟用」決定遊戲中要使用哪些欄位（對應 `selectedCustomDeckIndices`）。
- 編輯卡包後，按「下載設定檔」取得新的設定檔，關閉遊戲並備份後替換原檔。
  - 遊戲執行中會覆蓋設定檔，而且不會重新讀取：若在遊戲開著時替換，你的修改會被遊戲蓋掉；替換後要重開遊戲才會讀取新的設定檔。
- 只會改寫 `deckShelfData` 與 `selectedCustomDeckIndices`，其他遊戲設定逐字元保留；未修改時下載的檔案與原檔完全相同。
- 輸出格式預設沿用原檔（新版 `\uXXXX` 或舊版原始字元），可切換。
- 欄位數量維持原檔的數量；圖片卡包欄位（`imageDeckShelfData`）原樣保留。
- 若欄位對應的卡包已從列表刪除，下載時該欄位保留設定檔原本的內容。

### 桌面版

桌面版（Electron）直接使用與網頁版相同的介面檔案（`index.html`、`css`、`js`、`assets`），只多了讀取與儲存本機設定檔的功能：

- 在「遊戲設定檔」對話框按「從電腦中尋找」。第一次會跳出系統對話框，列出要搜尋的位置並詢問是否允許；可勾選「記住我的選擇」，之後可按「取消記住的同意」撤銷。
- 找到一個設定檔時直接讀取；找到多個時（例如多個 CrossOver 容器）依修改時間列出，由使用者選擇。找不到時可按「自行選擇檔案…」。
- 搜尋與讀取不會修改或上傳任何檔案。
- 編輯完成後按「儲存設定檔」寫回來源檔案，或按「另存新檔…」選擇位置（貼上或拖放開啟、沒有來源路徑時只能另存新檔）。「匯出多個卡包」的「放入遊戲設定檔」在桌面版也會改為儲存。
- 每次寫回來源檔案前都會以系統對話框確認，提醒先關閉遊戲（遊戲執行中會覆蓋設定檔且不會重新讀取，要重開遊戲才會讀取新檔）；若檔案在讀取後被修改過（例如遊戲寫入），對話框會特別警告。
- 覆寫既有檔案前，會把原檔備份到桌面版的應用程式資料夾（Electron 的 `userData`）中的 `backups`，保留最新 20 份；儲存後的提示可按「顯示備份」。
- 寫入時先寫到暫存檔再取代原檔，並確認內容是有效的遊戲設定檔，避免寫入中斷或內容錯誤而損毀原檔。
- 從電腦讀取的設定檔會記住來源路徑，可在對話框中「重新讀取」（例如在遊戲中改過設定後）或「在資料夾中顯示」。
- 按頂端的「工作坊卡包」可列出在 Steam 工作坊訂閱的卡包（與設定檔共用同一個同意）。編輯器會從 Steam 的 `libraryfolders.vdf` 找出所有遊戲庫，讀取 `<遊戲庫>/steamapps/workshop/content/2976890/<ID>/pack.json`；CrossOver／Wine 容器中的 Windows 路徑會透過 `dosdevices` 對應回本機路徑，Windows 則從登錄檔讀取 Steam 位置。找不到時可按「自行選擇資料夾…」（會記住，取消同意時一併忘記）。
- 工作坊卡包只能讀取。開啟設定檔後會依 `selectedCommunityFileIds` 標示哪些卡包已在遊戲中啟用；要修改時按「複製到我的卡包」建立一份一般卡包；複製前的確認視窗會提醒尊重原作者的著作權，並附上開啟該卡包 Steam 工作坊頁面的連結。儲存或下載設定檔時，工作坊卡包的啟用狀態原樣保留。
- 主程序只允許介面讀取「搜尋到的」或「使用者在系統對話框中親自選擇的」檔案。

**檢查更新**：桌面版啟動時會向 GitHub 查詢最新的 Release（`js/update.js`），有新版本且已上傳這個平台的安裝檔時，在頁面上方顯示通知與下載連結；不會自動下載或安裝。可以「略過這個版本」，或在「檢查更新」對話框中手動檢查、關閉「啟動時自動檢查更新」（記在 Local Storage）。**版本號**：程式中不寫死版本號（`package.json` 只有 `0.0.0-dev` 佔位），由 CI 在建置時以 `scripts/build-version.mjs` 填入：推送 `v*` 標籤時為標籤的版本號（例如 `v0.1` → `0.1.0`）；其他建置為開發版本 `0.0.0-dev-<commit>`。開發版本與 `npm run desktop` 啟動時會在頁面上方提示「正在使用開發版本」，也不檢查更新。

網頁版在電腦（Windows／macOS／Linux）的瀏覽器開啟時，頁面上方會顯示一則提示，連到最新的 GitHub Release 下載桌面版；按「不再顯示」後記在 Local Storage（`disasterpr-editor:desktop-hint-dismissed`）。手機與平板不會顯示。

搜尋位置（`desktop/gamepaths.js`）：

| 平台 | 位置 |
| --- | --- |
| Windows | `%USERPROFILE%\AppData\LocalLow\TamaniDamani\DisasterPRPlus\settings.json` |
| macOS（CrossOver） | `~/Library/Application Support/CrossOver/Bottles/*/drive_c/users/*/AppData/LocalLow/TamaniDamani/DisasterPRPlus/settings.json` |
| Linux（Steam Proton） | `<Steam 遊戲庫>/steamapps/compatdata/*/pfx/drive_c/users/steamuser/AppData/LocalLow/TamaniDamani/DisasterPRPlus/settings.json`（Steam 位置包含 `~/.local/share/Steam`、`~/.steam/steam`、Flatpak、Snap，以及 `libraryfolders.vdf` 中的其他遊戲庫） |
| 其他 | Wine（`$WINEPREFIX` 或 `~/.wine`）；原生版的 `~/Library/Application Support/TamaniDamani/DisasterPRPlus`、`~/.config/unity3d/TamaniDamani/DisasterPRPlus` |

Windows 與 Linux 的位置是依 Unity 的 `persistentDataPath` 慣例推得，尚未在實機上確認。

#### macOS：第一次開啟

GitHub Release 上的 macOS 版已經過 Apple 的 Developer ID 簽章與公證，解壓縮後把 `DisasterPR Editor.app` 移到「應用程式」資料夾，點兩下開啟，在「這是從網際網路下載的 App」的提示中按「打開」即可。

若下載的是沒有簽章的建置（例如從 Actions 頁面下載推送到 `main` 時自動建置的版本，或在沒有設定 Apple 憑證的 fork 上建置），開啟時會顯示「「DisasterPR Editor」已損毀，無法打開」。App 並沒有損壞，請在「終端機」執行下面的指令移除隔離標記（quarantine）後再開啟：

```sh
xattr -dr com.apple.quarantine "/Applications/DisasterPR Editor.app"
```

若 App 放在其他位置，請改成實際路徑（可以輸入 `xattr -dr com.apple.quarantine ` 後把 App 拖進終端機視窗）。

### 卡包來源

每個卡包會記錄最早是從哪裡來的，顯示在卡包資訊的「來源」：新建立、手動匯入（檔案名稱或貼上的內容）、遊戲設定檔（檔案與欄位）、Steam 工作坊（卡包名稱與 ID）、複製（來源卡包）、合併（各來源卡包）。之後編輯卡包內容不會改變來源；按一下「來源」可以手動修改類型與說明（例如補上原作者或網址）。舊版編輯器建立的卡包顯示為「未記錄」。

### 儲存

所有卡包會自動儲存在瀏覽器的 Local Storage（鍵名 `disasterpr-editor:library`，開啟中的設定檔為 `disasterpr-editor:settings`），重新整理或關閉頁面都不會遺失，左側列表下方會顯示儲存狀態。

- 資料只存在目前這個瀏覽器，不會上傳；清除瀏覽器資料、換瀏覽器或裝置就看不到，重要的卡包請匯出備份。
- 同時開多個分頁時，任一分頁的修改會同步到其他分頁。
- 儲存空間不足或瀏覽器禁止使用 Local Storage（例如部分隱私模式）時，會顯示警告。
- 舊版編輯器暫存的單一卡包會在第一次開啟時自動移到卡包列表。
- 頁尾有[隱私權政策](PRIVACY.md)的連結。

## 專案結構

```
index.html          頁面
css/style.css       樣式（支援深色模式）
js/cardpack.js      核心業務邏輯：單一卡包的解析、驗證、輸出（不依賴 DOM）
js/library.js       多卡包管理與儲存（不依賴 DOM，儲存空間可替換）
js/settings.js      遊戲設定檔的解析與輸出（不依賴 DOM）
js/workshop.js      工作坊卡包（pack.json）轉換為一般卡包（不依賴 DOM）
js/update.js        版本號與從 GitHub Releases 檢查新版本（桌面版與機器人共用）
js/app.js           編輯器介面
desktop/main.js     桌面版主程序（app:// 協定載入網頁介面、讀取設定檔的同意、儲存確認、檢查更新與 IPC）
desktop/preload.cjs 桌面版預載腳本（提供 window.desktop）
desktop/gamepaths.js 尋找遊戲設定檔位置（不依賴 Electron）
desktop/workshop.js 尋找並讀取 Steam 工作坊卡包（不依賴 Electron）
desktop/settingsfile.js 寫入設定檔、備份與驗證（不依賴 Electron）
build/icon.png      桌面版圖示
bot/                Discord 機器人（見 bot/README.md）
scripts/build-version.mjs CI 建置時決定版本號（標籤 → 正式版本，其他 → 0.0.0-dev-<commit>）
tests/              核心邏輯的單元測試（node:test）
```

## 核心模組 `js/cardpack.js`

核心邏輯都在這個 ES Module 中，不依賴 DOM，可在瀏覽器或 Node.js 中重複使用（例如寫轉檔腳本、機器人等）。

```js
import { parsePack, serializePack, validatePack, createPack, createQuestion } from './js/cardpack.js';

const { pack, inputStyle, notices } = parsePack(clipboardText); // inputStyle: 'escaped' | 'raw' | 'ascii'
pack.answers.push('新答案');
pack.questions.push(createQuestion('今天的', '要感謝', '。'));

const issues = validatePack(pack);            // [{ severity, kind, index, field, message }]
const text = serializePack(pack);             // 新版 \uXXXX 樣式（預設）
const legacy = serializePack(pack, { style: 'raw' }); // 舊版樣式
```

主要 API：

| 函式 | 說明 |
| --- | --- |
| `parsePack(text)` | 解析匯出文字，回傳 `{ pack, inputStyle, notices }`；格式錯誤時丟出 `CardPackError` |
| `fromJSON(data)` | 從已解析的 JSON 值建立卡包並檢查結構 |
| `serializePack(pack, { style })` | 輸出為遊戲可匯入的單行 JSON；`style` 為 `'escaped'`（預設）或 `'raw'` |
| `toJSON(pack)` | 依遊戲欄位順序產生純物件 |
| `escapeNonAscii(json)` | 將 JSON 字串中的非 ASCII 字元轉為 `\uXXXX` |
| `detectInputStyle(text)` | 判斷輸入文字是新版、舊版或純 ASCII |
| `createPack(init)` / `createQuestion(a, b, c)` | 建立新卡包／題目 |
| `validatePack(pack)` / `validateAnswer(s)` / `validateQuestion(q)` | 驗證 |
| `questionToText(q, blank)` / `parseQuestionText(line)` | 題目與 `今天的___要感謝___。` 文字互轉（第三段文字留空時只有 1 個填答處） |
| `questionBlankCount(q)` | 題目在遊戲中的填答處數量（1 或 2） |
| `parseAnswerLines(text)` / `parseQuestionLines(text)` | 解析多行文字（批次新增用） |
| `mergePacks(packs, { label })` | 合併多個卡包為新卡包並剔除重複項目，回傳 `{ pack, stats }` |
| `addItemsToPack(target, { answers, questions })` | 將項目加入卡包，預設略過已存在的項目 |
| `answerKey(a)` / `questionKey(q)` / `dedupe(items, keyOf)` | 重複判斷（忽略前後空白） |

## 卡包庫模組 `js/library.js`

管理多個卡包並存入任何提供 `getItem` / `setItem` 的儲存空間（瀏覽器中為 `localStorage`）。

```js
import { createLibrary, addPack, getActiveEntry, saveLibrary, loadLibrary } from './js/library.js';

const lib = loadLibrary(localStorage)?.library ?? createLibrary();
addPack(lib, parsePack(text).pack);   // 新增並設為目前卡包
getActiveEntry(lib).pack.answers.push('新答案');
saveLibrary(localStorage, lib);       // 空間不足時丟出 CardPackError
```

主要 API：`createLibrary`、`addPack`、`getEntry`、`getActiveEntry`、`setActive`、`removeEntry`、`insertEntry`、`duplicateEntry`、`mergeEntries`、`touchEntry`、`createOrigin`／`setOrigin`／`describeOrigin`（卡包來源，`OriginType`）、`serializeLibrary`、`parseLibrary`、`loadLibrary`、`saveLibrary`。讀取時損毀的單一卡包會被略過並回報數量。

## 設定檔模組 `js/settings.js`

```js
import { parseSettings, buildSettings, pageToPack, packToPage } from './js/settings.js';

const doc = parseSettings(settingsText);          // { pages, selected, inputStyle, … }
const pages = [...doc.pages];
pages[2] = packToPage(myPack);                      // 將卡包放入第 3 個欄位
const text = buildSettings(doc, { pages, selected: [0, 2] }); // 其他設定逐字元保留
```

主要 API：`parseSettings`、`buildSettings`、`pageToPack`、`packToPage`、`isEmptyPage`、`emptyPage`、`linkSettingsToLibrary`（將設定檔卡包加入卡包庫）、`resolveSlots`（依欄位對應產生輸出內容）、`assignPacksToSlots`（將多個卡包依序放入欄位，`AssignMode.REPLACE`／`AssignMode.FILL`）、`scanTopLevelMembers`、`unescapeNonAscii`、`parseCommunitySelection`／`communityStatus`（工作坊卡包啟用清單，ID 以字串表示避免失去精度）。

未知欄位（包含圖片卡包內容）會原樣保留，匯出時接在已知欄位之後，因此「匯入 → 不修改 → 匯出」會得到與原文完全相同的內容。

## 開發

ES Module 無法從 `file://` 載入，請用本機伺服器開啟：

```sh
npm start          # 等同 python3 -m http.server 8000，然後開啟 http://localhost:8000
npm test           # 執行單元測試（需要 Node.js 20 以上）
npm install        # 安裝桌面版開發工具（Electron、electron-builder）
npm run desktop    # 以桌面版開啟
npm run dist       # 建置目前平台的安裝檔到 dist/（也可用 dist:win、dist:mac、dist:linux）
```

`.github/workflows/desktop.yml` 會在推送 `v*` 標籤或手動執行時，於 Windows、macOS、Linux 建置安裝檔並上傳為 Actions artifact；推送 `v*` 標籤時另外建立 GitHub Release 並附上安裝檔。Windows 與 Linux 版沒有簽章，Windows 可能出現 SmartScreen 警告。

macOS 版在推送 `v*` 標籤或手動執行 workflow 時，會由獨立的 `sign` job 以 Developer ID 簽章並送交 Apple 公證，簽章後的版本上傳為 `desktop-macos-latest-signed` artifact；推送到 `main` 的自動建置不簽章（見[macOS：第一次開啟](#macos第一次開啟)）。推送 `v*` 標籤時簽章失敗或缺少 secrets，macOS 版不會發布。

`sign` job 不安裝也不執行任何 npm 套件，只使用 Apple 的命令列工具（`scripts/sign-mac.sh`）：建置過程中執行的 npm 套件（包含安裝腳本與 electron-builder）拿不到簽章憑證。請把下列 secrets 設定在 **Settings → Environments → `macos-signing`** 的 **Environment secrets**（不要設定成 repository secrets，否則其他 job 也能讀取），並在 **Deployment branches and tags** 只允許 `v*` 標籤與需要手動簽章的分支（例如 `main`）。

| Secret | 內容 |
| --- | --- |
| `MAC_CERT_P12_BASE64` | 從「鑰匙圈存取」匯出的「Developer ID Application」憑證（含私鑰）`.p12`，以 `base64 -i cert.p12 \| pbcopy` 轉成一行 |
| `MAC_CERT_PASSWORD` | 匯出 `.p12` 時設定的密碼 |
| `APPLE_API_KEY_P8` | App Store Connect API 金鑰 `AuthKey_XXXX.p8` 的完整內容 |
| `APPLE_API_KEY_ID` | 該 API 金鑰的 Key ID |
| `APPLE_API_ISSUER` | App Store Connect「整合」頁面上的 Issuer ID |

## 部署到 GitHub Pages

專案附有 `.github/workflows/pages.yml`：推送到 `main` 或開 PR 時只會跑測試；建立 `v*` 標籤（例如在 GitHub 網頁上發布新的 Release）時，測試通過後才部署網站。

第一次使用前：

1. 到 GitHub 儲存庫的 **Settings → Pages → Build and deployment**，將 **Source** 設為 **GitHub Actions**。
2. 到 **Settings → Environments → github-pages → Deployment branches and tags**，新增標籤規則 `v*`，否則從標籤部署會被拒絕。
