# 災難公關卡包 Discord 機器人

讓小型 Discord 伺服器的成員一起維護《災難公關》的自訂卡包：用 slash 指令新增、修改、刪除題目和答案，隨時匯出貼到遊戲裡。

卡包的解析、驗證、重複判斷與輸出，都和網頁版編輯器共用同一套核心邏輯（`../js/cardpack.js`、`../js/settings.js`），兩邊產生的卡包格式完全相同。

機器人會儲存哪些資料（包括操作紀錄中的 Discord 使用者 ID 與顯示名稱）、會連線到哪裡，請見[隱私權政策](../PRIVACY.md)。架設給其他人使用時，建議讓成員知道這份政策；`/help` 的說明下方也有連結。

## 功能

| 功能 | 指令 |
| --- | --- |
| 列出所有卡包 | `/pack list` |
| 新增卡包 | `/pack create` |
| 修改卡包名稱 | `/pack rename` |
| 刪除卡包（需確認，並在頻道附上備份檔） | `/pack delete` |
| 匯出卡包（附件＋可直接複製的文字） | `/pack export` |
| 匯入卡包 JSON 或遊戲設定檔 `settings.json` | `/pack import` |
| 合併卡包（剔除重複） | `/pack merge` |
| 查看卡包資訊與檢查結果 | `/pack info` |
| 查看修改紀錄（誰改了什麼） | `/pack history` |
| 新增／列出／修改／刪除答案 | `/answer add` `list` `edit` `remove` |
| 把頻道中的訊息新增為答案 | 對訊息按右鍵（手機版長按）→「應用程式」（Apps）→「新增為答案」 |
| 新增／列出／修改／刪除題目 | `/question add` `list` `edit` `remove` |
| 使用說明與目前伺服器的設定 | `/help` |
| 伺服器設定 | `/config …`（需要「管理伺服器」（Manage Server）權限） |

- **題目格式**：用 `___`（3 個以上的底線）表示填答處，例如 `今天的___要感謝___。`、`___是誰的錯？`。規則與網頁版編輯器相同。
- **一次新增多個**：`/answer add`、`/question add` 選擇 `multiple: True`（或不填 `text`）會開啟「一次新增多個」對話框，可以一次貼上多行，每行一個。同時填了 `text` 時會帶入對話框中，可以繼續補上其他行。只填 `text` 時新增一個，回覆中也會提示 `multiple` 選項。
- **從訊息新增答案**：看到適合當答案的訊息時，對訊息按右鍵（手機版長按）→「應用程式」（Apps）→「新增為答案」，就會把整則訊息的文字新增為一個答案（換行會合併成空格，提及會換成名稱）。Discord 的 slash 指令無法得知你回覆的是哪則訊息，所以這個功能放在訊息選單中。多卡包模式下若沒有設定預設卡包，會先讓你選擇卡包。
- **編號**：每個答案和題目在卡包內有固定編號（`A12`、`Q3`），刪除其他項目時不會改變，多人同時編輯也不會改錯。`edit`、`remove` 的選項可以輸入文字搜尋，從清單中選擇。`remove` 可以一次刪除多個，例如 `A3, A5, 7-9`。
- **重複**：新增時會略過卡包中已有的答案或題目（忽略前後空白）；修改時不能改成與其他項目重複。
- **修改結果公開顯示**在頻道中，方便大家知道誰改了什麼；查詢、匯出、確認視窗只有操作者看得到（`/pack export` 可選擇公開）。
- 卡包內容中的 `@everyone`、`@身分組` 等文字不會觸發提及。

### 單一卡包或多個卡包

由各伺服器的管理員用 `/config multi-pack` 決定，預設為**單一卡包**：

- **單一卡包**：伺服器只有一個卡包，所有指令都不用選卡包。第一次新增題目或答案時會自動建立「伺服器卡包」，也可以先用 `/pack import` 匯入現有卡包。
- **多個卡包**：可以建立多個卡包，指令中用 `pack` 選項選擇（有自動完成）。用 `/config default-pack` 設定預設卡包後，未指定時會使用預設卡包。
- 從多個切回單一時，必須先用 `/pack merge` 或 `/pack delete` 整理到只剩一個卡包。

### 權限

- 預設所有成員都可以修改卡包。管理員可用 `/config editor-role` 限制只有某個身分組（與有「管理伺服器」（Manage Server）權限的成員）可以修改；不選身分組即恢復開放。
- 沒有編輯權限的成員仍可以列出、查看、匯出卡包。
- `/config` 預設只有「管理伺服器」（Manage Server）權限的成員看得到；伺服器也可以在「伺服器設定 → 整合」中調整各指令的使用權限。

