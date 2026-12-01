# syntax=docker/dockerfile:1
# 災難公關卡包 Discord 機器人
# 建置時請以專案根目錄為 context（機器人會使用 js/ 中的核心邏輯）：
#   docker build -f bot/Dockerfile -t disasterpr-discord-bot .
FROM node:24-alpine

# Git 同步需要 git；使用 SSH 遠端網址時需要 openssh-client；su-exec 用於切換到一般使用者
RUN apk add --no-cache git openssh-client su-exec

WORKDIR /app
COPY js/cardpack.js js/settings.js js/library.js ./js/

WORKDIR /app/bot
COPY bot/package.json bot/package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY bot/src ./src

COPY --chmod=755 bot/docker-entrypoint.sh /usr/local/bin/bot-entrypoint.sh

# 資料目錄（SQLite 資料庫與 JSON 備份），請掛載主機目錄保存。
# 容器以 root 啟動，由 bot-entrypoint.sh 修正資料目錄的擁有者後，改以 PUID:PGID（預設 1000:1000）執行機器人。
RUN mkdir -p data && chown node:node data
ENV NODE_ENV=production PUID=1000 PGID=1000
VOLUME ["/app/bot/data"]

ENTRYPOINT ["/usr/local/bin/bot-entrypoint.sh"]
CMD ["node", "src/index.js"]
