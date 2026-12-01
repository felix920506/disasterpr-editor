#!/bin/sh
# 以 root 啟動時：把資料目錄的擁有者改為 PUID:PGID（預設 1000:1000，即映像檔中的 node 使用者），
# 再以該使用者身分執行機器人。這樣掛載主機目錄（bind mount）時，不論目錄原本由誰建立都能寫入，
# 主機上的檔案擁有者也會是 PUID:PGID。
# 若以 --user／user: 指定使用者啟動（非 root），則直接執行，由使用者自行確認目錄權限。
set -e

if [ "$(id -u)" = "0" ]; then
  PUID="${PUID:-1000}"
  PGID="${PGID:-1000}"
  case "$PUID$PGID" in
    *[!0-9]*) echo "PUID 與 PGID 必須是數字（目前為 PUID=$PUID、PGID=$PGID）" >&2; exit 1 ;;
  esac

  data_dir="${DATA_DIR:-data}"
  case "$data_dir" in
    /*) ;;
    *) data_dir="/app/bot/$data_dir" ;;
  esac
  mkdir -p "$data_dir"
  chown -R "$PUID:$PGID" "$data_dir"

  if [ "$PUID" = "1000" ]; then export HOME=/home/node; else export HOME=/tmp; fi
  exec su-exec "$PUID:$PGID" "$@"
fi

exec "$@"
