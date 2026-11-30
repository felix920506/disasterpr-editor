# syntax=docker/dockerfile:1
# 災難公關卡包 Discord 機器人
# 建置時請以專案根目錄為 context（機器人會使用 js/ 中的核心邏輯）：
#   docker build -f bot/Dockerfile -t disasterpr-discord-bot .
FROM node:24-alpine

# Git 同步需要 git；使用 SSH 遠端網址時需要 openssh-client
RUN apk add --no-cache git openssh-client

WORKDIR /app
COPY js/cardpack.js js/settings.js js/library.js ./js/

WORKDIR /app/bot
COPY bot/package.json bot/package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY bot/src ./src

# 資料目錄（SQLite 資料庫與 JSON 備份），請掛載 volume 保存
RUN mkdir -p data && chown node:node data
USER node
ENV NODE_ENV=production
VOLUME ["/app/bot/data"]

CMD ["node", "src/index.js"]