## 安裝

### 第一步：建立 Discord 機器人

1. 在 [Discord Developer Portal](https://discord.com/developers/applications) 建立應用程式，到「Bot」頁面取得 token。不需要開啟任何 Privileged Gateway Intents。
2. 在「OAuth2 → URL Generator」勾選 `bot` 與 `applications.commands`，Bot 權限勾選以下三項，再用產生的網址把機器人加入伺服器：

   | 中文介面 | 英文介面 |
   | --- | --- |
   | 傳送訊息 | Send Messages |
   | 嵌入連結 | Embed Links |
   | 附加檔案 | Attach Files |

### 第二步：選擇執行方式

| 方式 | 適合 | 需要安裝 |
| --- | --- | --- |
| [Docker](#使用-docker建議)（建議） | 長時間開機的伺服器、NAS、Linux 主機 | Docker |
| [Windows 執行檔](#windows-執行檔) | 用 Windows 電腦執行 | 不需要 |
| [Node.js](#進階直接以-nodejs-執行開發與測試)（進階） | 開發與測試 | Node.js 24 以上 |

不論哪種方式，都只需要設定 `DISCORD_TOKEN`；其他設定見[設定一覽](#設定一覽)。機器人啟動時會自動註冊 slash 指令，全域指令第一次可能需要幾分鐘才會出現在 Discord 中。

### 使用 Docker（建議）


每次 `main` 分支更新或推送 `v*` 標籤時，GitHub Actions 會建置映像檔（`linux/amd64`、`linux/arm64`）並發布到 GHCR。

建議使用 Docker Compose，並把資料目錄以 bind mount 掛載到主機上的 `./data`，方便直接備份或查看：

```yaml
# compose.yaml（和 .env 放在同一個目錄）
services:
  bot:
    image: ghcr.io/felix920506/disasterpr-discord-bot:latest
    restart: unless-stopped
    env_file: .env
    environment:
      # 資料檔案在主機上的擁有者，請改成主機上 `id -u`、`id -g` 的結果
      PUID: "1000"
      PGID: "1000"
    # 使用 Docker 預設的 bridge 網路，不另外為每個 Compose 專案建立網路
    # （機器人只需要連線到 Discord 與 Git 遠端，不需要和其他容器通訊）
    network_mode: bridge
    volumes:
      - ./data:/app/bot/data
```

```sh
cp .env.example .env       # 填入 DISCORD_TOKEN（.env.example 可從本專案的 bot/ 目錄取得）
docker compose up -d
docker compose logs -f
```

- **權限**：容器以 root 啟動，先把 `./data` 及其中檔案的擁有者改為 `PUID:PGID`，再以該身分執行機器人，因此 `./data` 不必事先建立，也不用另外調整權限。請不要使用 `user:`／`--user`，否則容器無法修正擁有者，資料目錄不可寫入時機器人會在啟動時顯示錯誤並結束。
- 主機上的 `./data` 包含 `bot.db`（SQLite 資料庫）與 `backup/`（JSON 備份，遊戲格式）。
- **備份**：`./data/backup/` 隨時都是最新的卡包，可以直接複製；要連同資料庫一起備份時，請先 `docker compose stop` 再複製整個 `./data`（資料庫使用 WAL 模式，執行中複製可能不完整）。
- **還原**：把備份放回 `./data/backup/` 後執行

  ```sh
  docker compose stop bot
  docker compose run --rm bot node src/restore.js --force
  docker compose start bot
  ```

- **更新**：`docker compose pull && docker compose up -d`。
- 不使用 Compose 時：`docker run -d --name disasterpr-bot --restart unless-stopped --env-file .env -e PUID="$(id -u)" -e PGID="$(id -g)" -v "$PWD/data:/app/bot/data" ghcr.io/felix920506/disasterpr-discord-bot:latest`。
- Git 同步建議使用 HTTPS token 網址。使用 SSH 時，需要把金鑰與 `known_hosts` 掛載到容器中，並以 `GIT_SSH_COMMAND` 環境變數指定（例如 `ssh -i /ssh/id_ed25519 -o UserKnownHostsFile=/ssh/known_hosts`）（`PUID` 不是 1000 時，容器中的家目錄是 `/tmp`，不會讀取 `~/.ssh`）。
- 可用標籤：`latest`（最新發布的版本）、`latest-dev`（main 分支最新的提交，可能不穩定）、版本標籤本身（例如 `v0.1`；符合 `v1.2.3` 格式時另有 `1.2.3`、`1.2`），以及 `sha-<提交>`。
- 自行建置：在專案根目錄執行 `docker build -f bot/Dockerfile -t disasterpr-discord-bot .`。

### Windows 執行檔


到 [Releases](https://github.com/felix920506/disasterpr-editor/releases) 下載 `disasterpr-bot-windows-x64.zip`（不需要另外安裝 Node.js）：

1. 解壓縮到任意資料夾。
2. 點兩下 `disasterpr-bot.exe`，第一次執行會在旁邊建立 `.env`；用記事本開啟並填入 `DISCORD_TOKEN` 後存檔。
3. 再點兩下 `disasterpr-bot.exe` 啟動。視窗開著時機器人才會運作；按 Ctrl+C 停止。

- 資料存放在執行檔旁的 `data` 資料夾。更新版本時只要用新的 `disasterpr-bot.exe` 取代舊的，`data` 與 `.env` 請保留。
- 執行檔沒有數位簽章，第一次啟動時 Windows SmartScreen 可能顯示「Windows 已保護您的電腦」，請按「其他資訊」→「仍要執行」。
- 還原備份：`disasterpr-bot.exe restore --force`。
- 使用 Git 同步時需要先安裝 [Git for Windows](https://git-scm.com/download/win)。
- 壓縮檔中的 `README.txt` 有完整的使用步驟，`THIRD_PARTY_NOTICES.txt` 為內含的 Node.js 與套件的授權條款。

### 進階：直接以 Node.js 執行（開發與測試）

主要提供開發人員測試使用；一般使用請優先選擇 Docker 或 Windows 執行檔。

需要 **Node.js 24 以上**（使用內建的 `node:sqlite`），使用 Git 同步時需要安裝 `git`。

```sh
git clone https://github.com/felix920506/disasterpr-editor.git
cd disasterpr-editor/bot   # 機器人會讀取上一層的 js/ 核心邏輯，請保留整個專案
npm install
cp .env.example .env       # 填入 DISCORD_TOKEN
npm start
```

- 測試時可設定 `DISCORD_GUILD_ID`，只把指令註冊到該伺服器，修改指令後會立即生效。
- 資料存放在 `bot/data/`。還原備份：`npm run restore -- --force`。
- 若要用這種方式長期執行（例如 systemd、pm2），停止時請送出 `SIGINT`／`SIGTERM`，機器人會先完成 Git 提交再結束。

## 資料與備份

資料目錄的位置：Docker 為掛載的 `./data`，Windows 執行檔為執行檔旁的 `data`，以 Node.js 執行時為 `bot/data`。

```
data/
├── bot.db                                   SQLite 資料庫（主要資料）
└── backup/                                  JSON 備份（啟用 Git 時就是 Git 倉庫）
    ├── README.md
    └── guilds/<伺服器 ID>/
        ├── guild.json                       伺服器設定與卡包清單
        └── packs/<卡包 ID>.json             卡包，遊戲「匯入／匯出」格式
```

- 每次修改成功後，會立即把該卡包以**遊戲的匯入格式**寫到 `backup/`（先寫暫存檔再改名，不會寫到一半）。這些檔案可以直接複製內容到遊戲中匯入，也可以用網頁版編輯器開啟。
- 備份格式預設為新版遊戲的 `\uXXXX` 格式；設定 `PACK_FILE_STYLE=raw` 可改為直接輸出文字（舊版遊戲格式，在 Git 中比較好閱讀差異）。
- 機器人啟動時會讓備份與資料庫完全一致（重新寫出並移除已刪除卡包的檔案）。

### 還原

- **資料庫遺失**：直接啟動機器人。資料庫是空的而備份目錄有資料時，會自動從備份還原。
- **資料庫損毀或想退回備份的內容**：停止機器人後執行還原，現有資料庫會先另存為 `bot.db.<時間>.bak`：

  | 執行方式 | 指令 |
  | --- | --- |
  | Docker | `docker compose run --rm bot node src/restore.js --force` |
  | Windows 執行檔 | `disasterpr-bot.exe restore --force` |
  | Node.js | `npm run restore -- --force` |

- 還原時會保留卡包 ID 與伺服器設定，但答案和題目的編號會從 1 重新編排（遊戲格式中沒有編號）。修改紀錄（`/pack history`）只存在資料庫中，無法從備份還原。

## Git 同步（選用）

設定 `GIT_REMOTE_URL` 後，`backup/` 會成為 Git 倉庫，並自動提交、推送到遠端倉庫（建議使用**私人倉庫**）：

```sh
# HTTPS（token 只需要該倉庫的 Contents 讀寫權限）
GIT_REMOTE_URL=https://<使用者>:<token>@github.com/<帳號>/<倉庫>.git
# 或 SSH（需在主機上設定好金鑰）
GIT_REMOTE_URL=git@github.com:<帳號>/<倉庫>.git
```

- 修改後等待 `GIT_COMMIT_DELAY_MS`（預設 15 秒）再提交，期間的多次修改合併為一次提交；提交訊息會列出每項修改與修改者。
- 推送失敗（例如網路問題）會在下次提交時重試；`/config show` 會顯示最後提交、推送時間與錯誤，`/config backup` 可立即同步。錯誤訊息中的 token 會被隱藏。
- **在新主機上還原**：設定相同的 `GIT_REMOTE_URL` 後直接啟動。`backup/` 不存在時會從遠端取回，再自動還原資料庫。
- 機器人的資料庫是唯一的資料來源，遠端倉庫只是備份。如果有人直接修改遠端倉庫，推送時會保留機器人的內容（`git merge -s ours`），遠端的修改留在歷史中但不會套用。想用遠端的內容時，請停止機器人，在 `backup/` 中 `git pull` 後[執行還原](#還原)。
- 不想推送到遠端、只想在本機保留歷史時，設定 `GIT_ENABLED=true` 且不設定 `GIT_REMOTE_URL`。

## 設定一覽

所有設定都可以寫在 `.env`（Docker 為 `env_file` 指定的檔案，Windows 為執行檔旁的 `.env`，Node.js 為 `bot/.env`）或設為環境變數，詳見 [`.env.example`](.env.example)。

| 變數 | 說明 | 預設 |
| --- | --- | --- |
| `DISCORD_TOKEN` | 機器人 token（必填） | |
| `DISCORD_GUILD_ID` | 只把指令註冊到這個伺服器 | 全域 |
| `REGISTER_COMMANDS` | 啟動時是否註冊指令 | `true` |
| `DATA_DIR` | 資料目錄（相對於 `bot/`） | `data` |
| `PACK_FILE_STYLE` | 備份檔格式 `escaped`／`raw` | `escaped` |
| `GIT_REMOTE_URL` | Git 遠端網址，設定後啟用 Git 同步 | |
| `GIT_ENABLED` | 沒有遠端時是否啟用本機 Git | 有遠端時為 `true` |
| `GIT_BRANCH` | 推送的分支 | `main` |
| `GIT_AUTHOR_NAME`／`GIT_AUTHOR_EMAIL` | 提交者 | `災難公關卡包機器人` |
| `GIT_COMMIT_DELAY_MS` | 提交前等待的毫秒數 | `15000` |
| `UPDATE_CHECK` | 啟動時與每天從 GitHub 檢查是否有新版本 | `true` |

### 檢查更新

機器人啟動後會向 GitHub 查詢最新的 Release，之後每天查詢一次；有新版本時在日誌（主控台）中顯示版本號、下載連結與更新方式，不會自動更新。查詢時不會傳送任何伺服器或卡包資料。不需要時設定 `UPDATE_CHECK=false`。

版本號由 CI 在建置時填入：從 `v*` 標籤建置的 Docker 映像檔（`latest`、版本標籤）與 Windows 執行檔是正式版本；其他建置（`latest-dev`、`sha-<提交>` 映像檔、PR 建置）是開發版本，版本號為 `0.0.0-dev-<commit>`。開發版本與直接以 Node.js 執行原始碼時，啟動時會在日誌中提示正在使用開發版本（附 commit 連結），並且不檢查更新。

## 開發

```sh
npm test            # 使用 node:test，不需要連線到 Discord
npm run build:exe   # 建置目前作業系統的單一執行檔到 dist/
```

`build:exe` 用 esbuild 把機器人打包成單一檔案，再以 [Node.js Single Executable Applications](https://nodejs.org/api/single-executable-applications.html) 注入目前使用的 `node` 執行檔。執行檔只能在建置時的作業系統與 CPU 架構上執行；Windows 版由 GitHub Actions（`.github/workflows/bot-exe.yml`）在 Windows 上建置與測試，推送 `v*` 標籤時上傳到 Release。

```
src/index.js      進入點：初始化資料庫、備份、Git 與 Discord 連線
src/config.js     讀取設定
src/db.js         SQLite 結構與交易
src/store.js      卡包資料存取（使用 js/cardpack.js 的核心邏輯）
src/mirror.js     JSON 備份的寫出與讀取
src/git.js        Git 提交與推送
src/restore.js    從備份重建資料庫（npm run restore）
src/commands.js   slash 指令定義
src/handlers.js   指令、自動完成、按鈕、對話框的處理
src/format.js     訊息格式與編號解析
scripts/build-exe.mjs  建置單一執行檔
packaging/README.txt   執行檔壓縮檔中的使用說明
```
