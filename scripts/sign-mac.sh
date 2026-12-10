#!/usr/bin/env bash
# 將 electron-builder 建置的未簽章 macOS zip 以 Developer ID 簽章、公證，並重新壓縮。
#
# 這個腳本只使用 Apple 的命令列工具（codesign、notarytool、stapler、ditto），
# 不執行任何 npm 套件的程式碼：簽章用的憑證與 API 金鑰不會交給第三方套件。
#
# 用法：scripts/sign-mac.sh <未簽章的 zip> <輸出資料夾>
#
# 環境變數：
#   SIGN_IDENTITY     簽章身分（憑證的 SHA-1 或名稱）；本機測試可用 "-" 進行 ad-hoc 簽章
#   NOTARIZE          "true" 時送交 Apple 公證並裝訂（staple）公證票證
#   APPLE_API_KEY     App Store Connect API 金鑰 .p8 檔案的路徑（公證時需要）
#   APPLE_API_KEY_ID  該 API 金鑰的 Key ID（公證時需要）
#   APPLE_API_ISSUER  Issuer ID（公證時需要）
#
# 簽章方式與 electron-builder（@electron/osx-sign）相同：由深到淺逐一簽署 App 中的
# Mach-O 執行檔、.framework 與 .app，最後簽署 App 本身；一律啟用 hardened runtime，
# 並使用 build/entitlements.mac.plist。
set -euo pipefail

if [ $# -ne 2 ]; then
  echo "用法：$0 <未簽章的 zip> <輸出資料夾>" >&2
  exit 2
fi
in_zip=$1
out_dir=$2
: "${SIGN_IDENTITY:?需要設定 SIGN_IDENTITY}"
notarize=${NOTARIZE:-false}

root=$(cd "$(dirname "$0")/.." && pwd)
entitlements="$root/build/entitlements.mac.plist"
[ -f "$entitlements" ] || { echo "找不到 $entitlements" >&2; exit 1; }

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

ditto -x -k "$in_zip" "$work/app"
shopt -s nullglob
apps=("$work"/app/*.app)
shopt -u nullglob
if [ ${#apps[@]} -ne 1 ]; then
  echo "zip 中應該只有一個 .app，找到 ${#apps[@]} 個" >&2
  exit 1
fi
app=${apps[0]}
echo "App：$(basename "$app")"

sign_args=(--sign "$SIGN_IDENTITY" --force --options runtime --entitlements "$entitlements")
if [ "$SIGN_IDENTITY" = "-" ]; then
  sign_args+=(--timestamp=none)   # ad-hoc 簽章無法加上時間戳記
else
  sign_args+=(--timestamp)
fi

# 找出要簽署的項目：Mach-O 執行檔與函式庫、.framework、.app（不跟隨符號連結）
list="$work/targets.txt"
: > "$list"
while IFS= read -r -d '' f; do
  if [[ "$f" == *$'\n'* ]]; then
    echo "檔名中有換行字元：$f" >&2
    exit 1
  fi
  if [ -d "$f" ]; then
    echo "$f" >> "$list"
  elif [ "$(file -b --mime-type "$f")" = application/x-mach-binary ]; then
    echo "$f" >> "$list"
  fi
done < <(find "$app/Contents" \( -type d \( -name '*.app' -o -name '*.framework' \) \) -print0 -o -type f -print0)

# 由深到淺簽署：內層的項目必須先簽，外層的簽章才會涵蓋內層的簽章
count=0
while IFS= read -r f; do
  echo "簽署：${f#"$work/app/"}"
  codesign "${sign_args[@]}" "$f"
  count=$((count + 1))
done < <(awk -F/ '{ print NF "\t" $0 }' "$list" | sort -t $'\t' -k1,1nr -s | cut -f2-)
echo "簽署：$(basename "$app")"
codesign "${sign_args[@]}" "$app"
echo "共簽署 $((count + 1)) 個項目"

codesign --verify --deep --strict --verbose=2 "$app"

if [ "$notarize" = true ]; then
  : "${APPLE_API_KEY:?公證需要 APPLE_API_KEY}"
  : "${APPLE_API_KEY_ID:?公證需要 APPLE_API_KEY_ID}"
  : "${APPLE_API_ISSUER:?公證需要 APPLE_API_ISSUER}"
  auth=(--key "$APPLE_API_KEY" --key-id "$APPLE_API_KEY_ID" --issuer "$APPLE_API_ISSUER")

  echo "送交 Apple 公證（可能需要數分鐘）"
  ditto -c -k --keepParent "$app" "$work/notarize.zip"
  # notarytool 在公證失敗時的結束代碼不一定非零，因此一律讀取結果中的狀態
  xcrun notarytool submit "$work/notarize.zip" "${auth[@]}" --wait --timeout 1h \
    --output-format json > "$work/notarize.json" || true
  cat "$work/notarize.json"; echo
  status=$(plutil -extract status raw -o - "$work/notarize.json" 2>/dev/null || echo unknown)
  if [ "$status" != Accepted ]; then
    id=$(plutil -extract id raw -o - "$work/notarize.json" 2>/dev/null || true)
    if [ -n "$id" ]; then xcrun notarytool log "$id" "${auth[@]}" || true; fi
    echo "公證失敗：$status" >&2
    exit 1
  fi

  xcrun stapler staple "$app"
  xcrun stapler validate "$app"
  spctl --assess --type execute --verbose=4 "$app"
fi

mkdir -p "$out_dir"
out="$out_dir/$(basename "$in_zip")"
ditto -c -k --sequesterRsrc --keepParent "$app" "$out"
echo "已輸出：$out"
