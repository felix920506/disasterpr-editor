災難公關卡包 Discord 機器人
==========================

讓 Discord 伺服器的成員一起維護《災難公關》的自訂卡包。
完整說明：https://github.com/felix920506/disasterpr-editor/blob/main/bot/README.md

不需要另外安裝 Node.js。


第一次使用
----------

1. 在 Discord Developer Portal（https://discord.com/developers/applications）建立應用程式，
   到「Bot」頁面取得 token，並依完整說明把機器人邀請到伺服器。
2. 把 .env.example 複製一份並改名為 .env（或直接執行一次 disasterpr-bot.exe，會自動建立 .env）。
3. 用記事本開啟 .env，在 DISCORD_TOKEN= 後面貼上 token 並存檔。
4. 點兩下 disasterpr-bot.exe 啟動。視窗開著時機器人才會運作；要停止時在視窗中按 Ctrl+C。

第一次啟動時，Windows SmartScreen 可能會顯示「Windows 已保護您的電腦」，
這是因為執行檔沒有數位簽章。請按「其他資訊」→「仍要執行」。


資料與備份
----------

資料存放在執行檔旁邊的 data 資料夾：

  data\bot.db       資料庫
  data\backup\      每個卡包的 JSON 備份（遊戲的匯入格式，可直接貼到遊戲中）

更新版本時，只要用新的 disasterpr-bot.exe 取代舊的即可，data 資料夾與 .env 請保留。
有新版本時，機器人會在視窗中顯示下載連結（每天檢查一次；在 .env 中設定 UPDATE_CHECK=false 可關閉）。

資料庫損毀時，先關閉機器人，在這個資料夾中開啟命令提示字元並執行：

  disasterpr-bot.exe restore --force

即可從 data\backup 重建資料庫（現有的資料庫會先另存為 .bak 檔）。


Git 同步
--------

要把備份同步到 Git 遠端倉庫（例如 GitHub 私人倉庫）時，需要先安裝 Git for Windows
（https://git-scm.com/download/win），再在 .env 中設定 GIT_REMOTE_URL。


隱私權政策
----------

機器人會儲存哪些資料、會連線到哪裡：
https://github.com/felix920506/disasterpr-editor/blob/main/PRIVACY.md


第三方軟體
----------

本程式包含 Node.js 與多個開放原始碼套件，授權條款見 THIRD_PARTY_NOTICES.txt。
