#!/bin/zsh
# ダブルクリックでサーバーを起動し、管理画面を開きます。
# 止めるときは、このウィンドウで control + C を押すか、ウィンドウを閉じてください。
cd "$(dirname "$0")"
export PATH="/usr/local/bin:/opt/homebrew/bin:$PATH"
PORT=8841
URL="http://localhost:$PORT"

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js が見つかりません。https://nodejs.org からインストールしてください。"
  read -k 1 "?何かキーを押すと閉じます"
  exit 1
fi

# すでに起動しているときは、画面を開くだけにします
if curl -s -o /dev/null --max-time 2 "$URL/healthz"; then
  echo "すでに起動しています。管理画面を開きます。"
  open "$URL/admin/"
  exit 0
fi

IP=$(ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null)
echo "=============================================="
echo " ホームページと管理画面を起動します"
echo "----------------------------------------------"
echo " ホームページ   : $URL/"
echo " 管理画面       : $URL/admin/"
[ -n "$IP" ] && echo " 同じWi-Fiの端末: http://$IP:$PORT/"
echo " 初期パスワード : data/初期パスワード.txt（初回のみ作成されます）"
echo "----------------------------------------------"
echo " 止めるとき : control + C（またはこのウィンドウを閉じる）"
echo "=============================================="

( sleep 1.5; open "$URL/admin/" ) &
PORT=$PORT node server.js
echo ""
read -k 1 "?サーバーが止まりました。何かキーを押すと閉じます"
